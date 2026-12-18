import { createAdminClient } from "@/lib/supabase/admin";
import {
  meterReminderEvents,
  type MeterWait,
  type NotificationEvent,
} from "@/lib/domain/notifications";
import type { DeliveryReport } from "@/server/notifications/deliver";
import { COORDINATORS, forEachLimited, readAll, teamOf, type MemberRow } from "./feasibility";

/**
 * Daily reminder while a live project sits at Meter Installation: at 7, 14,
 * 21, … whole days (IST) the coordinators of the sale and the office are
 * reminded to get the bi-directional meter in (see `meterReminderEvents`).
 * Dedupe keys on the notification rows make a re-run the same day harmless.
 */

export interface MeterReminderDeps {
  /** IST calendar date the reminders are computed for. */
  today: string;
  loadWaiting(): Promise<MeterWait[]>;
  deliver(event: NotificationEvent): Promise<DeliveryReport>;
  concurrency?: number;
}

export interface MeterReminderReport {
  date: string;
  /** Live projects at Meter Installation. */
  waiting: number;
  events: number;
  delivered: number;
  failed: number;
  inserted: number;
  pushed: number;
}

export async function runMeterReminders(deps: MeterReminderDeps): Promise<MeterReminderReport> {
  const waiting = await deps.loadWaiting();
  const events = waiting.flatMap((wait) => {
    try {
      return meterReminderEvents(wait, deps.today);
    } catch (error) {
      // One bad row must not cost every other project its reminder.
      console.error(`[cron/meter] skipped project ${wait.projectId}:`, error);
      return [];
    }
  });

  const report: MeterReminderReport = {
    date: deps.today,
    waiting: waiting.length,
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
      console.error(`[cron/meter] ${event.type} delivery failed:`, error);
    }
  });
  return report;
}

/**
 * Every live project standing at Meter Installation (not commissioned, not
 * cancelled or refunded), with EVERY coordinator of the sale.
 */
export async function loadMeterWaiting(): Promise<MeterWait[]> {
  const db = createAdminClient();
  const rows = await readAll<{
    id: string;
    stage_entered_at: string;
    work_order: { client_name: string; coordinators: MemberRow[] | null } | null;
  }>("meter project", (from, to) =>
    db
      .from("projects")
      .select(
        `id, stage_entered_at,
         work_order:work_orders!projects_work_order_id_fkey(client_name, ${COORDINATORS})`,
      )
      .eq("current_stage", "meter_installation")
      .eq("is_completed", false)
      .is("cancellation", null)
      .order("id")
      .range(from, to),
  );
  return rows.map(
    (row): MeterWait => ({
      projectId: row.id,
      coordinatorIds: teamOf(row.work_order?.coordinators),
      clientName: row.work_order?.client_name ?? "A project",
      stageEnteredAt: row.stage_entered_at,
    }),
  );
}
