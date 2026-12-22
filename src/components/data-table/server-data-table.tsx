"use client";

import {
  useCallback,
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown, Loader2, Search } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataPagination } from "@/components/data-pagination";
import { Button } from "@/components/ui/button";
import { navigateInPlace } from "@/lib/loading/navigation-events";
import { cn } from "@/lib/utils";
import { FilterFold } from "./filter-fold";
import { NoMatches } from "./no-matches";
import { rowClicks } from "./row-link";
import { useListTop } from "./use-list-top";
import type { ColumnDef, FilterDef, SearchDef } from "./types";

const ALL = "all";

/** A filter value that narrows the list (not empty, not the "all" sentinel). */
function narrows(value: string | null): boolean {
  return value !== null && value !== "" && value !== ALL;
}

export interface ServerDataTableProps<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
  columns: ColumnDef<T>[];
  filters?: FilterDef<T>[];
  search?: SearchDef<T>;
  noun?: string;
  emptyMessage?: string;
  emptyState?: ReactNode;
  getRowId?: (row: T) => string;
  getRowHref?: (row: T) => string;
  defaultSort?: { key: string; asc: boolean };
  /** On a phone, keep the filters behind a "Filters" button (a list with many). */
  foldFilters?: boolean;
}

/**
 * A server-paginated table: the rows come from the page's server render, and
 * every filter, search, sort and page change is an in-place navigation
 * (`router.replace` in a transition). While one is on its way the old rows
 * stay, dimmed, with a spinner over them, and the controls already show what
 * was picked (useOptimistic) — the page-level progress bar stays out of it.
 *
 * Empty: filters or a search that match nothing say so, with a way to clear
 * them; the first-time "nothing yet" copy is only for a list with no rows at
 * all. Nothing empty is shown while a request is on its way.
 */
