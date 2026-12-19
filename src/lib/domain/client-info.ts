/**
 * The person's own address and browser, as the app's server saw them, handed
 * to the database on every request (x-bss-client-ip / x-bss-client-ua) so the
 * audit log records where a change came from — the API gateway only ever sees
 * the app's server. Header values must be plain ASCII or the request fails,
 * so everything is cleaned and capped here.
 */

export const CLIENT_IP_HEADER = "x-bss-client-ip";
export const CLIENT_UA_HEADER = "x-bss-client-ua";

/** Printable ASCII only, trimmed, at most `max` characters; "" when nothing is left. */
export function headerSafe(value: string | null | undefined, max: number): string {
  if (!value) return "";
  return value
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, max);
}

/** The first hop of x-forwarded-for (the visitor, as Vercel's edge saw them). */
export function firstHop(forwardedFor: string | null | undefined, realIp?: string | null): string {
  const hop = (forwardedFor ?? "").split(",")[0]?.trim();
  return headerSafe(hop || realIp, 64);
}

export interface ClientInfo {
  ip: string;
  userAgent: string;
}

/** Read the visitor from a request's headers. */
export function clientInfoFrom(get: (name: string) => string | null | undefined): ClientInfo {
  return {
    ip: firstHop(get("x-forwarded-for"), get("x-real-ip")),
    userAgent: headerSafe(get("user-agent"), 300),
  };
}

/** The headers that carry it to the database; none that are empty. */
export function clientInfoHeaders(info: ClientInfo): Record<string, string> {
  const out: Record<string, string> = {};
  if (info.ip) out[CLIENT_IP_HEADER] = info.ip;
  if (info.userAgent) out[CLIENT_UA_HEADER] = info.userAgent;
  return out;
}
