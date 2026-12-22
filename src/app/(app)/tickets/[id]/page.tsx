import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRightLeft, ClipboardList, ExternalLink, Pencil } from "lucide-react";
import { requireTicketRole } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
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
import { AssignDialog } from "@/components/tickets/assign-dialog";
import { PreviousVisits } from "@/components/tickets/previous-visits";
import { ScheduleHint } from "@/components/tickets/schedule-hint";
import { ServiceReportButton } from "@/components/tickets/service-report-button";
import { ServiceSheetView } from "@/components/tickets/service-sheet-view";
import { SiteCard, type SiteDetails } from "@/components/tickets/site-card";
import { plantDetailsOf } from "@/lib/domain/plant-details";
import { RequestDecision } from "@/components/tickets/request-decision";
import { DecisionNote, RaisedBy } from "@/components/tickets/waiting-requests";
import { OWN_REQUEST, canDecideRequest, isApprovedTicket } from "@/lib/domain/ticket-approval";
import { TicketAge } from "@/components/tickets/ticket-age";
import { TicketMoreMenu } from "@/components/tickets/ticket-more-menu";
import { TicketStatusActions } from "@/components/tickets/ticket-status-actions";
import {
  canManageTickets,
  holdsRole,
  isOfficeRole,
  isServiceEngineerRole,
  type TicketAssignee,
} from "@/lib/domain/role";
import { switchHref } from "@/lib/domain/role-switch";
import { KNOWN_BRANDS } from "@/lib/domain/equipment";
import { servicePlantPath } from "@/lib/domain/service-plant";
import { isActiveTicket } from "@/lib/domain/ticket-workflow";
import { formatDate, formatDateTime, nowEpochMs, todayISO } from "@/lib/format";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import type { Profile, ServiceTicket, SiteVisit, TicketSite } from "@/lib/types";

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
    return <EngineerTicketDetail id={id} error={error} profile={profile} />;
  }
  if (canManageTickets(profile.role)) {
    const office = isOfficeRole(profile.role);
    return (
      <ManagerTicketDetail
        id={id}
        error={error}
        canDelete={office}
        office={office}
        viewer={profile}
      />
    );
  }
  return <CoordinatorTicketDetail id={id} error={error} profile={profile} />;
}

/**
 * A ticket the role worked in cannot see. Every role of the person may see
 * the page (TICKET_ROLES), so requireRole never offers a switch here — but a
 * ticket link, from a notification sent to every role a person holds, may be
 * for another of their roles: their engineer's job opened while working as a
 * coordinator, a client's ticket opened out on a job. Then they are offered
 * that switch (/switch, which comes back here); anything else is not found.
 */
async function ticketNotFound(profile: Pick<Profile, "role" | "roles">, id: string): Promise<never> {
  if ((profile.roles?.length ?? 0) > 1) {
    const role = await ticketsRepository.switchRoleFor(id);
    if (role && role !== profile.role && holdsRole(profile.roles, role)) {
      redirect(switchHref(role, `/tickets/${id}`));
    }
  }
  notFound();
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
        approval: ticket.approval,
      }}
      now={nowEpochMs()}
      verbose
      // Its own line on a phone, so the buttons stay together under it.
      className="w-full sm:mr-2 sm:w-auto"
    />
  );
}

/**
 * The site's other visits, or null when they could not be read — the page
 * still works without them.
 */
async function siteHistory(ticketId: string): Promise<SiteVisit[] | null> {
  try {
    return await ticketsRepository.siteHistory(ticketId);
  } catch (error) {
    console.error("[tickets] site history unavailable:", error);
    return null;
  }
}

/** The site card's facts from the list view's site (none: a ticket with no site read). */
function siteFacts(site: TicketSite | null | undefined): SiteDetails {
  return {
    client_name: site?.client_name ?? null,
    client_phone: site?.client_phone ?? null,
    address: site?.address ?? null,
    location_url: site?.location_url ?? null,
    consumer_number: site?.consumer_number ?? null,
    kseb_section: site?.kseb_section ?? null,
    plant_capacity: site?.plant_capacity ?? null,
    panel_brand: site?.panel_brand ?? null,
    inverter_brand: site?.inverter_brand ?? null,
    site_kind: site?.site_kind ?? null,
    installer: site?.installer ?? null,
    commissioned_on: site?.commissioned_on ?? null,
    site_completed: site?.site_completed ?? null,
    plan_type: site?.plan_type ?? null,
    ...plantDetailsOf(site),
  };
}

