import { createAdminClient } from "@/lib/supabase/admin";
import {
  feasibilityEvents,
  type FeasibilityClock,
  type NotificationEvent,
} from "@/lib/domain/notifications";
import type { ProjectCancellation } from "@/lib/types";
import { deliver, type DeliveryReport } from "@/server/notifications/deliver";
import { serviceRoleStore, type NotificationStore } from "@/server/notifications/store";

/**
 * Daily KSEB feasibility alerts. For every live sale with a feasibility date —
 * a pending work order (the clock runs before approval) or an active project —
 * emit what its deadline warrants today (see feasibilityEvents: the expiring
 * ladder and the one "expired" alert) and deliver it. Dedupe keys on the
 * notification rows make re-runs harmless: a second run the same day inserts
 * and pushes nothing.
 */

export type { FeasibilityClock };

export interface FeasibilityAlertDeps {
  /** IST calendar date the alerts are computed for. */
  today: string;
  loadSales(): Promise<FeasibilityClock[]>;
  deliver(event: NotificationEvent): Promise<DeliveryReport>;
  /** Deliveries in flight at once (each is a few DB round trips + pushes). */
  concurrency?: number;
}

export interface FeasibilityAlertReport {
  date: string;
  /** Pending work orders and active projects with a feasibility date. */
  salesScanned: number;
  events: number;
  delivered: number;
  /** Events whose delivery threw (logged; the run carries on). */
  failed: number;
  inserted: number;
  pushed: number;
  failedPushes: number;
  prunedSubscriptions: number;
}

const DEFAULT_CONCURRENCY = 4;

/** Run `task` over `items` with at most `limit` in flight. `task` must not throw. */
export async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await task(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker),
  );
}

export async function runFeasibilityAlerts(
  deps: FeasibilityAlertDeps,
): Promise<FeasibilityAlertReport> {
  const sales = await deps.loadSales();

  const events: NotificationEvent[] = [];
  for (const sale of sales) {
    try {
      events.push(...feasibilityEvents(sale, deps.today));
    } catch (error) {
      // One malformed date must not cost every other sale its alert.
      console.error(`[cron/feasibility] skipped work order ${sale.workOrderId}:`, error);
    }
  }

  const report: FeasibilityAlertReport = {
    date: deps.today,
    salesScanned: sales.length,
    events: events.length,
    delivered: 0,
    failed: 0,
    inserted: 0,
    pushed: 0,
    failedPushes: 0,
    prunedSubscriptions: 0,
  };

  await forEachLimited(events, deps.concurrency ?? DEFAULT_CONCURRENCY, async (event) => {
    try {
      const result = await deps.deliver(event);
      report.delivered += 1;
      report.inserted += result.inserted;
      report.pushed += result.pushed;
      report.failedPushes += result.failedPushes;
      report.prunedSubscriptions += result.prunedSubscriptions;
    } catch (error) {
      report.failed += 1;
      console.error(`[cron/feasibility] ${event.type} delivery failed:`, error);
    }
  });

  return report;
}

/**
 * The office and supervisor recipient lists are identical for every event in a
 * run: look each up once instead of once per event. A failed lookup is not
 * cached.
 */
export function withCachedOfficeIds(store: NotificationStore): NotificationStore {
  return {
    ...store,
    officeIds: cachedLookup(() => store.officeIds()),
    supervisorIds: cachedLookup(() => store.supervisorIds()),
  };
}

/** One lookup shared by every caller; a failure is forgotten so the next call retries. */
function cachedLookup(lookup: () => Promise<string[]>): () => Promise<string[]> {
  let pending: Promise<string[]> | null = null;
  return () => {
    pending ??= lookup().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

/** Production delivery for one cron run (service role, shared office and supervisor lookups). */
export function cronDeliverer(): (event: NotificationEvent) => Promise<DeliveryReport> {
  const store = withCachedOfficeIds(serviceRoleStore());
  return (event) => deliver(event, { store });
}

/** PostgREST's default max rows per request. */
const PAGE_SIZE = 1000;

/** One `work_order_coordinators` row as the embed returns it. */
export interface MemberRow {
  coordinator_id: string;
  sort_order: number;
}

export const COORDINATORS =
  "coordinators:work_order_coordinators!work_order_coordinators_work_order_id_fkey(coordinator_id, sort_order)";

/** Everyone on the sale, in the sale's order (the embed's order is not it). */
export function teamOf(members: MemberRow[] | null | undefined): string[] {
  return [...(members ?? [])]
    .sort(
      (a, b) =>
        a.sort_order - b.sort_order || (a.coordinator_id < b.coordinator_id ? -1 : 1),
    )
    .map((member) => member.coordinator_id);
}

/** Every row of a query, a page at a time; a failed page fails the run. */
export async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${what} lookup failed: ${error.message}`);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

/**
 * Every sale whose feasibility clock is running, with EVERY coordinator of the
 * sale, in order, so each of them hears about it:
 *   - active projects with a date: not commissioned, and not cancelled or
 *     refunded (their clock stopped);
 *   - pending work orders with a date (no project yet — approval creates it).
 * A rejected work order has no clock.
 */
export async function loadFeasibilityClocks(): Promise<FeasibilityClock[]> {
  const db = createAdminClient();

  const projects = await readAll<{
    id: string;
    work_order_id: string;
    feasibility_date: string | null;
    completed_at: string | null;
    is_completed: boolean;
    cancellation: ProjectCancellation | null;
    work_order: { client_name: string; coordinators: MemberRow[] | null } | null;
  }>("feasibility project", (from, to) =>
    db
      .from("projects")
      .select(
        `id, work_order_id, feasibility_date, completed_at, is_completed, cancellation,
         work_order:work_orders!projects_work_order_id_fkey(client_name, ${COORDINATORS})`,
      )
      .eq("is_completed", false)
      .is("cancellation", null)
      .not("feasibility_date", "is", null)
      .order("id")
      .range(from, to),
  );

  const pending = await readAll<{
    id: string;
    client_name: string;
    feasibility_date: string | null;
    coordinators: MemberRow[] | null;
  }>("feasibility work order", (from, to) =>
    db
      .from("work_orders")
      .select(`id, client_name, feasibility_date, ${COORDINATORS}`)
      .eq("status", "pending")
      .not("feasibility_date", "is", null)
      .order("id")
      .range(from, to),
  );

  return [
    ...projects.map(
      (row): FeasibilityClock => ({
        workOrderId: row.work_order_id,
        projectId: row.id,
        coordinatorIds: teamOf(row.work_order?.coordinators),
        clientName: row.work_order?.client_name ?? "A project",
        feasibilityDate: row.feasibility_date,
        completedAt: row.completed_at,
        isCompleted: row.is_completed,
        cancellation: row.cancellation,
      }),
    ),
    ...pending.map(
      (row): FeasibilityClock => ({
        workOrderId: row.id,
        projectId: null,
        coordinatorIds: teamOf(row.coordinators),
        clientName: row.client_name,
        feasibilityDate: row.feasibility_date,
        completedAt: null,
        isCompleted: false,
      }),
    ),
  ];
}
