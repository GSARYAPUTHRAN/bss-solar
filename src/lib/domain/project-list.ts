import { PROJECT_STAGES } from "@/lib/constants";
import { INCENTIVE_STATE_LABELS, type IncentiveState } from "./incentives";
import {
  FEASIBILITY_WARNING_DAYS,
  classifyFeasibility,
  type FeasibilityStatus,
} from "./kseb";
import { paymentSummary, type PaymentSource } from "./payment";
import { PLAN_TYPES } from "./plan";
import { TONES, type StatusRegistry } from "./status";
import { selectColumns } from "@/lib/supabase/select";
import type { PlanType, ProjectListRow } from "@/lib/types";

/**
 * Filters and derived states for the project list and board.
 *
 * Both read rows of the `projects_list` view, which computes the feasibility
 * clock in SQL against the database's IST "today". Everything here classifies
 * those precomputed columns instead of recomputing them with a client clock, so
 * a badge always agrees with the server-side filter that selected its row, and
 * nothing depends on the time a page happens to hydrate.
 *
 * URL filter names/values are shared with other pages (dashboard tiles link to
 * them): /projects?view=list&feasibility=expiring|expired|not_set
 * &financing=loan|self&incentive=pending|partly_paid|paid&status=…&plan=solar|custom
 * &documents=pending
 *
 * A project is active, commissioned (or handed over), cancelled, or refunded.
 * Cancelled and refunded projects leave the active and commissioned counts and
 * their payment is no longer pending; "closed" is both of them.
 */

/** The columns the list can be sorted by (the repository validates the URL against this). */
export const PROJECT_SORT_COLUMNS = [
  "created_at",
  "client_name",
  "coordinator_name",
  "current_stage",
  "balance_due",
  "feasibility_days_left",
  "incentive_total",
  // Days in the current stage (none once commissioned or cancelled: last).
  "days_in_stage",
] as const;
export type ProjectSortColumn = (typeof PROJECT_SORT_COLUMNS)[number];

export function isProjectSortColumn(
  value: string | null | undefined,
): value is ProjectSortColumn {
  return (PROJECT_SORT_COLUMNS as readonly (string | null | undefined)[]).includes(value);
}

export const PROJECT_STATUS_FILTERS = [
  "active",
  "completed",
  "payment_pending",
  "cancelled",
  "refunded",
  "closed",
] as const;
export type ProjectStatusFilter = (typeof PROJECT_STATUS_FILTERS)[number];

export const PROJECT_STATUS_FILTER_LABELS: Record<ProjectStatusFilter, string> = {
  active: "Active",
  completed: "Commissioned",
  payment_pending: "Commissioned · payment pending",
  cancelled: "Cancelled",
  refunded: "Refunded",
  closed: "Cancelled or refunded",
};

/** Solar plant or custom plan. */
export const PLAN_FILTERS = PLAN_TYPES;
export type PlanFilter = PlanType;

/**
 * `expiring`: a live project within the last 10 days of its feasibility;
 * `expired`: a live project past its deadline (KSEB never renews it);
 * `not_set`: a live solar project without a date. The old `extended` value
 * (renewals BSS paid for) is gone with the renewals: an old link carrying it
 * is ignored, like any unknown value.
 */
export const FEASIBILITY_FILTERS = ["expiring", "expired", "not_set"] as const;
export type FeasibilityFilter = (typeof FEASIBILITY_FILTERS)[number];

/**
 * `pending`: something is still to pay (a partly paid sale included, so the
 * dashboard's "Incentives pending" figure and this list agree); `partly_paid`:
 * instalments are in but not all of it; `paid`: every incentive set is settled.
 */
export const INCENTIVE_FILTERS = ["pending", "partly_paid", "paid"] as const;
export type IncentiveFilter = (typeof INCENTIVE_FILTERS)[number];

/**
 * `pending`: commissioned (a custom plan handed over), live and fully paid,
 * with the invoices and certificates not handed over yet — neither on a
 * recorded day nor before the app tracked handovers. The view's
 * `documents_pending`.
 */
