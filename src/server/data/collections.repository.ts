import { createClient } from "@/lib/supabase/server";
import type {
  Followup,
  FollowupInput,
  FollowupOutcome,
  LatestFollowup,
} from "@/lib/domain/collections";
import { isFollowupOutcome } from "@/lib/domain/collections";
import type { ReportData } from "@/lib/domain/reports";
import { readAllPages } from "./read-all";
import { reportsRepository } from "./reports.repository";

/**
 * Reads and writes for the collection desk (/collections). Office only: every
 * read runs as the signed-in user, so RLS decides (`collection_followups` is
 * is_admin()'s; the sales are read the way the Reports page reads them, so the
 * desk's total is the report's). Imported by path: only the desk uses it.
 */

interface FollowupRow {
  id: string;
  work_order_id: string;
  outcome: string;
  note: string | null;
  promised_on: string | null;
  next_followup_on: string | null;
  created_by_name?: string | null;
  created_at: string;
  followups?: number | string | null;
  creator?: { full_name: string | null } | null;
}

function toFollowup(row: FollowupRow): Followup | null {
  if (!isFollowupOutcome(row.outcome)) return null;
  return {
    id: row.id,
    workOrderId: row.work_order_id,
    outcome: row.outcome as FollowupOutcome,
    note: row.note,
    promisedOn: row.promised_on,
    nextFollowupOn: row.next_followup_on,
    createdByName: row.created_by_name ?? row.creator?.full_name ?? null,
    createdAt: row.created_at,
  };
}

const LATEST_COLUMNS =
  "id, work_order_id, outcome, note, promised_on, next_followup_on, created_by_name, created_at, followups";

/** How many follow-ups of one sale are shown in its history. */
export const FOLLOWUP_HISTORY_LIMIT = 50;

export const collectionsRepository = {
  /**
   * Everything the desk counts: the sales as the Reports page reads them (so
   * "Still to collect" is the same figure), the ledger of this month so far
   * (collected this month), and each sale's latest follow-up. A failed read
   * throws: the desk must never show zeros it could not read.
   */
  async load(monthStart: string, today: string): Promise<{
    data: ReportData;
    followups: Map<string, LatestFollowup>;
  }> {
    const db = await createClient();
    const [data, rows] = await Promise.all([
      reportsRepository.load({ from: monthStart, to: today }),
      readAllPages<FollowupRow>(
        (from, to) =>
          db
            .from("collection_followups_latest")
            .select(LATEST_COLUMNS)
            .order("work_order_id", { ascending: true })
            .range(from, to),
        (message) => new Error(`Could not read the follow-ups: ${message}`),
      ),
    ]);
    const followups = new Map<string, LatestFollowup>();
    for (const row of rows) {
      const f = toFollowup(row);
      if (f) followups.set(f.workOrderId, { ...f, count: Number(row.followups ?? 1) || 1 });
    }
    return { data, followups };
  },

  /** One sale's follow-ups, newest first (the last 50). A failed read throws. */
  async history(workOrderId: string): Promise<Followup[]> {
    const db = await createClient();
    const { data, error } = await db
      .from("collection_followups")
      .select(
        "id, work_order_id, outcome, note, promised_on, next_followup_on, created_at, creator:profiles!collection_followups_created_by_fkey(full_name)",
      )
      .eq("work_order_id", workOrderId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(FOLLOWUP_HISTORY_LIMIT);
    if (error) throw new Error(`Could not read the follow-ups: ${error.message}`);
    return ((data ?? []) as unknown as FollowupRow[])
      .map(toFollowup)
      .filter((f): f is Followup => f !== null);
  },

  /**
   * The follow-up logged with `requestId` (see `@/lib/domain/request-id`), or
   * null when there is none — or when it cannot be read: the unique index on
   * `request_id` still refuses a second row, so a failed look-up never lets a
   * repeat through.
   */
  async byRequestId(requestId: string): Promise<Followup | null> {
    const db = await createClient();
    const { data, error } = await db
      .from("collection_followups")
      .select("id, work_order_id, outcome, note, promised_on, next_followup_on, created_at")
      .eq("request_id", requestId)
      .maybeSingle();
    if (error || !data) return null;
    return toFollowup(data as unknown as FollowupRow);
  },

  /**
   * Log a follow-up (who and when are stamped by the database). `requestId` is
   * the submission's; null from a form without one, which is sent as before.
   * `duplicate` is set when the database already holds a row for that id.
   */
  async create(
    input: FollowupInput,
    requestId: string | null = null,
  ): Promise<{ error: string | null; duplicate?: boolean }> {
    const db = await createClient();
    const { error } = await db.from("collection_followups").insert({
      work_order_id: input.workOrderId,
      outcome: input.outcome,
      note: input.note,
      promised_on: input.promisedOn,
      next_followup_on: input.nextFollowupOn,
      ...(requestId ? { request_id: requestId } : {}),
    });
    if (!error) return { error: null };
    if (error.code === "23505") {
      return { error: "This follow-up was already logged — refresh the page to see it.", duplicate: true };
    }
    if (error.code === "23503") return { error: "This sale no longer exists — refresh the page." };
    if (error.code === "42501") return { error: "Only the office can log a follow-up." };
    return { error: `Could not save the follow-up: ${error.message}` };
  },

  /** Follow-ups due today and overdue on live sales with a balance (the dashboard tile). */
  async dueCounts(): Promise<{ dueToday: number; overdue: number }> {
    const db = await createClient();
    const { data, error } = await db.rpc("collection_followups_due").maybeSingle();
    if (error) throw new Error(`Could not count the follow-ups: ${error.message}`);
    const row = data as { due_today: number | string | null; overdue: number | string | null } | null;
    return { dueToday: Number(row?.due_today ?? 0), overdue: Number(row?.overdue ?? 0) };
  },
};
