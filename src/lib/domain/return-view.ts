import { safeReturnPath } from "./role-switch";

/**
 * Coming back to a list the way it was left. A list page (the project tracker:
 * board or list, with its filters and search) records its address as it
 * changes; a page opened from it goes "Back" there instead of to the bare
 * list. Kept per browser tab (sessionStorage) and per person, so another
 * account signed in on the same tab starts from the plain list.
 */

/** Where a section's last view is kept for a person (sessionStorage key). */
export function returnViewKey(section: string, viewerId: string): string {
  return `bss:return-view:${section}:${viewerId}`;
}

/**
 * The remembered view to go back to — a path on the section's own page, its
 * query kept — or null for anything else: another page, a path that could
 * leave the app (safeReturnPath), nothing at all.
 */
export function returnViewPath(section: string, stored: unknown): string | null {
  const path = safeReturnPath(stored);
  if (!path) return null;
  const { pathname } = new URL(path, "http://bss.invalid");
  return pathname === section ? path : null;
}
