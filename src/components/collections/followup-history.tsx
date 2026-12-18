"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { followupHistory } from "@/app/(app)/collections/actions";
import { Button } from "@/components/ui/button";
import { FOLLOWUP_OUTCOME_LABELS, type Followup } from "@/lib/domain/collections";
import { formatDate, formatDateTime } from "@/lib/format";

/**
 * A sale's follow-ups, newest first — read from the server when first opened,
 * so the list itself stays small.
 */
export function FollowupHistory({
  workOrderId,
  count,
  latestId,
}: {
  workOrderId: string;
  count: number;
  /** The sale's latest follow-up: when it (or the count) changes, an open list is read again. */
  latestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Followup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // What the list on screen was read for.
  const loadedFor = useRef<string | null>(null);
  const version = `${latestId ?? ""}:${count}`;

  useEffect(() => {
    if (!open || loadedFor.current === version) return;
    loadedFor.current = version;
    startTransition(async () => {
      try {
        const result = await followupHistory(workOrderId);
        if (result.ok) {
          setItems(result.data);
          setError(null);
        } else {
          loadedFor.current = null;
          setError(result.error);
        }
      } catch {
        loadedFor.current = null;
        setError("Could not read the follow-ups — check your connection and try again.");
      }
    });
  }, [open, version, workOrderId]);

  function toggle() {
    setOpen(!open);
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        className="h-11 px-2 md:h-8"
        aria-expanded={open}
        onClick={toggle}
      >
        <ChevronDown className={`mr-1 h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        History ({count})
      </Button>
      {open && (
        <div className="rounded-md border bg-muted/30 p-3 text-sm" data-testid="followup-history">
          {pending && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reading the follow-ups…
            </p>
          )}
          {error && <p className="text-destructive">{error}</p>}
          {items && items.length === 0 && <p className="text-muted-foreground">No follow-ups yet.</p>}
          {items && items.length > 0 && (
            <ol className="space-y-3">
              {items.map((f) => (
                <li key={f.id} className="space-y-0.5">
                  <p className="font-medium">
                    {FOLLOWUP_OUTCOME_LABELS[f.outcome]}
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {formatDateTime(f.createdAt)}
                      {f.createdByName ? ` · ${f.createdByName}` : ""}
                    </span>
                  </p>
                  {f.note && <p className="whitespace-pre-line break-words">{f.note}</p>}
                  {(f.promisedOn || f.nextFollowupOn) && (
                    <p className="text-xs text-muted-foreground">
                      {f.promisedOn ? `Promised to pay on ${formatDate(f.promisedOn)}` : ""}
                      {f.promisedOn && f.nextFollowupOn ? " · " : ""}
                      {f.nextFollowupOn ? `Next follow-up ${formatDate(f.nextFollowupOn)}` : ""}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
