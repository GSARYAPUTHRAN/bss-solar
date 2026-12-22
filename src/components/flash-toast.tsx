"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { toast } from "sonner";

/**
 * Whether this flash came in with a link opened from outside the app (another
 * site, a chat message) rather than from one of its own redirects: the page
 * itself was loaded with it, and not from a page of this origin. Anyone can
 * write such a link, so its words are not the app's to say.
 */
function cameFromOutside(flash: string): boolean {
  const [load] = performance.getEntriesByType?.("navigation") ?? [];
  if (!load) return false;
  if (new URL(load.name, window.location.href).searchParams.get("flash") !== flash) return false;
  return !document.referrer.startsWith(`${window.location.origin}/`);
}

/**
 * Shows a one-off toast from `?flash=<msg>&flashType=success|error` on the
 * destination page (server actions redirect with these), then strips the params
 * from the URL so a refresh doesn't re-fire it. Mounted once app-wide. A flash
 * that arrives with a link from outside is stripped without being shown.
 *
 * The params are stripped with `history.replaceState`, which Next.js folds into
 * its router (useSearchParams follows) without asking the server for the page
 * again: the page on screen is already the right one.
 */
export function FlashToast() {
  const params = useSearchParams();
  const pathname = usePathname();
  const flash = params.get("flash");
  const type = params.get("flashType");

  useEffect(() => {
    if (!flash) return;
    if (cameFromOutside(flash)) {
      // Say nothing; only tidy the address.
    } else if (type === "error") toast.error(flash);
    else toast.success(flash);

    const next = new URLSearchParams(params);
    next.delete("flash");
    next.delete("flashType");
    const qs = next.toString();
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
    // Fire only when the flash message changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash, type]);

  return null;
}
