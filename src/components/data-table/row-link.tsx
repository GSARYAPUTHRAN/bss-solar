import type { ComponentProps, MouseEvent } from "react";
import { IntentLink } from "@/components/intent-link";
import { cn } from "@/lib/utils";

/**
 * What a row is called, as a real link to it: Ctrl- or middle-click opens a new
 * tab, Tab reaches it and Enter follows it. It asks for the page ahead only
 * once the person shows they mean it (IntentLink), so a list of fifty rows
 * costs a phone nothing. The rest of the row stays clickable (`rowClicks`).
 */
export function RowLink({ className, ...props }: ComponentProps<typeof IntentLink>) {
  return (
    <IntentLink
      className={cn(
        "rounded-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
      {...props}
    />
  );
}

/** What answers a click for itself, so the row must not answer it as well. */
const CONTROLS = "a, button, input, select, textarea, label, summary";

function isRowsOwn(event: MouseEvent<HTMLElement>): boolean {
  if (event.defaultPrevented) return false;
  const target = event.target as Element;
  // A dialog opened from the row is its child in React, not on the page.
  return event.currentTarget.contains(target) && target.closest(CONTROLS) === null;
}

/**
 * Clicks anywhere else on the row go where its link goes: a plain click in this
 * tab, a Ctrl-, Cmd-, Shift- or middle-click in a new one.
 */
export function rowClicks(href: string, open: (href: string) => void) {
  const inNewTab = () => window.open(href, "_blank", "noopener");
  return {
    onClick(event: MouseEvent<HTMLElement>) {
      if (!isRowsOwn(event)) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) inNewTab();
      else open(href);
    },
    onAuxClick(event: MouseEvent<HTMLElement>) {
      if (event.button === 1 && isRowsOwn(event)) inNewTab();
    },
    onMouseDown(event: MouseEvent<HTMLElement>) {
      // Windows would start its scroll-anywhere mode on a middle press.
      if (event.button === 1 && isRowsOwn(event)) event.preventDefault();
    },
  };
}
