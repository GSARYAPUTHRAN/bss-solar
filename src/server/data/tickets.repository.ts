import { plantDetailsOf } from "@/lib/domain/plant-details";
import type { PickedSite } from "@/lib/domain/ticket-site";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { selectColumns } from "@/lib/supabase/select";
import { readAllPages, uniqueBy } from "./read-all";
import type { Database } from "@/lib/supabase/database.types";
import { brandFilterPattern, UNRECORDED_BRAND_FILTER } from "@/lib/domain/equipment";
import {
  fetchCountedPage,
  rangeFor,
  type PageParams,
  type PageResult,
} from "@/lib/pagination";
import { ENGINEER_TICKET_SEARCH, TICKET_SEARCH, searchFilter } from "@/lib/search";
import { holdsConsumerKey } from "@/lib/domain/service-plant";
import {
  ACTIVE_TICKET_STATUSES,
  UNASSIGNED_ENGINEER_FILTER,
  isTicketStatus,
  type TicketFindings,
} from "@/lib/domain/ticket-workflow";
import {
  REJECTED_FILTER,
  WAITING_FILTER,
  type SiteTicketBrief,
  type WaitingRequest,
} from "@/lib/domain/ticket-approval";
import type { PlantEquipment } from "@/lib/domain/equipment";
import type {
  EngineerTicketRow,
  MpptReading,
  PlanType,
  ServiceTicket,
  SiteOption,
  SiteVisit,
  SpvStringReading,
  TicketListRow,
  TicketSite,
  TicketSiteKind,
  TicketApproval,
  TicketStatus,
  TicketType,
  UserRole,
} from "@/lib/types";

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
  "approval",
  "approval_by_name",
  "approval_at",
  "rejection_reason",
].join(", ");

/** What a ticket's detail page reads from the list view (see `byId`). */
const SITE_COLUMNS =
  "project_id, assigned_to, client_name, client_phone, address, plant_capacity, consumer_number, kseb_section, panel_brand, inverter_brand, assignee_name, created_by_name, service_plant_id, site_kind, plan_type, installer, commissioned_on, location_url, site_completed, system_type, panel_model, panel_count, inverter_model, has_battery, battery_brand, battery_model, battery_capacity, battery_count, approval_by_name";

/**
 * The most sites the ticket form's picker is given — read page by page past
 * PostgREST's 1000 rows a request, and far past today's ~1,200 projects and
 * plants — so a list that grows without bound cannot swamp a phone.
 */
export const SITE_OPTIONS_LIMIT = 5000;

/**
 * What the ticket form's site picker reads of each site (`ticket_site_options`):
 * what it shows (siteLabel, siteDetails, openTicketsLabel), what it searches
 * (SITE_SEARCH: name, phone, address, consumer no.) and what it posts — and
 * nothing else, as every site the viewer may raise a ticket for is sent.
 */
const SITE_OPTION_COLUMNS = [
  "kind",
  "id",
  "client_name",
  "client_phone",
  "address",
  "consumer_number",
  "kseb_section",
  "plant_capacity",
  "cancellation",
  "open_tickets",
  "open_ticket_no",
  "pending_ticket_id",
  "pending_ticket_no",
] as const satisfies readonly (keyof SiteOptionViewRow)[];

type SiteOptionViewRow = Database["public"]["Views"]["ticket_site_options"]["Row"];
type SiteOptionRow = Pick<SiteOptionViewRow, (typeof SITE_OPTION_COLUMNS)[number]>;

const SITE_OPTION_SELECT = selectColumns(SITE_OPTION_COLUMNS);

function isSiteKind(value: unknown): value is TicketSiteKind {
  return value === "project" || value === "service_plant";
}

/** A row of the view as the picker uses it; null for one it cannot (no id, an unknown kind). */
export function toSiteOption(row: SiteOptionRow): SiteOption | null {
  if (!row.id || !isSiteKind(row.kind)) return null;
  return {
    kind: row.kind,
    id: row.id,
    client_name: row.client_name?.trim() || (row.kind === "project" ? "Project" : "Plant"),
    client_phone: row.client_phone,
    address: row.address,
    consumer_number: row.consumer_number,
    kseb_section: row.kseb_section,
    plant_capacity: row.plant_capacity,
    cancellation: row.cancellation ?? null,
    open_tickets: row.open_tickets ?? 0,
    open_ticket_no: row.open_ticket_no,
    pending_ticket_id: row.pending_ticket_id ?? null,
    pending_ticket_no: row.pending_ticket_no ?? null,
  };
}

