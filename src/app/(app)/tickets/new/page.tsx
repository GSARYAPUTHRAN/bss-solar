import { requireTicketRaiser } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import type { TicketSiteRef } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
import { Page, PageHeader, Section } from "@/components/layout";
import { NewTicketForm } from "@/components/tickets/new-ticket-form";
import { RequestTicketForm } from "@/components/tickets/request-ticket-form";
import { canManageTickets, isOfficeRole } from "@/lib/domain/role";
import { siteForQuery } from "@/lib/domain/service-plant";
import { todayISO } from "@/lib/format";

export const metadata = { title: "New Service Ticket" };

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
 * one of their own clients, which the desk approves and then assigns.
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
        profilesRepository.ticketAssignees(),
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
    const backHref = project_id ? `/projects/${encodeURIComponent(project_id)}` : "/tickets";
    return (
      <Page size="tight">
        <PageHeader
          title="Raise a service ticket"
          description="Say which client and what the complaint is. It goes to the supervisor for approval first, then an engineer is sent. You are notified either way."
          backHref={backHref}
        />
        <Section>
          <RequestTicketForm
            sites={listed}
            truncated={truncated}
            initialSite={initialSite}
            initialQuery={query}
            backHref={backHref}
          />
        </Section>
      </Page>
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
