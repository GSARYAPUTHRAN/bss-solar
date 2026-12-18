import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - image files at the top level or in public/brand and public/icons
     *
     * The proxy's Auth check is the one that refuses a revoked session, and
     * the pages only verify the token locally (lib/auth.ts), so this must
     * cover EVERY page, route and server action — including a dynamic segment
     * that happens to end in ".png" (/projects/x.png), which an "any path
     * ending in an image extension" rule would let skip the check.
     * src/proxy.test.ts holds every route and public image to this.
     */
    "/((?!_next/static|_next/image|favicon.ico|(?:(?:brand|icons)/)?[^/]+\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
