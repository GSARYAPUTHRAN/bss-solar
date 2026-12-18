"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { returnViewKey, returnViewPath } from "@/lib/domain/return-view";

/**
 * The view of a list to come back to (lib/domain/return-view.ts), kept in
 * sessionStorage. Storage can be unavailable (a locked-down browser): then
 * nothing is remembered and Back goes to the plain list.
 */
function readView(section: string, viewerId: string): string | null {
  try {
    return returnViewPath(section, window.sessionStorage.getItem(returnViewKey(section, viewerId)));
  } catch {
    return null;
  }
}

/** Records `path` as the view of `section` to come back to while it changes. */
export function useRememberView(section: string, viewerId: string, path: string) {
  useEffect(() => {
    const view = returnViewPath(section, path);
    if (!view) return;
    try {
      window.sessionStorage.setItem(returnViewKey(section, viewerId), view);
    } catch {
      // Not remembered: Back goes to the plain list.
    }
  }, [section, viewerId, path]);
}

// The remembered view is read when the link renders; nothing changes it while
// a page that shows the link is open.
const unchanging = () => () => {};

/**
 * A link back to `section` (e.g. "/projects") as this person last left it in
 * this tab — its view, filters and search — or to the plain section. The
 * server knows nothing of it, so the server's render (and hydration) link to
 * the plain section, and the remembered view takes over right after.
 */
export function ReturnLink({
  section,
  viewerId,
  className,
  children,
}: {
  section: string;
  viewerId: string;
  className?: string;
  children: ReactNode;
}) {
  const href = useSyncExternalStore(
    unchanging,
    () => readView(section, viewerId) ?? section,
    () => section,
  );
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