/**
 * The engineer's job sheet: site details — the BSS project's or the
 * service-only plant's — come from engineer_tickets() (they cannot read the
 * work order), the service sheet from their own ticket, and the site's other
 * visits from ticket_site_history(). Status is the only thing they change on
 * the ticket (the sheet and charges are read-only); a brand the site has no
 * record of they can add from the plant's labels.
 */
async function EngineerTicketDetail({
  id,
  error,
  profile,
}: {
  id: string;
  error?: string;
  profile: Pick<Profile, "role" | "roles">;
}) {
  const [job, ticket, visits] = await Promise.all([
    ticketsRepository.engineerTicket(id),
    ticketsRepository.byId(id),
    siteHistory(id),
  ]);
  // Not assigned to them (or gone): indistinguishable from not found, by
  // design — unless another role they hold would show it.
  if (!job || !ticket) return ticketNotFound(profile, id);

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
          className="h-11 md:h-8"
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
              label="Visit date"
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
          <Field label="Complaint" value={job.nature_of_complaint} />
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
          site={job}
          today={today}
          // At the plant, the engineer can read the brands off the labels.
          // They cannot read every brand on record, so the owner's lists are
          // the suggestions (the database matches the spelling on record).
          recordBrands={{ ticketId: job.id, suggestions: KNOWN_BRANDS }}
        />
      </div>

      {/* Other engineers' tickets cannot be opened: the visits are text. */}
      <PreviousVisits visits={visits} linkable={false} hasSite={job.site_kind !== null} />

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
 * PDF, the whole record, and move the ticket to another site. The site comes
 * from the list view, so a service-only plant's ticket shows its client as a
 * project's does; the desk can add brands the site has no record of. "Open
 * project" is the office's (supervisors cannot open a project); "Open plant"
 * is the whole desk's. Deleting stays the office's (`deleteTicket`). A
 * supervisor sent on the job (the ticket is assigned to them) also gets the
 * engineer's Start work / Mark completed buttons. On a phone the header keeps
 * the service sheet and puts the rest under "More".
 */
async function ManagerTicketDetail({
  id,
  error,
  canDelete,
  office,
  viewer,
}: {
  id: string;
  error?: string;
  canDelete: boolean;
  office: boolean;
  viewer: Pick<Profile, "id" | "role">;
}) {
  const [ticket, visits, suggestions, engineers] = await Promise.all([
    ticketsRepository.byId(id),
    siteHistory(id),
    knownBrands(),
    profilesRepository.ticketAssignees(),
  ]);
  if (!ticket) notFound();
  if (ticket.approval === "pending" || ticket.approval === "rejected") {
    return (
      <RequestDetail
        ticket={ticket}
        approval={ticket.approval}
        engineers={engineers}
        visits={visits}
        error={error}
        office={office}
        canDelete={canDelete}
        viewer={viewer}
      />
    );
  }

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
          <Button variant="outline" className="hidden md:inline-flex" asChild>
            <Link href={`/projects/${ticket.project_id}`}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open project
            </Link>
          </Button>
        )}
        {plantId && (
          <Button variant="outline" className="hidden md:inline-flex" asChild>
            <Link href={servicePlantPath(plantId)}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open plant
            </Link>
          </Button>
        )}
        <Button variant="outline" className="hidden md:inline-flex" asChild>
          <Link href={`/tickets/${ticket.id}/move`}>
            <ArrowRightLeft className="mr-2 h-4 w-4" /> Move to another site
          </Link>
        </Button>
        <Button variant="outline" className="h-11 md:h-8" asChild>
          <Link href={`/tickets/${ticket.id}/edit`}>
            <Pencil className="mr-2 h-4 w-4" /> Edit service sheet
          </Link>
        </Button>
        {/* The client comes from the ticket's site (its project's or plant's). */}
        <ServiceReportButton ticket={ticket} className="hidden md:inline-flex" />
        <TicketMoreMenu
          ticket={ticket}
          projectHref={office && ticket.project_id ? `/projects/${ticket.project_id}` : null}
          plantHref={plantId ? servicePlantPath(plantId) : null}
        />
      </PageHeader>

      <FormError message={error} />

      <div className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Section
            title="Overview"
            actions={<TicketStatusBadge status={ticket.status} />}
          >
            <FieldGrid cols={2}>
              <Field
                label="Engineer"
                value={
                  <AssigneeLabel
                    name={ticket.assignee?.full_name}
                    status={ticket.status}
                  />
                }
              />
              <Field label="Visit date" value={formatDate(ticket.scheduled_date)} />
              <Field label="Service date" value={formatDate(ticket.service_date)} />
              <Field label="Raised" value={raisedLabel(ticket)} />
              {ticket.approval_at && <Field label="Approved" value={approvedLabel(ticket)} />}
            </FieldGrid>
            {isActiveTicket(ticket.status) && (
              <div className="mt-5">
                <AssignDialog ticket={ticket} engineers={engineers} canAddEngineer={office} />
              </div>
            )}
            {ticket.assigned_to === viewer.id && isActiveTicket(ticket.status) && (
              <div className="mt-5 space-y-2">
                <p className="text-sm font-medium">This job is assigned to you</p>
                <TicketStatusActions
                  ticketId={ticket.id}
                  ticketNo={ticket.ticket_no}
                  status={ticket.status}
                  size="large"
                />
              </div>
            )}
          </Section>

          <SiteCard
            site={siteFacts(client)}
            today={todayISO()}
            recordBrands={{ ticketId: ticket.id, suggestions }}
          />
        </div>

        <ServiceSheetView ticket={ticket} />

        <PreviousVisits visits={visits} linkable hasSite={Boolean(client?.site_kind)} />

        {canDelete && <DeleteTicket id={ticket.id} />}
      </div>
    </Page>
  );
}

