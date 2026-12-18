import { createAdminClient } from "@/lib/supabase/admin";
import { istDateOf } from "@/lib/domain/dates";
import {
  collectionAlertEvents,
  type CollectionFollowupWatch,
  type NotificationEvent,
} from "@/lib/domain/notifications";
import type { DeliveryReport } from "@/server/notifications/deliver";
import { forEachLimited, readAll } from "./feasibility";

/**
 * The collection desk's daily alerts (office only): the follow-ups due today
 * and overdue, once a day, and each promised payment day that passed with no
 * payment since, once per promise (see `collectionAlertEvents`). Dedupe keys
 * make a re-run the same day harmless.
 */

export interface CollectionAlertDeps {
  today: string;
  loadWatches(): Promise<CollectionFollowupWatch[]>;
  deliver(event: NotificationEvent): Promise<DeliveryReport>;
  concurrency?: number;
}

export interface CollectionAlertReport {
  date: string;
  /** Sales with a follow-up on record. */
  watched: number;
  events: number;
  delivered: number;
  failed: number;
  inserted: number;
  pushed: number;
}

export async function runCollectionAlerts(deps: CollectionAlertDeps): Promise<CollectionAlertReport> {
  const watches = await deps.loadWatches();
  const events = collectionAlertEvents(watches, deps.today);
  const report: CollectionAlertReport = {
    date: deps.today,
    watched: watches.length,
    events: events.length,
    delivered: 0,
    failed: 0,
    inserted: 0,
    pushed: 0,
  };
  await forEachLimited(events, deps.concurrency ?? 4, async (event) => {
    try {
      const result = await deps.deliver(event);
      report.delivered += 1;
      report.inserted += result.inserted;
      report.pushed += result.pushed;
    } catch (error) {
      report.failed += 1;
      console.error(`[cron/collections] ${event.type} delivery failed:`, error);
    }
  });
  return report;
}

/** How many sales are read per request when matching follow-ups to their balances. */
const IDS_PER_READ = 150;

/**
 * Each sale's latest follow-up with what the sale owes now (service role: the
 * cron has no session). Only follow-ups that name a next day or a promise.
 */
export async function loadCollectionWatches(): Promise<CollectionFollowupWatch[]> {
  const db = createAdminClient();
  const latest = await readAll<{
    id: string;
    work_order_id: string;
    next_followup_on: string | null;
    promised_on: string | null;
    created_at: string;
  }>("collection follow-up", (from, to) =>
    db
      .from("collection_followups_latest")
      .select("id, work_order_id, next_followup_on, promised_on, created_at")
      .or("next_followup_on.not.is.null,promised_on.not.is.null")
      .order("work_order_id")
      .range(from, to),
  );
  if (latest.length === 0) return [];

  const sales = new Map<
    string,
    {
      client_name: string | null;
      balance_due: number | string | null;
      project_id: string | null;
      cancellation: string | null;
      last_payment_on: string | null;
    }
  >();
  const ids = [...new Set(latest.map((f) => f.work_order_id))];
  for (let i = 0; i < ids.length; i += IDS_PER_READ) {
    const chunk = ids.slice(i, i + IDS_PER_READ);
    const { data, error } = await db
      .from("work_orders_list")
      .select("id, client_name, balance_due, project_id, cancellation, last_payment_on")
      .in("id", chunk);
    if (error) throw new Error(`Could not read the sales for the follow-ups: ${error.message}`);
    for (const row of data ?? []) {
      if (row.id) sales.set(row.id, row);
    }
  }

  return latest.flatMap((f): CollectionFollowupWatch[] => {
    const sale = sales.get(f.work_order_id);
    if (!sale) return [];
    const balance = Number(sale.balance_due ?? 0);
    return [
      {
        followupId: f.id,
        workOrderId: f.work_order_id,
        clientName: sale.client_name ?? "A client",
        owing: Boolean(sale.project_id) && !sale.cancellation && balance > 0,
        balanceDue: Number.isFinite(balance) ? balance : 0,
        nextFollowupOn: f.next_followup_on,
        promisedOn: f.promised_on,
        loggedOn: istDateOf(f.created_at),
        lastPaymentOn: sale.last_payment_on,
      },
    ];
  });
}
