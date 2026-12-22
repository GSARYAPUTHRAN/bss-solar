import Link from "next/link";
import { Plus, Wrench } from "lucide-react";
import { EmptyState, Section } from "@/components/layout";
import { TicketStatusBadge } from "@/components/status-badges";
import { TicketAge } from "@/components/tickets/ticket-age";
import { Button } from "@/components/ui/button";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { formatCurrency, formatDate } from "@/lib/format";
import type { ServiceTicket } from "@/lib/types";

export type ProjectTicket = Pick<
  ServiceTicket,
  | "id"
  | "ticket_no"
  | "ticket_type"
  | "status"
  | "scheduled_date"
  | "service_date"
  | "total"
  | "created_at"
  | "closed_at"
  | "approval"
  | "rejection_reason"
>;

/**
 * Service tickets raised against a project, each linking into the ticket with
 * its live age. The office gets the amount and "New Ticket"; the sale's
 * coordinators "Raise a ticket" — a request the supervisor approves first — and
 * never see the charges. A request waiting or rejected is listed as such.
 *
 * `now` is the server's time (epoch ms) for the ages.
 */
export function ProjectTicketsSection({
  projectId,
  tickets,
  viewer = "office",
  now,
}: {
  projectId: string;
  tickets: ProjectTicket[];
  viewer?: "office" | "coordinator";
  now: number;
}) {
  const office = viewer === "office";
  const newHref = `/tickets/new?project_id=${projectId}`;

  return (
    <Section
      title="Service Tickets"
      actions={
        // A 40px tap target on a phone, where coordinators raise them.
        <Button size="sm" className="h-10 md:h-7" asChild>
          <Link href={newHref}>
            <Plus className="mr-2 h-4 w-4" /> {office ? "New Ticket" : "Raise a ticket"}
          </Link>
        </Button>
      }
    >
      {tickets.length === 0 ? (
        <EmptyState
          icon={Wrench}
          title="No service tickets yet"
          description={
            office
              ? "Service tickets raised for this project will appear here."
              : "If the client reports a problem, raise a ticket. A supervisor approves it before an engineer is sent."
          }
        />
      ) : (
        <ul className="space-y-2">
          {tickets.map((t) => (
            <li key={t.id}>
              <Link
                href={`/tickets/${t.id}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 transition-colors hover:border-primary/60 hover:bg-accent/50"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{t.ticket_no ?? t.id.slice(0, 8)}</p>
                    <p className="text-xs text-muted-foreground">
                      {TICKET_TYPE_LABELS[t.ticket_type]} · {formatDate(t.scheduled_date)}
                    </p>
                    {t.approval === "rejected" && t.rejection_reason && (
                      <p className="mt-0.5 line-clamp-2 break-words text-xs text-red-700 dark:text-red-300">
                        Reason: {t.rejection_reason}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <TicketAge
                    ticket={{
                      status: t.status,
                      createdAt: t.created_at,
                      closedAt: t.closed_at,
                      serviceDate: t.service_date,
                      approval: t.approval,
                    }}
                    now={now}
                  />
                  {office && (
                    <span className="text-sm tabular-nums">{formatCurrency(t.total)}</span>
                  )}
                  <TicketStatusBadge status={t.status} approval={t.approval} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
