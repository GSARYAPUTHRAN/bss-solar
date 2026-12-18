import { describe, expect, it, vi } from "vitest";
import { ROWS_PER_PAGE, readAllPages, uniqueBy, type PageReply } from "./read-all";

/** A table of `n` rows, answered page by page the way PostgREST does. */
function table(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ id: i }));
  return vi.fn(async (from: number, to: number): Promise<PageReply> => {
    if (from > 0 && from >= rows.length) {
      return { data: null, error: { code: "PGRST103", message: "Requested range not satisfiable" } };
    }
    return { data: rows.slice(from, to + 1), error: null };
  });
}

const failed = (message: string) => new Error(`failed: ${message}`);

describe("readAllPages", () => {
  it("reads a short table in one page", async () => {
    const page = table(3);
    expect(await readAllPages(page, failed)).toHaveLength(3);
    expect(page.mock.calls).toEqual([[0, ROWS_PER_PAGE - 1]]);
  });

  it("reads an empty table", async () => {
    expect(await readAllPages(table(0), failed)).toEqual([]);
  });

  it("reads past the cap until a short page", async () => {
    const page = table(2001);
    const rows = await readAllPages<{ id: number }>(page, failed);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 2001 }, (_, i) => i));
    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it("ends cleanly when the last page was exactly full", async () => {
    const page = table(2 * ROWS_PER_PAGE);
    expect(await readAllPages(page, failed)).toHaveLength(2 * ROWS_PER_PAGE);
    expect(page).toHaveBeenCalledTimes(3);
  });

  it("stops at `max` rows for a read meant for the screen, asking for no page beyond", async () => {
    const page = table(3500);
    const rows = await readAllPages<{ id: number }>(page, failed, 2 * ROWS_PER_PAGE);
    expect(rows).toHaveLength(2 * ROWS_PER_PAGE);
    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    // A table under the cap is read whole, as without one.
    expect(await readAllPages(table(1500), failed, 2 * ROWS_PER_PAGE)).toHaveLength(1500);
  });

  it("asks the last page for only the rows left under a `max` that is not a whole page", async () => {
    const page = table(3500);
    const rows = await readAllPages<{ id: number }>(page, failed, 1250);
    expect(rows).toHaveLength(1250);
    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1249],
    ]);
  });

  it("reads a null page as no rows", async () => {
    expect(await readAllPages(async () => ({ data: null, error: null }), failed)).toEqual([]);
  });

  it("throws the caller's error for any other failure", async () => {
    await expect(
      readAllPages(async () => ({ data: null, error: { code: "57014", message: "timeout" } }), failed),
    ).rejects.toThrow("failed: timeout");
  });

  it("throws for a failure on a later page, keeping nothing half-read", async () => {
    const page = vi
      .fn()
      .mockResolvedValueOnce({
        data: Array.from({ length: ROWS_PER_PAGE }, (_, i) => ({ id: i })),
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: "connection reset" } });
    await expect(readAllPages(page, failed)).rejects.toThrow("failed: connection reset");
  });
});

/** A promise and the means to settle it from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ids = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: from + i }));

/** Every row, two pages at a time. */
function readInPairs<T>(page: (from: number, to: number) => PromiseLike<PageReply>) {
  return readAllPages<T>(page, failed, Number.POSITIVE_INFINITY, { pagesAtOnce: 2 });
}