export function ServerDataTable<T>({
  rows,
  total,
  page,
  pageSize,
  columns,
  filters,
  search,
  noun = "rows",
  emptyMessage = "No records found.",
  emptyState,
  getRowId = (row) => (row as { id: string }).id,
  getRowHref,
  defaultSort,
  foldFilters = false,
}: ServerDataTableProps<T>) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [isPending, startTransition] = useTransition();

  // The address the rows were read with, and the one on its way (shown at
  // once by the filters, sort arrows and pager while the rows catch up).
  const confirmed = sp.toString();
  const [query, setQuery] = useOptimistic(confirmed);
  const shown = new URLSearchParams(query);
  // Changes build on the latest pick, even one still on its way: two quick
  // filter changes keep both.
  const latest = useRef(query);
  useEffect(() => {
    latest.current = query;
  }, [query]);

  const visibleColumns = columns.filter((c) => !c.hidden);
  const visibleFilters = (filters ?? []).filter((f) => !f.hidden);
  const filterIds = (filters ?? []).map((f) => f.id);

  const currentSort = shown.get("sort") ?? defaultSort?.key ?? null;
  const currentDir =
    shown.get("dir") ?? (defaultSort && !defaultSort.asc ? "desc" : "asc");
  const shownPage = query === confirmed ? page : Number(shown.get("page") ?? 1) || 1;
  const shownSize = query === confirmed ? pageSize : Number(shown.get("size") ?? pageSize) || pageSize;

  const update = useCallback(
    (changes: Record<string, string | null>, resetPage = true) => {
      const params = new URLSearchParams(latest.current);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "" || v === ALL) params.delete(k);
        else params.set(k, v);
      }
      if (resetPage && !("page" in changes)) params.delete("page");
      const qs = params.toString();
      latest.current = qs;
      startTransition(() => {
        setQuery(qs);
        navigateInPlace(() =>
          router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }),
        );
      });
    },
    [pathname, router, setQuery],
  );

  const { listRef, turning } = useListTop(confirmed);

  // Debounced free-text search; the keyboard's search key does not wait for it.
  const [term, setTerm] = useState(sp.get("q") ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onSearch(value: string) {
    setTerm(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => update({ q: value }), 350);
  }

  function searchNow(value: string) {
    if (timer.current) clearTimeout(timer.current);
    if (value !== (new URLSearchParams(latest.current).get("q") ?? "")) update({ q: value });
  }

  function toggleSort(col: ColumnDef<T>) {
    const key = col.sortKey ?? col.id;
    if (currentSort === key) {
      update({ sort: key, dir: currentDir === "asc" ? "desc" : "asc" }, false);
    } else {
      update({ sort: key, dir: "asc" }, false);
    }
  }

  const clickable = Boolean(getRowHref);
  const hasToolbar = Boolean(search) || visibleFilters.length > 0;
  // The search and filters the rows were read with (the box may be ahead).
  const searched = (sp.get("q") ?? "").trim();
  const filtered = filterIds.some((id) => narrows(sp.get(id)));

  function clearFilters() {
    if (timer.current) clearTimeout(timer.current);
    setTerm("");
    update(Object.fromEntries([...filterIds, "q"].map((id) => [id, null])));
  }

  const filterControls = visibleFilters.map((filter) => (
    <Select
      key={filter.id}
      value={shown.get(filter.id) ?? ALL}
      onValueChange={(v) => update({ [filter.id]: v })}
    >
      <SelectTrigger
        aria-label={filter.placeholder}
        // Full width on phones; the row wraps on wider screens so many filters
        // never get clipped.
        className={cn("w-full sm:w-44", filter.widthClass)}
      >
        <SelectValue placeholder={filter.placeholder} />
      </SelectTrigger>
      <SelectContent>
        {filter.options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ));
  const filtersOn = visibleFilters.filter((f) => narrows(shown.get(f.id))).length;

  function emptyBody(): ReactNode {
    // A request is on its way: what was empty before says nothing about it.
    if (isPending) return <div className="h-24" aria-hidden />;
    if (total > 0) {
      // Past the last page (the list shrank since the link was made).
      return (
        <div className="flex h-24 flex-col items-center justify-center gap-2 text-muted-foreground">
          <p>Nothing on this page.</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => update({ page: null }, false)}
          >
            Go to the first page
          </Button>
        </div>
      );
    }
    if (searched || filtered) {
      return (
        <div className="py-6">
          <NoMatches
            search={searched}
            filtered={filtered}
            onClear={clearFilters}
            answer={searched && search?.noMatches ? search.noMatches(searched) : undefined}
          />
        </div>
      );
    }
    if (emptyState) return <div className="py-6">{emptyState}</div>;
    return (
      <div className="flex h-24 items-center justify-center text-muted-foreground">
        {emptyMessage}
      </div>
    );
  }

  return (
    <Card ref={listRef} className="scroll-mt-18 p-4">
      {hasToolbar && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {search && (
            <div className="relative flex-1 sm:min-w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                enterKeyHint="search"
                aria-label="Search"
                placeholder={search.placeholder ?? "Search…"}
                value={term}
                onChange={(e) => onSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") searchNow(e.currentTarget.value);
                }}
                className="pl-8"
              />
            </div>
          )}
          {foldFilters && visibleFilters.length > 0 ? (
            <FilterFold active={filtersOn}>{filterControls}</FilterFold>
          ) : (
            filterControls
          )}
        </div>
      )}

      <div className="relative overflow-x-auto" aria-busy={isPending || undefined}>
        {isPending && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/40">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}
        <Table className={cn(isPending && "opacity-60 transition-opacity")}>
          <TableHeader>
            <TableRow>
              {visibleColumns.map((col) => {
                const key = col.sortKey ?? col.id;
                const active = col.sortable && currentSort === key;
                return (
                  <TableHead key={col.id} className={col.headerClassName}>
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col)}
                        className="flex min-h-11 items-center gap-1 hover:text-foreground md:min-h-0"
                        aria-label={`Sort by ${typeof col.header === "string" ? col.header : col.id}`}
                      >
                        {col.header}
                        {active ? (
                          currentDir === "asc" ? (
                            <ArrowUp className="h-3.5 w-3.5" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5 opacity-50" />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={visibleColumns.length} className="p-0">
                  {emptyBody()}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow
                  key={getRowId(row)}
                  className={clickable ? "cursor-pointer" : undefined}
                  {...(getRowHref && rowClicks(getRowHref(row), (href) => router.push(href)))}
                >
                  {visibleColumns.map((col) => (
                    <TableCell key={col.id} className={col.className}>
                      {col.cell(row)}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <DataPagination
        page={shownPage}
        pageSize={shownSize}
        total={total}
        noun={noun}
        onPageChange={(p) => {
          turning();
          update({ page: String(p) }, false);
        }}
        onPageSizeChange={(s) => {
          turning();
          update({ size: String(s), page: null }, false);
        }}
      />
    </Card>
  );
}
