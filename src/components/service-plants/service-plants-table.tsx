"use client";

import Link from "next/link";
import { Plus, SearchX, SunMedium } from "lucide-react";
import { ServerDataTable } from "@/components/data-table";
import type { ColumnDef, FilterDef, SearchDef } from "@/components/data-table";
import { EmptyState } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  SERVICE_PLANTS_PATH,
  installerLabel,
  servicePlantPath,
} from "@/lib/domain/service-plant";
import { formatDate } from "@/lib/format";
import { SITE_SEARCH, matchesSearch, searchHref } from "@/lib/search";
import type { ServicePlantListRow } from "@/lib/types";

/** The list's ticket filter (`?tickets=`), as the repository reads it. */
export const PLANT_TICKET_FILTER_OPTIONS = [
  { value: "all", label: "All plants" },
  { value: "open", label: "With an open ticket" },
  { value: "none", label: "No tickets yet" },
] as const;

const FROM_MD = "hidden md:table-cell";

/** What the client is known by besides the name: the consumer number, else the phone. */
function clientKey(p: ServicePlantListRow): string | null {
  return p.consumer_number ?? p.client_phone ?? null;
}

function TicketsCell({ plant: p }: { plant: ServicePlantListRow }) {
  if (p.tickets_total === 0) return <span className="text-muted-foreground">None yet</span>;
  return (
    <span className="whitespace-nowrap">
      {p.tickets_total}
      {p.open_tickets > 0 && (
        <Badge variant="outline" className="ml-2 border-amber-300 font-normal text-amber-800 dark:text-amber-300">
          {p.open_tickets} open
        </Badge>
      )}
    </span>
  );
}

/**
 * The service desk's list of plants BSS services but did not install: who,
 * how to find them, who installed the plant, and their tickets. Searched,
 * filtered, sorted and paged on the server (`servicePlantsRepository.page`).
 */
export function ServicePlantsTable({
  plants,
  server,
}: {
  plants: ServicePlantListRow[];
  server: { total: number; page: number; pageSize: number };
}) {
  const columns: ColumnDef<ServicePlantListRow>[] = [
    {
      id: "client",
      header: "Client",
      sortable: true,
      sortKey: "client_name",
      sortAccessor: (p) => p.client_name,
      cell: (p) => {
        const key = clientKey(p);
        return (
          <div className="min-w-0 whitespace-normal">
            <span className="font-medium break-words hover:underline">{p.client_name}</span>
            {key && <p className="break-words text-xs text-muted-foreground">{key}</p>}
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground md:hidden">
              {p.plant_capacity && <span>{p.plant_capacity}</span>}
              <TicketsCell plant={p} />
            </div>
          </div>
        );
      },
    },
    {
      id: "plant",
      header: "Plant",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (p) => (
        <>
          {p.plant_capacity ?? "—"}
          {p.kseb_section && (
            <div className="text-xs text-muted-foreground">{p.kseb_section}</div>
          )}
        </>
      ),
    },
    {
      id: "installer",
      header: "Installed by",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (p) => installerLabel(p.installer),
    },
    {
      id: "tickets",
      header: "Tickets",
      sortable: true,
      sortKey: "open_tickets",
      sortAccessor: (p) => p.open_tickets,
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (p) => <TicketsCell plant={p} />,
    },
    {
      id: "last_visit",
      header: "Last visit",
      sortable: true,
      sortKey: "last_visit_on",
      sortAccessor: (p) => p.last_visit_on ?? "",
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (p) => formatDate(p.last_visit_on),
    },
    {
      id: "recorded",
      header: "Recorded",
      sortable: true,
      sortKey: "created_at",
      sortAccessor: (p) => p.created_at,
      className: FROM_MD,
      headerClassName: FROM_MD,
      cell: (p) => formatDate(p.created_at),
    },
  ];

  const filters: FilterDef<ServicePlantListRow>[] = [
    {
      id: "tickets",
      placeholder: "Tickets",
      widthClass: "sm:w-52",
      options: [...PLANT_TICKET_FILTER_OPTIONS],
      predicate: (p, v) => (v === "open" ? p.open_tickets > 0 : p.tickets_total === 0),
    },
  ];

  const search: SearchDef<ServicePlantListRow> = {
    placeholder: SITE_SEARCH.placeholder,
    predicate: (p, q) => matchesSearch(p, q, SITE_SEARCH),
    noMatches: (q) => (
      <EmptyState
        icon={SearchX}
        title={`No plants match “${q}”`}
        description="Search by name, phone, address or consumer no. A BSS client is under BSS projects. A plant not on record yet? Record it."
        action={
          <Button asChild className="h-10 max-w-full md:h-8">
            <Link href={searchHref(`${SERVICE_PLANTS_PATH}/new`, q)}>
              <Plus className="mr-2 h-4 w-4" />
              <span className="truncate">Record a plant for “{q}”</span>
            </Link>
          </Button>
        }
      />
    ),
  };

  return (
    <ServerDataTable
      rows={plants}
      total={server.total}
      page={server.page}
      pageSize={server.pageSize}
      columns={columns}
      filters={filters}
      search={search}
      noun="plants"
      emptyMessage="No plants found."
      emptyState={
        <EmptyState
          icon={SunMedium}
          title="No service-only plants yet"
          description="When a client whose plant BSS did not install asks for a service, record the plant here — or while raising their ticket."
          action={
            <Button asChild className="h-10 md:h-8">
              <Link href={`${SERVICE_PLANTS_PATH}/new`}>
                <Plus className="mr-2 h-4 w-4" /> Record a plant
              </Link>
            </Button>
          }
        />
      }
      defaultSort={{ key: "created_at", asc: false }}
      getRowHref={(p) => servicePlantPath(p.id)}
    />
  );
}
