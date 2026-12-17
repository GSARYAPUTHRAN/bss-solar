import Link from "next/link";
import { Plus, Wrench } from "lucide-react";
import { EmptyState, Section } from "@/components/layout";
import { TicketStatusBadge } from "@/components/status-badges";
import { AssigneeLabel } from "@/components/tickets/assignee-label";
import { TicketAge } from "@/components/tickets/ticket-age";
import { Button } from "@/components/ui/button";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { newTicketHref } from "@/lib/domain/service-plant";
import { formatCurrency, formatDate } from "@/lib/format";
import type { PlantTicket } from "@/server/data";

/**
 * A plant's tickets, newest first, as its service history: each links into the
 * ticket with its age and who holds it, and says what was reported, found and
 * done, with the charges when `showCharges` (the service desk, as on its ticket
 * list).
 *
 * `now` is the server's time (epoch ms) for the ages.
 */
export function PlantTicketsSection({
  plantId,
  tickets,
  showCharges,
  now,
}: {
  plantId: string;
  tickets: PlantTicket[];
  showCharges: boolean;
  now: number;
}) {
  return (
    <Section
      title="Service tickets and history"
      actions={
        <Button size="sm" className="h-10 md:h-7" asChild>
          <Link href={newTicketHref({ kind: "service_plant", id: plantId })}>
            <Plus className="mr-2 h-4 w-4" /> Raise a ticket
          </Link>
        </Button>
      }
    >
      {tickets.length === 0 ? (
        <EmptyState
          icon={Wrench}
          title="No service tickets yet"
          description="Tickets raised for this plant, and what each visit found and did, will appear here."
        />
      ) : (
        <ul className="space-y-2">
          {tickets.map((t) => {
            const notes: [string, string | null][] = [
              ["Complaint", t.nature_of_complaint],
              ["Found", t.defects_found],
              ["Done", t.action_taken],
            ];
            return (
              <li key={t.id}>
                <Link
                  href={`/tickets/${t.id}`}
                  className="block space-y-2 rounded-md border p-3 transition-colors hover:border-primary/60 hover:bg-accent/50"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Wrench className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{t.ticket_no ?? t.id.slice(0, 8)}</p>
                        <p className="text-xs text-muted-foreground">
                          {TICKET_TYPE_LABELS[t.ticket_type]} ·{" "}
                          {formatDate(t.service_date ?? t.scheduled_date)} ·{" "}
                          <AssigneeLabel name={t.assignee_name} status={t.status} />
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <TicketAge
                        ticket={{
                          status: t.status,
                          createdAt: t.created_at,
                          closedAt: t.closed_at,
                          serviceDate: t.service_date,
                        }}
                        now={now}
                      />
                      {showCharges && (
                        <span className="text-sm tabular-nums">{formatCurrency(t.total)}</span>
                      )}
                      <TicketStatusBadge status={t.status} />
                    </div>
                  </div>
                  {notes.some(([, value]) => value) && (
                    <dl className="grid gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-3">
                      {notes
                        .filter(([, value]) => value)
                        .map(([label, value]) => (
                          <div key={label} className="contents">
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className="break-words whitespace-pre-line">{value}</dd>
                          </div>
                        ))}
                    </dl>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
