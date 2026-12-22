"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUpDown, Search } from "lucide-react";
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
import { searchHref } from "@/lib/search";
import { cn } from "@/lib/utils";
import { FilterFold } from "./filter-fold";
import { NoMatches } from "./no-matches";
import { rowClicks } from "./row-link";
import { useDataTable } from "./use-data-table";
import { useListTop } from "./use-list-top";
import type { ColumnDef, FilterDef, SearchAllDef, SearchDef, SortState } from "./types";

export interface DataTableProps<T> {
  data: T[];
  columns: ColumnDef<T>[];
  filters?: FilterDef<T>[];
  search?: SearchDef<T>;
  /**
   * The full list these rows are a slice of: Enter in the search box opens it
   * searched, and a typed search says only the slice is searched here.
   */
  searchAll?: SearchAllDef;
  initialSort?: SortState;
  pageSize?: number;
  /** Plural noun for the pagination summary (e.g. "work orders"). */
  noun?: string;
  emptyMessage?: string;
  /** Rich empty-state node rendered when there are zero rows (overrides emptyMessage). */
  emptyState?: ReactNode;
  /** Stable row key (defaults to `row.id`). */
  getRowId?: (row: T) => string;
  /** If provided, clicking a row navigates here. */
  getRowHref?: (row: T) => string;
  /** Alternative to navigation: arbitrary row click handler. */
  onRowClick?: (row: T) => void;
  /** Extra controls rendered at the end of the toolbar. */
  toolbarEnd?: ReactNode;
  /** On a phone, keep the filters behind a "Filters" button (a list with many). */
  foldFilters?: boolean;
}

export function DataTable<T>({
  data,
  columns,
  filters,
  search,
  searchAll,
  initialSort,
  pageSize = 10,
  noun = "rows",
  emptyMessage = "No records found.",
  emptyState,
  getRowId = (row) => (row as { id: string }).id,
  getRowHref,
  onRowClick,
  toolbarEnd,
  foldFilters = false,
}: DataTableProps<T>) {
  const router = useRouter();
  const visibleColumns = columns.filter((c) => !c.hidden);
  const visibleFilters = (filters ?? []).filter((f) => !f.hidden);

  const table = useDataTable({
    data,
    columns: visibleColumns,
    filters: visibleFilters,
    search,
    initialSort,
    initialPageSize: pageSize,
  });

  const hasToolbar = Boolean(search) || visibleFilters.length > 0 || !!toolbarEnd;
  const clickable = Boolean(getRowHref || onRowClick);
  const term = table.query.trim();
  const searchAllHref = searchAll && term ? searchHref(searchAll.href, term) : null;

  const { listRef, turning } = useListTop(`${table.page}/${table.pageSize}`);

  function clicksOn(row: T) {
    if (getRowHref) return rowClicks(getRowHref(row), (href) => router.push(href));
    return onRowClick ? { onClick: () => onRowClick(row) } : undefined;
  }

  const filterControls = visibleFilters.map((filter) => (
    <Select
      key={filter.id}
      value={table.filterValues[filter.id] ?? "all"}
      onValueChange={(v) => table.setFilterValue(filter.id, v)}
    >
      <SelectTrigger
        aria-label={filter.placeholder}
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
  const filtersOn = visibleFilters.filter(
    (f) => (table.filterValues[f.id] ?? "all") !== "all",
  ).length;

  return (
    <Card ref={listRef} className="scroll-mt-18 p-4">
      {hasToolbar && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {search && (
            <div className="relative flex-1 sm:min-w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                placeholder={search.placeholder ?? "Search…"}
                value={table.query}
                onChange={(e) => table.setQuery(e.target.value)}
                onKeyDown={(e) => {
                  // Enter searches the whole list, not just this slice.
                  if (e.key === "Enter" && searchAllHref) {
                    e.preventDefault();
                    router.push(searchAllHref);
                  }
                }}
                enterKeyHint="search"
                className="pl-8"
              />
            </div>
          )}
          {foldFilters && visibleFilters.length > 0 ? (
            <FilterFold active={filtersOn}>{filterControls}</FilterFold>
          ) : (
            filterControls
          )}
          {toolbarEnd}
        </div>
      )}
      {searchAll && searchAllHref && (
        <p className="-mt-2 mb-4 break-words text-sm text-muted-foreground">
          Only the {noun} are searched here.{" "}
          <Link
            href={searchAllHref}
            className="inline-flex min-h-10 items-center gap-1 font-medium text-primary hover:underline sm:min-h-0"
          >
            Search {searchAll.label} for “{term}”
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </p>
      )}

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {visibleColumns.map((col) => (
                <TableHead key={col.id} className={col.headerClassName}>
                  {col.sortable ? (
                    <button
                      type="button"
                      onClick={() => table.toggleSort(col.id)}
                      className="flex min-h-11 items-center gap-1 hover:text-foreground md:min-h-0"
                    >
                      {col.header}
                      <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    col.header
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {table.paged.length === 0 ? (
              <TableRow>
                <TableCell colSpan={visibleColumns.length} className="p-0">
                  {data.length === 0 && emptyState ? (
                    <div className="py-6">{emptyState}</div>
                  ) : data.length === 0 ? (
                    <div className="flex h-24 items-center justify-center text-muted-foreground">
                      {emptyMessage}
                    </div>
                  ) : (
                    // Rows exist; the search or filters hide them all.
                    <div className="py-6">
                      <NoMatches
                        search={term}
                        filtered={table.narrowed}
                        onClear={table.clearFilters}
                        answer={term && search?.noMatches ? search.noMatches(term) : undefined}
                      />
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              table.paged.map((row) => (
                <TableRow
                  key={getRowId(row)}
                  className={clickable ? "cursor-pointer" : undefined}
                  {...clicksOn(row)}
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
        page={table.page}
        pageSize={table.pageSize}
        total={table.total}
        noun={noun}
        onPageChange={(p) => {
          turning();
          table.setPage(p);
        }}
        onPageSizeChange={(s) => {
          turning();
          table.setPageSize(s);
        }}
      />
    </Card>
  );
}
