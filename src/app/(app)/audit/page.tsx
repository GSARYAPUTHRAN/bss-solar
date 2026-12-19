import { Download, FileText, X } from "lucide-react";
import Link from "next/link";
import { requireSuperAdmin } from "@/lib/auth";
import { Page, PageHeader } from "@/components/layout";
import { InPlaceBody, InPlaceScope } from "@/components/layout/in-place";
import { AuditConflicts } from "@/components/audit/audit-conflicts";
import { AuditEntryCard } from "@/components/audit/audit-entry-card";
import { AuditFilters } from "@/components/audit/audit-filters";
import { AuditPager } from "@/components/audit/audit-pager";
import { Button } from "@/components/ui/button";
import {
  AREAS,
  EXPORT_LIMIT,
  OPERATIONS,
  PAGE_SIZE,
  auditHref,
  auditQuery,
  conflictChains,
  describeFilters,
  isDrillDown,
  parseAuditFilters,
  tableName,
} from "@/lib/domain/audit";
import { nowEpochMs, todayISO } from "@/lib/format";
import { auditRepository } from "@/server/data/audit.repository";

export const metadata = { title: "Audit log" };

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Who changed what, to which value, and when — the database's own record of
 * every change, written by triggers nobody can switch off from the app. Super
 * Admin only (requireSuperAdmin here, on the export and the report, and RLS
 * in the database). Filters run on the server and the log is read newest
 * first by keyset, so it stays fast as it grows. See docs/AUDIT.md.
 */
export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  await requireSuperAdmin();
  const filters = parseAuditFilters(await searchParams);
  const today = todayISO();
  const drill = isDrillDown(filters);

  const [page, people, summary, contested] = await Promise.all([
    filters.conflicts
      ? { rows: [], next: null }
      : auditRepository.page(filters, today, drill ? 100 : PAGE_SIZE),
    auditRepository.people(),
    auditRepository.userSummary(filters, today),
    filters.conflicts ? auditRepository.conflicts(filters, today) : null,
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const now = nowEpochMs();
  // The conflicts view: every contested field of the window (with a person
  // chosen, the ones they took part in). Otherwise, on one record or sale,
  // the contested fields among the entries listed.
  const chains = contested
    ? conflictChains(contested).filter(
        (c) => !filters.actor || c.steps.some((s) => s.actorId === filters.actor),
      )
    : drill
      ? conflictChains(page.rows)
      : [];
  const person = filters.actor ? people.find((p) => p.id === filters.actor) : null;
  const scope = describeFilters(filters, names);
  // Downloads are of the listing: the conflicts view is a way of reading it.
  const query = auditQuery({ ...filters, conflicts: false });
  const firstPage = !filters.beforeAt;

  const olderHref = page.next
    ? auditHref({ ...filters, beforeAt: page.next.at, beforeId: page.next.id }, true)
    : null;

  return (
    <Page size="wide">
      <PageHeader
        title="Audit log"
        description="Every change to a sale, project, payment, incentive, ticket, plant, follow-up or team member: who made it, when, and the value before and after. Only you can see this."
      />

      <InPlaceScope>
        <div className="space-y-4">
          <AuditFilters people={people} />

          <InPlaceBody className="space-y-4">
            {(filters.record || filters.sale) && (
              <p
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-sm"
                data-testid="audit-drill"
              >
                <span>
                  {filters.sale
                    ? "Everything that happened to one sale: the sale, its project, steps, payments, coordinators, incentives and tickets."
                    : `History of one ${tableName(filters.table ?? "").toLowerCase()}, oldest changes included.`}
                </span>
                <Link
                  href={auditHref({ ...filters, record: null, table: null, sale: null })}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center gap-1 font-medium text-primary hover:underline md:min-h-9"
                >
                  <X className="h-4 w-4" aria-hidden /> Show everything
                </Link>
              </p>
            )}

            {filters.actor && (
              <section
                aria-label="What this person did"
                className="space-y-1 rounded-xl border bg-card p-3 text-sm"
                data-testid="audit-person"
              >
                <h2 className="font-semibold">
                  {person ? `${person.name} (${person.role.replaceAll("_", " ")})` : "This person"} — in this window
                </h2>
                {summary.length === 0 ? (
                  <p className="text-muted-foreground">Nothing recorded.</p>
                ) : (
                  <ul className="flex flex-wrap gap-x-4 gap-y-1">
                    {summary.map((s) => (
                      <li key={`${s.tableName}:${s.operation}`}>
                        {s.n} × {OPERATIONS.find((o) => o.value === s.operation)?.label.toLowerCase()}{" "}
                        {AREAS.find((a) => (a.tables as readonly string[]).includes(s.tableName))?.label.toLowerCase() ??
                          tableName(s.tableName).toLowerCase()}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            <AuditConflicts chains={chains} names={names} />
            {filters.conflicts && chains.length === 0 && (
              <div
                className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground"
                data-testid="audit-no-conflicts"
              >
                No field was changed by more than one person in this window.
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground" data-testid="audit-count">
                {filters.conflicts
                  ? `${chains.length} contested ${chains.length === 1 ? "field" : "fields"} · ${scope.join(" · ")}`
                  : page.rows.length === 0
                  ? "No entries match."
                  : `${firstPage ? "Newest " : "Showing "}${page.rows.length} ${page.rows.length === 1 ? "entry" : "entries"}${page.next ? ", more below" : ""} · ${scope.join(" · ")}`}
              </p>
              <div className="flex flex-wrap gap-2">
                <form action="/audit/export" method="post">
                  {[...new URLSearchParams(query).entries()].map(([k, v]) => (
                    <input key={k} type="hidden" name={k} value={v} />
                  ))}
                  <Button type="submit" variant="outline" className="h-11 md:h-9" data-testid="audit-csv">
                    <Download className="mr-2 h-4 w-4" aria-hidden /> Download CSV
                  </Button>
                </form>
                {/* Posted like the CSV, so the search text never sits in a URL. */}
                <form action="/audit/report" method="post" target="_blank" rel="noopener">
                  {[...new URLSearchParams(query).entries()].map(([k, v]) => (
                    <input key={k} type="hidden" name={k} value={v} />
                  ))}
                  <Button type="submit" variant="outline" className="h-11 md:h-9" data-testid="audit-report">
                    <FileText className="mr-2 h-4 w-4" aria-hidden /> Evidence report
                  </Button>
                </form>
              </div>
            </div>

            {filters.conflicts ? null : page.rows.length === 0 ? (
              <div className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
                Nothing was recorded for these filters. The log holds changes from the day audit logging was switched on;
                widen the date range or clear a filter.
              </div>
            ) : (
              <div className="space-y-3">
                {page.rows.map((entry) => (
                  <AuditEntryCard key={entry.id} entry={entry} names={names} now={now} />
                ))}
              </div>
            )}

            <AuditPager
              olderHref={olderHref}
              newestHref={firstPage ? null : auditHref({ ...filters, beforeAt: null, beforeId: null })}
            />

            <p className="text-xs text-muted-foreground">
              The CSV holds the newest {EXPORT_LIMIT.toLocaleString("en-IN")} entries of the filters above; if more match, its last line says so —
              narrow the date range and download again. Downloads and reports are themselves recorded in this log.
            </p>
          </InPlaceBody>
        </div>
      </InPlaceScope>
    </Page>
  );
}