export const DOCUMENTS_FILTERS = ["pending"] as const;
export type DocumentsFilter = (typeof DOCUMENTS_FILTERS)[number];

/**
 * The project's contract balance, as the work-orders list words it:
 * `pending` ("Balance outstanding"): a live project (not cancelled or
 * refunded) with a balance due above zero, at any stage — exactly the projects
 * the monthly report's "Still to collect" counts; `settled` ("Paid in full"):
 * nothing left to collect (an overpaid project included).
 */
export const PROJECT_PAYMENT_FILTERS = ["pending", "settled"] as const;
export type ProjectPaymentFilter = (typeof PROJECT_PAYMENT_FILTERS)[number];

export const PROJECT_PAYMENT_FILTER_LABELS: Record<ProjectPaymentFilter, string> = {
  pending: "Balance outstanding",
  settled: "Paid in full",
};

/** Every list filter the projects page reads from the URL. */
export const PROJECT_LIST_FILTER_KEYS = [
  "status",
  "stage",
  "coordinator",
  "financing",
  "feasibility",
  "incentive",
  "plan",
  "documents",
  "payment",
];

/**
 * Every `projects_list` column the board reads — its cards, its filters
 * (status, feasibility, coordinator) and its search — and nothing else. The
 * board holds every project the viewer may see, so each column here is sent
 * for all of them: the rest (cancellation remarks, documents and incentive
 * detail, ids and dates no card shows) stays on the server, and the database
 * skips computing it. The board and its card take {@link ProjectBoardRow}, so
 * typecheck fails if either reads a column left out here.
 */
export const BOARD_COLUMNS = [
  "id",
  "current_stage",
  "is_completed",
  "cancellation",
  "plan_type",
  // Search (lib/search.ts PROJECT_SEARCH): name, phone, address, consumer no., team.
  "client_name",
  "client_phone",
  "address",
  "consumer_number",
  "coordinator_name",
  // The coordinator filter and the card's team line.
  "coordinator_ids",
  "coordinator_names",
  "plant_capacity",
  // The payment badge (PaymentSource) and the status filter.
  "total_cost",
  "advance_amount",
  "payments_total",
  "refunded_total",
  "written_off_total",
  "payment_pending",
  // The feasibility badge and filter (FeasibilityColumns).
  "feasibility_date",
  "feasibility_valid_until",
  "feasibility_days_left",
  "financing_type",
  "loan_bank_name",
  "days_in_stage",
  "milestones_done",
  "milestones_total",
  // The card's incentive line.
  "incentive_total",
  "incentive_paid",
  "incentive_count",
  "incentive_unpaid_count",
] as const satisfies readonly (keyof ProjectListRow)[];

export type BoardColumn = (typeof BOARD_COLUMNS)[number];

/** A project as the board has it: {@link BOARD_COLUMNS} of a `projects_list` row. */
export type ProjectBoardRow = Pick<ProjectListRow, BoardColumn>;

type Assert<T extends true> = T;

/**
 * The payment badge reads `PaymentSource`, whose fields are optional: a column
 * missing from the board would read as nothing paid rather than fail to
 * compile. This fails to compile instead.
 */
export type BoardReadsEveryPaymentColumn = Assert<
  Exclude<keyof PaymentSource, BoardColumn> extends never ? true : false
>;

/** The `select` for {@link BOARD_COLUMNS}. */
export const BOARD_SELECT = selectColumns(BOARD_COLUMNS);

function oneOf<T extends string>(values: readonly T[]) {
  return (value: string | null | undefined): value is T =>
    (values as readonly string[]).includes(value ?? "");
}

export const isProjectStatusFilter = oneOf(PROJECT_STATUS_FILTERS);
export const isFeasibilityFilter = oneOf(FEASIBILITY_FILTERS);
export const isIncentiveFilter = oneOf(INCENTIVE_FILTERS);
export const isPlanFilter = oneOf(PLAN_FILTERS);
export const isDocumentsFilter = oneOf(DOCUMENTS_FILTERS);
export const isProjectPaymentFilter = oneOf(PROJECT_PAYMENT_FILTERS);

