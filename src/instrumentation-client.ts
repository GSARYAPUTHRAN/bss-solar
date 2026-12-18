import { announceNavigation, type NavigationKind } from "@/lib/loading/navigation-events";

/**
 * Next.js calls this when the App Router starts a navigation (a link, a
 * `router.push`/`replace`, back or forward) and never for a prefetch or a
 * server action. The navigation progress bar listens through
 * lib/loading/navigation-events.ts. Keep this file tiny: it runs before
 * hydration on every page.
 */
export function onRouterTransitionStart(url: string, navigationType: NavigationKind) {
  announceNavigation(url, navigationType);
}
