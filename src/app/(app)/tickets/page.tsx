import Link from "next/link";
import { Plus } from "lucide-react";
import { requireTicketRole } from "@/lib/auth";
import { equipmentRepository, profilesRepository, ticketsRepository } from "@/server/data";
import { parsePageParams } from "@/lib/pagination";
import { canManageTickets, isServiceEngineerRole } from "@/lib/domain/role";
import { brandsOf, type BrandStat } from "@/lib/domain/equipment";
import {
  ENGINEER_TICKET_SCOPES,
  parseEngineerScope,
} from "@/lib/domain/ticket-workflow";
import { nowEpochMs, todayISO } from "@/lib/format";
import { Page, PageHeader } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { TicketsTable } from "@/components/tickets-table";
import { EngineerTicketList } from "@/components/tickets/engineer-ticket-list";

export const metadata = { title: "Service Tickets" };

type SearchParams = Record<string, string | string[] | undefined>;

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const profile = await requireTicketRole();
  const sp = await searchParams;

  if (isServiceEngineerRole(profile.role)) return <EngineerTickets searchParams={sp} />;
  if (canManageTickets(profile.role)) {
    return <ManagerTickets searchParams={sp} viewerId={profile.id} />;
  }
  return <CoordinatorTickets searchParams={sp} />;
}

/** A service engineer's own worklist — RLS/engineer_tickets() scope it to them. */
async function EngineerTickets({ searchParams }: { searchParams: SearchParams }) {
  const scope = parseEngineerScope(
    Array.isArray(searchParams.show) ? searchParams.show[0] : searchParams.show,
  );
  const { statuses, sort, dir } = ENGINEER_TICKET_SCOPES[scope];
  const params = parsePageParams(searchParams, {
    filterKeys: ["type"],
    defaultSort: sort,
    defaultDir: dir,
  });
  const result = await ticketsRepository.pageForEngineer(params, statuses);

  return (
    <Page>
      <PageHeader
        title="My service tickets"
        description="Jobs assigned to you. Tap a ticket for site details, or start and complete work right from the list."
      />
      <EngineerTicketList
        result={result}
        scope={scope}
        q={params.q}
        today={todayISO()}
        now={nowEpochMs()}
      />
    </Page>
  );
}

/**
 * The service desk's list — the office and supervisors see every ticket, with
 * the charges and the engineer and plant-brand filters. A supervisor may be
 * sent on a job too: the engineer filter offers them "Assigned to me".
 */
async function ManagerTickets({
  searchParams,
  viewerId,
}: {
  searchParams: SearchParams;
  viewerId: string;
}) {
  const params = parsePageParams(searchParams, {
    filterKeys: ["type", "status", "engineer", "panel_brand", "inverter_brand"],
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  const [pageResult, engineers, brandStats] = await Promise.all([
    ticketsRepository.page(params),
    profilesRepository.ticketAssignees(),
    // The filters are a convenience: without the figures the list still works.
    equipmentRepository.brandStats().catch((error: unknown): BrandStat[] => {
      console.error("[tickets] brand figures unavailable:", error);
      return [];
    }),
  ]);

  return (
    <Page>
      <PageHeader
        title="Service Tickets"
        description="Maintenance, 6-month checks and ad-hoc service requests. Requests raised by coordinators arrive unassigned, for you to assign a service engineer or a supervisor."
      >
        <Button asChild className="h-10 md:h-8">
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> New Ticket
          </Link>
        </Button>
      </PageHeader>

      <TicketsTable
        tickets={pageResult.rows}
        engineers={engineers}
        viewerId={viewerId}
        brands={{
          panel: brandsOf(brandStats, "panel"),
          inverter: brandsOf(brandStats, "inverter"),
        }}
        now={nowEpochMs()}
        server={{
          total: pageResult.total,
          page: pageResult.page,
          pageSize: pageResult.pageSize,
        }}
      />
    </Page>
  );
}

/**
 * A coordinator's view: every ticket on their clients' projects (shared sales
 * included — the view's access filter), without the charges. They raise
 * requests; the service desk assigns and runs them.
 */
async function CoordinatorTickets({ searchParams }: { searchParams: SearchParams }) {
  const params = parsePageParams(searchParams, {
    filterKeys: ["type", "status"],
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  const pageResult = await ticketsRepository.page(params, { withCharges: false });

  return (
    <Page>
      <PageHeader
        title="Service Tickets"
        description="Service visits for your clients. Raise a ticket when a client reports a problem — the service desk assigns an engineer, and you are notified as the ticket moves and when the engineer's findings are recorded."
      >
        {/* Coordinators work on phones: a 40px tap target there. */}
        <Button asChild className="h-10 md:h-8">
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> Raise a ticket
          </Link>
        </Button>
      </PageHeader>

      <TicketsTable
        tickets={pageResult.rows}
        viewer="coordinator"
        now={nowEpochMs()}
        server={{
          total: pageResult.total,
          page: pageResult.page,
          pageSize: pageResult.pageSize,
        }}
      />
    </Page>
  );
}
