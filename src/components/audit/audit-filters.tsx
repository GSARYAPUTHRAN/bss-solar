"use client";

import { useEffect, useOptimistic, useRef, useState, type FormEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInPlaceTransition } from "@/components/layout/in-place";
import { AREAS, OPERATIONS, PRESETS } from "@/lib/domain/audit";
import { navigateInPlace } from "@/lib/loading/navigation-events";
import { cn } from "@/lib/utils";

/** Native controls: the phone's own pickers, 44 px high, 16 px text (no zoom on focus). */
const FIELD =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:text-sm";

/**
 * The audit page's filters. Each change goes into the URL at once (shareable,
 * reloadable); the list below stays, dimmed, until the server has the new
 * rows, and the controls show the new choice straight away (useOptimistic).
 * The cursor resets on any change: a new filter starts from the newest entry.
 */
export function AuditFilters({
  people,
}: {
  people: readonly { id: string; name: string; role: string }[];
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
    params.delete("before_at");
    params.delete("before_id");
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

  const range = shown.get("range") ?? "7d";
  const person = shown.get("system") === "1" ? "system" : (shown.get("actor") ?? "");
  const conflicts = shown.get("view") === "conflicts";
  const anyFilter = ["q", "actor", "system", "area", "op", "table", "record", "sale", "range", "view"].some((k) =>
    shown.has(k),
  );

  return (
    <div className="space-y-3" data-testid="audit-filters">
      <div role="group" aria-label="Date range" className="grid grid-cols-4 gap-1 rounded-lg border bg-card p-1">
        {PRESETS.map((p) => (
          <button
            key={p.value}
            type="button"
            aria-pressed={range === p.value}
            onClick={() =>
              update({
                range: p.value === "7d" ? null : p.value,
                from: p.value === "custom" ? (shown.get("from") ?? null) : null,
                to: p.value === "custom" ? (shown.get("to") ?? null) : null,
              })
            }
            className={cn(
              "min-h-11 rounded-md px-2 text-sm font-medium md:min-h-9",
              range === p.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>

      {range === "custom" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
            From (IST)
            <input
              type="date"
              aria-label="From date"
              className={FIELD}
              value={shown.get("from") ?? ""}
              onChange={(event) => update({ from: event.target.value || null })}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
            To (IST)
            <input
              type="date"
              aria-label="To date"
              className={FIELD}
              value={shown.get("to") ?? ""}
              onChange={(event) => update({ to: event.target.value || null })}
            />
          </label>
        </div>
      )}

      <form onSubmit={onSearch} role="search" className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            enterKeyHint="search"
            name="q"
            aria-label="Search client, ticket, record id or value"
            placeholder="Client, ticket no., record id or value"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            className={cn(FIELD, "pl-9")}
            autoComplete="off"
          />
        </div>
        <Button type="submit" variant="outline" className="h-11 md:h-9">
          Search
        </Button>
      </form>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
          Person
          <select
            aria-label="Person"
            className={FIELD}
            value={person}
            onChange={(event) => {
              const v = event.target.value;
              update({ actor: v && v !== "system" ? v : null, system: v === "system" ? "1" : null });
            }}
          >
            <option value="">Everyone</option>
            <option value="system">No signed-in person (system)</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.role.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
          Area
          <select
            aria-label="Area"
            className={FIELD}
            value={shown.get("area") ?? ""}
            onChange={(event) => update({ area: event.target.value || null })}
          >
            <option value="">Everything</option>
            {AREAS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground">
          Kind of change
          <select
            aria-label="Kind of change"
            className={FIELD}
            value={shown.get("op") ?? ""}
            onChange={(event) => update({ op: event.target.value || null })}
          >
            <option value="">Any</option>
            {OPERATIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={conflicts}
          data-testid="audit-conflicts-toggle"
          onClick={() => update({ view: conflicts ? null : "conflicts" })}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium md:min-h-9",
            conflicts ? "border-amber-400 bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200" : "hover:bg-muted",
          )}
        >
          Changed by more than one person
        </button>
        {anyFilter && (
          <Button
            type="button"
            variant="ghost"
            className="h-11 md:h-9"
            onClick={() => {
              setTerm("");
              update({ q: null, actor: null, system: null, area: null, op: null, table: null, record: null, sale: null, range: null, from: null, to: null, view: null });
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
  );
}
