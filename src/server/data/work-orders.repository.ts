import { createClient } from "@/lib/supabase/server";
import { LIST_QUERY_LIMIT } from "@/lib/constants";
import {
  fetchCountedPage,
  rangeFor,
  type PageParams,
  type PageResult,
} from "@/lib/pagination";
import { WORK_ORDER_SEARCH, searchFilter } from "@/lib/search";
import type { AdvanceDetails } from "@/lib/domain/advance";
import { normalizeCoordinatorIds } from "@/lib/domain/coordinators";
import { isFinancingType } from "@/lib/domain/payment";
import { parseLoanHandlerFilter } from "@/lib/domain/loan-handler";
import type { SystemType } from "@/lib/domain/plant-details";
import { isPlanFilter } from "@/lib/domain/project-list";
import { isWorkOrderStatusFilter } from "@/lib/domain/work-order-list";
import { oneToOne } from "./embeds";
import type {
  FinancingType,
  PlanType,
  Project,
  SaleCoordinator,
  WorkOrder,
  WorkOrderListRow,
  WorkOrderStatus,
} from "@/lib/types";

/** A delete that removed no row: already gone, or RLS refused it silently. */
const NOTHING_DELETED =
  "Nothing was deleted — it may already be gone, or your role cannot delete it.";

/** Most ids one `.in()` filter carries (36 characters each, in the URL). */
const IDS_PER_REQUEST = 100;

const WO_SORT_COLUMNS = new Set([
  "order_date",
  "total_cost",
  "advance_amount",
  "balance_due",
  "client_name",
  "coordinator_name",
  "status",
  "created_at",
]);

/**
 * Explicit columns + joins needed to render a work order (no SELECT *). Every
 * embed is FK-hinted: `profiles` is reachable from the membership table through
 * more than one foreign key (`coordinator_id`, `added_by`), and an unhinted
 * embed would be ambiguous (PGRST201).
 */
const SELECT = `id, coordinator_id, client_name, client_phone, address,
  plan_type, plant_capacity, plant_capacity_kw, advance_amount, advance_method,
  advance_paid_on, advance_reference, total_cost, order_date,
  status, consumer_number, notes, kseb_section, financing_type, loan_bank_name,
  feasibility_date, site_survey_on, location_url, system_type, loan_handled_by,
  created_at, updated_at,
  coordinators:work_order_coordinators!work_order_coordinators_work_order_id_fkey(
    coordinator_id, sort_order, created_at,
    profile:profiles!work_order_coordinators_coordinator_id_fkey(id, full_name)
  ),
  projects(id, current_stage, is_completed, completed_at, cancellation, cancelled_on, cancellation_remarks,
    documents_handed_over_on, documents_handed_over_before_tracking)`;

/**
 * The linked project as the work order's page sees it: where it is, and — once
 * it has left the pipeline — when and why (a cancelled or refunded sale says so
 * on the order it came from).
 */
export type WorkOrderProject = NonNullable<WorkOrder["project"]> &
  Partial<
    Pick<
      Project,
      | "completed_at"
      | "cancelled_on"
      | "cancellation_remarks"
      | "documents_handed_over_on"
      | "documents_handed_over_before_tracking"
    >
  >;

/** A work order with its coordinators and (richer) project. A `WorkOrder` still. */
export type WorkOrderDetail = Omit<WorkOrder, "project"> & {
  project?: WorkOrderProject | null;
};

/** One membership row as PostgREST embeds it. */
interface CoordinatorEmbed {
  coordinator_id: string;
  sort_order: number;
  created_at: string;
  profile?: { id: string; full_name: string } | { id: string; full_name: string }[] | null;
}

/** Sale order: the database's own `order by sort_order, created_at, coordinator_id`. */
function bySaleOrder(a: CoordinatorEmbed, b: CoordinatorEmbed): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  const at = Date.parse(a.created_at);
  const bt = Date.parse(b.created_at);
  if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
  return a.coordinator_id < b.coordinator_id ? -1 : a.coordinator_id > b.coordinator_id ? 1 : 0;
}

/**
 * The sale's coordinators in order, first first. Incentives are not loaded here
 * (`incentive: null`): the work order never shows anyone's pay, and a
 * coordinator may only read their own row anyway.
 */
function mapCoordinators(embed: CoordinatorEmbed[] | null | undefined): SaleCoordinator[] {
  return [...(embed ?? [])].sort(bySaleOrder).map((member) => ({
    id: member.coordinator_id,
    full_name: oneToOne(member.profile)?.full_name ?? "Unknown",
    sort_order: member.sort_order,
    incentive: null,
  }));
}