/** Where a ticket is: a BSS project or a service-only plant (never both). */
export type TicketSiteRef = { kind: TicketSiteKind; id: string };

export type { PickedSite, PickedSiteTicket } from "@/lib/domain/ticket-site";

export interface TicketPageOptions {
  /**
   * Include the ticket total. False for coordinators: a client's service
   * charges are the office's business (they read as null).
   */
  withCharges?: boolean;
  /**
   * List the requests waiting for approval and the rejected ones among the
   * tickets, unasked. True for coordinators (their own requests); the service
   * desk has them in "Needs approval" and under the Status filter.
   */
  withRequests?: boolean;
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
> & {
  /** A coordinator's request: whether it was let through (missing: approved). */
  approval?: TicketApproval;
  /** Who raised it. */
  created_by?: string | null;
  /** The service-only plant the ticket is for, when it is not a BSS project's. */
  service_plant_id: string | null;
};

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
          approval_by_name: site.approval_by_name ?? null,
          service_plant_id: site.service_plant_id ?? null,
          site_kind: isSiteKind(site.site_kind) ? site.site_kind : null,
          plan_type: (site.plan_type ?? null) as PlanType | null,
          installer: site.installer ?? null,
          commissioned_on: site.commissioned_on ?? null,
          location_url: site.location_url ?? null,
          site_completed: site.site_completed ?? null,
          ...plantDetailsOf(site),
        }
      : null,
  };
}

const NOT_FOUND = "This ticket no longer exists, or you no longer have access to it.";

/** A delete that removed no row: the ticket is gone already. */
export const TICKET_ALREADY_DELETED = "That ticket was already deleted.";

export interface TicketCreateInput {
  /** A BSS project, or null for a service-only plant's ticket. */
  project_id: string | null;
  /** A service-only plant (the service desk only), or null for a BSS project's ticket. */
  service_plant_id: string | null;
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
  /** The form's submission (lib/domain/request-id.ts): one ticket per id. */
  request_id?: string;
}

