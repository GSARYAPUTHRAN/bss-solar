import { createClient } from "@/lib/supabase/server";
import {
  EXPORT_LIMIT,
  PAGE_SIZE,
  isDrillDown,
  searchWindow,
  tablesOfArea,
  windowOf,
  type AuditEntry,
  type AuditFilters,
} from "@/lib/domain/audit";

/**
 * Reads of the audit log (audit_log, written by triggers — docs/AUDIT.md).
 * Everything goes through the signed-in person's own session: the database
 * lets only the Super Admin read, and `audit_search` checks it again. Callers
 * (the page, the export and the report) call requireSuperAdmin first.
 */

interface SearchRow {
  id: number | string;
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  source: string;
  table_name: string;
  record_id: string | null;
  record_label: string | null;
  sale_id: string | null;
  operation: string;
  action: string | null;
  changed: unknown;
  txid: number | string;
  ip: string | null;
  user_agent: string | null;
  row_hash: string | null;
}

function failed(message: string): Error {
  return new Error(`Could not read the audit log: ${message}`);
}

function entryOf(row: SearchRow): AuditEntry {
  const changed =
    row.changed !== null && typeof row.changed === "object" && !Array.isArray(row.changed)
      ? (row.changed as Record<string, unknown>)
      : null;
  return {
    id: Number(row.id),
    at: row.at,
    actorId: row.actor_id,
    actorName: row.actor_name,
    actorRole: row.actor_role,
    source: row.source,
    tableName: row.table_name,
    recordId: row.record_id,
    recordLabel: row.record_label,
    saleId: row.sale_id,
    operation: row.operation as AuditEntry["operation"],
    action: row.action,
    changed,
    txid: Number(row.txid),
    ip: row.ip,
    userAgent: row.user_agent,
    rowHash: row.row_hash,
  };
}

export interface AuditPage {
  rows: AuditEntry[];
  /** The cursor of the next (older) page, or null at the end. */
  next: { at: string; id: number } | null;
}

/**
 * Rows per `audit_search` call of a download: one more is asked for to see
 * whether the listing goes on, and the function (like PostgREST's max_rows)
 * returns at most 1000.
 */
export const EXPORT_CHUNK = 999;

/** The `audit_search` arguments for a filter set. */
function searchArgs(f: AuditFilters, todayIst: string) {
  // Following one record or sale looks at all time unless a range was chosen
  // (searchWindow; describeFilters says the same).
  const win = searchWindow(f, todayIst);
  return {
    p_from: win.from ?? undefined,
    p_to: win.to ?? undefined,
    p_actor: f.actor ?? undefined,
    p_no_actor: f.system,
    p_tables: tablesOfArea(f.area) ?? undefined,
    p_operations: f.operation ? [f.operation] : undefined,
    p_q: f.q ?? undefined,
    p_table: f.table ?? undefined,
    p_record: f.record ?? undefined,
    p_sale: f.sale ?? undefined,
  };
}

