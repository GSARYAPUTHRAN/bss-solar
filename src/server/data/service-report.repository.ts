import { createClient } from "@/lib/supabase/server";
import { RANGE_NOT_SATISFIABLE } from "@/lib/pagination";
import type { ServiceEngineerRef, ServiceTicketFact } from "@/lib/domain/service-report";
import { TICKET_ASSIGNEE_ROLES, holdsRole } from "@/lib/domain/role";
import type { TicketStatus, TicketType, UserRole } from "@/lib/types";

/**
 * Data access for the Services report: every service ticket (with its
 * customer, assignee and the plant's brands) and everyone who may hold one. It
 * fetches and maps types only — the counting lives in
 * lib/domain/service-report.ts.
 *
 * Runs as the signed-in office user or supervisor, who read every ticket
 * through `service_tickets_list` (a definer view: supervisors cannot read the
 * sales tables the names and brands come from). A failed read throws: a report
 * with some tickets missing would show wrong numbers as if they were right.
 *
 * Imported by path, not through `index.ts`: only the Services report uses it.
 */

/** PostgREST answers at most this many rows per request (`max_rows`). */
export const PAGE_SIZE = 1000;

/** Only what the report reads. */
const TICKET_COLUMNS = `id, ticket_no, ticket_type, status, assigned_to, assignee_name,
  scheduled_date, service_date, total, created_at, updated_at,
  project_id, site_kind, client_name, consumer_number, panel_brand, inverter_brand`;

interface TicketRow {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  assigned_to: string | null;
  assignee_name: string | null;
  scheduled_date: string | null;
  service_date: string | null;
  total: number | string | null;
  created_at: string;
  updated_at: string;
  project_id: string | null;
  site_kind: string | null;
  client_name: string | null;
  consumer_number: string | null;
  panel_brand: string | null;
  inverter_brand: string | null;
}

interface PageReply<T> {
  data: T[] | null;
  error: { code?: string; message: string } | null;
}

/**
 * Every row of a query, a page at a time. `page(from, to)` must order by a
 * unique column, or rows could repeat or go missing between pages. A short page
 * is the last; so is a range past the end (PostgREST may answer that with 416
 * instead of an empty page when the rows run out exactly at a page boundary).
 */
export async function fetchAllPages<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<PageReply<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) {
      if (from > 0 && error.code === RANGE_NOT_SATISFIABLE) return rows;
      throw new Error(`Could not load ${what}: ${error.message}`);
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

/** numeric may arrive as a string; anything unreadable is no amount. */
function amount(value: number | string | null): number | null {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toTicketFact(row: TicketRow): ServiceTicketFact {
  return {
    id: row.id,
    ticketNo: row.ticket_no,
    ticketType: row.ticket_type,
    status: row.status,
    engineerId: row.assigned_to,
    engineerName: row.assignee_name,
    clientName: row.client_name,
    projectId: row.project_id,
    siteKind:
      row.site_kind === "project" || row.site_kind === "service_plant" ? row.site_kind : null,
    consumerNumber: row.consumer_number,
    panelBrand: row.panel_brand,
    inverterBrand: row.inverter_brand,
    scheduledDate: row.scheduled_date,
    serviceDate: row.service_date,
    total: amount(row.total),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const serviceReportRepository = {
  /** Every approved service ticket, whatever its status or date. */
  async tickets(): Promise<ServiceTicketFact[]> {
    const supabase = await createClient();
    const rows = await fetchAllPages<TicketRow>("service tickets", async (from, to) => {
      const { data, error } = await supabase
        .from("service_tickets_list")
        .select(TICKET_COLUMNS)
        // A coordinator's request that waits or was rejected is not a service job.
        .eq("approval", "approved")
        .order("id", { ascending: true })
        .range(from, to);
      return { data: data as unknown as TicketRow[] | null, error };
    });
    return rows.map(toTicketFact);
  },

  /**
   * Every account that may hold tickets now — the service engineer or the
   * supervisor role — whichever role they work in; a supervisor who is not
   * also an engineer is marked.
   */
  async engineers(): Promise<ServiceEngineerRef[]> {
    const supabase = await createClient();
    const rows = await fetchAllPages<{ id: string; full_name: string; roles: UserRole[] }>(
      "service engineers",
      async (from, to) => {
        const { data, error } = await supabase
          .from("profiles")
          .select("id, full_name, roles")
          .overlaps("roles", TICKET_ASSIGNEE_ROLES)
          .order("id", { ascending: true })
          .range(from, to);
        return { data, error };
      },
    );
    return rows.map((row) =>
      holdsRole(row.roles, "service_engineer")
        ? { id: row.id, name: row.full_name }
        : { id: row.id, name: row.full_name, supervisor: true },
    );
  },
};