/** A request already raised by one submission of the form (see `byRequestId`). */
export interface RaisedRequest {
  id: string;
  ticket_no: string | null;
  project_id: string | null;
  ticket_type: TicketType;
  nature_of_complaint: string | null;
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
   * id or "unassigned" (open work nobody holds, unless a status is asked for);
   * `filters.panel_brand` / `filters.inverter_brand` a brand or "not_recorded". A status counts approved tickets only;
   * `filters.status` may also be a request's state (REQUEST_FILTER_OPTIONS).
   * Without one the service desk's list leaves requests out — except in a
   * search, which finds them too, each marked with its badge. A page past the end comes back empty with the
   * real total; a failed read throws.
   */
  async page(
    params: PageParams,
    { withCharges = true, withRequests = false }: TicketPageOptions = {},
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
      const engineer = params.filters.engineer;
      const status = params.filters.status;
      if (status === WAITING_FILTER) {
        query = query.eq("approval", "pending");
      } else if (status === REJECTED_FILTER) {
        query = query.eq("approval", "rejected");
      } else if (status) {
        query = query.eq("approval", "approved").eq("status", status as TicketStatus);
      } else if (!withRequests && (engineer || !search)) {
        query = query.eq("approval", "approved");
      }
      if (engineer === UNASSIGNED_ENGINEER_FILTER) {
        query = query.is("assigned_to", null);
        // Work that still needs someone, not the closed tickets nobody held.
        if (!status) query = query.in("status", ACTIVE_TICKET_STATUSES);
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

  /**
   * Another role the signed-in person holds in which they would see this
   * ticket (`ticket_switch_role()`): the engineer's for their own job, else
   * the supervisor's, else the coordinator's for one of their clients. A
   * ticket link — notifications go to every role a person holds — opened in
   * a role that cannot see the ticket is offered as a switch to it. Null when
   * no other held role would (or it is gone); a failed read is logged and
   * reads as null, so the page falls back to not found.
   */
  async switchRoleFor(id: string): Promise<UserRole | null> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("ticket_switch_role", { p_ticket_id: id });
    if (error) {
      console.error("[tickets] could not check the other roles for a ticket:", error.message);
      return null;
    }
    return (data as UserRole | null) ?? null;
  },

  /** Status, assignee, client and project of a ticket, as the caller may see them. */
  async summary(id: string): Promise<TicketSummary | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets_list")
      .select(
        "id, ticket_no, status, scheduled_date, client_name, assigned_to, assignee_name, project_id, service_plant_id, approval, created_by",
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

  /**
   * The other visits to a ticket's site (`ticket_site_history()`), newest
   * first, the last 10: what was reported, found and done, by whom, and the
   * equipment the sheet recorded — never the charges. Keyed by a ticket the
   * caller may read (the desk, the engineer on it while working as one, a
   * coordinator of its project): anything else, or a ticket with no site,
   * reads as no visits. A failed read throws.
   */
  async siteHistory(ticketId: string): Promise<SiteVisit[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("ticket_site_history", { p_ticket_id: ticketId });
    if (error) throw new Error(`Could not load the earlier visits: ${error.message}`);
    return ((data ?? []) as SiteVisit[]).map((visit) => ({
      ...visit,
      ticket_no: visit.ticket_no ?? null,
      scheduled_date: visit.scheduled_date ?? null,
      service_date: visit.service_date ?? null,
      closed_at: visit.closed_at ?? null,
      nature_of_complaint: visit.nature_of_complaint ?? null,
      defects_found: visit.defects_found ?? null,
      action_taken: visit.action_taken ?? null,
      engineer_name: visit.engineer_name ?? null,
      sys_make: visit.sys_make ?? null,
      sys_model: visit.sys_model ?? null,
      sys_serial_no: visit.sys_serial_no ?? null,
      spv_make: visit.spv_make ?? null,
      approval: visit.approval ?? "approved",
    }));
  },

  /**
   * Record a panel and/or inverter brand missing on a ticket's site — its BSS
   * project or service-only plant (`fill_site_equipment()`): the service desk,
   * or the engineer on the ticket while working as one. A brand on record is
   * never overwritten; a typed one takes the spelling of a brand on record
   * that matches it. `brands` is what the site holds afterwards.
   */
  async fillSiteEquipment(
    ticketId: string,
    typed: { panel: string | null; inverter: string | null },
  ): Promise<{ brands: PlantEquipment | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("fill_site_equipment", {
      p_ticket_id: ticketId,
      ...(typed.panel ? { p_panel: typed.panel } : {}),
      ...(typed.inverter ? { p_inverter: typed.inverter } : {}),
    });
    if (error) return { brands: null, error: error.message };
    const row = (data ?? [])[0];
    return {
      brands: row
        ? { panel_brand: row.panel_brand ?? null, inverter_brand: row.inverter_brand ?? null }
        : null,
      error: null,
    };
  },

  async listByProject(projectId: string): Promise<ServiceTicket[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets")
      .select(
        "id, ticket_no, ticket_type, status, scheduled_date, service_date, total, created_at, closed_at, approval, rejection_reason",
      )
      .eq("project_id", projectId)
      .order("created_at", { ascending: false });
    return (data as ServiceTicket[]) ?? [];
  },

  /**
   * The sites a ticket may be raised for, as the ticket form's picker lists
   * them (`ticket_site_options`, by client name): every BSS project and
   * service-only plant for the office and supervisors, a coordinator's own
   * projects (shared sales included). Every one of them — page by page, as
   * PostgREST answers at most 1000 rows a request — up to
   * {@link SITE_OPTIONS_LIMIT}: `truncated` says the list stopped there. The
   * picker searches what it is given, so a client last by name must be in it.
   * `pagesAtOnce` asks for that many pages together (the service desk's every
   * site is two pages); a site that moved across a page boundary between the
   * pages' statements is listed once. A failed read throws.
   */
  async siteOptions({ pagesAtOnce = 1 }: { pagesAtOnce?: number } = {}): Promise<{
    sites: SiteOption[];
    truncated: boolean;
  }> {
    const supabase = await createClient();
    const rows = await readAllPages<SiteOptionRow>(
      (from, to) =>
        supabase
          .from("ticket_site_options")
          .select(SITE_OPTION_SELECT)
          .order("client_name", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to),
      (message) => new Error(`Could not load the clients and plants: ${message}`),
      SITE_OPTIONS_LIMIT,
      { pagesAtOnce },
    );
    const sites = rows.map(toSiteOption).filter((site): site is SiteOption => site !== null);
    return {
      sites: uniqueBy(sites, (site) => `${site.kind}:${site.id}`),
      truncated: rows.length >= SITE_OPTIONS_LIMIT,
    };
  },

  /**
   * A picked site's full card for the ticket form (`ticket_site_card()`) and
   * its latest tickets (`ticket_site_tickets()`, the last 10, no charges) —
   * read only once a site is picked, so the picker's list stays small. The
   * functions answer only for a site the caller may raise a ticket for (the
   * desk: any; a coordinator: their own projects): anything else is null. A
   * failed read throws.
   */
  async siteCard(site: TicketSiteRef): Promise<PickedSite | null> {
    const supabase = await createClient();
    const args = { p_kind: site.kind, p_id: site.id };
    const [card, tickets] = await Promise.all([
      supabase.rpc("ticket_site_card", args).maybeSingle(),
      supabase.rpc("ticket_site_tickets", args),
    ]);
    if (card.error) throw new Error(`Could not load the site: ${card.error.message}`);
    if (tickets.error) throw new Error(`Could not load the site's tickets: ${tickets.error.message}`);
    const row = card.data;
    if (!row) return null;
    return {
      site: {
        client_name: row.client_name ?? null,
        client_phone: row.client_phone ?? null,
        address: row.address ?? null,
        location_url: row.location_url ?? null,
        consumer_number: row.consumer_number ?? null,
        kseb_section: row.kseb_section ?? null,
        plant_capacity: row.plant_capacity ?? null,
        panel_brand: row.panel_brand ?? null,
        inverter_brand: row.inverter_brand ?? null,
        site_kind: isSiteKind(row.kind) ? row.kind : null,
        installer: row.installer ?? null,
        commissioned_on: row.commissioned_on ?? null,
        site_completed: row.site_completed ?? null,
        plan_type: (row.plan_type ?? null) as PlanType | null,
        notes: row.notes ?? null,
        ...plantDetailsOf(row),
      },
      tickets: (tickets.data ?? []).map((t) => ({
        id: t.id,
        ticket_no: t.ticket_no ?? null,
        ticket_type: t.ticket_type,
        status: t.status,
        created_at: t.created_at,
        scheduled_date: t.scheduled_date ?? null,
        service_date: t.service_date ?? null,
        nature_of_complaint: t.nature_of_complaint ?? null,
        approval: t.approval ?? "approved",
      })),
    };
  },

  /**
   * One site the caller may raise a ticket for, or null — a coordinator asking
   * for another coordinator's client gets null, as for one that is gone.
   */
  async siteOption(site: TicketSiteRef): Promise<SiteOption | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("ticket_site_options")
      .select(SITE_OPTION_SELECT)
      .eq("kind", site.kind)
      .eq("id", site.id)
      .maybeSingle();
    return data ? toSiteOption(data as SiteOptionRow) : null;
  },

  /**
   * The sites with this consumer number, as compared (`consumer_key`) — among
   * the numbers of their field, which for an imported sale may hold two or
   * trail a sheet's commas ("…941,,,,,"): what a new or edited service-only
   * plant is checked against, as guard_service_plant() checks it. The view,
   * because a supervisor cannot read the sales; the key is looked for inside
   * the field's key, then each number of the field is compared. A failed read
   * throws.
   */
  async sitesWithConsumerKey(key: string): Promise<SiteOption[]> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("ticket_site_options")
      .select(SITE_OPTION_SELECT)
      .like("consumer_key", `%${key}%`)
      .order("kind", { ascending: true })
      .order("id", { ascending: true });
    if (error) throw new Error(`Could not check the consumer number: ${error.message}`);
    return ((data ?? []) as SiteOptionRow[])
      .filter((row) => holdsConsumerKey(row.consumer_number, key))
      .map(toSiteOption)
      .filter((site): site is SiteOption => site !== null);
  },

