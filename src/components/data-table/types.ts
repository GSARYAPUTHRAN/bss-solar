import type { ReactNode } from "react";

/** A single column definition. */
export interface ColumnDef<T> {
  id: string;
  header: ReactNode;
  /** Cell renderer for a row. */
  cell: (row: T) => ReactNode;
  /** Tailwind classes applied to the body cell (e.g. "text-right"). */
  className?: string;
  /** Tailwind classes applied to the header cell. */
  headerClassName?: string;
  /** When true, the header becomes a sort toggle. */
  sortable?: boolean;
  /** Value used to sort rows for this column (client mode). */
  sortAccessor?: (row: T) => string | number;
  /** DB column to ORDER BY in server mode (defaults to `id`). */
  sortKey?: string;
  /** Hide the column entirely (e.g. admin-only columns). */
  hidden?: boolean;
}

export interface FilterOption {
  value: string;
  label: string;
}

/** A dropdown filter. The first option should be the "all" sentinel. */
export interface FilterDef<T> {
  id: string;
  placeholder?: string;
  options: FilterOption[];
  /** Predicate applied when a non-"all" value is selected (client mode). */
  predicate: (row: T, value: string) => boolean;
  /** DB column matched with eq() in server mode (defaults to the filter id). */
  column?: string;
  /** Tailwind width class for the trigger (default w-44). */
  widthClass?: string;
  hidden?: boolean;
}

/**
 * Free-text search configuration. In server mode the repository searches (with
 * the list's spec in lib/search.ts); in client mode `predicate` does, built
 * from the same spec so both match the same rows.
 */
export interface SearchDef<T> {
  placeholder?: string;
  /** Row predicate for client mode. */
  predicate: (row: T, query: string) => boolean;
  /**
   * What to show when a search finds nothing (in place of the generic "no
   * matches"), e.g. a way to act on what was searched for.
   */
  noMatches?: (query: string) => ReactNode;
}

/**
 * The whole list a client-mode table is a slice of (the dashboard's latest
 * rows): Enter in its search box opens `href` with `?q=`, and a typed search
 * offers the link.
 */
export interface SearchAllDef {
  /** The full list, perhaps with a query of its own ("/projects?view=list"). */
  href: string;
  /** What the link searches, after "Search": "all work orders". */
  label: string;
}

export interface SortState {
  id: string;
  asc: boolean;
}
