import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/lib/supabase/database.types";
import { brandFilterPattern, UNRECORDED_BRAND_FILTER } from "@/lib/domain/equipment";
import {
  fetchCountedPage,
  rangeFor,
  type PageParams,
  type PageResult,
} from "@/lib/pagination";
import { ENGINEER_TICKET_SEARCH, TICKET_SEARCH, searchFilter } from "@/lib/search";
import {
  UNASSIGNED_ENGINEER_FILTER,
  isTicketStatus,
  type TicketFindings,
} from "@/lib/domain/ticket-workflow";
import type {
  EngineerTicketRow,
  MpptReading,
  ServiceTicket,
  SpvStringReading,
  TicketListRow,
  TicketSite,
  TicketStatus,
  TicketType,
} from "@/lib/types";
import type { ProjectOption } from "./projects.repository";

// The jsonb reading columns are typed as `Json` by the generated schema; the
// app models them as structured arrays, so cast explicitly at this boundary.
type TicketRowUpdate = Database["public"]["Tables"]["service_tickets"]["Update"];

const TICKET_SORT_COLUMNS = new Set([
  "created_at",
  "scheduled_date",
  "total",
  "client_name",
  "ticket_no",
]);

/**
 * The list's "Age" column sorts by `?sort=age`: youngest first ascending, so
 * it orders by created_at the other way round.
 */
export const TICKET_AGE_SORT = "age";

/** Every list column but the charges, for a viewer who must not see them. */
const LIST_COLUMNS_WITHOUT_CHARGES = [
  "id",
  "ticket_no",
  "ticket_type",
  "status",
  "scheduled_date",
  "service_date",
  "created_at",
  "project_id",
  "client_name",
  "assigned_to",
  "assignee_name",
  "updated_at",
  "closed_at",
  "created_by",
  "created_by_name",
  "client_phone",
  "address",
  "plant_capacity",
  "consumer_number",
  "kseb_section",
  "panel_brand",
  "inverter_brand",
].join(", ");

/** What a ticket's detail page reads from the list view (see `byId`). */
const SITE_COLUMNS =
  "project_id, assigned_to, client_name, client_phone, address, plant_capacity, consumer_number, kseb_section, panel_brand, inverter_brand, assignee_name, created_by_name";

/** PostgREST answers at most this many rows per request (`max_rows`). */
const TICKET_PROJECT_OPTIONS_LIMIT = 1000;

export interface TicketPageOptions {
  /**
   * Include the ticket total. False for coordinators: a client's service
   * charges are the office's business (they read as null).
   */
  withCharges?: boolean;
}

const ENGINEER_SORT_COLUMNS = new Set([
  "created_at",
  "scheduled_date",
  "service_date",
  "client_name",
  "ticket_no",
]);

/** What actions need to know about a ticket before changing it. */
export type TicketSummary = Pick<
  TicketListRow,
  | "id"
  | "ticket_no"
  | "status"
  | "scheduled_date"
  | "client_name"
  | "assigned_to"
  | "assignee_name"
  | "project_id"
>;

type SiteRow = TicketSite & { project_id: string | null; assigned_to: string | null };

/**
 * The ticket row joined to what the list view knows about it. The view reads
 * the sales tables as its owner, so a supervisor (who cannot read projects or
 * work orders) still gets the client — the embeds this replaces came back null
 * for them.
 */
export function withSite(ticket: ServiceTicket, site: SiteRow | null): ServiceTicket {
  return {
    ...ticket,
    project:
      ticket.project_id && site
        ? {
            id: ticket.project_id,
            work_order: {
              client_name: site.client_name ?? "",
              address: site.address,
              client_phone: site.client_phone,
            },
          }
        : null,
    assignee:
      ticket.assigned_to && site?.assignee_name
        ? { id: ticket.assigned_to, full_name: site.assignee_name }
        : null,
    site: site
      ? {
          client_name: site.client_name,
          client_phone: site.client_phone,
          address: site.address,
          plant_capacity: site.plant_capacity,
          consumer_number: site.consumer_number,
          kseb_section: site.kseb_section,
          panel_brand: site.panel_brand,
          inverter_brand: site.inverter_brand,
          assignee_name: site.assignee_name,
          created_by_name: site.created_by_name,
        }
      : null,
  };
}

