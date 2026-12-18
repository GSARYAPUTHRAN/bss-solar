import { createClient } from "@/lib/supabase/server";
import {
  fetchCountedPage,
  rangeFor,
  type PageParams,
  type PageResult,
} from "@/lib/pagination";
import { SITE_SEARCH, searchFilter } from "@/lib/search";
import type {
  ServicePlantListRow,
  TicketStatus,
  TicketType,
} from "@/lib/types";
import type { ServicePlantInput } from "@/server/forms/service-plant";

/**
 * Service-only plants: plants BSS services but did not install. Read through
 * `service_plants_list` (an invoker view: RLS lets the office and supervisors
 * see every plant, anyone else nothing) and written to `service_plants` with
 * the caller's own session, so RLS and the table's guard (a consumer number of
 * a live BSS project, one plant per consumer number, who recorded it) apply to
 * every write.
 */

const LIST_COLUMNS = [
  "id",
  "client_name",
  "client_phone",
  "address",
  "location_url",
  "consumer_number",
  "kseb_section",
  "plant_capacity",
  "panel_brand",
  "inverter_brand",
  "installer",
  "installed_on",
  "notes",
  "system_type",
  "panel_model",
  "panel_count",
  "inverter_model",
  "has_battery",
  "battery_brand",
  "battery_model",
  "battery_capacity",
  "battery_count",
  "created_by",
  "created_at",
  "updated_at",
  "tickets_total",
  "open_tickets",
  "open_ticket_no",
  "last_visit_on",
  "last_ticket_at",
].join(", ");

const SORT_COLUMNS = new Set(["client_name", "created_at", "last_visit_on", "open_tickets"]);

/** The list's filter (`?tickets=`): plants with an open ticket, or with none yet. */
export const PLANT_TICKETS_FILTER = "tickets";
export const PLANT_TICKETS_OPEN = "open";
export const PLANT_TICKETS_NONE = "none";
export const PLANT_FILTER_KEYS = [PLANT_TICKETS_FILTER];

/** A write that reached no row: the plant is gone, or the caller may not change it. */
export const PLANT_NOT_FOUND = "This plant no longer exists, or you cannot change it.";
export const PLANT_ALREADY_DELETED = "That plant was already deleted.";
export const PLANT_HAS_TICKETS =
  "This plant has service tickets, so it cannot be deleted. Move its tickets to another site first.";
export const PLANT_DUPLICATE_CONSUMER =
  "Another service-only plant already has this consumer number — open it from the list instead.";
export const PLANT_NOT_ALLOWED = "Only the service desk can record or change a service-only plant.";

interface DbError {
  code?: string;
  message: string;
}

/**
 * The database's refusal in words the desk can act on. The guard's own
 * message (a BSS project's consumer number) is already plain.
 */
export function plantWriteError(error: DbError): string {
  if (error.code === "23505") {
    return error.message.includes("uniq_service_plants_consumer_key")
      ? PLANT_DUPLICATE_CONSUMER
      : error.message;
  }
  if (error.code === "23503") return PLANT_HAS_TICKETS;
  if (error.code === "42501") return PLANT_NOT_ALLOWED;
  if (error.code === "23514") {
    if (error.message.includes("service_plants_reachable")) {
      return "Enter the consumer number or a phone number, so the plant is found when the client calls.";
    }
    if (error.message.includes("location_url")) {
      return "Paste the Google Maps link as Maps shares it — it starts with https://.";
    }
  }
  return error.message;
}

/** A ticket of the plant, with what was reported, found and done. */
export interface PlantTicket {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  scheduled_date: string | null;
  service_date: string | null;
  total: number | null;
  created_at: string;
  closed_at: string | null;
  assignee_name: string | null;
  nature_of_complaint: string | null;
  defects_found: string | null;
  action_taken: string | null;
}

type Row = Omit<ServicePlantListRow, "tickets_total" | "open_tickets"> & {
  tickets_total: number | null;
  open_tickets: number | null;
};

function toRow(row: Row): ServicePlantListRow {
  return { ...row, tickets_total: row.tickets_total ?? 0, open_tickets: row.open_tickets ?? 0 };
}

