import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRightLeft, ClipboardList, ExternalLink, Pencil, SunMedium } from "lucide-react";
import { requireTicketRole } from "@/lib/auth";
import { ticketsRepository } from "@/server/data";
import { deleteTicket } from "../actions";
import {
  Page,
  PageHeader,
  Section,
  Field,
  FieldGrid,
  FormError,
} from "@/components/layout";
import { Button } from "@/components/ui/button";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { TicketStatusBadge } from "@/components/status-badges";
import { AssigneeLabel } from "@/components/tickets/assignee-label";
import { AddressLink, PhoneLink } from "@/components/tickets/contact-links";
import { ScheduleHint } from "@/components/tickets/schedule-hint";
import { ServiceReportButton } from "@/components/tickets/service-report-button";
import { ServiceSheetView } from "@/components/tickets/service-sheet-view";
import { SiteCard } from "@/components/tickets/site-card";
import { TicketAge } from "@/components/tickets/ticket-age";
import { TicketStatusActions } from "@/components/tickets/ticket-status-actions";
import {
  canManageTickets,
  isOfficeRole,
  isServiceEngineerRole,
} from "@/lib/domain/role";
import { servicePlantPath } from "@/lib/domain/service-plant";
import { isActiveTicket } from "@/lib/domain/ticket-workflow";
import { formatDate, formatDateTime, nowEpochMs, todayISO } from "@/lib/format";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import type { ServiceTicket } from "@/lib/types";

export default async function TicketDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const profile = await requireTicketRole();
  const { id } = await params;
  const { error } = await searchParams;

  if (isServiceEngineerRole(profile.role)) {
    return <EngineerTicketDetail id={id} error={error} />;
  }
  if (canManageTickets(profile.role)) {
    const office = isOfficeRole(profile.role);
    return <ManagerTicketDetail id={id} error={error} canDelete={office} office={office} />;
  }
  return <CoordinatorTicketDetail id={id} error={error} />;
}

/** The ticket's live age, for the page header (every role). */
function HeaderAge({ ticket }: { ticket: ServiceTicket }) {
  return (
    <TicketAge
      ticket={{
        status: ticket.status,
        createdAt: ticket.created_at,
        closedAt: ticket.closed_at,
        serviceDate: ticket.service_date,
      }}
      now={nowEpochMs()}
      verbose
      className="mr-2"
    />
  );
}

/**
 * The engineer's job sheet: site details come from engineer_tickets() (they
 * cannot read the work order), the service sheet and the plant's brands from
 * their own ticket. Status is the only thing they can change; the sheet and
 * charges are read-only.
 */
async function EngineerTicketDetail({ id, error }: { id: string; error?: string }) {
  const [job, ticket] = await Promise.all([
    ticketsRepository.engineerTicket(id),
    ticketsRepository.byId(id),
  ]);
  // Not assigned to them (or gone): indistinguishable from not found, by design.
  if (!job || !ticket) notFound();

  const today = todayISO();

  return (
    <Page size="wide">
      <PageHeader
        title={job.ticket_no ?? "Service Ticket"}
        description={`${TICKET_TYPE_LABELS[job.ticket_type]} · ${job.client_name ?? "No project linked"}`}
        backHref="/tickets"
      >
        <HeaderAge ticket={ticket} />
        <ServiceReportButton
          ticket={ticket}
          client={{
            client_name: job.client_name ?? "",
            address: job.address,
            client_phone: job.client_phone,
          }}
          className="h-10"
        />
      </PageHeader>

      <FormError message={error} />

      <div className="grid gap-4 md:grid-cols-2">
        <Section
          title="Job"
          icon={ClipboardList}
          actions={<TicketStatusBadge status={job.status} />}
          contentClassName="space-y-5"
        >
          <FieldGrid cols={2}>
            <Field
              label="Scheduled"
              value={
                <ScheduleHint
                  status={job.status}
                  scheduledDate={job.scheduled_date}
                  today={today}
                />
              }
            />
            <Field label="Service date" value={formatDate(job.service_date)} />
          </FieldGrid>
          <Field label="Complaint / reason" value={job.nature_of_complaint} />
          {isActiveTicket(job.status) ? (
            <TicketStatusActions
              ticketId={job.id}
              ticketNo={job.ticket_no}
              status={job.status}
              size="large"
            />
          ) : (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              This ticket is closed. Contact the service desk if it needs more work.
            </p>
          )}
        </Section>

        <SiteCard
          site={{
            ...job,
            panel_brand: ticket.site?.panel_brand ?? null,
            inverter_brand: ticket.site?.inverter_brand ?? null,
          }}
        />
      </div>

      <div className="space-y-2">
        <h2 className="text-lg font-semibold">Service sheet</h2>
        <p className="text-sm text-muted-foreground">
          Recorded by the service desk — share your readings and findings with
          them to update it.
        </p>
      </div>
      <ServiceSheetView ticket={ticket} hideComplaint />
    </Page>
  );
}

