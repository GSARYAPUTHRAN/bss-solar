"use client";

import { useEffect, useOptimistic, useRef, useState, type FormEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInPlaceTransition } from "@/components/layout/in-place";
import {
  BALANCE_FILTER_OPTIONS,
  FOLLOWUP_FILTER_OPTIONS,
  QUIET_FILTER_OPTIONS,
  SORT_OPTIONS,
  STAGE_FILTER_OPTIONS,
} from "@/lib/domain/collections";
import { navigateInPlace } from "@/lib/loading/navigation-events";
import { cn } from "@/lib/utils";

/** Native selects: the phone's own picker, 44 px high, 16 px text (no zoom on focus). */
const SELECT =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:text-sm";

/**
 * The desk's filters, sort and search. Each change goes into the URL at once
 * (so it can be shared or reloaded); the list below stays, dimmed, until the
 * server has the new rows (InPlaceBody), and the controls show the new choice
 * straight away (useOptimistic). The page resets to 1 on any change.
 */
export function CollectionFilters({
  coordinators,
}: {
  coordinators: readonly { id: string | null; name: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useInPlaceTransition();
  const confirmed = sp.toString();
  const [query, setQuery] = useOptimistic(confirmed);
  const shown = new URLSearchParams(query);
  const latest = useRef(query);
  useEffect(() => {
    latest.current = query;
  }, [query]);

  function update(changes: Record<string, string | null>) {
    const params = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) {
      if (!v) params.delete(k);
      else params.set(k, v);
    }
    params.delete("page");
    const qs = params.toString();
    latest.current = qs;
    startTransition(() => {
      setQuery(qs);
      navigateInPlace(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
    });
  }

  const [term, setTerm] = useState(sp.get("q") ?? "");
  function onSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    update({ q: term.trim() || null });
  }

  const select = (name: string, label: string, options: readonly { value: string; label: string }[], all: string) => (
    <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
      {label}
      <select
        name={name}
        aria-label={label}
        className={SELECT}
        value={shown.get(name) ?? ""}
        onChange={(event) => update({ [name]: event.target.value || null })}
      >
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );

  const anyFilter = ["q", "coordinator", "stage", "balance", "quiet", "followup", "check"].some((k) =>
    shown.has(k),
  );

  return (
    <div className="space-y-3" data-testid="collection-filters">
      <form onSubmit={onSearch} role="search" className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            name="q"
            aria-label="Search client, phone or coordinator"
            placeholder="Client, phone or coordinator"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            className={cn(SELECT, "pl-9")}
            autoComplete="off"
          />
        </div>
        <Button type="submit" variant="outline" className="h-11 md:h-9">
          Search
        </Button>
      </form>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {select(
          "coordinator",
          "Coordinator",
          coordinators.map((c) => ({ value: c.id ?? "none", label: c.name })),
          "Everyone",
        )}
        {select("stage", "Stage", STAGE_FILTER_OPTIONS, "Every stage")}
        {select("balance", "Balance", BALANCE_FILTER_OPTIONS, "Any balance")}
        {select("quiet", "Last payment", QUIET_FILTER_OPTIONS, "Any time")}
        {select("followup", "Follow-up", FOLLOWUP_FILTER_OPTIONS, "Any")}
        {select("sort", "Sort", SORT_OPTIONS.filter((o) => o.value !== "balance"), "Largest balance first")}
        <label className="col-span-2 flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm lg:col-span-1 md:min-h-9">
          <input
            type="checkbox"
            name="check"
            checked={shown.get("check") === "1"}
            onChange={(event) => update({ check: event.target.checked ? "1" : null })}
            className="size-5 accent-primary md:size-4"
          />
          Check data only
        </label>
        <div className="col-span-2 flex items-center gap-2 lg:col-span-1">
          {anyFilter && (
            <Button
              type="button"
              variant="ghost"
              className="h-11 md:h-9"
              onClick={() => {
                setTerm("");
                const sort = new URLSearchParams(latest.current).get("sort");
                update({ q: null, coordinator: null, stage: null, balance: null, quiet: null, followup: null, check: null, sort });
              }}
            >
              <X className="mr-1 h-4 w-4" aria-hidden /> Clear filters
            </Button>
          )}
          <span aria-live="polite" className="flex h-4 w-4 items-center">
            {pending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />}
          </span>
        </div>
      </div>
    </div>
  );
}
