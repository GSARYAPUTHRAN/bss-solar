import { createAdminClient } from "@/lib/supabase/admin";
import { headers } from "next/headers";
import { clientInfoFrom, type ClientInfo } from "@/lib/domain/client-info";
import type { Json } from "@/lib/supabase/database.types";

/**
 * Events for the audit log that are not a row change: an export, a sign-in, a
 * member removed through the sign-in service, an import's totals, the daily
 * job. Written through log_audit_event() with the service role (nothing else
 * can write the log). Row changes need none of this — the database triggers
 * record them (docs/AUDIT.md).
 */

export interface AuditEventInput {
  actorId: string | null;
  /** 'export.csv', 'team.member_deleted', ... lowercase, dots and underscores. */
  action: string;
  /** The table the event is about; 'system' when none. */
  table?: string;
  recordId?: string | null;
  label?: string | null;
  detail?: Record<string, unknown> | null;
  source?: "app" | "service" | "cron";
  /** The visitor; read from the current request when left out. */
  client?: ClientInfo | null;
}

/** The visitor of the current request, or none outside one. */
export async function currentClient(): Promise<ClientInfo | null> {
  try {
    const incoming = await headers();
    return clientInfoFrom((name) => incoming.get(name));
  } catch {
    return null;
  }
}

/**
 * Record an event. Resolves to whether it was written; never throws, because
 * most events must not fail the action they describe (a sign-in). The ones that
 * must be recorded to proceed (an export) check the answer.
 */
export async function logAuditEvent(input: AuditEventInput): Promise<boolean> {
  try {
    const client = input.client === undefined ? await currentClient() : input.client;
    const { error } = await createAdminClient().rpc("log_audit_event", {
      // NULL for no person (the daily job); the generated type cannot say so.
      p_actor: (input.actorId ?? null) as string,
      p_action: input.action,
      p_table: input.table ?? "system",
      p_record_id: input.recordId ?? undefined,
      p_label: input.label ?? undefined,
      p_detail: (input.detail ?? undefined) as Json | undefined,
      p_source: input.source ?? "app",
      p_ip: client?.ip || undefined,
      p_user_agent: client?.userAgent || undefined,
    });
    if (error) {
      console.error("[audit] event not recorded:", input.action, error.message);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[audit] event not recorded:", input.action, error);
    return false;
  }
}