/**
 * A coordinator's request, for whoever decides it: the complaint, who raised it
 * and when, how many of theirs were rejected before, the client to call and
 * the plant's other tickets, with Approve and Reject on top. Nothing to edit,
 * assign or print until it is approved. A rejected one shows why, by whom, and
 * can be approved after all.
 */
async function RequestDetail({
  ticket,
  approval,
  engineers,
  visits,
  error,
  office,
  canDelete,
  viewer,
}: {
  ticket: ServiceTicket;
  approval: "pending" | "rejected";
  engineers: TicketAssignee[];
  visits: SiteVisit[] | null;
  error?: string;
  office: boolean;
  canDelete: boolean;
  viewer: Pick<Profile, "id" | "role">;
}) {
  const rejected = await ticketsRepository.rejectedRequestsBy(ticket.created_by);
  // "Before" does not count this one.
  const rejectedBefore = approval === "rejected" ? Math.max(0, rejected - 1) : rejected;
  const client = ticket.site;

  return (
    <Page size="wide">
      <PageHeader
        title={ticket.ticket_no ?? "Service request"}
        description={`${TICKET_TYPE_LABELS[ticket.ticket_type]} · ${client?.client_name ?? "No project linked"}`}
        backHref="/tickets"
      >
        <HeaderAge ticket={ticket} />
        {office && ticket.project_id && (
          <Button variant="outline" className="h-11 md:h-8" asChild>
            <Link href={`/projects/${ticket.project_id}`}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open project
            </Link>
          </Button>
        )}
      </PageHeader>

      <FormError message={error} />

      <div className="space-y-4">
        {approval === "rejected" && (
          <DecisionNote
            approval="rejected"
            by={client?.approval_by_name}
            at={ticket.approval_at}
            reason={ticket.rejection_reason}
          />
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <Section
            title="Service request"
            actions={<TicketStatusBadge status={ticket.status} approval={approval} />}
            contentClassName="space-y-5"
          >
            <Field label="Complaint" value={ticket.nature_of_complaint} />
            <RaisedBy
              name={client?.created_by_name ?? null}
              at={ticket.created_at}
              rejectedBefore={rejectedBefore}
            />
            {canDecideRequest(viewer, ticket.created_by) ? (
              <RequestDecision
                request={{
                  id: ticket.id,
                  ticketNo: ticket.ticket_no,
                  clientName: client?.client_name ?? null,
                }}
                engineers={engineers}
                rejected={approval === "rejected"}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{OWN_REQUEST}</p>
            )}
          </Section>

          <SiteCard site={siteFacts(client)} today={todayISO()} />
        </div>

        <PreviousVisits visits={visits} linkable hasSite={Boolean(client?.site_kind)} />

        {canDelete && <DeleteTicket id={ticket.id} />}
      </div>
    </Page>
  );
}

/** The office's "Delete ticket", confirmed first. */
function DeleteTicket({ id }: { id: string }) {
  return (
    <div className="flex justify-end">
      <ConfirmSubmit
        action={deleteTicket}
        fields={{ id }}
        triggerLabel="Delete ticket"
        triggerVariant="ghost"
        triggerClassName="text-destructive hover:text-destructive"
        title="Delete this service ticket?"
        description="This permanently removes the ticket and its service sheet. This cannot be undone."
        confirmLabel="Delete ticket"
        loadingText="Deleting…"
      />
    </div>
  );
}

/**
 * A coordinator's read-only view of a client's ticket: who is coming and when,
 * what was reported and what was found and done, the site, and the client's
 * earlier visits. No charges, no PDF, nothing to change — the service desk
 * runs the ticket.
 */
async function CoordinatorTicketDetail({
  id,
  error,
  profile,
}: {
  id: string;
  error?: string;
  profile: Pick<Profile, "role" | "roles">;
}) {
  const [ticket, visits] = await Promise.all([ticketsRepository.byId(id), siteHistory(id)]);
  // Not one of their clients' (or gone): indistinguishable from not found —
  // unless another role they hold would show it.
  if (!ticket) return ticketNotFound(profile, id);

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
        {(ticket.approval === "pending" || ticket.approval === "rejected") && (
          <DecisionNote
            approval={ticket.approval}
            by={site?.approval_by_name}
            at={ticket.approval_at}
            reason={ticket.rejection_reason}
          />
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-4">
            <Section
              title="Overview"
              actions={<TicketStatusBadge status={ticket.status} approval={ticket.approval} />}
            >
              <FieldGrid cols={2}>
                <Field
                  label="Engineer"
                  value={
                    <AssigneeLabel
                      name={site?.assignee_name}
                      status={ticket.status}
                      approval={ticket.approval}
                    />
                  }
                />
                <Field label="Visit date" value={formatDate(ticket.scheduled_date)} />
                <Field label="Service date" value={formatDate(ticket.service_date)} />
                <Field label="Raised" value={raisedLabel(ticket)} />
                {ticket.approval_at && ticket.approval !== "rejected" && (
                  <Field label="Approved" value={approvedLabel(ticket)} />
                )}
              </FieldGrid>
            </Section>

            <Section
              title={isApprovedTicket(ticket) ? "Complaint and findings" : "Complaint"}
              contentClassName="space-y-4"
            >
              <Field label="Complaint" value={ticket.nature_of_complaint} />
              {isApprovedTicket(ticket) && (
                <>
                  <Field label="Defects found" value={ticket.defects_found} />
                  <Field label="Action taken" value={ticket.action_taken} />
                </>
              )}
            </Section>
          </div>

          {/* Their own client: read-only — the office records the brands. */}
          <SiteCard site={siteFacts(site)} today={todayISO()} />
        </div>

        <PreviousVisits visits={visits} linkable hasSite={Boolean(site?.site_kind)} />

        {isApprovedTicket(ticket) && (
          <p className="text-sm text-muted-foreground">
            The service desk assigns the engineer and keeps this ticket up to date. You are
            notified when an engineer is assigned, when the visit is scheduled or moved, when
            work starts, is completed, cancelled or reopened, and when the engineer&apos;s
            findings are recorded. Ask the desk if anything needs to change.
          </p>
        )}
      </div>
    </Page>
  );
}

/** "12 Dec 2026, 10:30 by Rahul", or just the time when the name is unknown. */
function raisedLabel(ticket: ServiceTicket): string {
  const by = ticket.site?.created_by_name;
  return by ? `${formatDateTime(ticket.created_at)} by ${by}` : formatDateTime(ticket.created_at);
}

/** "22 Dec 2026, 10:30 by Shyam", or just the time when the name is unknown. */
function approvedLabel(ticket: ServiceTicket): string {
  const by = ticket.site?.approval_by_name;
  const at = formatDateTime(ticket.approval_at);
  return by ? `${at} by ${by}` : at;
}