describe("readAllPages — pages at once", () => {
  it("asks for both pages before either answers, and keeps the rows in order", async () => {
    const answers = [deferred<PageReply>(), deferred<PageReply>()];
    const page = vi.fn((from: number) => answers[from / ROWS_PER_PAGE].promise);
    const read = readInPairs<{ id: number }>(page);

    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    // The second page answers first: the rows still come back in order.
    answers[1].resolve({ data: ids(1000, 500), error: null });
    answers[0].resolve({ data: ids(0, 1000), error: null });
    const rows = await read;
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 1500 }, (_, i) => i));
  });

  it("reads a long table in waves of pages, ending on the short one", async () => {
    const page = table(2500);
    const rows = await readInPairs<{ id: number }>(page);
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i));
    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
      [3000, 3999],
    ]);
  });

  it("ignores the page asked for past a short one, empty or out of range", async () => {
    expect(await readInPairs(table(300))).toHaveLength(300);
    const empty = vi
      .fn()
      .mockResolvedValueOnce({ data: ids(0, 300), error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    expect(await readInPairs(empty)).toHaveLength(300);
  });

  it("ignores a failure, or a throw, on a page past a short one", async () => {
    const failing = vi
      .fn()
      .mockResolvedValueOnce({ data: ids(0, 300), error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "57014", message: "timeout" } });
    expect(await readInPairs(failing)).toHaveLength(300);

    const throwing = vi
      .fn()
      .mockResolvedValueOnce({ data: ids(0, 300), error: null })
      .mockRejectedValueOnce(new Error("socket hang up"));
    expect(await readInPairs(throwing)).toHaveLength(300);
  });

  it("throws for a failure on a page that is needed, whichever page fails", async () => {
    const second = vi
      .fn()
      .mockResolvedValueOnce({ data: ids(0, 1000), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "connection reset" } });
    await expect(readInPairs(second)).rejects.toThrow("failed: connection reset");

    const first = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: "boom" } })
      .mockResolvedValueOnce({ data: ids(1000, 10), error: null });
    await expect(readInPairs(first)).rejects.toThrow("failed: boom");

    const thrown = new Error("socket hang up");
    const rejecting = vi
      .fn()
      .mockResolvedValueOnce({ data: ids(0, 1000), error: null })
      .mockRejectedValueOnce(thrown);
    await expect(readInPairs(rejecting)).rejects.toBe(thrown);
  });

  it("treats a page that throws as it is built as a failed page", async () => {
    const thrown = new Error("bad range");
    const page = vi.fn((from: number): Promise<PageReply> => {
      if (from > 0) throw thrown;
      return Promise.resolve({ data: ids(0, 1000), error: null });
    });
    await expect(readInPairs(page)).rejects.toBe(thrown);
    const short = vi.fn((from: number): Promise<PageReply> => {
      if (from > 0) throw thrown;
      return Promise.resolve({ data: ids(0, 10), error: null });
    });
    expect(await readInPairs(short)).toHaveLength(10);
  });

  it("asks for nothing past `max`, the last range cut to what is left", async () => {
    const page = table(3500);
    const rows = await readAllPages<{ id: number }>(page, failed, 1250, { pagesAtOnce: 2 });
    expect(rows).toHaveLength(1250);
    expect(page.mock.calls).toEqual([
      [0, 999],
      [1000, 1249],
    ]);

    const three = table(3500);
    expect(await readAllPages(three, failed, 2000, { pagesAtOnce: 3 })).toHaveLength(2000);
    expect(three.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("reads one page at a time unless asked otherwise", async () => {
    const answer = deferred<PageReply>();
    const page = vi.fn(() => answer.promise);
    const read = readAllPages(page, failed);
    expect(page).toHaveBeenCalledTimes(1);
    answer.resolve({ data: ids(0, 5), error: null });
    expect(await read).toHaveLength(5);
    // Nonsense widths read one at a time too.
    const zero = table(1500);
    expect(await readAllPages(zero, failed, 5000, { pagesAtOnce: 0 })).toHaveLength(1500);
    expect(zero).toHaveBeenCalledTimes(2);
  });
});

describe("uniqueBy", () => {
  it("keeps the first row of each key, in order", () => {
    const rows = [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "a", n: 3 },
      { id: "c", n: 4 },
      { id: "b", n: 5 },
    ];
    expect(uniqueBy(rows, (r) => r.id)).toEqual([
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "c", n: 4 },
    ]);
  });

  it("keeps rows whose keys only look alike", () => {
    const rows = [
      { kind: "project", id: "1" },
      { kind: "service_plant", id: "1" },
    ];
    expect(uniqueBy(rows, (r) => `${r.kind}:${r.id}`)).toHaveLength(2);
  });

  it("returns an empty list for none", () => {
    expect(uniqueBy([], () => "x")).toEqual([]);
  });
});
