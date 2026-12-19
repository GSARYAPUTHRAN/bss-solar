import type { NextRequest } from "next/server";
import { parseAuditFilters, type AuditFilters } from "@/lib/domain/audit";

/**
 * The audit page's downloads (the CSV and the evidence report) are forms it
 * POSTs: the filters — the free-text search among them, which holds client
 * names and phone numbers — travel in the body, never in a URL that browser
 * history, a proxy or a server log would keep.
 */

/**
 * Was the form posted from this site? A form posted from another site never
 * carries this site's origin. Compared with the Host the request was sent to
 * (behind Vercel's proxy, the forwarded one): the server's own idea of its URL
 * can differ from the browser's.
 */
export function sameSite(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The posted filters. A download is a snapshot of the view: its place in the listing does not travel. */
export async function postedAuditFilters(request: NextRequest): Promise<AuditFilters> {
  const form = await request.formData();
  const posted: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") posted[key] = value;
  }
  delete posted.before_at;
  delete posted.before_id;
  delete posted.view;
  return parseAuditFilters(posted);
}
