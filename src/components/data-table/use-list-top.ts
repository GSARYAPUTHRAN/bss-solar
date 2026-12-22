"use client";

import { useEffect, useRef } from "react";

/** The app's sticky header (h-14): what scrolls above this is out of sight. */
const HEADER_PX = 56;

/**
 * Turning a page from the pager under a long list must not leave a phone at the
 * bottom of the new one. Call `turning()` with the page change; once the new
 * rows are in (`shown` changes) the list's top is brought back into view —
 * unless it is in view already, as on a PC with a short page.
 */
export function useListTop(shown: string | number) {
  const listRef = useRef<HTMLDivElement>(null);
  const turned = useRef(false);

  useEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    const list = listRef.current;
    if (list && list.getBoundingClientRect().top < HEADER_PX) {
      list.scrollIntoView({ block: "start" });
    }
  }, [shown]);

  return {
    listRef,
    turning: () => {
      turned.current = true;
    },
  };
}
