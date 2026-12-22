import Link from "next/link";
import { History } from "lucide-react";
import { Section } from "@/components/layout";
import { TicketStatusBadge } from "@/components/status-badges";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { formatDate } from "@/lib/format";
import type { SiteVisit } from "@/lib/types";

/** "Visited 12 Jun 2026", or when it was raised while there is no visit date. */
export function visitDateLabel(visit: Pick<SiteVisit, "service_date" | "created_at">): string {
  return visit.service_date
    ? `Visited ${formatDate(visit.service_date)}`
    : `Raised ${formatDate(visit.created_at)}`;
}

/**
 * The equipment the visit's sheet recorded, in a line: "Inverter: Growatt
 * GW5000 · Sl. no. 123 · Panels: Waaree". Null when the sheet has none.
 */
export function visitEquipment(
  visit: Pick<SiteVisit, "sys_make" | "sys_model" | "sys_serial_no" | "spv_make">,
): string | null {
  const parts: string[] = [];
  const inverter = [visit.sys_make, visit.sys_model].map((p) => p?.trim()).filter(Boolean).join(" ");
  if (inverter) parts.push(`Inverter: ${inverter}`);
  if (visit.sys_serial_no?.trim()) parts.push(`Sl. no. ${visit.sys_serial_no.trim()}`);
  if (visit.spv_make?.trim()) parts.push(`Panels: ${visit.spv_make.trim()}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * The site's other visits (`ticket_site_history()`), newest first, the last
 * 10: what was reported, found and done, by whom, and the equipment the sheet
 * recorded — so the engineer walks in knowing the plant's story. Never the
 * charges.
 *
 *   - `visits`: null when they could not be read (the page still works);
 *   - `linkable`: each visit opens its ticket — for viewers who may read every
 *     ticket of the site (the desk; a coordinator, whose project it is). An
 *     engineer may only open their own, so for them the visits are text;
 *   - `hasSite`: false for a ticket linked to no project or plant (its project
 *     was deleted) — it has no site, so no history to show, which must not
 *     read as "the first ticket at this site".
 */
export function PreviousVisits({
  visits,
  linkable,
  hasSite = true,
  className,
}: {
  visits: SiteVisit[] | null;
  linkable: boolean;
  hasSite?: boolean;
  className?: string;
}) {
  return (
    <Section
      title="Previous visits"
      description="Other tickets at this site, newest first (the last 10)."
      icon={History}
      className={className}
    >
      {!hasSite ? (
        <p className="text-sm text-muted-foreground">
          This ticket is not linked to a project or plant, so there are no earlier visits to
          show.
        </p>
      ) : visits === null ? (
        <p className="text-sm text-muted-foreground">
          The earlier visits could not be loaded. Reload the page to try again.
        </p>
      ) : visits.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No earlier visits — this is the first ticket at this site.
        </p>
      ) : (
        <ul className="space-y-2">
          {visits.map((visit) => (
            <li key={visit.id}>
              <VisitCard visit={visit} linkable={linkable} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function VisitCard({ visit, linkable }: { visit: SiteVisit; linkable: boolean }) {
  const label = visit.ticket_no ?? "Service ticket";
  const notes: [string, string | null][] = [
    ["Complaint", visit.nature_of_complaint],
    ["Found", visit.defects_found],
    ["Done", visit.action_taken],
    ["Equipment", visitEquipment(visit)],
  ];
  const shown = notes.filter(([, value]) => value?.trim());

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {linkable ? (
              <Link
                href={`/tickets/${visit.id}`}
                className="inline-flex min-h-10 items-center text-primary underline-offset-4 hover:underline md:min-h-0"
              >
                {label}
              </Link>
            ) : (
              label
            )}
            <span className="font-normal text-muted-foreground">
              {" "}
              · {TICKET_TYPE_LABELS[visit.ticket_type]}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            {visitDateLabel(visit)}
            {visit.engineer_name ? ` · ${visit.engineer_name}` : ""}
          </p>
        </div>
        <TicketStatusBadge status={visit.status} approval={visit.approval} />
      </div>
      {shown.length > 0 && (
        <dl className="grid gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-3">
          {shown.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="line-clamp-3 break-words whitespace-pre-line">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
