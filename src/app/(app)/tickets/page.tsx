import Link from "next/link";
import { Plus, ShieldCheck } from "lucide-react";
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
import { WaitingRequests } from "@/components/tickets/waiting-requests";
import type { WaitingRequest } from "@/lib/domain/ticket-approval";
import type { Profile } from "@/lib/types";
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
    return <ManagerTickets searchParams={sp} viewer={profile} />;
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
 * the charges and the engineer and plant-brand filters, under the coordinators'
 * requests that need approval. Someone looking for a ticket (a search, a
 * filter, a later page) gets one line about the requests instead of the cards.
 * A supervisor may be sent on a job too: the engineer filter offers them
 * "Assigned to me".
 */
async function ManagerTickets({
  searchParams,
  viewer,
}: {
  searchParams: SearchParams;
  viewer: Pick<Profile, "id" | "role">;
}) {
  const params = parsePageParams(searchParams, {
    filterKeys: ["type", "status", "engineer", "panel_brand", "inverter_brand"],
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  const [pageResult, waiting, engineers, brandStats] = await Promise.all([
    ticketsRepository.page(params),
    // Failing to read them is said on the page; the tickets are still listed.
    ticketsRepository.waitingRequests().catch((error: unknown): WaitingRequest[] | null => {
      console.error("[tickets] waiting requests unavailable:", error);
      return null;
    }),
    profilesRepository.ticketAssignees(),
    // The filters are a convenience: without the figures the list still works.
    equipmentRepository.brandStats().catch((error: unknown): BrandStat[] => {
      console.error("[tickets] brand figures unavailable:", error);
      return [];
    }),
  ]);

  const looking =
    params.page > 1 || Boolean(params.q) || Object.values(params.filters).some(Boolean);

  return (
    <Page>
      <PageHeader
        title="Service Tickets"
        description="Maintenance, 6-month checks and ad-hoc service visits. A coordinator's request needs your approval before an engineer is sent."
      >
        <Button asChild className="h-10 md:h-8">
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> New Ticket
          </Link>
        </Button>
      </PageHeader>

      {looking && waiting !== null ? (
        waiting.length > 0 && (
          <Link
            href="/tickets"
            className="flex min-h-11 items-center gap-2 rounded-md bg-amber-50 px-3 text-sm font-medium text-amber-900 underline-offset-4 hover:underline dark:bg-amber-500/10 dark:text-amber-200"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
            {waiting.length === 1
              ? "1 request needs approval"
              : `${waiting.length} requests need approval`}
          </Link>
        )
      ) : (
        <WaitingRequests
          requests={waiting}
          engineers={engineers}
          viewer={viewer}
          now={nowEpochMs()}
        />
      )}

      <TicketsTable
        tickets={pageResult.rows}
        engineers={engineers}
        viewerId={viewer.id}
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
 * included — the view's access filter), without the charges, and the requests
 * that are waiting for approval or were rejected, with the reason. The service
 * desk approves, assigns and runs them.
 */
async function CoordinatorTickets({ searchParams }: { searchParams: SearchParams }) {
  const params = parsePageParams(searchParams, {
    filterKeys: ["type", "status"],
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  const pageResult = await ticketsRepository.page(params, {
    withCharges: false,
    withRequests: true,
  });

  return (
    <Page>
      <PageHeader
        title="Service Tickets"
        description="Service visits for your clients. Raise a ticket when a client reports a problem. A supervisor approves it, then an engineer is sent. You are notified at each step."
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