export const DOCUMENTS_FILTER_LABELS: Record<DocumentsFilter, string> = {
  pending: "Documents to hand over",
};

/**
 * The documents filter as a row predicate — the client-side twin of the
 * repository's `documents_pending = true` (false on a plant handed over before
 * the app tracked handovers: the view leaves those out).
 */
export function matchesDocumentsFilter(
  row: Pick<ProjectListRow, "documents_pending">,
  filter: DocumentsFilter,
): boolean {
  switch (filter) {
    case "pending":
      return row.documents_pending === true;
  }
}

export const FEASIBILITY_FILTER_LABELS: Record<FeasibilityFilter, string> = {
  expiring: `Expiring (≤ ${FEASIBILITY_WARNING_DAYS} days)`,
  expired: "Feasibility expired",
  not_set: "Feasibility not set",
};

export const INCENTIVE_FILTER_LABELS: Record<IncentiveFilter, string> = {
  pending: "Incentive pending",
  partly_paid: "Incentive partly paid",
  paid: "Incentive paid",
};

/** The view columns the feasibility classification reads. */
export type FeasibilityColumns = Pick<
  ProjectListRow,
  | "is_completed"
  | "feasibility_date"
  | "feasibility_valid_until"
  | "feasibility_days_left"
  | "cancellation"
  | "plan_type"
>;

/**
 * A view row's feasibility status, with the same states and precedence as
 * `feasibilityStatus` in kseb.ts (not_set → closed → expired → expiring →
 * on_track). project-list.test.ts pins the two together.
 */
export function listRowFeasibility(row: FeasibilityColumns): FeasibilityStatus {
  if (!row.feasibility_date) {
    return { state: "not_set", validUntil: null, daysLeft: null };
  }

  // The view leaves days-left null once the plant is commissioned or the
  // project cancelled / refunded; it goes negative once the deadline passed.
  const closed =
    row.is_completed || row.cancellation != null || row.feasibility_days_left === null;
  const daysLeft = closed ? null : row.feasibility_days_left;
  const state = classifyFeasibility({ hasDate: true, closed, daysLeft });
  return { state, validUntil: row.feasibility_valid_until, daysLeft };
}

/**
 * The feasibility filter as a row predicate — the client-side twin of the
 * repository's SQL filter (projects.repository.ts), for the board and for
 * client-mode tables.
 *
 * Only an active project has a running clock, so only it can be expiring,
 * expired or missing its date; a commissioned, cancelled or refunded project has
 * none (the view leaves its days-left null), and a custom plan has no
 * feasibility date to miss.
 */
export function matchesFeasibilityFilter(
  row: FeasibilityColumns,
  filter: FeasibilityFilter,
): boolean {
  switch (filter) {
    case "expiring":
      return (
        !row.is_completed &&
        row.cancellation == null &&
        row.feasibility_days_left !== null &&
        row.feasibility_days_left >= 0 &&
        row.feasibility_days_left <= FEASIBILITY_WARNING_DAYS
      );
    case "expired":
      return (
        !row.is_completed &&
        row.cancellation == null &&
        row.feasibility_days_left !== null &&
        row.feasibility_days_left < 0
      );
    case "not_set":
      return (
        !row.is_completed &&
        !row.feasibility_date &&
        row.cancellation == null &&
        row.plan_type !== "custom"
      );
  }
}

/**
 * The status filter as a row predicate — the client-side twin of the
 * repository's SQL filter. Active and commissioned exclude cancelled / refunded
 * projects; "closed" is either of them.
 */
export function matchesProjectStatus(
  row: Pick<ProjectListRow, "is_completed" | "payment_pending" | "cancellation">,
  filter: ProjectStatusFilter,
): boolean {
  switch (filter) {
    case "active":
      return !row.is_completed && row.cancellation == null;
    case "completed":
      return row.is_completed && row.cancellation == null;
    case "payment_pending":
      return row.payment_pending === true && row.cancellation == null;
    case "cancelled":
      return row.cancellation === "cancelled";
    case "refunded":
      return row.cancellation === "refunded";
    case "closed":
      return row.cancellation != null;
  }
}

