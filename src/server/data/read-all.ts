import { RANGE_NOT_SATISFIABLE } from "@/lib/pagination";

/**
 * Reading a whole table past PostgREST's cap. PostgREST answers at most 1000
 * rows a request (`max_rows`), so a read that must see every row pages through
 * with `.range()` on a unique order (`id`) until a short page.
 */

export const ROWS_PER_PAGE = 1000;

/** What one page query resolves to; rows are typed by the caller's `T`. */
export type PageReply = {
  data: unknown;
  error: { code?: string; message: string } | null;
};

export interface ReadAllOptions {
  /**
   * How many pages to ask for at once (default 1: one after another). With 2,
   * pages go out in pairs — the second before the first has answered — so a
   * table of 1000–2000 rows takes one round trip instead of two; for a smaller
   * one the second page is a wasted, cheap ask whose answer is ignored.
   */
  pagesAtOnce?: number;
}

/**
 * Every row of a query, page by page. `page` builds the query for one range
 * (inclusive) and must order by a unique column. A page that starts past the
 * end — the previous page was exactly full — ends the read; any other failure
 * throws `failed(message)`, never a silently short list. `max` stops a read
 * for the screen at that many rows (the last range asks for no more): the
 * caller can tell it stopped by the count.
 *
 * Pages asked for together are read in order: a short page ends the read, and
 * whatever was asked for past it is ignored — even a failure, or a page that
 * threw. A failure on a page that is needed still throws. Pages are separate
 * statements, so a row added or removed between them can shift a row across a
 * page boundary (read twice, or not at all) exactly as when they run one after
 * another: a caller that keys rows by id drops repeats ({@link uniqueBy}).
 */
export async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<PageReply>,
  failed: (message: string) => Error,
  max: number = Number.POSITIVE_INFINITY,
  { pagesAtOnce = 1 }: ReadAllOptions = {},
): Promise<T[]> {
  const width = Math.max(1, Math.floor(pagesAtOnce));
  // A page that throws as it is built counts as a failed page, not a throw
  // that leaves the pages already sent unwatched.
  const ask = (from: number, to: number): Promise<PageReply> => {
    try {
      return Promise.resolve(page(from, to));
    } catch (failure) {
      return Promise.reject(failure);
    }
  };
  const rows: T[] = [];
  for (let wave = 0; wave < max; wave += ROWS_PER_PAGE * width) {
    const asked: Promise<PageReply>[] = [];
    for (let i = 0; i < width; i++) {
      const from = wave + i * ROWS_PER_PAGE;
      if (from >= max) break;
      asked.push(ask(from, Math.min(from + ROWS_PER_PAGE, max) - 1));
    }
    // Settled, not all-or-nothing: a page past the end that fails must not
    // sink the pages before it.
    const replies = await Promise.allSettled(asked);
    for (const reply of replies) {
      if (reply.status === "rejected") throw reply.reason;
      const { data, error } = reply.value;
      if (error) {
        if (error.code === RANGE_NOT_SATISFIABLE) return rows;
        throw failed(error.message);
      }
      const batch = (data ?? []) as T[];
      rows.push(...batch);
      if (batch.length < ROWS_PER_PAGE) return rows;
    }
  }
  return rows;
}

/**
 * The rows with each key once, the first one kept, in order. For whole-table
 * reads keyed by a unique column: a row that moved across a page boundary
 * between two pages' statements would otherwise arrive twice (and React would
 * see two cards with one key).
 */
export function uniqueBy<T>(rows: readonly T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const k = key(row);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(row);
  }
  return out;
}
