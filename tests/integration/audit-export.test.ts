import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { USERS, signedInAs, withDb, type Db } from "./helpers";

/**
 * The audit CSV through the real path: audit_search over PostgREST (whose
 * max_rows, like the function, is 1000) as the signed-in Super Admin, paged
 * in chunks by auditRepository.chunks and streamed by csvExport. With more
 * than 1,000 matching entries every one must be in the file, the count and the
 * "complete" flag must be true, and a file cut at its limit must say so.
 *
 * The entries are written once, committed (PostgREST cannot see an open
 * transaction), as system events carrying a marker only this run uses; the
 * log is append-only, so they stay until the next `supabase db reset`.
 */

const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import { parseCsv } from "@/lib/csv";
import { CSV_HEADER, parseAuditFilters } from "@/lib/domain/audit";
import { csvExport, type CsvExportDone } from "@/server/audit-export";
import { EXPORT_CHUNK, auditRepository } from "@/server/data/audit.repository";

const N = 2_100;
const MARKER = `audit-export-${Date.now()}`;
let ids: string[] = [];
let today = "";

beforeAll(async () => {
  session.current = (await signedInAs(USERS.superadmin)) satisfies Db;
  await withDb(async (db) => {
    // Owner-only insert (the API cannot write the log). One statement: many
    // entries share an instant, which the keyset paging must also get right.
    const { rows } = await db.query<{ id: string }>(
      `insert into audit_log (source, table_name, operation, action, record_label, changed)
       select 'sql', 'system', 'EVENT', 'test.bulk_export', $1 || ' #' || g, jsonb_build_object('n', g)
         from generate_series(1, $2::int) g
       returning id::text`,
      [MARKER, N],
    );
    ids = rows.map((r) => r.id);
    today = (await db.query<{ d: string }>("select ((now() at time zone 'Asia/Kolkata')::date)::text as d")).rows[0].d;
  });
});

afterAll(() => {
  session.current = null;
});

/** The newest-first ids and the listing's SHA-256, as the database computes them. */
async function expected(limit: number): Promise<{ ids: string[]; sha256: string }> {
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string; h: string }>(
      `select id::text, audit_row_hash(a) as h from audit_log a
        where record_label like $1 order by at desc, id desc limit $2`,
      [`${MARKER} #%`, limit],
    );
    const { rows: sha } = await db.query<{ s: string }>(
      "select encode(sha256(convert_to(string_agg(h, E'\\n' order by n), 'UTF8')), 'hex') as s from unnest($1::text[]) with ordinality as t(h, n)",
      [rows.map((r) => r.h)],
    );
    return { ids: rows.map((r) => r.id), sha256: sha[0].s };
  });
}

async function download(limit?: number): Promise<{ data: string[][]; summary: string[]; done: CsvExportDone }> {
  let done: CsvExportDone | null = null;
  const out = csvExport(parseAuditFilters({ q: MARKER }), today, new Map(), (d) => {
    done = d;
  }, limit);
  const text = await new Response(out.body).text();
  const parsed = parseCsv(text.replace(/^﻿/, ""));
  if ("error" in parsed) throw new Error(parsed.error);
  const [header, ...rest] = parsed.rows;
  expect(header).toEqual([...CSV_HEADER]);
  const summary = rest.at(-1)!;
  expect(summary[0]).toBe("# Summary");
  expect(done).not.toBeNull();
  return { data: rest.slice(0, -1), summary, done: done! };
}

const LOG_ENTRY = CSV_HEADER.indexOf("Log entry");

describe("the audit CSV over the real API", () => {
  it("holds every one of more than 1,000 entries, says so, and fingerprints them all", async () => {
    expect(ids).toHaveLength(N);
    const want = await expected(N);
    const { data, summary, done } = await download();

    expect(data).toHaveLength(N);
    expect(data.map((r) => r[LOG_ENTRY])).toEqual(want.ids);
    expect(new Set(data.map((r) => r[LOG_ENTRY]))).toEqual(new Set(ids));
    expect(summary[1]).toBe(`${N} entries`);
    expect(summary[2]).toBe("complete");
    expect(summary[3]).toBe(`SHA-256 ${want.sha256}`);
    expect(done).toEqual({ count: N, truncated: false, sha256: want.sha256, complete: true });
  });

  it("is read in chunks the API returns whole", async () => {
    const sizes: number[] = [];
    const gen = auditRepository.chunks(parseAuditFilters({ q: MARKER }), today);
    let next = await gen.next();
    while (!next.done) {
      sizes.push(next.value.length);
      next = await gen.next();
    }
    expect(sizes).toEqual([EXPORT_CHUNK, EXPORT_CHUNK, N - 2 * EXPORT_CHUNK]);
    expect(next.value).toEqual({ count: N, truncated: false });
  });

  it("says it was cut when more entries match than the file may hold", async () => {
    const limit = 1_100;
    const want = await expected(limit);
    const { data, summary, done } = await download(limit);
    expect(data.map((r) => r[LOG_ENTRY])).toEqual(want.ids);
    expect(summary[1]).toBe(`${limit} entries`);
    expect(summary[2]).toMatch(/^CUT at /);
    expect(done).toEqual({ count: limit, truncated: true, sha256: want.sha256, complete: true });
  });

  it("is complete, not cut, when exactly the limit matches", async () => {
    const { data, summary, done } = await download(N);
    expect(data).toHaveLength(N);
    expect(summary[2]).toBe("complete");
    expect(done.truncated).toBe(false);
  });
});
