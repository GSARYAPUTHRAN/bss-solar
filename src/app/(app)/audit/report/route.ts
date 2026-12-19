import { NextResponse, type NextRequest } from "next/server";
import { requireSuperAdmin } from "@/lib/auth";
import { REPORT_LIMIT, describeFilters } from "@/lib/domain/audit";
import { renderEvidenceReport } from "@/lib/domain/audit-report";
import { todayISO } from "@/lib/format";
import { listingHash } from "@/server/audit-export";
import { postedAuditFilters, sameSite } from "@/server/audit-request";
import { currentClient, logAuditEvent } from "@/server/audit-events";
import { auditRepository } from "@/server/data/audit.repository";

/**
 * The printable evidence report — one record, one sale or one person in a
 * window — Super Admin only. A self-contained HTML page (no app chrome) to
 * print or save as PDF, with the date it was made, who made it, the scope, the
 * count and the SHA-256 of its entries. Opening it is recorded in the audit
 * log. Opened by a form the audit page POSTs (to a new tab), like the CSV: the
 * filters — the free-text search among them, which may hold a client's name
 * or phone — travel in the body, never in a URL that browser history or a log
 * would keep.
 */
export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "text/html; charset=utf-8",
  // Its own inline print button and style only; nothing from elsewhere.
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
};

export async function POST(request: NextRequest) {
  // Anyone else is sent away exactly as from the page (sign-in, or their home).
  const me = await requireSuperAdmin();
  if (!sameSite(request)) {
    return NextResponse.json(
      { error: "Cross-site request refused." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }
  const filters = await postedAuditFilters(request);
  const today = todayISO();

  const [page, people] = await Promise.all([
    auditRepository.page(filters, today, REPORT_LIMIT, true),
    auditRepository.people(),
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const scope = describeFilters(filters, names);
  const sha256 = listingHash(page.rows.map((r) => r.rowHash ?? ""));

  const recorded = await logAuditEvent({
    actorId: me.id,
    action: "export.report",
    client: await currentClient(),
    detail: { filters: scope, entries: page.rows.length, sha256 },
  });
  if (!recorded) {
    return NextResponse.json(
      { error: "The report could not be recorded in the audit log, so it was not made." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const html = renderEvidenceReport({
    generatedAt: new Date().toISOString(),
    generatedBy: `${me.full_name} (Super Admin)`,
    scope,
    // Newest first is the fingerprint's order; the page reads oldest first.
    entries: [...page.rows].reverse(),
    truncated: page.next !== null,
    sha256,
    names,
  });
  return new Response(html, { headers: HEADERS });
}
