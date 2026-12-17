import Link from "next/link";
import { createTicket } from "../actions";
import { requireTicketRaiser } from "@/lib/auth";
import { profilesRepository, projectsRepository, ticketsRepository } from "@/server/data";
import {
  Page,
  PageHeader,
  Section,
  FormField,
  FormGrid,
  FormActions,
  FormError,
} from "@/components/layout";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/submit-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormSelect } from "@/components/form-select";
import { EngineerPicker } from "@/components/tickets/engineer-picker";
import { TOUCH_INPUT, TOUCH_SELECT } from "@/components/work-orders/touch";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { CANCELLATION } from "@/lib/domain/cancellation";
import { canManageTickets, isOfficeRole } from "@/lib/domain/role";
import type { ProjectOption } from "@/server/data/projects.repository";
import type { TicketType } from "@/lib/types";

export const metadata = { title: "New Service Ticket" };

const TICKET_TYPE_OPTIONS = (Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((t) => ({
  value: t,
  label: TICKET_TYPE_LABELS[t],
}));

/**
 * Raise a ticket. The service desk (office and supervisors) raises one with an
 * engineer and an optional visit date; a coordinator raises a request for one
 * of their own clients, which the desk then assigns.
 */
export default async function NewTicketPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; project_id?: string }>;
}) {
  const profile = await requireTicketRaiser();
  const { error, project_id } = await searchParams;

  if (!canManageTickets(profile.role)) {
    const projects = await ticketsRepository.projectOptions();
    return <RaiseRequestForm projects={projects} projectId={project_id} error={error} />;
  }

  const [projects, engineers] = await Promise.all([
    // The office picks from every project; a supervisor from the projects the
    // service desk can see (they cannot read the sales themselves).
    isOfficeRole(profile.role) ? projectsRepository.options() : ticketsRepository.projectOptions(),
    profilesRepository.serviceEngineers(),
  ]);
  const canCreate = projects.length > 0 && engineers.length > 0;

  return (
    <Page size="tight">
      <PageHeader
        title="New Service Ticket"
        description="Raise a routine 6-month check or an ad-hoc service request and assign it to a service engineer."
        backHref="/tickets"
      />

      <Section>
        <form action={createTicket} className="space-y-5">
          <FormError message={error} />

          <ProjectField
            projects={projects}
            projectId={project_id}
            emptyHint={
              // A supervisor cannot approve work orders: only the office can.
              isOfficeRole(profile.role)
                ? "No projects yet. Approve a work order first."
                : "No projects yet. They appear here once the office approves a sale."
            }
          />

          <FormGrid>
            <FormField label="Ticket type" htmlFor="ticket_type">
              <FormSelect
                id="ticket_type"
                name="ticket_type"
                defaultValue="routine_6m"
                options={TICKET_TYPE_OPTIONS}
              />
            </FormField>
            <FormField
              label="Scheduled date"
              htmlFor="scheduled_date"
              hint="Setting a visit date marks the ticket Scheduled."
            >
              <Input id="scheduled_date" name="scheduled_date" type="date" />
            </FormField>
          </FormGrid>

          <FormField
            label="Service engineer"
            htmlFor="assigned_to"
            required
            hint={
              engineers.length > 0
                ? "They are notified and the ticket appears on their phone."
                : undefined
            }
          >
            <EngineerPicker
              engineers={engineers}
              required
              canAddEngineer={isOfficeRole(profile.role)}
            />
          </FormField>

          <FormField
            label="Nature of complaint / reason"
            htmlFor="nature_of_complaint"
          >
            <Textarea
              id="nature_of_complaint"
              name="nature_of_complaint"
              rows={3}
              placeholder="Describe the issue or routine check scope…"
            />
          </FormField>

          <FormActions>
            <Button variant="outline" asChild>
              <Link href="/tickets">Cancel</Link>
            </Button>
            <SubmitButton loadingText="Creating…" disabled={!canCreate}>
              Create Ticket
            </SubmitButton>
          </FormActions>
        </form>
      </Section>
    </Page>
  );
}

/**
 * A coordinator's request: which client, what kind of visit, and what is
 * wrong. The service desk assigns the engineer and the date. Coordinators
 * raise these on a phone, so every control is a 40px tap target there.
 */
function RaiseRequestForm({
  projects,
  projectId,
  error,
}: {
  projects: ProjectOption[];
  projectId?: string;
  error?: string;
}) {
  const backHref = projectId ? `/projects/${projectId}` : "/tickets";
  return (
    <Page size="tight">
      <PageHeader
        title="Raise a service ticket"
        description="Tell the service desk what one of your clients needs. They assign an engineer, and you are notified as the ticket moves."
        backHref={backHref}
      />

      <Section>
        <form action={createTicket} className="space-y-5">
          <FormError message={error} />

          <ProjectField
            projects={projects}
            projectId={projectId}
            emptyHint="None of your clients has a project yet."
            required
            selectClassName={TOUCH_SELECT}
          />

          <FormField label="Ticket type" htmlFor="ticket_type">
            <FormSelect
              id="ticket_type"
              name="ticket_type"
              defaultValue="adhoc"
              options={TICKET_TYPE_OPTIONS}
              className={TOUCH_SELECT}
            />
          </FormField>

          <FormField
            label="What does the client need?"
            htmlFor="nature_of_complaint"
            required
          >
            <Textarea
              id="nature_of_complaint"
              name="nature_of_complaint"
              rows={4}
              required
              placeholder="For example: the inverter shows a grid fault since Monday."
            />
          </FormField>

          <FormActions>
            <Button variant="outline" className={TOUCH_INPUT} asChild>
              <Link href={backHref}>Cancel</Link>
            </Button>
            <SubmitButton
              loadingText="Raising…"
              disabled={projects.length === 0}
              className={TOUCH_INPUT}
            >
              Raise ticket
            </SubmitButton>
          </FormActions>
        </form>
      </Section>
    </Page>
  );
}

function ProjectField({
  projects,
  projectId,
  emptyHint,
  required = false,
  selectClassName,
}: {
  projects: ProjectOption[];
  projectId?: string;
  emptyHint: string;
  required?: boolean;
  /** The picker's size (the coordinators' form is sized for a phone). */
  selectClassName?: string;
}) {
  return (
    <FormField
      label="Project / Site"
      htmlFor="project_id"
      required={required}
      hint={projects.length === 0 ? emptyHint : undefined}
    >
      <FormSelect
        id="project_id"
        name="project_id"
        defaultValue={projectId}
        placeholder="Select a project"
        required={required}
        className={selectClassName}
        // plant_capacity is the plan label: a capacity, or what a custom
        // plan sold. A cancelled or refunded project says so.
        options={projects.map((p) => ({
          value: p.id,
          label: `${p.client_name} — ${p.plant_capacity}${
            p.cancellation ? ` (${CANCELLATION[p.cancellation].label})` : ""
          }`,
        }))}
      />
    </FormField>
  );
}
