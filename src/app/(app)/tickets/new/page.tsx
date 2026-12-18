import Link from "next/link";
import { createTicket } from "../actions";
import { requireTicketRaiser } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import type { TicketSiteRef } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
import {
  Page,
  PageHeader,
  Section,
  FormField,
  FormActions,
  FormError,
} from "@/components/layout";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { FormSelect } from "@/components/form-select";
import { NewTicketForm } from "@/components/tickets/new-ticket-form";
import { SitePicker } from "@/components/tickets/site-picker";
import { TOUCH_INPUT, TOUCH_SELECT } from "@/components/work-orders/touch";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import { canManageTickets, isOfficeRole } from "@/lib/domain/role";
import { siteForQuery } from "@/lib/domain/service-plant";
import { todayISO } from "@/lib/format";
import type { SiteOption, TicketType } from "@/lib/types";

export const metadata = { title: "New Service Ticket" };

const TICKET_TYPE_OPTIONS = (Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((t) => ({
  value: t,
  label: TICKET_TYPE_LABELS[t],
}));

type SearchParams = {
  error?: string;
  project_id?: string;
  service_plant_id?: string;
  q?: string;
};

/**
 * Raise a ticket. The service desk (office and supervisors) raises one for a
 * BSS project or a service-only plant — picked, or recorded on the spot — with
 * an engineer and an optional visit date; a coordinator raises a request for
 * one of their own clients, which the desk then assigns.
 *
 * Both search one site picker (`ticket_site_options`: each viewer only what
 * they may raise a ticket for). `?project_id=` / `?service_plant_id=` start it
 * with that site picked — looked up by id, so a site past the end of the list
 * still is; `?q=` with what was searched for elsewhere (picked when it names
 * one site).
 */
export default async function NewTicketPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const profile = await requireTicketRaiser();
  const { error, project_id, service_plant_id, q } = await searchParams;
  const manager = canManageTickets(profile.role);

  // A coordinator raises tickets for their projects only.
  const wanted: TicketSiteRef | null = project_id
    ? { kind: "project", id: project_id }
    : manager && service_plant_id
      ? { kind: "service_plant", id: service_plant_id }
      : null;

  // The service desk's form also lists the engineers and brand suggestions:
  // asked for together with the sites, not after them.
  const deskReads = manager
    ? Promise.all([
        profilesRepository.serviceEngineers(),
        // Brand suggestions for a plant recorded here (the form opens without them).
        knownBrands(),
      ])
    : null;
  const [{ sites, truncated }, preselected, desk] = await Promise.all([
    // The service desk's sites are every project and plant (two pages, asked
    // for together); a coordinator's, their own clients.
    ticketsRepository.siteOptions({ pagesAtOnce: manager ? 2 : 1 }),
    wanted ? ticketsRepository.siteOption(wanted) : Promise.resolve(null),
    deskReads,
  ]);
  const listed =
    preselected && !sites.some((s) => s.kind === preselected.kind && s.id === preselected.id)
      ? [preselected, ...sites]
      : sites;
  const query = q?.trim() ?? "";
  const initialSite = preselected ?? siteForQuery(listed, query);

  if (!manager || !desk) {
    return (
      <RaiseRequestForm
        sites={listed}
        truncated={truncated}
        initialSite={initialSite}
        initialQuery={query}
        projectId={project_id}
        error={error}
      />
    );
  }

  const [engineers, suggestions] = desk;

  return (
    <Page size="tight">
      <PageHeader
        title="New Service Ticket"
        description="Raise a routine 6-month check or an ad-hoc service request for a BSS project or a plant BSS did not install, and assign it to a service engineer."
        backHref="/tickets"
      />

      <Section>
        <NewTicketForm
          sites={listed}
          truncated={truncated}
          initialSite={initialSite}
          initialQuery={query}
          engineers={engineers}
          canAddEngineer={isOfficeRole(profile.role)}
          suggestions={suggestions}
          today={todayISO()}
          error={error}
        />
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
  sites,
  truncated,
  initialSite,
  initialQuery,
  projectId,
  error,
}: {
  sites: readonly SiteOption[];
  truncated: boolean;
  initialSite: SiteOption | null;
  initialQuery: string;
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

          <FormField
            label="Project / Site"
            htmlFor="site"
            required
            hint={sites.length === 0 ? "None of your clients has a project yet." : undefined}
          >
            <SitePicker
              id="site"
              sites={sites}
              defaultValue={initialSite}
              truncated={truncated}
              initialQuery={initialQuery}
              required
              placeholder="Choose your client"
              searchLabel="Search your clients"
              noun="client"
            />
          </FormField>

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
              disabled={sites.length === 0}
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
