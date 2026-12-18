import { ShellSkeleton } from "@/components/layout/route-skeleton";

/**
 * The first paint of any page, and coming into the app from sign-in: the
 * app's frame with the page's own skeleton in it (or the sign-in screen's).
 */
export default function Loading() {
  return <ShellSkeleton />;
}
