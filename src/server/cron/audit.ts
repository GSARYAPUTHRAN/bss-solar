import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent } from "@/server/audit-events";

/** What the daily upkeep of the audit log did. */
export interface AuditUpkeepReport {
  partitionsCreated: number;
}

/**
 * Daily upkeep of the audit log: the monthly partitions are created three
 * months ahead (audit_ensure_partitions; a month with no partition still logs,
 * into the default one, so this is housekeeping, not a dependency), and the
 * run is itself recorded. Nothing is ever deleted here — old months are
 * removed by hand (docs/AUDIT.md).
 */
export async function runAuditUpkeep(): Promise<AuditUpkeepReport> {
  const { data, error } = await createAdminClient().rpc("audit_ensure_partitions", {
    p_months_ahead: 3,
  });
  if (error) throw new Error(error.message);
  const partitionsCreated = Number(data ?? 0);
  await logAuditEvent({
    actorId: null,
    action: "cron.daily",
    source: "cron",
    client: null,
    detail: { partitions_created: partitionsCreated },
  });
  return { partitionsCreated };
}