/**
 * The payment filter as a row predicate — the client-side twin of the
 * repository's `balance_due > 0 and cancellation is null` (pending) and
 * `balance_due <= 0` (settled). The balance is the app's own formula
 * (`paymentSummary`: total − advance − contract payments + refunds −
 * write-offs; KSEB fees never count), the view's `balance_due`.
 */
export function matchesProjectPayment(
  row: PaymentSource & Pick<ProjectListRow, "cancellation">,
  filter: ProjectPaymentFilter,
): boolean {
  const { balanceDue } = paymentSummary(row);
  return filter === "pending" ? balanceDue > 0 && row.cancellation == null : balanceDue <= 0;
}

/** Whether `id` is one of the sale's coordinators (the coordinator filter). */
export function matchesCoordinator(
  row: { coordinator_ids: readonly string[] | null },
  id: string,
): boolean {
  return row.coordinator_ids?.includes(id) ?? false;
}

/**
 * The most cards a lane draws until asked for all of them. A lane can hold
 * hundreds (the first stage, or Commissioned under "All projects"); drawing
 * every card froze phones for seconds. The lane's count stays the whole count.
 */
export const BOARD_LANE_CAP = 25;

/** The cards a lane draws, and how many it leaves for "Show all". */
export function laneCards<T>(
  items: readonly T[],
  showAll: boolean,
  cap: number = BOARD_LANE_CAP,
): { shown: readonly T[]; hidden: number } {
  if (showAll || items.length <= cap) return { shown: items, hidden: 0 };
  return { shown: items.slice(0, cap), hidden: items.length - cap };
}

/** The board's "every option" value for its filters. */
export const BOARD_ALL = "all";

/**
 * The board's filters. They live in the address (`replaceState`, no new read)
 * under the list's names — `status`, `feasibility`, `coordinator`, `q` — so
 * a reload, the back gesture and the project page's Back link come back to
 * the same board, and the List tab opens filtered the same way.
 */
export interface BoardFilters {
  /** The board shows active projects unless asked otherwise. */
  status: ProjectStatusFilter | typeof BOARD_ALL;
  feasibility: FeasibilityFilter | typeof BOARD_ALL;
  /** A coordinator's id (the office's filter), or every coordinator. */
  coordinator: string;
  /** The search, as typed. */
  q: string;
}

export const BOARD_DEFAULT_FILTERS: BoardFilters = {
  status: "active",
  feasibility: BOARD_ALL,
  coordinator: BOARD_ALL,
  q: "",
};

/**
 * The board's filters as the address has them. An unknown value reads as the
 * default, like the list's; a coordinator counts only when it is one of
 * `coordinatorIds` — the office's options (a coordinator has none: their
 * board is their own sales).
 */
export function boardFiltersFrom(
  params: { get(name: string): string | null } | null | undefined,
  coordinatorIds: readonly string[],
): BoardFilters {
  const status = params?.get("status");
  const feasibility = params?.get("feasibility");
  const coordinator = params?.get("coordinator");
  return {
    status:
      status === BOARD_ALL || isProjectStatusFilter(status)
        ? status
        : BOARD_DEFAULT_FILTERS.status,
    feasibility: isFeasibilityFilter(feasibility) ? feasibility : BOARD_ALL,
    coordinator: coordinator && coordinatorIds.includes(coordinator) ? coordinator : BOARD_ALL,
    q: params?.get("q") ?? "",
  };
}

/**
 * The address parameters for a change of the board's filters (null: leave the
 * address). A default leaves it, so a plain board stays `/projects`.
 */
export function boardFilterParams(
  changes: Partial<BoardFilters>,
): Record<string, string | null> {
  const params: Record<string, string | null> = {};
  if (changes.status !== undefined) {
    params.status = changes.status === BOARD_DEFAULT_FILTERS.status ? null : changes.status;
  }
  if (changes.feasibility !== undefined) {
    params.feasibility = changes.feasibility === BOARD_ALL ? null : changes.feasibility;
  }
  if (changes.coordinator !== undefined) {
    params.coordinator = changes.coordinator === BOARD_ALL ? null : changes.coordinator;
  }
  if (changes.q !== undefined) params.q = changes.q.trim() || null;
  return params;
}

