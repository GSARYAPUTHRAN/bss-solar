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
import { NoMatches } from "./no-matches";
import { useDataTable } from "./use-data-table";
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

  function handleRowClick(row: T) {
    const href = getRowHref?.(row);
    if (href) router.push(href);
    else onRowClick?.(row);
  }

  return (
    <Card className="p-4">
      {hasToolbar && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {search && (
            <div className="relative flex-1 sm:min-w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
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
                enterKeyHint={searchAll ? "search" : undefined}
                className="h-10 pl-8 sm:h-8"
              />
            </div>
          )}
          {visibleFilters.map((filter) => (
            <Select
              key={filter.id}
              value={table.filterValues[filter.id] ?? "all"}
              onValueChange={(v) => table.setFilterValue(filter.id, v)}
            >
              <SelectTrigger
                aria-label={filter.placeholder}
                className={cn(
                  "w-full data-[size=default]:h-10 sm:w-44 sm:data-[size=default]:h-8",
                  filter.widthClass,
                )}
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
          ))}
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
                      className="flex items-center gap-1 hover:text-foreground"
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
                  onClick={clickable ? () => handleRowClick(row) : undefined}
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
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
      />
    </Card>
  );
}
