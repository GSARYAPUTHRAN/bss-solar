"use client";

import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInPlaceTransition } from "@/components/layout/in-place";
import { navigateInPlace } from "@/lib/loading/navigation-events";

/** Previous / next page, in place: the list stays (dimmed) until the next page is in. */
export function CollectionsPager({
  page,
  pages,
  hrefFor,
}: {
  page: number;
  pages: number;
  /** The address of each page (built on the server with the filters). */
  hrefFor: Record<number, string>;
}) {
  const router = useRouter();
  const [, startTransition] = useInPlaceTransition();
  if (pages <= 1) return null;
  const go = (to: number) =>
    startTransition(() => navigateInPlace(() => router.push(hrefFor[to], { scroll: true })));
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-2">
      <Button type="button" variant="outline" className="h-11 md:h-8" disabled={page <= 1} onClick={() => go(page - 1)}>
        <ChevronLeft className="mr-1 h-4 w-4" aria-hidden /> Previous
      </Button>
      <span className="text-sm text-muted-foreground">
        Page {page} of {pages}
      </span>
      <Button type="button" variant="outline" className="h-11 md:h-8" disabled={page >= pages} onClick={() => go(page + 1)}>
        Next <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
      </Button>
    </nav>
  );
}