/** Milestone progress from the view's counts (the list never loads milestones). */
export function listRowProgress(
  row: Pick<ProjectListRow, "milestones_done" | "milestones_total">,
): { done: number; total: number; pct: number } {
  const total = Number(row.milestones_total) || PROJECT_STAGES.length;
  const done = Math.min(Number(row.milestones_done) || 0, total);
  return { done, total, pct: Math.round((done / total) * 100) };
}

export type { IncentiveState };

type SaleIncentiveColumns = Pick<
  ProjectListRow,
  "incentive_count" | "incentive_unpaid_count" | "incentive_paid"
>;

/**
 * The state of a whole sale's incentives as the caller sees them (the view's
 * counts and instalment total cover the incentives the caller may read: the
 * office everyone's, a coordinator their own): none set, nothing paid yet, some
 * of it paid, all of it paid. It goes by money, not by people: a sale on which
 * one person has been paid in part is partly paid, as is one where one of two
 * people has been paid in full. An incentive of zero owes nothing, so it is paid.
 */
export function saleIncentiveState(row: SaleIncentiveColumns): IncentiveState {
  const count = Number(row.incentive_count) || 0;
  const unpaid = Number(row.incentive_unpaid_count) || 0;
  if (count === 0) return "unset";
  if (unpaid === 0) return "paid";
  return (Number(row.incentive_paid) || 0) > 0 ? "partly_paid" : "pending";
}

/**
 * The incentive filter on a sale. Without a coordinator, `pending` is any
 * unpaid incentive on the sale, `partly_paid` is "some money is paid and some is
 * still to pay", and `paid` is "every incentive that is set has been paid".
 *
 * With a coordinator (the office narrowing to one person), `pending` / `paid`
 * are about that person's own incentive. The view cannot say whose instalments
 * the paid money is, so `partly_paid` there is "this person is still owed, and
 * the sale has had money paid" — exact on a sale with one coordinator, and on a
 * shared one it matches the sale's own "Partly paid" badge.
 */
export function matchesSaleIncentiveFilter(
  row: SaleIncentiveColumns &
    Pick<ProjectListRow, "incentive_unpaid_coordinator_ids" | "incentive_paid_coordinator_ids">,
  filter: IncentiveFilter,
  coordinatorId?: string | null,
): boolean {
  const count = Number(row.incentive_count) || 0;
  const unpaid = Number(row.incentive_unpaid_count) || 0;
  const owed = coordinatorId
    ? (row.incentive_unpaid_coordinator_ids ?? []).includes(coordinatorId)
    : unpaid > 0;
  switch (filter) {
    case "pending":
      return owed;
    case "partly_paid":
      return owed && (Number(row.incentive_paid) || 0) > 0;
    case "paid":
      return coordinatorId
        ? (row.incentive_paid_coordinator_ids ?? []).includes(coordinatorId)
        : count > 0 && unpaid === 0;
  }
}

export const INCENTIVE_STATE: StatusRegistry<IncentiveState> = {
  unset: { label: INCENTIVE_STATE_LABELS.unset, badgeClass: TONES.gray },
  pending: { label: INCENTIVE_STATE_LABELS.pending, badgeClass: TONES.amber },
  partly_paid: { label: INCENTIVE_STATE_LABELS.partly_paid, badgeClass: TONES.blue },
  paid: { label: INCENTIVE_STATE_LABELS.paid, badgeClass: TONES.emerald },
};

/**
 * What the badge says: the state's label, except that an incentive agreed at
 * zero reads "Nothing owed" rather than "Paid" (nothing was ever paid, and none
 * is due — the views count it as paid for the same reason).
 */
export function incentiveStateLabel(
  state: IncentiveState,
  total: number | string | null | undefined,
): string {
  return state === "paid" && total != null && Number(total) === 0
    ? "Nothing owed"
    : INCENTIVE_STATE[state].label;
}
