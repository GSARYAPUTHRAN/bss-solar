import { RouteSkeleton } from "@/components/layout/route-skeleton";

/**
 * Between Reports tabs: the heading and tabs stay (the layout's), and the
 * report below them is outlined at once.
 */
export default function ReportsLoading() {
  return <RouteSkeleton shape="report-body" />;
}
