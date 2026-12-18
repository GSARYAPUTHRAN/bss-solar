import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseAnonKey, supabaseUrl } from "@/lib/env";
import { REQUEST_PATH_HEADER } from "@/lib/domain/role-switch";

/** Reachable signed out: the sign-in flow. */
const PUBLIC_PATHS = ["/login", "/auth"];

/**
 * Never need a session, so they skip the auth round-trip entirely:
 *  - /api/cron — called by the scheduler with no cookies; the route checks its
 *    own bearer secret;
 *  - PWA files — browsers fetch the manifest without cookies, and a service
 *    worker script must never be answered with a redirect (its update would
 *    fail on every expired session); nor may the offline page it caches
 *    (signed out, it would cache the sign-in page as "offline").
 */
const SESSIONLESS_PREFIXES = ["/api/cron", "/icons"];
const SESSIONLESS_FILES = ["/sw.js", "/manifest.webmanifest", "/offline.html"];

function underPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function isSessionlessPath(path: string): boolean {
  return (
    SESSIONLESS_FILES.includes(path) ||
    SESSIONLESS_PREFIXES.some((prefix) => underPrefix(path, prefix))
  );
}

export function isPublicPath(path: string): boolean {
  return isSessionlessPath(path) || PUBLIC_PATHS.some((prefix) => underPrefix(path, prefix));
}

/**
 * Carry on to the page, telling it which path (with its query) is being
 * opened: a guard that offers a role switch sends the person back there
 * afterwards (lib/auth.ts). Always set here, so the browser cannot supply it.
 * Built from the request's current headers, so cookies refreshed below reach
 * the page too.
 */
function forward(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

export async function updateSession(request: NextRequest) {
  if (isSessionlessPath(request.nextUrl.pathname)) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = forward(request);

  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = forward(request);
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANT: Do not run code between createServerClient and getUser().
  //
  // getUser() — not the cheaper local getClaims() — on purpose: it asks the
  // Auth server, so a session signed out or revoked elsewhere, or an account
  // that was deleted, is refused on its very next request (pages, navigations,
  // prefetches and server actions alike), and it refreshes an expiring session
  // into the cookies the page then reads. The pages behind this proxy rely on
  // it: they only verify the token locally (lib/supabase/verified-user.ts).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;
  if (!user && !isPublicPath(path)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  if (path === "/signup") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  // A signed-in person is sent on to the console only when it will admit them.
  // An account with no staff profile is turned away by every page guard
  // (lib/auth.ts → /login), so bouncing it back would loop "/" ⇄ "/login": it
  // stays on the sign-in page instead. One read, and only on /login.
  if (user && path === "/login" && (await hasStaffProfile(supabase, user.id))) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

/**
 * Whether the signed-in account has its `profiles` row (read with its own
 * session: RLS lets anyone read their own). A failed read counts as no: the
 * sign-in page is a safe place to leave someone, a bounce is not.
 */
async function hasStaffProfile(
  supabase: ReturnType<typeof createServerClient>,
  userId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id")
    .eq("id", userId)
    .maybeSingle();
  return !error && data !== null;
}
