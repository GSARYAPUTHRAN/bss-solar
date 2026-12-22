"use client";

import { useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { holdRouteSkeleton } from "@/lib/loading/route-skeletons";
import { cn } from "@/lib/utils";
import type { PageSize } from "./page";

/**
 * The page skeletons a loading.tsx shows while a page is on its way: shaped
 * like the page asked for (read from the address, which is already the new
 * one), so the page replaces it without a jump — never a generic card that
 * the page then pushes around.
 */
export type SkeletonShape =
  | "dashboard"
  | "tracker"
  | "list"
  | "detail"
  | "form"
  | "report"
  /** A Reports tab, inside the Reports heading and tabs already on screen. */
  | "report-body";

const WIDTH: Record<PageSize, string> = {
  full: "max-w-7xl",
  wide: "max-w-5xl",
  narrow: "max-w-3xl",
  tight: "max-w-2xl",
};

/** The shape and width of the page at `pathname` (as its `<Page size>`). */
export function skeletonFor(pathname: string): { shape: SkeletonShape; size: PageSize } {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/") return { shape: "dashboard", size: "full" };
  if (path === "/projects") return { shape: "tracker", size: "full" };
  if (path === "/reports" || path.startsWith("/reports/")) return { shape: "report", size: "full" };
  if (path === "/notifications") return { shape: "list", size: "narrow" };
  if (path === "/onboarding") return { shape: "form", size: "wide" };
  if (path === "/audit") return { shape: "list", size: "wide" };
  if (path === "/switch") return { shape: "form", size: "tight" };
  if (/^\/work-orders\/(new|[^/]+\/edit)$/.test(path)) return { shape: "form", size: "narrow" };
  if (/^\/tickets\/[^/]+\/edit$/.test(path)) return { shape: "form", size: "wide" };
  if (/\/(new|edit|move)$/.test(path)) return { shape: "form", size: "tight" };
  if (/^\/(work-orders|work-orders\/duplicates|tickets|team|projects\/service-plants)$/.test(path)) {
    return { shape: "list", size: "full" };
  }
  if (/^\/work-orders\/[^/]+$/.test(path)) return { shape: "detail", size: "narrow" };
  if (/^\/(tickets|projects|projects\/service-plants)\/[^/]+$/.test(path)) {
    return { shape: "detail", size: "wide" };
  }
  return { shape: "list", size: "full" };
}

/**
 * While a skeleton is on screen the page is still on its way: keep the
 * progress bar (and, after a while, the slow-connection note) up until the
 * page replaces it.
 */
export function useHoldProgress() {
  useLayoutEffect(() => holdRouteSkeleton(), []);
}

export function RouteSkeleton({ shape: given }: { shape?: SkeletonShape } = {}) {
  const pathname = usePathname();
  useHoldProgress();
  const fromPath = skeletonFor(pathname ?? "/");
  const shape = given ?? fromPath.shape;
  const size = given === "report-body" ? null : fromPath.size;

  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="route-skeleton"
      data-shape={shape}
      className={cn(size && "mx-auto w-full", size && WIDTH[size], "space-y-6")}
    >
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="space-y-6">
        {SHAPES[shape]()}
      </div>
    </div>
  );
}

function Heading({ back = false, action = false }: { back?: boolean; action?: boolean }) {
  return (
    <div className="space-y-3">
      {back && <Skeleton className="h-4 w-24" />}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        {action && <Skeleton className="h-11 w-32 shrink-0 rounded-lg md:h-8" />}
      </div>
    </div>
  );
}

function Tiles({ count = 4, cols = 4 }: { count?: number; cols?: 3 | 4 }) {
  return (
    <div className={cn("grid gap-4 sm:grid-cols-2", cols === 3 ? "lg:grid-cols-3" : "lg:grid-cols-4")}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className="h-[88px] rounded-xl" />
      ))}
    </div>
  );
}

function Toolbar({ selects = 2 }: { selects?: number }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      <Skeleton className="h-11 w-full rounded-lg sm:h-8 sm:w-64" />
      {Array.from({ length: selects }, (_, i) => (
        <Skeleton key={i} className="h-11 w-full rounded-lg sm:h-8 sm:w-44" />
      ))}
    </div>
  );
}

