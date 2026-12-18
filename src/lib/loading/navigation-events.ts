/**
 * The app's navigations, as the Next.js router announces them.
 *
 * `src/instrumentation-client.ts` forwards Next's `onRouterTransitionStart`
 * here. The router calls it for a navigation it is about to make — a `<Link>`
 * click, `router.push`/`router.replace`, the back and forward buttons — and
 * for nothing else: not for a prefetch, a server action, `router.refresh()`,
 * `history.replaceState`, an analytics beacon or any other `fetch`. A click it
 * does not handle (Ctrl/Cmd/Shift/middle-click, a `download` link, a blob URL)
 * never reaches it either. The progress bar listens here, so it can only ever
 * show for a page the person asked for.
 *
 * The router calls the hook synchronously, inside the React transition that
 * carries the navigation, so a listener may set optimistic state that React
 * drops by itself when that navigation commits (or is replaced by another):
 * nothing has to remember to switch the bar off.
 */

export type NavigationKind = "push" | "replace" | "traverse";

export interface NavigationStart {
  /** Where the router is going, as it was given (often a path). */
  url: string;
  kind: NavigationKind;
  /**
   * An in-place update — a filter, sort, page, tab or month — whose control
   * shows its own pending state over the content it keeps (see
   * {@link navigateInPlace}). The page-level bar stays out of it.
   */
  inPlace: boolean;
  /** `Date.now()` when the router started. */
  startedAt: number;
}

type Listener = (start: NavigationStart) => void;

const listeners = new Set<Listener>();
let inPlaceDepth = 0;
let lastStartedAt: number | null = null;

/** Hear every navigation the router starts. Returns the unsubscribe. */
export function onNavigationStart(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Run `navigate` — a `router.replace`/`router.push` that only changes what the
 * current page shows — as an in-place update: the router announces it while
 * `navigate` runs, and it is marked so. The caller keeps the old content
 * (dimmed) with its own spinner and shows the new value at once.
 */
export function navigateInPlace<T>(navigate: () => T): T {
  inPlaceDepth += 1;
  try {
    return navigate();
  } finally {
    inPlaceDepth -= 1;
  }
}

/** Called by `onRouterTransitionStart` in instrumentation-client.ts. */
export function announceNavigation(url: string, kind: NavigationKind): void {
  const start: NavigationStart = {
    url,
    kind,
    inPlace: inPlaceDepth > 0,
    startedAt: Date.now(),
  };
  lastStartedAt = start.startedAt;
  for (const listener of listeners) {
    try {
      listener(start);
    } catch (error) {
      // A listener must never break the navigation itself.
      console.error(error);
    }
  }
}

/**
 * When the latest navigation started, if it was within `maxAgeMs` of `now`.
 * A route skeleton only ever appears because of the latest navigation (or a
 * first load, when there is none), so it can count from the click.
 */
export function latestNavigationStart(now: number, maxAgeMs: number): number | null {
  return lastStartedAt !== null && now - lastStartedAt <= maxAgeMs ? lastStartedAt : null;
}

/**
 * True when `url` is the page already showing (hash ignored), so a navigation
 * to it changes nothing worth a progress bar.
 */
export function isCurrentLocation(url: string, current: Location): boolean {
  try {
    const target = new URL(url, current.href);
    return (
      target.origin === current.origin &&
      target.pathname === current.pathname &&
      target.search === current.search
    );
  } catch {
    return false;
  }
}