/**
 * Flatten the one-to-one `projects` embed into a single `project`, and the
 * membership embed into the ordered `coordinators`.
 */
export function mapWorkOrder(row: Record<string, unknown>): WorkOrderDetail {
  const { projects, coordinators, ...rest } = row as {
    projects?: WorkOrderProject | WorkOrderProject[] | null;
    coordinators?: CoordinatorEmbed[] | null;
  } & Record<string, unknown>;
  return {
    ...(rest as unknown as Omit<WorkOrder, "project" | "coordinators">),
    coordinators: mapCoordinators(coordinators),
    project: oneToOne(projects),
  };
}

/**
 * The office/field detail fields, shared by create and update. Collections after
 * the booking advance live in the payments ledger, never on the work order.
 */
export interface WorkOrderDetailsInput {
  consumer_number: string | null;
  notes: string | null;
  kseb_section: string | null;
  financing_type: FinancingType;
  /** Null unless `financing_type` is "loan". */
  loan_bank_name: string | null;
  /**
   * The KSEB feasibility date (solar only — the database refuses one on a
   * custom plan). Copied to the project, and from it, by trigger.
   */
  feasibility_date: string | null;
  /**
   * The day the site survey was done (solar only — the database refuses one on a
   * custom plan, or one in the future). A solar order is approved only with it
   * and the feasibility date. Left out, the stored date is kept.
   */
  site_survey_on?: string | null;
  /**
   * An optional Google Maps link to the site (https only — the database checks
   * it). Left out, the stored link is kept (a form from before the field).
   */
  location_url?: string | null;
  /**
   * On-grid / off-grid / hybrid (solar only — the database clears one on a
   * custom plan). Left out, the stored type is kept.
   */
  system_type?: SystemType | null;
  /**
   * Who in the office handles the loan (loan sales only — the database clears
   * it otherwise, and refuses a change from anyone but the office). Left out,
   * the stored name is kept.
   */
  loan_handled_by?: string | null;
}

/**
 * Every column the contract-terms lock covers once the order is reviewed: the
 * advance and how it was paid (`AdvanceDetails`) go together with the total.
 */
export interface WorkOrderInput extends WorkOrderDetailsInput, AdvanceDetails {
  /** The first coordinator; the rest are added with `setCoordinators`. */
  coordinator_id: string;
  client_name: string;
  client_phone: string | null;
  address: string | null;
  /** Fixed once the work order has a project (the database refuses a change). */
  plan_type: PlanType;
  /** The plan label: a solar plant's capacity, or what a custom plan sold. */
  plant_capacity: string;
  advance_amount: number;
  total_cost: number;
  order_date: string;
}

/**
 * Editable columns. `status` and `coordinator_id` are deliberately absent — the
 * status is an admin-only transition with its own action, and who shares a sale
 * changes only through `setCoordinators` (a DB trigger rejects both from a
 * coordinator, and a direct change of `coordinator_id` from anyone).
 */
export type WorkOrderPatch = Omit<WorkOrderInput, "coordinator_id">;

/** What `set_work_order_coordinators` did: who joined and who left. */
export interface SetCoordinatorsResult {
  added: string[];
  removed: string[];
  error: string | null;
  /** The database's error code (42501, 22023, 23514, P0002 …), when there is one. */
  code?: string;
}

/** A reject that changed nothing: approved meanwhile, gone, or not the caller's. */
export const REJECT_REFUSED =
  "The work order was not rejected — it may have been approved meanwhile. Refresh the page.";