/**
 * The service desk's view — the office and supervisors: edit the sheet, the
 * PDF, the whole record, and move the ticket to another site. The client comes
 * from the list view, so a service-only plant's ticket shows its client as a
 * project's does. "Open project" is the office's (supervisors cannot open a
 * project); "Open plant" is the whole desk's. Deleting stays the office's
 * (`deleteTicket`).
 */
async function ManagerTicketDetail({
  id,
  error,
  canDelete,
  office,
}: {
  id: string;
  error?: string;
  canDelete: boolean;
  office: boolean;
}) {
  const ticket = await ticketsRepository.byId(id);
  if (!ticket) notFound();

  const client = ticket.site;
  const plantId = ticket.service_plant_id;

  return (
    <Page size="wide">
      <PageHeader
        title={ticket.ticket_no ?? "Service Ticket"}
        description={`${TICKET_TYPE_LABELS[ticket.ticket_type]} · ${client?.client_name ?? "No project linked"}`}
        backHref="/tickets"
      >
        <HeaderAge ticket={ticket} />
        {office && ticket.project_id && (
          <Button variant="outline" className="h-10 md:h-8" asChild>
            <Link href={`/projects/${ticket.project_id}`}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open project
            </Link>
          </Button>
        )}
        {plantId && (
          <Button variant="outline" className="h-10 md:h-8" asChild>
            <Link href={servicePlantPath(plantId)}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open plant
            </Link>
          </Button>
        )}
        <Button variant="outline" className="h-10 md:h-8" asChild>
          <Link href={`/tickets/${ticket.id}/move`}>
            <ArrowRightLeft className="mr-2 h-4 w-4" /> Move to another site
          </Link>
        </Button>
        <Button variant="outline" className="h-10 md:h-8" asChild>
          <Link href={`/tickets/${ticket.id}/edit`}>
            <Pencil className="mr-2 h-4 w-4" /> Edit
          </Link>
        </Button>
        <ServiceReportButton
          ticket={ticket}
          client={
            plantId && client
              ? {
                  client_name: client.client_name ?? "",
                  address: client.address,
                  client_phone: client.client_phone,
                }
              : null
          }
          className="h-10 md:h-8"
        />
      </PageHeader>

      <FormError message={error} />

      <div className="space-y-4">
        <Section
          title="Overview"
          actions={<TicketStatusBadge status={ticket.status} />}
        >
          <FieldGrid cols={3}>
            <Field label="Client" value={client?.client_name} />
            <Field label="Phone" value={<PhoneLink phone={client?.client_phone} />} />
            <Field
              label="Engineer"
              value={
                <AssigneeLabel
                  name={ticket.assignee?.full_name}
                  status={ticket.status}
                />
              }
            />
            <Field label="Scheduled" value={formatDate(ticket.scheduled_date)} />
            <Field label="Service Date" value={formatDate(ticket.service_date)} />
            <Field label="Address" value={<AddressLink address={client?.address} />} />
            <Field label="Panel brand" value={ticket.site?.panel_brand} />
            <Field label="Inverter brand" value={ticket.site?.inverter_brand} />
            <Field label="Raised" value={raisedLabel(ticket)} />
          </FieldGrid>
        </Section>

        <ServiceSheetView ticket={ticket} />

        {canDelete && (
          <div className="flex justify-end">
            <ConfirmSubmit
              action={deleteTicket}
              fields={{ id: ticket.id }}
              triggerLabel="Delete Ticket"
              triggerVariant="ghost"
              triggerClassName="text-destructive hover:text-destructive"
              title="Delete this service ticket?"
              description="This permanently removes the ticket and its service sheet. This cannot be undone."
              confirmLabel="Delete ticket"
              loadingText="Deleting…"
            />
          </div>
        )}
      </div>
    </Page>
  );
}

