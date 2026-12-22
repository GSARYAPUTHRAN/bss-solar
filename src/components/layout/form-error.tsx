"use client";

import { useEffect, useRef } from "react";

/**
 * Inline error banner for server-action form failures. It heads its form, so in
 * a dialog taller than a phone it would appear above what is on screen, out of
 * sight of the button just pressed: it is scrolled into view, unless it is
 * already there.
 */
export function FormError({ message }: { message?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    // Not in every test environment.
    if (message) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [message]);

  if (!message) return null;
  return (
    <p
      ref={ref}
      role="alert"
      aria-live="assertive"
      className="scroll-my-20 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {message}
    </p>
  );
}