export const workOrdersRepository = {
  async list(limit: number = LIST_QUERY_LIMIT): Promise<WorkOrderDetail[]> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("work_orders")
      .select(SELECT)
      .order("order_date", { ascending: false })
      .limit(limit);
    return (data ?? []).map((row) =>
      mapWorkOrder(row as Record<string, unknown>),
    );
  },

  /** Most-recent slice (flattened rows) for dashboard/overview contexts. */
  /**
   * The dashboard's latest sales: the list's default order (`page()` with no
   * sort — newest order date, then newest created, then `id`), one read and
   * no count of the whole view, which nothing here shows. A failed read throws.
   */
  async recent(limit: number): Promise<WorkOrderListRow[]> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders_list")
      .select("*")
      .order("order_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(0, limit - 1);
    if (error) throw new Error(`Could not load work orders: ${error.message}`);
    return (data ?? []) as WorkOrderListRow[];
  },

  /**
   * Server-side paginated/filtered/sorted page from the flattened view. The
   * coordinator filter matches anyone on the sale; the payment filter leaves
   * out cancelled and refunded projects (lib/domain/work-order-list.ts holds
   * the same rules for the client-side table).
   */
  async page(params: PageParams): Promise<PageResult<WorkOrderListRow>> {
    const supabase = await createClient();
    const [from, to] = rangeFor(params.page, params.pageSize);

    const filtered = (head: boolean) => {
      let query = supabase
        .from("work_orders_list")
        .select("*", { count: "exact", head });

      // Client, phone, address, any coordinator's name or consumer number —
      // and a number however it was typed (lib/search.ts).
      const search = searchFilter(params.q, WORK_ORDER_SEARCH);
      if (search) query = query.or(search);

      // An unknown value is ignored rather than handed to Postgres as a bad
      // enum (or a bad uuid).
      const status = params.filters.status;
      if (isWorkOrderStatusFilter(status)) {
        switch (status) {
          case "pending":
          case "rejected":
            query = query.eq("status", status);
            break;
          case "approved":
            // The active pipeline: a cancelled or refunded project leaves it.
            query = query.eq("status", "approved").is("cancellation", null);
            break;
          case "cancelled":
          case "refunded":
            query = query.eq("cancellation", status);
            break;
        }
      }
      // Anyone on the sale — not only the coordinator who logged it.
      const [coordinator] = normalizeCoordinatorIds([params.filters.coordinator]);
      if (coordinator) query = query.contains("coordinator_ids", [coordinator]);
      const financing = params.filters.financing;
      if (financing && isFinancingType(financing)) {
        query = query.eq("financing_type", financing);
      }
      const plan = params.filters.plan;
      if (isPlanFilter(plan)) query = query.eq("plan_type", plan);
      // Who handles the loan: one person's loan files, or the loans nobody
      // has been named for yet.
      const handler = parseLoanHandlerFilter(params.filters.handler);
      if (handler?.kind === "none") {
        query = query.eq("financing_type", "loan").is("loan_handled_by", null);
      } else if (handler?.kind === "name") {
        query = query.eq("loan_handled_by", handler.name);
      }
      // "Money still to collect" across the CRM, regardless of project stage. A
      // cancelled or refunded project's balance is no longer receivable, and a
      // rejected sale without a project was never owed (one with a live
      // project counts by the project, as Still to collect does).
      if (params.filters.payment === "pending") {
        query = query
          .gt("balance_due", 0)
          .is("cancellation", null)
          .or("status.neq.rejected,project_id.not.is.null");
      } else if (params.filters.payment === "settled") {
        query = query.lte("balance_due", 0);
      }
      return query;
    };

    // Typed with `created_at` too, so the tie-break below can tell it apart.
    const sortCol = WO_SORT_COLUMNS.has(params.sort ?? "")
      ? (params.sort as "order_date" | "created_at")
      : "order_date";
    const { rows, total } = await fetchCountedPage(
      {
        rows: () => {
          const sorted = filtered(false).order(sortCol, { ascending: params.dir === "asc" });
          // Orders of the same date (and sales of the same name or total) show the
          // newest first, so a work order just created is on top, not lost among
          // today's. An import's rows share one created_at, so `id` goes last: a
          // unique key keeps pages from overlapping or skipping rows.
          return (sortCol === "created_at"
            ? sorted
            : sorted.order("created_at", { ascending: false })
          )
            .order("id", { ascending: true })
            .range(from, to);
        },
        countOnly: () => filtered(true),
      },
      "work orders",
    );
    return {
      rows: rows as WorkOrderListRow[],
      total,
      page: params.page,
      pageSize: params.pageSize,
    };
  },

  async byId(id: string): Promise<WorkOrderDetail | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("work_orders")
      .select(SELECT)
      .eq("id", id)
      .maybeSingle();
    return data ? mapWorkOrder(data as Record<string, unknown>) : null;
  },

  /**
   * The loan handlers' names in use, A to Z (`loan_handler_names()`, under the
   * caller's RLS) — the list's filter and the form's suggestions. A failed read
   * is no names: both only offer them.
   */
  async loanHandlerNames(): Promise<string[]> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("loan_handler_names");
    if (error) return [];
    return (data ?? []).filter((name): name is string => typeof name === "string");
  },

  /**
   * How and when the booking advance was paid — for a page that already has the
   * amount and only needs this (the project's payments ledger). Null when the
   * order is not visible to the caller.
   */
  async advanceDetails(id: string): Promise<AdvanceDetails | null> {
    const supabase = await createClient();
    const { data } = await supabase
      .from("work_orders")
      .select("advance_method, advance_paid_on, advance_reference")
      .eq("id", id)
      .maybeSingle();
    return data ?? null;
  },

  /** Insert and return the new id (notifications link to it). */
  async create(
    input: WorkOrderInput,
  ): Promise<{ id: string | null; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders")
      .insert(input)
      .select("id")
      .maybeSingle();
    if (error) return { id: null, error: error.message };
    if (!data) return { id: null, error: "Work order was not created." };
    return { id: data.id, error: null };
  },

  /**
   * Update the editable detail columns. RLS scopes the row to the sale's
   * coordinators (or an admin), so an unmatched id yields "not found" rather
   * than a silent no-op.
   */
  async update(
    id: string,
    patch: WorkOrderPatch,
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders")
      .update(patch)
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) {
      return { error: "Work order not found, or you cannot edit it." };
    }
    return { error: null };
  },

  /**
   * Name (or clear) who looks after the loan, and nothing else on the sale. The
   * update says it is for a loan sale, so one switched to self-financed
   * meanwhile is not touched.
   */
  async setLoanHandler(id: string, name: string | null): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders")
      .update({ loan_handled_by: name })
      .eq("id", id)
      .eq("financing_type", "loan")
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) {
      return { error: "Not saved: the sale is gone, or is no longer on a bank loan." };
    }
    return { error: null };
  },

  /**
   * Replace who shares the sale (`set_work_order_coordinators`): the office any
   * list, the coordinator who logged a pending order only more partners. Every
   * rule is the database's; its refusals come back as `error` with their `code`.
   * `added` / `removed` are what actually changed (`added` in the order asked).
   */
  async setCoordinators(id: string, ids: string[]): Promise<SetCoordinatorsResult> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_work_order_coordinators", {
      p_work_order_id: id,
      p_coordinator_ids: ids,
    });
    if (error) {
      return { added: [], removed: [], error: error.message, code: error.code };
    }
    const changes = data ?? [];
    const rank = (member: string) => ids.indexOf(member);
    return {
      added: changes
        .filter((c) => c.change === "added")
        .map((c) => c.coordinator_id)
        .sort((a, b) => rank(a) - rank(b)),
      removed: changes.filter((c) => c.change === "removed").map((c) => c.coordinator_id),
      error: null,
    };
  },

  async setStatus(
    id: string,
    status: WorkOrderStatus,
  ): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { error } = await supabase
      .from("work_orders")
      .update({ status })
      .eq("id", id);
    return { error: error?.message ?? null };
  },

  /**
   * Reject a sale — only while it is not approved. Approving makes the project,
   * so a sale rejected after that (a second office user on a page loaded before
   * the approval) would be "rejected" with a live project. The status is checked
   * in the same UPDATE, so the two cannot race; a row RLS filters out changes
   * nothing without raising, so the changed row is asked back.
   */
  async reject(id: string): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders")
      .update({ status: "rejected" })
      .eq("id", id)
      .neq("status", "approved")
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) return { error: REJECT_REFUSED };
    return { error: null };
  },

  /**
   * Hard-delete (cascades to the project + milestones, the ledger, the
   * coordinators and their incentives; service tickets lose their project). A
   * DELETE blocked by RLS (`wo_delete`: deleters only) removes zero rows
   * *without* raising, so the affected rows are checked explicitly — otherwise
   * someone who may not delete would see a false success.
   */
  async remove(id: string): Promise<{ error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("work_orders")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) return { error: error.message };
    if (!data || data.length === 0) {
      return { error: NOTHING_DELETED };
    }
    return { error: null };
  },

  /**
   * Hard-delete several sales at once (`delete_work_orders`): one statement, so
   * all of them go or none do. The RPC runs as the caller, so RLS decides
   * exactly as for one delete — someone who may not delete removes nothing.
   * `deleted` is the ids actually removed; one already gone is simply missing.
   */
  async removeMany(ids: string[]): Promise<{ deleted: string[]; error: string | null }> {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("delete_work_orders", { p_ids: ids });
    if (error) return { deleted: [], error: error.message };
    return { deleted: data ?? [], error: null };
  },

  /**
   * Which of `ids` are still work orders the caller can see — for the bulk
   * delete's check that a copy meant to be kept has not been deleted meanwhile.
   * Asked a slice at a time: the ids go in the URL, so a long list is split.
   * Any failed read is an error, never a shorter list.
   */
  async existingIds(ids: string[]): Promise<{ ids: string[]; error: string | null }> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return { ids: [], error: null };
    const supabase = await createClient();
    const found: string[] = [];
    for (let from = 0; from < wanted.length; from += IDS_PER_REQUEST) {
      const slice = wanted.slice(from, from + IDS_PER_REQUEST);
      const { data, error } = await supabase.from("work_orders").select("id").in("id", slice);
      if (error) return { ids: [], error: error.message };
      found.push(...(data ?? []).map((row) => row.id));
    }
    return { ids: found, error: null };
  },
};