/**
 * A coordinator's read-only view of a client's ticket: who is coming and when,
 * what was reported and what was found and done, and the plant's brands. No
 * charges, no PDF, nothing to change — the service desk runs the ticket.
 */
async function CoordinatorTicketDetail({ id, error }: { id: string; error?: string }) {
  const ticket = await ticketsRepository.byId(id);
  // Not one of their clients' (or gone): indistinguishable from not found.
  if (!ticket) notFound();

  const site = ticket.site;

  return (
    <Page size="wide">
      <PageHeader
        title={ticket.ticket_no ?? "Service Ticket"}
        description={`${TICKET_TYPE_LABELS[ticket.ticket_type]} · ${site?.client_name ?? "No project linked"}`}
        backHref="/tickets"
      >
        <HeaderAge ticket={ticket} />
      </PageHeader>

      <FormError message={error} />

      <div className="space-y-4">
        <Section
          title="Overview"
          actions={<TicketStatusBadge status={ticket.status} />}
        >
          <FieldGrid cols={3}>
            <Field label="Client" value={site?.client_name} />
            <Field label="Phone" value={<PhoneLink phone={site?.client_phone} />} />
            <Field
              label="Engineer"
              value={<AssigneeLabel name={site?.assignee_name} status={ticket.status} />}
            />
            <Field label="Scheduled" value={formatDate(ticket.scheduled_date)} />
            <Field label="Service date" value={formatDate(ticket.service_date)} />
            <Field label="Address" value={<AddressLink address={site?.address} />} />
            <Field label="Raised" value={raisedLabel(ticket)} />
          </FieldGrid>
        </Section>

        <div className="grid gap-4 md:grid-cols-3">
          <Section title="Plant" icon={SunMedium} contentClassName="space-y-3">
            <Field label="System" value={site?.plant_capacity} />
            <Field label="Panel brand" value={site?.panel_brand} />
            <Field label="Inverter brand" value={site?.inverter_brand} />
          </Section>

          <Section
            title="Complaint and findings"
            className="md:col-span-2"
            contentClassName="space-y-4"
          >
            <Field label="Nature of complaint" value={ticket.nature_of_complaint} />
            <Field label="Defects found" value={ticket.defects_found} />
            <Field label="Action taken" value={ticket.action_taken} />
          </Section>
        </div>

        <p className="text-sm text-muted-foreground">
          The service desk assigns the engineer and keeps this ticket up to date. You are
          notified when an engineer is assigned, when the visit is scheduled or moved, when
          work starts, is completed, cancelled or reopened, and when the engineer&apos;s
          findings are recorded. Ask the desk if anything needs to change.
        </p>
      </div>
    </Page>
  );
}

/** "12 Dec 2026, 10:30 by Rahul", or just the time when the name is unknown. */
function raisedLabel(ticket: ServiceTicket): string {
  const by = ticket.site?.created_by_name;
  return by ? `${formatDateTime(ticket.created_at)} by ${by}` : formatDateTime(ticket.created_at);
}
