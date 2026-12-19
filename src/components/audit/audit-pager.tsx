"use client";

import { useRouter } from "next/navigation";
import { ChevronRight, ChevronsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInPlaceTransition } from "@/components/layout/in-place";
import { navigateInPlace } from "@/lib/loading/navigation-events";

/**
 * Older entries, and back to the newest. The log is read by keyset (the last
 * entry seen), never by page number: a table that only grows cannot be
 * paged by offset. The list stays, dimmed, until the next page is in.
 */
export function AuditPager({
  olderHref,
  newestHref,
}: {
  olderHref: string | null;
  /** Set when this is not the first page. */
  newestHref: string | null;
}) {
  const router = useRouter();
  const [, startTransition] = useInPlaceTransition();
  if (!olderHref && !newestHref) return null;
  const go = (href: string) =>
    startTransition(() => navigateInPlace(() => router.push(href, { scroll: true })));
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-2">
      {newestHref ? (
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => go(newestHref)}>
          <ChevronsUp className="mr-1 h-4 w-4" aria-hidden /> Back to newest
        </Button>
      ) : (
        <span />
      )}
      {olderHref ? (
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => go(olderHref)}>
          Older entries <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
        </Button>
      ) : (
        <span className="text-sm text-muted-foreground">End of the log</span>
      )}
    </nav>
  );
}
