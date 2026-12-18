import type { SupabaseClient } from "@supabase/supabase-js";

/** The two auth reads this needs; any Supabase client (server or plain) has them. */
export interface SessionReader {
  auth: Pick<SupabaseClient["auth"], "getClaims" | "getUser">;
}

/**
 * The signed-in user's id, from the session's access token checked LOCALLY:
 * `auth.getClaims()` verifies its signature against the project's published
 * keys (ES256; auth-js keeps the key set in memory for 10 minutes) and its
 * expiry, refreshing an expiring session on the way. No Auth server round trip.
 *
 * IDENTITY ONLY. A token says who is calling, never what they may do: the role
 * and the roles held are read from `profiles` on every request (lib/auth.ts),
 * so a role switch or the office taking a role away counts at once, and no
 * claim in the token (app_metadata, a "role") is ever authority here.
 *
 * Use it only behind the proxy (src/proxy.ts → lib/supabase/middleware.ts).
 * The proxy asks the Auth server itself (`getUser()`) on the same request, and
 * that is the check that refuses a session signed out or revoked elsewhere, or
 * an account that was deleted: a local check cannot know of those until the
 * token expires. src/proxy.test.ts proves the proxy runs for every route.
 * Never take the user from a request header instead — on a path the proxy does
 * not run for, the browser's own headers arrive untouched.
 *
 * Anything but a clean answer is put to the Auth server (`getUser()`): a token
 * the local check refuses (the server refuses a forged or stale one too, so
 * that costs one round trip and changes nothing), signing keys that cannot be
 * fetched, a crypto failure. So this is never weaker than `getUser()`, and it
 * never turns away someone the proxy has just admitted, which would bounce them
 * between a page and /login. Symmetric (HS256) tokens are always checked by the
 * Auth server, inside `getClaims()` itself.
 */
export async function verifiedUserId(supabase: SessionReader): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.getClaims();
    if (!error) {
      // No error and no claims: nobody is signed in on this request.
      const sub = data?.claims?.sub;
      return typeof sub === "string" && sub !== "" ? sub : null;
    }
  } catch (failure) {
    console.error("[auth] local session check failed; asking the Auth server", failure);
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}