  /**
   * Move a ticket to another site — a wrong pick, or one of two records of the
   * same plant (the service desk only: RLS and the ticket guard). Its sheet
   * and history go with it.
   */
  async moveToSite(id: string, site: TicketSiteRef): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .update({
        project_id: site.kind === "project" ? site.id : null,
        service_plant_id: site.kind === "service_plant" ? site.id : null,
      })
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    return { error: data && data.length > 0 ? null : NOT_FOUND };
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

  /**
   * The coordinators' requests waiting for a decision, the longest wait first
   * (`ticket_requests_waiting()`), each with the client, who raised it, how
   * many of theirs were rejected before, and the plant's other latest tickets.
   * The office and supervisors only. A failed read throws.
   */
  async waitingRequests(): Promise<WaitingRequest[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("ticket_requests_waiting");
    if (error) throw new Error(`Could not load the requests waiting for approval: ${error.message}`);
    return (data ?? []).map((row) => ({
      id: row.id,
      ticket_no: row.ticket_no ?? null,
      ticket_type: row.ticket_type,
      created_at: row.created_at,
      nature_of_complaint: row.nature_of_complaint ?? null,
      client_name: row.client_name ?? null,
      client_phone: row.client_phone ?? null,
      address: row.address ?? null,
      plant_capacity: row.plant_capacity ?? null,
      created_by: row.created_by ?? null,
      created_by_name: row.created_by_name ?? null,
      rejected_before: row.rejected_before ?? 0,
      site_ticket_count: row.site_ticket_count ?? 0,
      site_tickets: (row.site_tickets ?? []) as unknown as SiteTicketBrief[],
    }));
  },

