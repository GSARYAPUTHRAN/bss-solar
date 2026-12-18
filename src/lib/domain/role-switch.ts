import type { UserRole } from "@/lib/types";
import { ROLE_LABELS, canonicalRoles } from "./role";

/**
 * Moving between the roles a person holds (`profiles.roles`). The role they
 * work in (`profiles.role`) belongs to the account, not the device: every
 * guard, menu and database policy reads it, so a switch on the phone is in
 * force on the office PC at its next request. Switching is always a POST (the
 * header's switcher, the /switch page's button) — never a side effect of
 * opening a link.
 */

/**
 * The request header the proxy sets to the path being opened (with its query),
 * so a guard deep inside a page can send the person to /switch and back again.
 * The proxy always overwrites it: a value sent by the browser never arrives.
 */
export const REQUEST_PATH_HEADER = "x-bss-path";

/** The confirm page a guard sends a person to. */
export const SWITCH_PATH = "/switch";

/** Longest `next` path kept; anything longer is dropped, not cut. */
const MAX_RETURN_PATH = 2000;

/**
 * Pages a switch must never return to: the switch page itself (a loop), and
 * the sign-in flow and API routes (not pages of the app).
 */
const NO_RETURN_PREFIXES = [SWITCH_PATH, "/login", "/auth", "/api"];

/** Query parameters that belong to the visit, not to the page. */
const DROPPED_PARAMS = ["_rsc", "flash", "flashType"];

function underPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);
}

/**
 * An in-app path ("/work-orders/…?tab=x") to go back to after a switch, or
 * null. Anything that could leave the app (`//host`, `/\host`, a scheme), carry
 * a control character, or loop back to the switch page is refused.
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (path.length === 0 || path.length > MAX_RETURN_PATH) return null;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null;

  let url: URL;
  try {
    url = new URL(path, "http://bss.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://bss.invalid") return null;
  // Dot segments collapse while parsing ("/.//evil.com", "/a/..//evil.com",
  // "/%2e//evil.com" all become "//evil.com"): check what comes out, not only
  // what went in, or a link built from the result leaves the app.
  if (url.pathname.startsWith("//") || url.pathname.startsWith("/\\")) return null;
  if (NO_RETURN_PREFIXES.some((prefix) => underPrefix(url.pathname, prefix))) return null;

  for (const param of DROPPED_PARAMS) url.searchParams.delete(param);
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ""}`;
}

/**
 * The role to offer when a page admits none of the role worked in: the
 * highest-ranked role the person holds that the page does admit (coordinator
 * before supervisor before service engineer), or null when they hold none of
 * them — then they simply go home.
 */
export function switchTargetFor(
  person: { role: UserRole; roles: readonly UserRole[] | null | undefined },
  admitted: readonly UserRole[],
): UserRole | null {
  if (admitted.includes(person.role)) return null;
  return canonicalRoles(person.roles).find((role) => admitted.includes(role)) ?? null;
}

/** The confirm page for switching to `role`, coming back to `next` afterwards. */
export function switchHref(role: UserRole, next: string | null): string {
  const params = new URLSearchParams({ to: role });
  const back = safeReturnPath(next);
  if (back) params.set("next", back);
  return `${SWITCH_PATH}?${params.toString()}`;
}

/** The toast after switching on this device. */
export function switchedMessage(role: UserRole): string {
  return `Now working as ${ROLE_LABELS[role]}.`;
}

/** The toast when the role was switched on another device. */
export function switchedElsewhereMessage(role: UserRole): string {
  return `Now working as ${ROLE_LABELS[role]} (switched on another device).`;
}

/**
 * The toast when the office changed the roles someone holds and that moved
 * the role they work in (it took the one they were working in away) — not a
 * switch of theirs on another device.
 */
export function officeChangedRolesMessage(role: UserRole): string {
  return `The office changed your roles — now working as ${ROLE_LABELS[role]}.`;
}
