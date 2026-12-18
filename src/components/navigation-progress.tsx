"use client";

import {
  useEffect,
  useOptimistic,
  useState,
  useSyncExternalStore,
} from "react";
import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  isCurrentLocation,
  onNavigationStart,
  type NavigationStart,
} from "@/lib/loading/navigation-events";
import {
  routeSkeletonSince,
  subscribeRouteSkeletons,
} from "@/lib/loading/route-skeletons";

/** A navigation still on its way after this long gets the connection note. */
export const SLOW_NAVIGATION_MS = 8000;

/**
 * The page-level loading indicator: a thin bar along the top of the screen,
 * only while a page the person asked for is on its way.
 *
 * - It starts from the router's own navigation hook (see navigation-events.ts),
 *   so prefetches, server actions, the unread-count check, analytics beacons
 *   and other background requests never show it, and a click the router does
 *   not handle — Ctrl/Cmd/Shift/middle-click, a download — cannot start it.
 * - The navigation's state is optimistic state set inside the router's
 *   transition: React drops it when that navigation commits, whatever the
 *   outcome (a redirect back to the same address included), so it cannot
 *   stick. A route skeleton (loading.tsx) on screen keeps it going until the
 *   page replaces the skeleton.
 * - In-place updates (filters, sort, tabs, the month) keep their content
 *   dimmed with their own spinner; the bar stays out of them.
 * - It appears only after 150 ms (a quick page never flashes it) and covers
 *   nothing: no dimming, no blur, every control stays usable.
 * - After {@link SLOW_NAVIGATION_MS} without the page — a dropped or stalled
 *   mobile connection — a note says so and offers a Retry that loads the
 *   page afresh. That note also covers in-place updates.
 */
export function NavigationProgress({
  slowAfterMs = SLOW_NAVIGATION_MS,
}: {
  /** For tests: how long before the connection note. */
  slowAfterMs?: number;
} = {}) {
  const [navigation, setNavigation] = useOptimistic<NavigationStart | null>(null);
  const skeletonSince = useSyncExternalStore(
    subscribeRouteSkeletons,
    routeSkeletonSince,
    () => null,
  );

  useEffect(
    () =>
      onNavigationStart((start) => {
        // A push to the page already showing changes nothing worth a bar.
        // (Back and forward have already moved the address when they start.)
        if (start.kind !== "traverse" && isCurrentLocation(start.url, window.location)) {
          return;
        }
        setNavigation(start);
      }),
    [setNavigation],
  );

  const pageLoading = (navigation !== null && !navigation.inPlace) || skeletonSince !== null;
  const since = earliest(navigation?.startedAt ?? null, skeletonSince);

  return (
    <>
      {/* Always mounted: a navigation handing over to its skeleton keeps one bar running. */}
      <div
        role="progressbar"
        aria-label="Loading"
        aria-busy="true"
        hidden={!pageLoading}
        data-testid="navigation-progress"
        className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top,0px)] z-[100] h-[3px] animate-[bss-progress-in_120ms_ease-out_150ms_both] overflow-hidden bg-primary/15"
      >
        <div className="h-full w-1/3 animate-[bss-loader_1.1s_ease-in-out_infinite] rounded-full bg-primary motion-reduce:w-full motion-reduce:animate-none" />
      </div>
      {since !== null && (
        <SlowNavigationNote
          since={since}
          after={slowAfterMs}
          target={navigation?.url ?? null}
        />
      )}
    </>
  );
}

function earliest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/**
 * Load `target` (or the page now in the address bar) as a fresh page — a new
 * request, not the stalled one. Only ever this app's own pages.
 */
export function retryNavigation(target: string | null, location: Location = window.location) {
  let url: URL | null = null;
  try {
    url = new URL(target ?? location.href, location.href);
  } catch {
    url = null;
  }
  if (!url || url.origin !== location.origin) {
    location.reload();
    return;
  }
  location.assign(url.href);
}

function SlowNavigationNote({
  since,
  after,
  target,
}: {
  since: number;
  after: number;
  target: string | null;
}) {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(
      () => setSlow(true),
      Math.max(0, since + after - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [since, after]);

  if (!slow) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top,0px)+0.75rem)] z-[100] flex justify-center px-4">
      <div
        role="status"
        className="pointer-events-auto flex max-w-full items-center gap-3 rounded-full border bg-card py-1.5 pr-1.5 pl-4 text-sm shadow-md"
      >
        <WifiOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0">Still loading — check your connection.</span>
        <Button
          type="button"
          variant="outline"
          className="h-10 shrink-0 rounded-full px-4 sm:h-8"
          onClick={() => retryNavigation(target)}
        >
          Retry
        </Button>
      </div>
    </div>
  );
}