export const servicePlantsRepository = {
  /**
   * The plants list: searched by name, phone, address or consumer number (a
   * number however it was typed — lib/search.ts), filtered to plants with an
   * open ticket or with none yet, sorted and paged on the server. A failed
   * read throws.
   */
  async page(params: PageParams): Promise<PageResult<ServicePlantListRow>> {
    const supabase = await createClient();
    const [from, to] = rangeFor(params.page, params.pageSize);

    const filtered = (head: boolean) => {
      let query = supabase
        .from("service_plants_list")
        .select(LIST_COLUMNS, { count: "exact", head });
      const search = searchFilter(params.q, SITE_SEARCH);
      if (search) query = query.or(search);
      const tickets = params.filters[PLANT_TICKETS_FILTER];
      if (tickets === PLANT_TICKETS_OPEN) query = query.gt("open_tickets", 0);
      if (tickets === PLANT_TICKETS_NONE) query = query.eq("tickets_total", 0);
      return query;
    };

    const sortCol = SORT_COLUMNS.has(params.sort ?? "")
      ? (params.sort as "client_name")
      : "created_at";
    const { rows, total } = await fetchCountedPage(
      {
        rows: () =>
          filtered(false)
            .order(sortCol, { ascending: params.dir === "asc", nullsFirst: false })
            // Unique last, so equal sort values page without overlap or gaps.
            .order("id", { ascending: true })
            .range(from, to),
        countOnly: () => filtered(true),
      },
      "service-only plants",
    );
    return {
      rows: (rows as unknown as Row[]).map(toRow),
      total,
      page: params.page,
      pageSize: params.pageSize,
    };
  },

  /** One plant with its tickets counted, or null when it is gone or not the caller's to read. */
  async byId(id: string): Promise<ServicePlantListRow | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("service_plants_list")
      .select(LIST_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    return data ? toRow(data as unknown as Row) : null;
  },

  /** Record a plant. Who recorded it, and when, the database stamps from the session. */
  async create(input: ServicePlantInput): Promise<{ id: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_plants")
      .insert(input)
      .select("id")
      .single();
    if (error) return { id: null, error: plantWriteError(error) };
    return { id: data?.id ?? null, error: data?.id ? null : PLANT_NOT_ALLOWED };
  },

  async update(id: string, input: ServicePlantInput): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_plants")
      .update(input)
      .eq("id", id)
      .select("id");
    if (error) return { error: plantWriteError(error) };
    return { error: data && data.length > 0 ? null : PLANT_NOT_FOUND };
  },

  /**
   * Delete a plant with no tickets (DELETE_ROLES, by RLS); logged like every
   * delete. One with tickets is refused by its foreign key.
   */
  async remove(id: string): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("service_plants")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) return { error: plantWriteError(error) };
    return { error: data && data.length > 0 ? null : PLANT_ALREADY_DELETED };
  },

  /**
   * Every ticket of the plant, newest first, with who holds it and what was
   * reported, found and done — its service history. A failed read throws.
   */
  async tickets(plantId: string): Promise<PlantTicket[]> {
    const supabase = await createClient();
    const [list, sheets] = await Promise.all([
      supabase
        .from("service_tickets_list")
        .select(
          "id, ticket_no, ticket_type, status, scheduled_date, service_date, total, created_at, closed_at, assignee_name",
        )
        .eq("service_plant_id", plantId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }),
      supabase
        .from("service_tickets")
        .select("id, nature_of_complaint, defects_found, action_taken")
        .eq("service_plant_id", plantId),
    ]);
    if (list.error) throw new Error(`Could not load the plant's tickets: ${list.error.message}`);
    if (sheets.error) throw new Error(`Could not load the plant's tickets: ${sheets.error.message}`);

    const byId = new Map((sheets.data ?? []).map((s) => [s.id, s]));
    return (list.data ?? [])
      .filter((t): t is typeof t & { id: string } => Boolean(t.id))
      .map((t) => {
        const sheet = byId.get(t.id);
        return {
          id: t.id,
          ticket_no: t.ticket_no ?? null,
          ticket_type: t.ticket_type as TicketType,
          status: t.status as TicketStatus,
          scheduled_date: t.scheduled_date ?? null,
          service_date: t.service_date ?? null,
          total: t.total === null || t.total === undefined ? null : Number(t.total),
          created_at: t.created_at as string,
          closed_at: t.closed_at ?? null,
          assignee_name: t.assignee_name ?? null,
          nature_of_complaint: sheet?.nature_of_complaint ?? null,
          defects_found: sheet?.defects_found ?? null,
          action_taken: sheet?.action_taken ?? null,
        };
      });
  },
};
