"use client";

import Link from "next/link";
import { Plus, SearchX, Wrench } from "lucide-react";
import { DataTable, RowLink, ServerDataTable } from "@/components/data-table";
import type { ColumnDef, FilterDef, SearchDef } from "@/components/data-table";
import { EmptyState } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TicketStatusBadge } from "@/components/status-badges";
import { InPlaceBody, InPlaceScope } from "@/components/layout/in-place";
import { AssigneeLabel } from "@/components/tickets/assignee-label";
import { QuickFilters } from "@/components/tickets/quick-filters";
import { TicketAge } from "@/components/tickets/ticket-age";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import {
  EQUIPMENT_BRAND_LABELS,
  UNRECORDED_BRAND_FILTER,
  UNRECORDED_BRAND_LABEL,
} from "@/lib/domain/equipment";
import { TICKET_STATUS, statusOptions } from "@/lib/domain/status";
import {
  REJECTED_FILTER,
  REQUEST_FILTER_OPTIONS,
  WAITING_FILTER,
  isApprovedTicket,
  isRejectedRequest,
  isWaitingRequest,
} from "@/lib/domain/ticket-approval";
import { UNASSIGNED_ENGINEER_FILTER, isActiveTicket } from "@/lib/domain/ticket-workflow";
import { formatCurrency, formatDate } from "@/lib/format";
import { TICKET_SEARCH, matchesSearch, searchHref } from "@/lib/search";
import { ticketAssigneeLabel, type TicketAssignee } from "@/lib/domain/role";
import type { TicketListRow, TicketType } from "@/lib/types";

/** The list's "Age" sort (`?sort=age`): youngest first ascending. */
const AGE_SORT = "age";

// Secondary columns step aside on phones; the ticket cell carries a compact
// summary there instead, so the status and age show without sideways scrolling.
const FROM_MD = "hidden md:table-cell";

/** How long the ticket has waited, or how long it took to close. */
function AgeChip({ ticket: t, now }: { ticket: TicketListRow; now: number }) {
  return (
    <TicketAge
      ticket={{
        status: t.status,
        createdAt: t.created_at,
        closedAt: t.closed_at,
        serviceDate: t.service_date,
        approval: t.approval,
      }}
      now={now}
      className="whitespace-nowrap"
    />
  );
}

/**
 * What the client is known by besides the name — the consumer number, else the
 * phone — so a search by either shows why the row matched.
 */
function clientKey(t: TicketListRow): string | null {
  return t.consumer_number ?? t.client_phone ?? null;
}

/** Why a request was rejected, under its badge; nothing for any other ticket. */
function RejectionReason({ ticket: t }: { ticket: TicketListRow }) {
  if (t.approval !== "rejected" || !t.rejection_reason) return null;
  return (
    <p className="line-clamp-2 max-w-64 break-words whitespace-normal text-xs text-muted-foreground">
      {t.rejection_reason}
    </p>
  );
}

/**
 * The ticket on a phone: the client, the kind of visit and who holds it, then
 * its status and age — what the hidden columns say on a wider screen.
 */
function MobileSummary({ ticket: t, now }: { ticket: TicketListRow; now: number }) {
  const key = clientKey(t);
  return (
    <div className="mt-1 space-y-1.5 whitespace-normal md:hidden">
      <p className="break-words text-sm">{t.client_name ?? "No project linked"}</p>
      {key && <p className="break-words text-xs text-muted-foreground">{key}</p>}
      <p className="break-words text-xs text-muted-foreground">
        {TICKET_TYPE_LABELS[t.ticket_type]} ·{" "}
        <AssigneeLabel name={t.assignee_name} status={t.status} approval={t.approval} />
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TicketStatusBadge status={t.status} approval={t.approval} />
        <AgeChip ticket={t} now={now} />
      </div>
      <RejectionReason ticket={t} />
    </div>
  );
}

/**
 * The engineer filter's people: the viewer first as "Assigned to me" when
 * tickets may be assigned to them, then everyone else by name, a supervisor
 * who is not an engineer marked as one.
 */
export function engineerOptions(
  engineers: readonly TicketAssignee[],
  viewerId?: string,
): { value: string; label: string }[] {
  const me = engineers.find((e) => e.id === viewerId);
  return [
    ...(me ? [{ value: me.id, label: "Assigned to me" }] : []),
    ...engineers
      .filter((e) => e !== me)
      .map((e) => ({ value: e.id, label: ticketAssigneeLabel(e) })),
  ];
}