  /**
   * How many of a person's requests were rejected — for the service desk, who
   * read every ticket. An unreadable count is logged and reads as none.
   */
  async rejectedRequestsBy(profileId: string | null | undefined): Promise<number> {
    if (!profileId) return 0;
    const supabase = await createClient();
    const { count, error } = await supabase
      .from("service_tickets")
      .select("id", { count: "exact", head: true })
      .eq("created_by", profileId)
      .eq("approval", "rejected");
    if (error) console.error("[tickets] rejected requests not counted:", error.message);
    return count ?? 0;
  },

  /**
   * Approve a coordinator's request, with who goes and when if already known
   * (`approve_ticket_request()`: the role, the lock on the row and who decided
   * are the database's). `wasRejected`: the approver is letting through one
   * they saw was rejected.
   */
  async approveRequest(
    id: string,
    input: { assignedTo: string | null; scheduledDate: string | null; wasRejected: boolean },
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { error } = await supabase.rpc("approve_ticket_request", {
      p_ticket_id: id,
      ...(input.assignedTo ? { p_assigned_to: input.assignedTo } : {}),
      ...(input.scheduledDate ? { p_scheduled_date: input.scheduledDate } : {}),
      p_was_rejected: input.wasRejected,
    });
    return { error: error?.message ?? null };
  },

  /** Reject a coordinator's request, with the reason they will read (`reject_ticket_request()`). */
  async rejectRequest(id: string, reason: string): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { error } = await supabase.rpc("reject_ticket_request", {
      p_ticket_id: id,
      p_reason: reason,
    });
    return { error: error?.message ?? null };
  },

  /**
   * The ticket one submission of the request form already raised, or null. A
   * failed look-up reads as null: the unique index on `request_id` still
   * refuses a second one.
   */
  async byRequestId(requestId: string): Promise<RaisedRequest | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_tickets")
      .select("id, ticket_no, project_id, ticket_type, nature_of_complaint")
      .eq("request_id", requestId)
      .maybeSingle();
    return data ?? null;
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

  /** Put someone on a ticket, and set or clear the visit date; nothing else on it is written. */
  async assign(
    id: string,
    { assignedTo, scheduledDate }: { assignedTo: string; scheduledDate: string | null },
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .update({ assigned_to: assignedTo, scheduled_date: scheduledDate })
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
   * removes no row without raising, so the row count is checked. `projectId` /
   * `servicePlantId` is the site the ticket was on, for the caller to refresh.
   */
  async remove(
    id: string,
  ): Promise<{ projectId: string | null; servicePlantId: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_tickets")
      .delete()
      .eq("id", id)
      .select("id, project_id, service_plant_id");
    if (error) return { projectId: null, servicePlantId: null, error: error.message };
    if (!data || data.length === 0) {
      return { projectId: null, servicePlantId: null, error: TICKET_ALREADY_DELETED };
    }
    return {
      projectId: data[0].project_id ?? null,
      servicePlantId: data[0].service_plant_id ?? null,
      error: null,
    };
  },
};
