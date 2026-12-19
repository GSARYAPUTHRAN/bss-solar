import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent } from "@/server/audit-events";

/** A month the upkeep could not make a partition for, and why. */
export interface SkippedPartition {
  /** YYYY-MM (UTC). */
  month: string;
  /**
   * busy: the log was locked longer than 2 seconds (an import?) — tried again
   * tomorrow. rows_in_default: entries for that month already sit in the
   * default partition, so it is never created by the job (docs/AUDIT.md).
   */
  reason: "busy" | "rows_in_default";
}

/** What the daily upkeep of the audit log did. */
export interface AuditUpkeepReport {
  partitionsCreated: number;
  partitionsSkipped: SkippedPartition[];
}

/** audit_ensure_partitions' answer, read defensively. */
function readResult(data: unknown): AuditUpkeepReport {
  const obj = data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const skipped = Array.isArray(obj.skipped) ? obj.skipped : [];
  return {
    partitionsCreated: Number(obj.created ?? 0) || 0,
    partitionsSkipped: skipped
      .filter((s): s is Record<string, unknown> => s !== null && typeof s === "object")
      .map((s) => ({
        month: String(s.month ?? ""),
        reason: s.reason === "rows_in_default" ? "rows_in_default" : "busy",
      })),
  };
}

/**
 * Daily upkeep of the audit log: the monthly partitions are created three
 * months ahead (audit_ensure_partitions; a month with no partition still logs,
 * into the default one, so this is housekeeping, not a dependency), and the
 * run is itself recorded with what was made and what was skipped. Nothing is
 * ever deleted here — old months are removed by hand (docs/AUDIT.md).
 */
export async function runAuditUpkeep(): Promise<AuditUpkeepReport> {
  const { data, error } = await createAdminClient().rpc("audit_ensure_partitions", {
    p_months_ahead: 3,
  });
  if (error) throw new Error(error.message);
  const report = readResult(data);
  await logAuditEvent({
    actorId: null,
    action: "cron.daily",
    source: "cron",
    client: null,
    detail: {
      partitions_created: report.partitionsCreated,
      ...(report.partitionsSkipped.length > 0 ? { partitions_skipped: report.partitionsSkipped } : {}),
    },
  });
  return report;
}