export const auditRepository = {
  /** One page, newest first, after the filters' cursor. */
  async page(
    f: AuditFilters,
    todayIst: string,
    size = PAGE_SIZE,
    hash = false,
  ): Promise<AuditPage> {
    const db = await createClient();
    const { data, error } = await db.rpc("audit_search", {
      ...searchArgs(f, todayIst),
      p_before_at: f.beforeAt ?? undefined,
      p_before_id: f.beforeId ?? undefined,
      p_limit: size + 1,
      p_hash: hash,
    });
    if (error) throw failed(error.message);
    const all = ((data ?? []) as unknown as SearchRow[]).map(entryOf);
    const rows = all.slice(0, size);
    const last = rows.at(-1);
    return { rows, next: all.length > size && last ? { at: last.at, id: last.id } : null };
  },

  /**
   * Up to `limit` rows of a filter set for a download, newest first, as an
   * async sequence of chunks of at most EXPORT_CHUNK — the reader pulls the
   * next only when it wants it, so nothing larger than a chunk is held. The
   * sequence's return value says how many rows were read and whether more
   * existed past the limit.
   *
   * Each call asks for one row more than it keeps, to learn whether there is
   * more; audit_search (and PostgREST's max_rows) return at most 1000, so a
   * chunk is 999 — asking for 1001 would silently get 1000 and look like the end.
   */
  async *chunks(
    f: AuditFilters,
    todayIst: string,
    limit = EXPORT_LIMIT,
  ): AsyncGenerator<AuditEntry[], { count: number; truncated: boolean }> {
    const db = await createClient();
    const cap = Math.max(1, Math.floor(limit));
    let cursor: { at: string; id: number } | null =
      f.beforeAt && f.beforeId ? { at: f.beforeAt, id: f.beforeId } : null;
    let count = 0;
    for (;;) {
      const want = Math.min(EXPORT_CHUNK, cap - count);
      const { data, error } = await db.rpc("audit_search", {
        ...searchArgs(f, todayIst),
        p_before_at: cursor?.at,
        p_before_id: cursor?.id,
        p_limit: want + 1,
        p_hash: true,
      });
      if (error) throw failed(error.message);
      const all = ((data ?? []) as unknown as SearchRow[]).map(entryOf);
      const rows = all.slice(0, want);
      count += rows.length;
      if (rows.length > 0) yield rows;
      const last = rows.at(-1);
      // Fewer than asked for: that was the end.
      if (all.length <= want || !last) return { count, truncated: false };
      // More exist, but the file is full.
      if (count >= cap) return { count, truncated: true };
      cursor = { at: last.at, id: last.id };
    }
  },

  /**
   * The edits behind the conflict chains of a window: every UPDATE that touched
   * a field more than one person changed in it (audit_conflict_entries). The
   * window is always bounded — a drill-down with no range chosen looks back 30
   * days — and the record, sale and area filters narrow it further here.
   */
  async conflicts(f: AuditFilters, todayIst: string, limit = 1000): Promise<AuditEntry[]> {
    const win = windowOf(f.preset === "7d" && isDrillDown(f) ? { ...f, preset: "30d" } : f, todayIst);
    const db = await createClient();
    const { data, error } = await db.rpc("audit_conflict_entries", {
      p_from: win.from ?? windowOf({ ...f, preset: "30d" }, todayIst).from!,
      p_to: win.to ?? undefined,
      p_tables: (f.table ? [f.table] : tablesOfArea(f.area)) ?? undefined,
      p_limit: limit,
    });
    if (error) throw failed(error.message);
    return ((data ?? []) as unknown as SearchRow[])
      .map((row) => entryOf({ ...row, row_hash: null }))
      .filter((e) => (!f.record || e.recordId === f.record) && (!f.sale || e.saleId === f.sale));
  },

  /** Who is on the team, for the person filter and for naming ids in values. */
  async people(): Promise<{ id: string; name: string; role: string }[]> {
    const db = await createClient();
    const { data, error } = await db
      .from("profiles")
      .select("id, full_name, role")
      .order("full_name", { ascending: true });
    if (error) throw failed(error.message);
    return (data ?? []).map((p) => ({ id: p.id, name: p.full_name, role: p.role }));
  },

  /** What a person did in the window, by area and kind. */
  async userSummary(
    f: AuditFilters,
    todayIst: string,
  ): Promise<{ tableName: string; operation: string; n: number }[]> {
    if (!f.actor) return [];
    const win = windowOf(f, todayIst);
    const db = await createClient();
    const { data, error } = await db.rpc("audit_user_summary", {
      p_actor: f.actor,
      p_from: win.from ?? undefined,
      p_to: win.to ?? undefined,
    });
    if (error) throw failed(error.message);
    return (data ?? []).map((r) => ({
      tableName: r.table_name,
      operation: r.operation,
      n: Number(r.n),
    }));
  },
};