function TableCard({ rows = 8 }: { rows?: number }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="border-b bg-muted/40 px-4 py-3">
        <Skeleton className="h-4 w-1/3" />
      </div>
      <div className="divide-y">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="hidden h-4 w-24 md:block" />
            <Skeleton className="hidden h-4 w-20 md:block" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

function FieldsCard({ fields = 6, title = true }: { fields?: number; title?: boolean }) {
  return (
    <div className="space-y-4 rounded-xl border bg-card p-4 md:p-6">
      {title && <Skeleton className="h-5 w-40" />}
      <div className="grid gap-4 sm:grid-cols-2">
        {Array.from({ length: fields }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ))}
      </div>
    </div>
  );
}

function ReportBody() {
  return (
    <>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Skeleton className="h-11 md:h-10 w-full rounded-lg sm:w-60" />
        <Skeleton className="h-11 md:h-10 w-full rounded-lg sm:w-48" />
      </div>
      <Skeleton className="h-4 w-96 max-w-full" />
      <Tiles />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-56 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
      <TableCard rows={5} />
    </>
  );
}

const SHAPES: Record<SkeletonShape, () => React.ReactNode> = {
  dashboard: () => (
    <>
      <Heading />
      {[0, 1].map((group) => (
        <div key={group} className="space-y-3">
          <Skeleton className="h-3 w-32" />
          <Tiles count={6} cols={3} />
        </div>
      ))}
      <Skeleton className="h-11 md:h-10 w-full max-w-sm rounded-lg" />
      <TableCard rows={6} />
    </>
  ),
  tracker: () => (
    <>
      <Heading action />
      <Skeleton className="h-11 md:h-10 w-40 rounded-lg" />
      <Toolbar selects={3} />
      <div className="flex gap-4 overflow-hidden">
        {Array.from({ length: 4 }, (_, lane) => (
          <div key={lane} className="w-72 shrink-0 space-y-2">
            <Skeleton className="h-9 w-full rounded-md" />
            {Array.from({ length: 3 }, (_, card) => (
              <Skeleton key={card} className="h-24 w-full rounded-lg" />
            ))}
          </div>
        ))}
      </div>
    </>
  ),
  list: () => (
    <>
      <Heading action />
      <Toolbar />
      <TableCard />
    </>
  ),
  detail: () => (
    <>
      <Heading back />
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-6 w-24 rounded-full" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <FieldsCard />
      <FieldsCard fields={4} />
      <Skeleton className="h-40 rounded-xl" />
    </>
  ),
  form: () => (
    <>
      <Heading back />
      <div className="space-y-5 rounded-xl border bg-card p-4 md:p-6">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-11 md:h-10 w-full rounded-lg" />
          </div>
        ))}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Skeleton className="h-11 w-24 rounded-lg md:h-8" />
          <Skeleton className="h-11 w-32 rounded-lg md:h-8" />
        </div>
      </div>
    </>
  ),
  report: () => (
    <>
      <Heading />
      <Skeleton className="h-11 md:h-10 w-64 max-w-full rounded-lg" />
      <ReportBody />
    </>
  ),
  "report-body": () => <ReportBody />,
};

/**
 * The whole app's frame — sidebar, header, page — for the first paint of a
 * page and for coming into the app from sign-in; the sign-in screen's own
 * shape for going to it. Shown by the root loading.tsx.
 */
export function ShellSkeleton() {
  const pathname = usePathname();
  if (pathname === "/login" || pathname?.startsWith("/login/")) return <SignInSkeleton />;
  return (
    <div className="flex min-h-screen w-full">
      <div aria-hidden className="hidden w-64 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center gap-2.5 border-b px-4">
          <Skeleton className="h-9 w-9 rounded-lg" />
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-2.5 w-28" />
          </div>
        </div>
        <div className="flex flex-col gap-2 px-3 py-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-md" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div aria-hidden className="flex h-14 items-center gap-3 border-b bg-background px-4">
          <Skeleton className="h-9 w-9 rounded-md md:hidden" />
          <div className="flex-1" />
          <Skeleton className="h-9 w-9 rounded-full" />
          <Skeleton className="h-9 w-9 rounded-full" />
        </div>
        <div className="flex-1 bg-muted/30 p-4 md:p-6">
          <RouteSkeleton />
        </div>
      </div>
    </div>
  );
}

function SignInSkeleton() {
  useHoldProgress();
  return (
    <div role="status" aria-busy="true" className="flex min-h-screen w-full">
      <span className="sr-only">Loading…</span>
      <div aria-hidden className="hidden w-[44%] max-w-xl bg-primary lg:block" />
      <div aria-hidden className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-6">
          <div className="space-y-2">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-4 w-full" />
          </div>
          <div className="space-y-5">
            {[0, 1].map((i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-11 w-full rounded-lg" />
              </div>
            ))}
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
        </div>
      </div>
    </div>
  );
}