/**
 * The ticket list for everyone but engineers (they get their own worklist).
 *
 *   manager      the office and supervisors: every ticket, the charges, the
 *                engineer and brand filters, "New ticket".
 *   coordinator  their clients' tickets, their requests waiting or rejected
 *                among them: no charges and no engineer filter;
 *                "Raise a ticket".
 *
 * `now` is the server's time (epoch ms) for the live age column. `viewerId`:
 * the signed-in person — when tickets may be assigned to them (a supervisor),
 * the engineer filter offers "Assigned to me" first, and so do the quick
 * filters above the desk's list.
 */
export function TicketsTable({
  tickets,
  engineers = [],
  brands = { panel: [], inverter: [] },
  viewer = "manager",
  now,
  server,
  viewerId,
}: {
  tickets: TicketListRow[];
  engineers?: TicketAssignee[];
  /** The panel and inverter brands on record, for the managers' filters. */
  brands?: { panel: readonly string[]; inverter: readonly string[] };
  viewer?: "manager" | "coordinator";
  now: number;
  server?: { total: number; page: number; pageSize: number };
  viewerId?: string;
}) {
  const manager = viewer === "manager";
  const columns: ColumnDef<TicketListRow>[] = [
    {
      id: "ticket_no",
      header: "Ticket No.",
      sortable: true,
      sortKey: "ticket_no",
      sortAccessor: (t) => t.ticket_no ?? "",
      cell: (t) => (
        <div className="min-w-0">
          <RowLink href={`/tickets/${t.id}`}>{t.ticket_no ?? t.id.slice(0, 8)}</RowLink>
          <MobileSummary ticket={t} now={now} />
        </div>
      ),
    },
    {
      id: "client",
      header: "Client",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => {
        const key = clientKey(t);
        return (
          <>
            {t.client_name ?? "—"}
            {key && <div className="text-xs text-muted-foreground">{key}</div>}
          </>
        );
      },
    },
    {
      id: "engineer",
      header: "Engineer",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => <AssigneeLabel name={t.assignee_name} status={t.status} approval={t.approval} />,
    },
    {
      id: "type",
      header: "Type",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => (
        <Badge variant="outline" className="font-normal">
          {TICKET_TYPE_LABELS[t.ticket_type]}
        </Badge>
      ),
    },
    {
      id: "scheduled",
      header: "Visit date",
      sortable: true,
      sortKey: "scheduled_date",
      sortAccessor: (t) => t.scheduled_date ?? "",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => formatDate(t.scheduled_date),
    },
    {
      id: "age",
      header: "Age",
      sortable: true,
      sortKey: AGE_SORT,
      // Older first is the larger age: sort by the raise time, reversed.
      sortAccessor: (t) => -new Date(t.created_at).getTime(),
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => <AgeChip ticket={t} now={now} />,
    },
    {
      id: "total",
      header: "Total",
      sortable: true,
      sortKey: "total",
      sortAccessor: (t) => Number(t.total ?? 0),
      className: `${FROM_MD} text-right tabular-nums`,
      headerClassName: `${FROM_MD} text-right`,
      // A client's service charges are the office's business.
      hidden: !manager,
      cell: (t) => formatCurrency(t.total),
    },
    {
      id: "status",
      header: "Status",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (t) => (
        <div className="space-y-1">
          <TicketStatusBadge status={t.status} approval={t.approval} />
          <RejectionReason ticket={t} />
        </div>
      ),
    },
  ];

  const brandFilter = (column: "panel_brand" | "inverter_brand"): FilterDef<TicketListRow> => {
    const kind = column === "panel_brand" ? "panel" : "inverter";
    return {
      id: column,
      placeholder: EQUIPMENT_BRAND_LABELS[kind],
      column,
      widthClass: "sm:w-48",
      hidden: !manager,
      options: [
        { value: "all", label: `All ${kind} brands` },
        ...brands[kind].map((brand) => ({ value: brand, label: brand })),
        { value: UNRECORDED_BRAND_FILTER, label: UNRECORDED_BRAND_LABEL },
      ],
      predicate: (t, v) => (v === UNRECORDED_BRAND_FILTER ? t[column] === null : t[column] === v),
    };
  };

  const filters: FilterDef<TicketListRow>[] = [
    {
      id: "type",
      placeholder: "Type",
      column: "ticket_type",
      widthClass: "sm:w-48",
      options: [
        { value: "all", label: "All types" },
        ...(Object.keys(TICKET_TYPE_LABELS) as TicketType[]).map((t) => ({
          value: t,
          label: TICKET_TYPE_LABELS[t],
        })),
      ],
      predicate: (t, v) => t.ticket_type === v,
    },
    {
      id: "status",
      placeholder: "Status",
      column: "status",
      options: [
        { value: "all", label: "All statuses" },
        ...statusOptions(TICKET_STATUS),
        ...REQUEST_FILTER_OPTIONS,
      ],
      predicate: (t, v) =>
        v === WAITING_FILTER
          ? isWaitingRequest(t)
          : v === REJECTED_FILTER
            ? isRejectedRequest(t)
            : isApprovedTicket(t) && t.status === v,
    },
    {
      id: "engineer",
      placeholder: "Engineer",
      column: "assigned_to",
      widthClass: "sm:w-52",
      hidden: !manager,
      options: [
        { value: "all", label: "All engineers" },
        { value: UNASSIGNED_ENGINEER_FILTER, label: "Unassigned" },
        ...engineerOptions(engineers, viewerId),
      ],
      predicate: (t, v) =>
        v === UNASSIGNED_ENGINEER_FILTER
          ? t.assigned_to === null && isActiveTicket(t.status)
          : t.assigned_to === v,
    },
    brandFilter("panel_brand"),
    brandFilter("inverter_brand"),
  ];

  // The repository searches the server list with the same spec.
  const search: SearchDef<TicketListRow> = {
    placeholder: TICKET_SEARCH.placeholder,
    predicate: (t, q) => matchesSearch(t, q, TICKET_SEARCH),
    // A caller the list does not know yet is a new complaint: raise it from
    // here, the search carried to the form's site picker.
    noMatches: (q) => (
      <EmptyState
        icon={SearchX}
        title={`No tickets match “${q}”`}
        description={`Search by ticket no., client, phone or consumer no. ${
          manager ? "A new complaint?" : "A new problem for your client?"
        } Raise a ticket for it.`}
        action={
          <Button asChild className="h-11 max-w-full md:h-8">
            <Link href={searchHref("/tickets/new", q)}>
              <Plus className="mr-2 h-4 w-4" />
              <span className="truncate">Raise a ticket for “{q}”</span>
            </Link>
          </Button>
        }
      />
    ),
  };

  const emptyState = manager ? (
    <EmptyState
      icon={Wrench}
      title="No service tickets yet"
      description="Raise a routine 6-month check or an ad-hoc service request and assign it to a service engineer."
      action={
        <Button asChild className="h-11 md:h-8">
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> New ticket
          </Link>
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={Wrench}
      title="No service tickets for your clients yet"
      description="When one of your clients reports a problem, raise a ticket. A supervisor approves it before an engineer is sent."
      action={
        <Button asChild className="h-11 md:h-8">
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> Raise a ticket
          </Link>
        </Button>
      }
    />
  );

  if (server) {
    const table = (
      <ServerDataTable
        rows={tickets}
        total={server.total}
        page={server.page}
        pageSize={server.pageSize}
        columns={columns}
        filters={filters}
        search={search}
        foldFilters
        noun="tickets"
        emptyMessage="No tickets found."
        emptyState={emptyState}
        defaultSort={{ key: "created_at", asc: false }}
        getRowHref={(t) => `/tickets/${t.id}`}
      />
    );
    if (!manager) return table;
    return (
      <InPlaceScope>
        <div className="space-y-3">
          <QuickFilters me={engineers.find((e) => e.id === viewerId)?.id} />
          <InPlaceBody>{table}</InPlaceBody>
        </div>
      </InPlaceScope>
    );
  }

  return (
    <DataTable
      data={tickets}
      columns={columns}
      filters={filters}
      search={search}
      foldFilters
      noun="tickets"
      emptyMessage="No tickets found."
      emptyState={emptyState}
      getRowHref={(t) => `/tickets/${t.id}`}
    />
  );
}