const NOT_FOUND = "This ticket no longer exists, or you no longer have access to it.";

/** A delete that removed no row: the ticket is gone already. */
export const TICKET_ALREADY_DELETED = "That ticket was already deleted.";

export interface TicketCreateInput {
  project_id: string | null;
  /** Optional — assigned by a DB sequence/trigger when omitted. */
  ticket_no?: string;
  ticket_type: TicketType;
  status: TicketStatus;
  /**
   * A service engineer (the DB rejects anyone else), or null for a
   * coordinator's request, which the office or a supervisor assigns later.
   */
  assigned_to: string | null;
  scheduled_date: string | null;
  nature_of_complaint: string | null;
  created_by: string;
}

export interface TicketUpdateInput {
  ticket_type: TicketType;
  status: TicketStatus;
  assigned_to: string | null;
  scheduled_date: string | null;
  service_date: string | null;
  sys_capacity: string | null;
  sys_loading_capacity: string | null;
  sys_make: string | null;
  sys_model: string | null;
  sys_serial_no: string | null;
  bat_capacity_ah: string | null;
  bat_make: string | null;
  bat_model: string | null;
  bat_qty: number | null;
  bat_bank_nos: number | null;
  spv_module_capacity: string | null;
  spv_make: string | null;
  spv_voc: string | null;
  spv_total_nos: number | null;
  spv_total_watts: number | null;
  spv_no_of_strings: number | null;
  spv_string_readings: SpvStringReading[];
  mppt_readings: MpptReading[];
  battery_voltage: string | null;
  charging_current: string | null;
  battery_water_level: string | null;
  nature_of_complaint: string | null;
  defects_found: string | null;
  action_taken: string | null;
  service_charge: number;
  cost_of_spares: number;
  amc_charge: number;
  total: number;
}

