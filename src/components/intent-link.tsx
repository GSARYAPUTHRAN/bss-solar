"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A link for dense lists (board cards, an engineer's tickets, the dashboard's
 * tiles): it prefetches when the person shows they mean it — a pointer over
 * it, a finger on it, keyboard focus — rather than for every card that
 * scrolls into view, which on a phone is a burst of requests for pages
 * nobody opens. Clicking without any of those still navigates normally.
 */
export function IntentLink({
  onMouseEnter,
  onTouchStart,
  onFocus,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...props}
      prefetch={intent ? null : false}
      onMouseEnter={(event) => {
        setIntent(true);
        onMouseEnter?.(event);
      }}
      onTouchStart={(event) => {
        setIntent(true);
        onTouchStart?.(event);
      }}
      onFocus={(event) => {
        setIntent(true);
        onFocus?.(event);
      }}
    />
  );
}
