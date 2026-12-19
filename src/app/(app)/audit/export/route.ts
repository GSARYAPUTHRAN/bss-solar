import { NextResponse, type NextRequest } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { describeFilters } from "@/lib/domain/audit";
import { todayISO } from "@/lib/format";
import { csvExport } from "@/server/audit-export";
import { postedAuditFilters, sameSite } from "@/server/audit-request";
import { currentClient, logAuditEvent } from "@/server/audit-events";
import { auditRepository } from "@/server/data/audit.repository";

/**
 * The audit log as a CSV download — Super Admin only (a POST from the audit
 * page's own form: the filters travel in the body, never in a URL that browser
 * history or a log would keep). The rows are streamed in chunks and the export
 * is recorded in the audit log twice: when it starts (the file is refused
 * if that cannot be written) and when it ends, with the count and SHA-256.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function refuse(status: 403 | 503, message: string) {
  return NextResponse.json({ error: message }, { status, headers: HEADERS });
}

export async function POST(request: NextRequest) {
  // Anyone else is sent away exactly as from the page (sign-in, or their home).
  const me = await requireSuperAdmin();

  if (!sameSite(request)) return refuse(403, "Cross-site request refused.");

  const filters = await postedAuditFilters(request);
  const today = todayISO();
  const people = await auditRepository.people();
  const names = new Map(people.map((p) => [p.id, p.name]));
  const client = await currentClient();

  const started = await logAuditEvent({
    actorId: me.id,
    action: "export.csv",
    client,
    detail: { filters: describeFilters(filters, names) },
  });
  if (!started) return refuse(503, "The export could not be recorded in the audit log, so it was not made.");

  const { fileName, body } = csvExport(filters, today, names, async (done) => {
    await logAuditEvent({
      actorId: me.id,
      action: "export.csv.done",
      client,
      detail: {
        filters: describeFilters(filters, names),
        entries: done.count,
        truncated: done.truncated,
        complete: done.complete,
        sha256: done.sha256,
      },
    });
  });

  return new Response(body, {
    headers: {
      ...HEADERS,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