export const ticketsRepository = {
  /**
   * The ticket list (office, supervisors, coordinators): a server-side
   * paginated/filtered/sorted page from the flattened view, which returns each
   * viewer only the tickets they may read. `filters.engineer` is an engineer
   * id or "unassigned"; `filters.panel_brand` / `filters.inverter_brand` a
   * brand or "not_recorded". A page past the end comes back empty with the
   * real total; a failed read throws.
   */
  async page(
    params: PageParams,
    { withCharges = true }: TicketPageOptions = {},
  ): Promise<PageResult<TicketListRow>> {
    const supabase = await createClient();
    const [from, to] = rangeFor(params.page, params.pageSize);
    const columns = withCharges ? "*" : LIST_COLUMNS_WITHOUT_CHARGES;

    const filtered = (head: boolean) => {
      let query = supabase
        .from("service_tickets_list")
        .select(columns, { count: "exact", head });

      // Ticket no., client, phone, address or consumer number — a number however
      // it was typed, so the desk finds a caller's plant (lib/search.ts).
      const search = searchFilter(params.q, TICKET_SEARCH);
      if (search) query = query.or(search);
      if (params.filters.type) {
        query = query.eq("ticket_type", params.filters.type as TicketType);
      }
      if (params.filters.status) {
        query = query.eq("status", params.filters.status as TicketStatus);
      }
      const engineer = params.filters.engineer;
      if (engineer === UNASSIGNED_ENGINEER_FILTER) {
        query = query.is("assigned_to", null);
      } else if (engineer) {
        query = query.eq("assigned_to", engineer);
      }
      for (const column of ["panel_brand", "inverter_brand"] as const) {
        const brand = params.filters[column];
        if (brand === UNRECORDED_BRAND_FILTER) {
          query = query.is(column, null);
        } else if (brand) {
          // One brand in any case ("Waaree", "WAAREE"), as the figures count it.
          const pattern = brandFilterPattern(brand);
          query = pattern === null ? query.eq(column, brand) : query.ilike(column, pattern);
        }
      }
      return query;
    };

    // Age runs the other way to the raise time: youngest first ascending.
    const byAge = params.sort === TICKET_AGE_SORT;
    const sortable = (column: string | null | undefined) =>
      TICKET_SORT_COLUMNS.has(column ?? "") && (withCharges || column !== "total");
    const sortCol = byAge
      ? "created_at"
      : sortable(params.sort)
        ? (params.sort as "created_at")
        : "created_at";
    const ascending = byAge ? params.dir !== "asc" : params.dir === "asc";
    const { rows, total } = await fetchCountedPage(
      {
        rows: () =>
          filtered(false)
            .order(sortCol, { ascending })
            // Unique last, so equal sort values page without overlap or gaps.
            .order("id", { ascending: true })
            .range(from, to),
        countOnly: () => filtered(true),
      },
      "service tickets",
    );
    const list = rows as unknown as TicketListRow[];
    return {
      rows: withCharges ? list : list.map((row) => ({ ...row, total: null })),
      total,
      page: params.page,
      pageSize: params.pageSize,
    };
  },

  /**
   * The signed-in engineer's own worklist, via `engineer_tickets()` — the only
   * route by which an engineer sees site details (never the work order itself).
   * `statuses` narrows to a scope (e.g. active work); `filters.status` /
   * `filters.type` narrow further. A page past the end comes back empty with
   * the real total (so the list can offer a way back rather than "all caught
   * up"); a failed read throws.
   */
  async pageForEngineer(
    params: PageParams,
    statuses: readonly TicketStatus[] | null = null,
  ): Promise<PageResult<EngineerTicketRow>> {
    const supabase = await createClient();
    const [from, to] = rangeFor(params.page, params.pageSize);

    const filtered = (head: boolean) => {
      let query = supabase.rpc("engineer_tickets", {}, { count: "exact", head });

      const search = searchFilter(params.q, ENGINEER_TICKET_SEARCH);
      if (search) query = query.or(search);
      if (statuses) query = query.in("status", statuses);
      if (isTicketStatus(params.filters.status)) {
        query = query.eq("status", params.filters.status);
      }
      if (params.filters.type) {
        query = query.eq("ticket_type", params.filters.type as TicketType);
      }
      return query;
    };

    const sortCol = ENGINEER_SORT_COLUMNS.has(params.sort ?? "")
      ? (params.sort as "scheduled_date")
      : "scheduled_date";
    const { rows, total } = await fetchCountedPage(
      {
        rows: () =>
          filtered(false)
            // Undated tickets sink to the end whichever way the list is sorted.
            .order(sortCol, { ascending: params.dir === "asc", nullsFirst: false })
            .order("created_at", { ascending: false })
            // Unique last: created_at alone can still tie.
            .order("id", { ascending: true })
            .range(from, to),
        countOnly: () => filtered(true),
      },
      "your service tickets",
    );
    return {
      rows: rows as EngineerTicketRow[],
      total,
      page: params.page,
      pageSize: params.pageSize,
    };
  },

  /** One of the signed-in engineer's tickets with its site details, or null. */
  async engineerTicket(id: string): Promise<EngineerTicketRow | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .rpc("engineer_tickets")
      .eq("id", id)
      .maybeSingle();
    return (data as EngineerTicketRow | null) ?? null;
  },

  /**
   * One ticket with its service sheet, plus its client, site, plant brands and
   * engineer from the list view (`withSite`) — never through embeds of the
   * sales tables, which a supervisor cannot read. Null when the caller may not
   * read it (or it is gone).
   */
  async byId(id: string): Promise<ServiceTicket | null> {
    const supabase = await createClient();
    const [{ data: ticket }, { data: site }] = await Promise.all([
      supabase.from("service_tickets").select("*").eq("id", id).maybeSingle(),
      supabase.from("service_tickets_list").select(SITE_COLUMNS).eq("id", id).maybeSingle(),
    ]);
    if (!ticket) return null;
    return withSite(ticket as unknown as ServiceTicket, (site as SiteRow | null) ?? null);
  },

  /** Status, assignee, client and project of a ticket, as the caller may see them. */
  async summary(id: string): Promise<TicketSummary | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets_list")
      .select(
        "id, ticket_no, status, scheduled_date, client_name, assigned_to, assignee_name, project_id",
      )
      .eq("id", id)
      .maybeSingle();
    return (data as TicketSummary | null) ?? null;
  },

  /**
   * The engineer's findings on a ticket's service sheet — defects found and
   * action taken — as the service desk reads them; null when it cannot be read.
   */
  async findings(id: string): Promise<TicketFindings | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets")
      .select("defects_found, action_taken")
      .eq("id", id)
      .maybeSingle();
    return data ? { defectsFound: data.defects_found, actionTaken: data.action_taken } : null;
  },

  async listByProject(projectId: string): Promise<ServiceTicket[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets")
      .select(
        "id, ticket_no, ticket_type, status, scheduled_date, service_date, total, created_at, closed_at",
      )
      .eq("project_id", projectId)
      .order("created_at", { ascending: false });
    return (data as ServiceTicket[]) ?? [];
  },

  /**
   * The projects a ticket may be raised for, as the ticket form's picker lists
   * them (`ticket_project_options`): every project for a supervisor, a
   * coordinator's own (shared sales included). By client name.
   */
  async projectOptions(): Promise<ProjectOption[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("ticket_project_options")
      .select("id, client_name, plant_capacity, cancellation")
      .order("client_name", { ascending: true })
      .order("id", { ascending: true })
      // By name, so a cap would cut off clients alphabetically rather than the
      // oldest sales: take as many as PostgREST answers (max_rows).
      .limit(TICKET_PROJECT_OPTIONS_LIMIT);
    return (data ?? [])
      .filter((p): p is typeof p & { id: string } => Boolean(p.id))
      .map((p) => ({
        id: p.id,
        client_name: p.client_name ?? "Project",
        plant_capacity: p.plant_capacity ?? "",
        cancellation: p.cancellation ?? null,
      }));
  },

  /**
   * Every coordinator of the sale a ticket's project belongs to (ticket →
   * project → work_order_coordinators), in the sale's order — whoever raised
   * or changed the ticket, they hear about it. Read with the service role:
   * neither a supervisor nor an engineer can read the sale. A failed lookup is
   * logged and reads as nobody; a notification must never fail the action.
   */
  async coordinatorIdsFor(projectId: string | null): Promise<string[]> {
    if (!projectId) return [];
    try {
      const admin = createAdminClient();
      const { data: project, error } = await admin
        .from("projects")
        .select("work_order_id")
        .eq("id", projectId)
        .maybeSingle();
      if (error) throw error;
      if (!project?.work_order_id) return [];
      const { data: members, error: membersError } = await admin
        .from("work_order_coordinators")
        .select("coordinator_id, sort_order")
        .eq("work_order_id", project.work_order_id)
        .order("sort_order", { ascending: true })
        .order("coordinator_id", { ascending: true });
      if (membersError) throw membersError;
      return (members ?? []).map((m) => m.coordinator_id);
    } catch (error) {
      console.error("[tickets] coordinator lookup failed:", error);
      return [];
    }
  },

  async create(
    input: TicketCreateInput,
  ): Promise<{ id: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .insert(input)
      .select("id")
      .single();
    return { id: data?.id ?? null, error: error?.message ?? null };
  },

  async update(
    id: string,
    patch: TicketUpdateInput,
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .update(patch as unknown as TicketRowUpdate)
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    return { error: data && data.length > 0 ? null : NOT_FOUND };
  },

  /**
   * Move a ticket's status. RLS lets an engineer update only their own tickets
   * and the guard trigger only their status, so a refused update affects no
   * rows rather than erroring — report that instead of claiming success.
   */
  async setStatus(
    id: string,
    status: TicketStatus,
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .update({ status })
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    return { error: data && data.length > 0 ? null : NOT_FOUND };
  },

  /**
   * Hard-delete a ticket (office only, by RLS). A refused or repeated delete
   * removes no row without raising, so the row count is checked. `projectId` is
   * the project the ticket was on, for the caller to refresh.
   */
  async remove(id: string): Promise<{ projectId: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .delete()
      .eq("id", id)
      .select("id, project_id");
    if (error) return { projectId: null, error: error.message };
    if (!data || data.length === 0) {
      return { projectId: null, error: TICKET_ALREADY_DELETED };
    }
    return { projectId: data[0].project_id ?? null, error: null };
  },
};
