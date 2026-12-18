"use client";

import { catchError, type ErrorInfo } from "next/error";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * A section of a page that could not be read (its own Suspense streamed in an
 * error): just that section says so, with Try again — the rest of the page
 * stays. Like the error page, it shows the reference (digest) only, never the
 * error's message, which can carry server detail.
 */
function SectionErrorFallback({ what }: { what: string }, { error, retry }: ErrorInfo) {
  const digest = (error as Error & { digest?: string }).digest;
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-dashed bg-muted/30 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        <div className="space-y-1">
          <p className="font-medium">{what} could not be loaded.</p>
          <p className="text-xs text-muted-foreground">
            Try again — if it keeps happening, contact the office.
            {digest && <> Reference: {digest}</>}
          </p>
        </div>
      </div>
      <Button type="button" variant="outline" className="h-10 shrink-0 md:h-8" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export const SectionError = catchError(SectionErrorFallback);
