/**
 * Which route skeletons (loading.tsx) are on screen.
 *
 * A navigation commits as soon as its loading.tsx skeleton can show — often at
 * once, before the server has answered — and the router's transition ends
 * there. The page is still on its way, though, so a skeleton holds the
 * progress bar (and the slow-connection note) until it is replaced by the
 * page. Section skeletons inside a page do not: the page is usable around
 * them.
 */

import { latestNavigationStart } from "./navigation-events";

type Subscriber = () => void;

/** A skeleton older than this is not the latest navigation's. */
const SAME_NAVIGATION_MS = 30_000;

const subscribers = new Set<Subscriber>();
let held = 0;
let since: number | null = null;

function emit() {
  for (const subscriber of subscribers) subscriber();
}

/**
 * A skeleton is showing. Returns the release, safe to call more than once.
 * The wait is counted from the click that led to it, when there was one.
 */
export function holdRouteSkeleton(now: number = Date.now()): () => void {
  held += 1;
  if (held === 1) since = latestNavigationStart(now, SAME_NAVIGATION_MS) ?? now;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held -= 1;
    if (held === 0) since = null;
    emit();
  };
}

export function subscribeRouteSkeletons(subscriber: Subscriber): () => void {
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
  };
}

/** When the first skeleton still on screen appeared, or null when none is. */
export function routeSkeletonSince(): number | null {
  return since;
}
