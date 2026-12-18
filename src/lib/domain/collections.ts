import { COMPANY, STAGE_LABELS, STAGE_ORDER, currentStageOf } from "@/lib/constants";
import { spreadsheetText } from "@/lib/csv";
import { formatCurrency } from "@/lib/format";
import { digitsOnly, phoneNeedle } from "@/lib/search";
import type { ProjectStage } from "@/lib/types";
import { addDays, diffDays, isIsoDate } from "./dates";
import { fail, ok, type ActionResult } from "@/lib/result";
import type { ReportSale } from "./reports";
import { round2 } from "./rounding";
import { FIRST_STAGE, dueState, type ToCollect } from "./to-collect";

/**
 * The collection desk (/collections): every live sale that still owes money,
 * worked one by one by the office — who to call, what was said, when they
 * promised to pay, and which balances look wrong and need the data fixed
 * rather than a call.
 *
 * The rows are exactly what "Still to collect" counts (`dueState` in
 * to-collect.ts: a live project — not cancelled or refunded — with a balance
 * above zero, commissioned or in progress), read the same way as the Reports
 * page, so the desk's total is the report's total. Pure: the page, its CSV and
 * the daily reminders share it.
 */

// ---------------------------------------------------------------------------
// Follow-ups
// ---------------------------------------------------------------------------

export type FollowupOutcome = "called" | "no_answer" | "promised" | "disputed" | "other";

export const FOLLOWUP_OUTCOMES: readonly { value: FollowupOutcome; label: string }[] = [
  { value: "called", label: "Called" },
  { value: "no_answer", label: "No answer" },
  { value: "promised", label: "Promised to pay" },
  { value: "disputed", label: "Disputed" },
  { value: "other", label: "Other" },
];

export const FOLLOWUP_OUTCOME_LABELS = Object.fromEntries(
  FOLLOWUP_OUTCOMES.map((o) => [o.value, o.label]),
) as Record<FollowupOutcome, string>;

export function isFollowupOutcome(value: unknown): value is FollowupOutcome {
  return FOLLOWUP_OUTCOMES.some((o) => o.value === value);
}

/** The longest note (the table's CHECK). */
export const FOLLOWUP_NOTE_MAX = 1000;
/** How far ahead a promise or a next follow-up may be set. */
export const FOLLOWUP_MAX_DAYS_AHEAD = 366;

/** A follow-up as stored. */
export interface Followup {
  id: string;
  workOrderId: string;
  outcome: FollowupOutcome;
  note: string | null;
  promisedOn: string | null;
  nextFollowupOn: string | null;
  createdByName: string | null;
  createdAt: string;
}

/** A sale's latest follow-up and how many there are. */
export interface LatestFollowup extends Followup {
  count: number;
}

export interface FollowupInput {
  workOrderId: string;
  outcome: FollowupOutcome;
  note: string | null;
  promisedOn: string | null;
  nextFollowupOn: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The follow-up form, checked: a known outcome; a note of at most 1000
 * characters (needed for "Other"); a promise needs its day; the days are real
 * dates from today up to a year ahead.
 */
export function parseFollowup(
  input: {
    workOrderId: string | null;
    outcome: string | null;
    note: string | null;
    promisedOn: string | null;
    nextFollowupOn: string | null;
  },
  today: string,
): ActionResult<FollowupInput> {
  const workOrderId = input.workOrderId?.trim() ?? "";
  if (!UUID.test(workOrderId)) return fail("This sale could not be found — refresh the page.");
  if (!isFollowupOutcome(input.outcome)) return fail("Choose how the follow-up went.");
  const note = input.note?.replace(/\r\n/g, "\n").trim() || null;
  if (note && [...note].length > FOLLOWUP_NOTE_MAX) {
    return fail(`The note is too long — ${FOLLOWUP_NOTE_MAX} characters at most.`);
  }
  if (input.outcome === "other" && !note) return fail("Add a note to say what happened.");

  const latest = addDays(today, FOLLOWUP_MAX_DAYS_AHEAD);
  const day = (value: string | null, label: string): ActionResult<string | null> => {
    const v = value?.trim() || null;
    if (!v) return ok(null);
    if (!isIsoDate(v)) return fail(`${label} is not a valid date.`);
    if (v < today) return fail(`${label} cannot be in the past.`);
    if (v > latest) return fail(`${label} is more than a year away.`);
    return ok(v);
  };
  const promised = day(input.promisedOn, "The promised day");
  if (!promised.ok) return promised;
  const next = day(input.nextFollowupOn, "The next follow-up day");
  if (!next.ok) return next;
  if (input.outcome === "promised" && !promised.data) {
    return fail("Enter the day the client promised to pay.");
  }
  return ok({
    workOrderId,
    outcome: input.outcome,
    note,
    promisedOn: promised.data,
    nextFollowupOn: next.data,
  });
}

/** Where a sale's follow-up stands today. */
export type FollowupState = "overdue" | "due_today" | "scheduled" | "none";

export function followupState(f: Pick<Followup, "nextFollowupOn"> | null, today: string): FollowupState {
  if (!f?.nextFollowupOn) return "none";
  if (f.nextFollowupOn < today) return "overdue";
  return f.nextFollowupOn === today ? "due_today" : "scheduled";
}

/** A promise whose day has passed with no contract payment since the follow-up was logged. */
export function promiseBroken(
  f: Pick<Followup, "promisedOn" | "createdAt"> | null,
  lastPaymentOn: string | null,
  today: string,
  loggedOn: (createdAt: string) => string,
): boolean {
  if (!f?.promisedOn || f.promisedOn >= today) return false;
  return !lastPaymentOn || lastPaymentOn < loggedOn(f.createdAt);
}

// ---------------------------------------------------------------------------
// "Check data": balances that look wrong
// ---------------------------------------------------------------------------

export type CheckDataCode =
  | "balance_above_contract"
  | "stuck_at_first_step"
  | "price_per_kw"
  | "large_balance_small_plant";

export interface CheckDataFlag {
  code: CheckDataCode;
  /** Why, in a sentence the office can act on. */
  text: string;
}

/** A sale at the first step for this long after it was booked, with money in, looks stale. */
export const STUCK_DAYS = 60;
/** A price per kW this many times the median (or below 1/this) looks mistyped. */
export const PRICE_PER_KW_FACTOR = 3;
/** A balance this large… */
export const LARGE_BALANCE = 1_000_000;
/** …on a plant this small or smaller (a house) looks mistyped. */
export const RESIDENTIAL_MAX_KW = 10;

/** What the rules compare against, worked out once from every sale. */
export interface CheckDataContext {
  today: string;
  /** The median contract value per kW of live solar sales; null with too few to say. */
  medianPerKw: number | null;
}

/** Fewer solar sales than this and no median is trusted. */
const MIN_SALES_FOR_MEDIAN = 5;

/**
 * The median contract value per kW of live solar sales (a project, not
 * cancelled or refunded, with a capacity and a price): the yardstick for a
 * price that looks mistyped. The median, not the mean, so the mistyped ones
 * cannot move it.
 */
export function medianPricePerKw(
  sales: readonly Pick<ReportSale, "planType" | "capacityKw" | "totalCost" | "projectState">[],
): number | null {
  const values = sales
    .filter(
      (s) =>
        s.planType === "solar" &&
        (s.projectState === "active" || s.projectState === "commissioned") &&
        (s.capacityKw ?? 0) > 0 &&
        s.totalCost > 0,
    )
    .map((s) => s.totalCost / (s.capacityKw as number))
    .sort((a, b) => a - b);
  if (values.length < MIN_SALES_FOR_MEDIAN) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

const lakh = (n: number) => formatCurrency(n);

/**
 * Why a sale's figures look wrong, each with its reason (none: it looks
 * right). The office fixes the data before chasing the client:
 *   - the balance is above the contract value (refunds above what was paid,
 *     or a mistyped total);
 *   - money beyond the advance came in, yet it is still at the first step 60+ days after it was
 *     booked (the steps were never updated after the import);
 *   - its price per kW is more than 3× the median of live solar sales, or
 *     below a third of it (a total typed with an extra digit, or the kW);
 *   - a balance of ₹10 lakh or more on a plant of 10 kW or less.
 */
export function checkDataFlags(
  sale: Pick<
    ReportSale,
    | "balanceDue"
    | "totalCost"
    | "receivedToDate"
    | "advanceAmount"
    | "orderDate"
    | "planType"
    | "capacityKw"
    | "currentStage"
    | "projectState"
  >,
  ctx: CheckDataContext,
): CheckDataFlag[] {
  const flags: CheckDataFlag[] = [];
  if (round2(sale.balanceDue) > round2(sale.totalCost)) {
    flags.push({
      code: "balance_above_contract",
      text: `The balance (${lakh(sale.balanceDue)}) is more than the contract value (${lakh(sale.totalCost)}).`,
    });
  }
  const atFirstStep =
    sale.projectState === "active" &&
    sale.planType === "solar" &&
    currentStageOf(sale.currentStage ?? FIRST_STAGE) === FIRST_STAGE;
  if (
    atFirstStep &&
    sale.receivedToDate > sale.advanceAmount &&
    isIsoDate(sale.orderDate) &&
    diffDays(sale.orderDate, ctx.today) > STUCK_DAYS
  ) {
    flags.push({
      code: "stuck_at_first_step",
      text: `Payments beyond the advance came in but the project has not moved past the first step (${STAGE_LABELS[FIRST_STAGE]}), ${diffDays(sale.orderDate, ctx.today)} days after it was booked — update its steps.`,
    });
  }
  const kw = sale.capacityKw ?? 0;
  if (ctx.medianPerKw && sale.planType === "solar" && kw > 0 && sale.totalCost > 0) {
    const perKw = sale.totalCost / kw;
    if (perKw > ctx.medianPerKw * PRICE_PER_KW_FACTOR || perKw < ctx.medianPerKw / PRICE_PER_KW_FACTOR) {
      flags.push({
        code: "price_per_kw",
        text: `${lakh(Math.round(perKw))} per kW, against a usual ${lakh(Math.round(ctx.medianPerKw))} — check the contract value and the capacity.`,
      });
    }
  }
  if (sale.balanceDue >= LARGE_BALANCE && sale.planType === "solar" && kw > 0 && kw <= RESIDENTIAL_MAX_KW) {
    flags.push({
      code: "large_balance_small_plant",
      text: `A balance of ${lakh(sale.balanceDue)} on a ${kw} kW plant — check the contract value.`,
    });
  }
  return flags;
}

// ---------------------------------------------------------------------------
// The desk's rows
// ---------------------------------------------------------------------------

/** One sale on the desk. Plain data: it crosses to the client. */
export interface CollectionRow {
  workOrderId: string;
  projectId: string;
  clientName: string;
  /** On screen only (call, WhatsApp): never written to a file. */
  clientPhone: string | null;
  coordinatorIds: string[];
  coordinatorNames: string[];
  /** Commissioned (a custom plan handed over): due now. */
  dueNow: boolean;
  /** The step it stands at; "commissioned" once commissioned. */
  stage: ProjectStage | "commissioned";
  stageLabel: string;
  plan: string;
  /** A custom plan's `plan` is its description, not a capacity. */
  planType: ReportSale["planType"];
  contractValue: number;
  received: number;
  balance: number;
  /** The last money in: a contract payment, else the advance (paid day, or the order date). */
  lastPaymentOn: string | null;
  lastPaymentIsAdvance: boolean;
  /** Whole days since `lastPaymentOn`; null when nothing was ever paid. */
  daysSincePayment: number | null;
  orderDate: string;
  followup: LatestFollowup | null;
  followupState: FollowupState;
  flags: CheckDataFlag[];
}

/** Each sale's last money in. */
function lastMoneyIn(sale: ReportSale): { on: string | null; advance: boolean } {
  if (sale.lastPaymentOn) return { on: sale.lastPaymentOn, advance: false };
  if (sale.advanceAmount > 0) return { on: sale.advancePaidOn ?? sale.orderDate ?? null, advance: true };
  return { on: null, advance: false };
}

/**
 * The desk's rows: every sale "Still to collect" counts (and nothing else),
 * with its last payment, latest follow-up and data flags.
 */
export function collectionRows(
  sales: readonly ReportSale[],
  followups: ReadonlyMap<string, LatestFollowup>,
  today: string,
): CollectionRow[] {
  const ctx: CheckDataContext = { today, medianPerKw: medianPricePerKw(sales) };
  const seen = new Set<string>();
  const rows: CollectionRow[] = [];
  for (const sale of sales) {
    if (seen.has(sale.id)) continue;
    seen.add(sale.id);
    const state = dueState(sale);
    if ((state !== "commissioned" && state !== "in_progress") || !sale.projectId) continue;
    const dueNow = state === "commissioned";
    const stage = dueNow ? "commissioned" : currentStageOf(sale.currentStage ?? FIRST_STAGE);
    const last = lastMoneyIn(sale);
    const followup = followups.get(sale.id) ?? null;
    rows.push({
      workOrderId: sale.id,
      projectId: sale.projectId,
      clientName: sale.clientName,
      clientPhone: sale.clientPhone,
      coordinatorIds: sale.coordinatorIds,
      coordinatorNames: sale.coordinatorNames,
      dueNow,
      stage,
      stageLabel: stage === "commissioned" ? (sale.planType === "custom" ? "Handed over" : "Commissioned") : STAGE_LABELS[stage],
      plan: sale.plan,
      planType: sale.planType,
      contractValue: sale.totalCost,
      received: sale.receivedToDate,
      balance: sale.balanceDue,
      lastPaymentOn: last.on,
      lastPaymentIsAdvance: last.advance,
      daysSincePayment: last.on && isIsoDate(last.on) ? Math.max(0, diffDays(last.on, today)) : null,
      orderDate: sale.orderDate,
      followup,
      followupState: followupState(followup, today),
      flags: checkDataFlags(sale, ctx),
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Filters, sort and pages (in the URL; applied on the server)
// ---------------------------------------------------------------------------

export type StageFilter = "due_now" | "in_progress" | ProjectStage;
export type QuietFilter = "30" | "60" | "90";
export type FollowupFilter = "due" | "due_today" | "overdue" | "none" | "broken";
export type BalanceFilter = "lt1l" | "1l-5l" | "5l-10l" | "10l+";
export type CollectionSort = "balance" | "oldest_payment" | "next_followup";

export interface CollectionFilters {
  q: string;
  coordinator: string | null;
  stage: StageFilter | null;
  balance: BalanceFilter | null;
  quiet: QuietFilter | null;
  followup: FollowupFilter | null;
  check: boolean;
  sort: CollectionSort;
  page: number;
}

export const COLLECTIONS_PAGE_SIZE = 20;

export const STAGE_FILTER_OPTIONS: readonly { value: StageFilter; label: string }[] = [
  { value: "due_now", label: "Due now (commissioned)" },
  { value: "in_progress", label: "In progress (any step)" },
  ...STAGE_ORDER.map((s) => ({ value: s, label: STAGE_LABELS[s] })),
];

export const BALANCE_FILTER_OPTIONS: readonly { value: BalanceFilter; label: string; min: number; max: number }[] = [
  { value: "lt1l", label: "Under ₹1 lakh", min: 0, max: 100_000 },
  { value: "1l-5l", label: "₹1 – 5 lakh", min: 100_000, max: 500_000 },
  { value: "5l-10l", label: "₹5 – 10 lakh", min: 500_000, max: 1_000_000 },
  { value: "10l+", label: "₹10 lakh and more", min: 1_000_000, max: Number.POSITIVE_INFINITY },
];

export const QUIET_FILTER_OPTIONS: readonly { value: QuietFilter; label: string }[] = [
  { value: "30", label: "No payment in 30+ days" },
  { value: "60", label: "No payment in 60+ days" },
  { value: "90", label: "No payment in 90+ days" },
];

export const FOLLOWUP_FILTER_OPTIONS: readonly { value: FollowupFilter; label: string }[] = [
  { value: "due", label: "Follow-up due (today or overdue)" },
  { value: "due_today", label: "Follow-up due today" },
  { value: "overdue", label: "Follow-up overdue" },
  { value: "broken", label: "Promise passed, no payment" },
  { value: "none", label: "Never followed up" },
];

export const SORT_OPTIONS: readonly { value: CollectionSort; label: string }[] = [
  { value: "balance", label: "Largest balance first" },
  { value: "oldest_payment", label: "Oldest last payment first" },
  { value: "next_followup", label: "Next follow-up first" },
];

const oneOf = <T extends string>(options: readonly { value: T }[], value: unknown): T | null =>
  options.some((o) => o.value === value) ? (value as T) : null;

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The filters from the URL; anything unknown is dropped. */
export function parseCollectionFilters(sp: Params): CollectionFilters {
  const page = Number.parseInt(first(sp.page) ?? "", 10);
  const coordinator = first(sp.coordinator)?.trim() ?? "";
  return {
    q: (first(sp.q) ?? "").trim().slice(0, 100),
    coordinator: coordinator === "none" || UUID.test(coordinator) ? coordinator : null,
    stage: oneOf(STAGE_FILTER_OPTIONS, first(sp.stage)),
    balance: oneOf(BALANCE_FILTER_OPTIONS, first(sp.balance)),
    quiet: oneOf(QUIET_FILTER_OPTIONS, first(sp.quiet)),
    followup: oneOf(FOLLOWUP_FILTER_OPTIONS, first(sp.followup)),
    check: first(sp.check) === "1",
    sort: oneOf(SORT_OPTIONS, first(sp.sort)) ?? "balance",
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}

/** The filters as a query string (defaults left out); `page` 1 is left out too. */
export function collectionFiltersQuery(f: Partial<CollectionFilters>): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.coordinator) p.set("coordinator", f.coordinator);
  if (f.stage) p.set("stage", f.stage);
  if (f.balance) p.set("balance", f.balance);
  if (f.quiet) p.set("quiet", f.quiet);
  if (f.followup) p.set("followup", f.followup);
  if (f.check) p.set("check", "1");
  if (f.sort && f.sort !== "balance") p.set("sort", f.sort);
  if (f.page && f.page > 1) p.set("page", String(f.page));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const COLLECTIONS_PATH = "/collections";

export function collectionsHref(f: Partial<CollectionFilters>): string {
  return `${COLLECTIONS_PATH}${collectionFiltersQuery(f)}`;
}

/** Whether any filter narrows the list (sort and page do not). */
export function isFiltered(f: CollectionFilters): boolean {
  return Boolean(f.q || f.coordinator || f.stage || f.balance || f.quiet || f.followup || f.check);
}

function matchesQuery(row: CollectionRow, q: string): boolean {
  const needle = q.toLowerCase();
  if (!needle) return true;
  if (row.clientName.toLowerCase().includes(needle)) return true;
  if (row.coordinatorNames.some((n) => n.toLowerCase().includes(needle))) return true;
  const digits = digitsOnly(q);
  if (digits && digits.length >= 4) {
    const phone = digitsOnly(row.clientPhone);
    if (phone?.includes(phoneNeedle(digits))) return true;
  }
  return false;
}

/**
 * The rows the filters keep. `loggedOn` turns a follow-up's timestamp into its
 * India day (for "promise passed, no payment").
 */
export function filterCollections(
  rows: readonly CollectionRow[],
  f: CollectionFilters,
  today: string,
  loggedOn: (createdAt: string) => string,
): CollectionRow[] {
  const band = f.balance ? BALANCE_FILTER_OPTIONS.find((b) => b.value === f.balance) : null;
  return rows.filter((row) => {
    if (f.q && !matchesQuery(row, f.q)) return false;
    if (f.coordinator === "none" ? row.coordinatorIds.length > 0 : f.coordinator && !row.coordinatorIds.includes(f.coordinator)) {
      return false;
    }
    if (f.stage === "due_now" && !row.dueNow) return false;
    if (f.stage === "in_progress" && row.dueNow) return false;
    if (f.stage && f.stage !== "due_now" && f.stage !== "in_progress" && row.stage !== f.stage) return false;
    if (band && !(row.balance >= band.min && row.balance < band.max)) return false;
    if (f.quiet && row.daysSincePayment !== null && row.daysSincePayment < Number(f.quiet)) return false;
    if (f.followup) {
      const s = row.followupState;
      if (f.followup === "due" && s !== "due_today" && s !== "overdue") return false;
      if (f.followup === "due_today" && s !== "due_today") return false;
      if (f.followup === "overdue" && s !== "overdue") return false;
      if (f.followup === "none" && row.followup !== null) return false;
      if (
        f.followup === "broken" &&
        !promiseBroken(row.followup, row.lastPaymentIsAdvance ? null : row.lastPaymentOn, today, loggedOn)
      ) {
        return false;
      }
    }
    if (f.check && row.flags.length === 0) return false;
    return true;
  });
}

/** The rows in the chosen order; ties by balance, then name, then id. */
export function sortCollections(rows: readonly CollectionRow[], sort: CollectionSort): CollectionRow[] {
  const byBalance = (a: CollectionRow, b: CollectionRow) =>
    b.balance - a.balance || a.clientName.localeCompare(b.clientName) || a.workOrderId.localeCompare(b.workOrderId);
  const list = [...rows];
  if (sort === "oldest_payment") {
    // Never paid first, then the longest since a payment.
    const days = (r: CollectionRow) => r.daysSincePayment ?? Number.POSITIVE_INFINITY;
    return list.sort((a, b) => days(b) - days(a) || byBalance(a, b));
  }
  if (sort === "next_followup") {
    // Soonest (most overdue) first; sales with no follow-up day last.
    const next = (r: CollectionRow) => r.followup?.nextFollowupOn ?? "9999-12-31";
    return list.sort((a, b) => next(a).localeCompare(next(b)) || byBalance(a, b));
  }
  return list.sort(byBalance);
}

export interface CollectionPage {
  rows: CollectionRow[];
  /** Rows the filters keep (every page). */
  total: number;
  /** Σ balance of those. */
  totalBalance: number;
  page: number;
  pages: number;
}

export function pageOf(rows: readonly CollectionRow[], page: number, size = COLLECTIONS_PAGE_SIZE): CollectionPage {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const units = rows.reduce((sum, r) => sum + Math.round(r.balance * 100), 0);
  return {
    rows: rows.slice((current - 1) * size, current * size),
    total: rows.length,
    totalBalance: round2(units / 100),
    page: current,
    pages,
  };
}

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

export interface CollectionSummary {
  total: { count: number; amount: number };
  dueNow: { count: number; amount: number };
  inProgress: { count: number; amount: number };
  /** Net collected this month so far (advances + contract payments − refunds). */
  collectedThisMonth: number;
  followupsDueToday: number;
  followupsOverdue: number;
  brokenPromises: number;
  checkData: number;
}

export function collectionSummary(
  toCollect: ToCollect,
  rows: readonly CollectionRow[],
  collectedThisMonth: number,
  today: string,
  loggedOn: (createdAt: string) => string,
): CollectionSummary {
  return {
    total: toCollect.total,
    dueNow: toCollect.commissioned,
    inProgress: toCollect.inProgress,
    collectedThisMonth,
    followupsDueToday: rows.filter((r) => r.followupState === "due_today").length,
    followupsOverdue: rows.filter((r) => r.followupState === "overdue").length,
    brokenPromises: rows.filter((r) =>
      promiseBroken(r.followup, r.lastPaymentIsAdvance ? null : r.lastPaymentOn, today, loggedOn),
    ).length,
    checkData: rows.filter((r) => r.flags.length > 0).length,
  };
}

// ---------------------------------------------------------------------------
// The WhatsApp reminder
// ---------------------------------------------------------------------------

/** The office number the client is asked to call (the first of COMPANY.phone). */
export function officePhone(): string {
  return COMPANY.phone.split(",")[0].trim();
}

/**
 * A polite payment reminder, from the sale's own figures and nothing else: the
 * client's name, the plant, the balance and the office number. It never names
 * a date or threatens anything; the staff member reads it before sending.
 */
export function paymentReminderText(
  row: Pick<CollectionRow, "clientName" | "plan" | "planType" | "balance" | "dueNow">,
): string {
  const name = row.clientName.trim() || "customer";
  const plan = row.plan.trim();
  // A custom plan is not a solar plant, and its label is a description.
  const what =
    row.planType === "custom"
      ? plan
        ? `your order (${plan})`
        : "your order"
      : plan
        ? `your ${plan} solar plant order`
        : "your order";
  const lines = [
    `Dear ${name},`,
    "",
    `This is a gentle reminder from ${COMPANY.name} that a balance of ${formatCurrency(row.balance)} is due on ${what}.`,
    row.dueNow
      ? "Your plant is commissioned. We would be grateful if you could clear the balance at your earliest convenience."
      : "We would be grateful if you could arrange the payment as agreed.",
    `If you have already paid, or have any question, please call us on ${officePhone()}.`,
    "",
    "Thank you.",
    `— ${COMPANY.name}`,
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// The CSV (office only; no phone numbers in a file)
// ---------------------------------------------------------------------------

export const COLLECTIONS_CSV_HEADER = [
  "client_name",
  "coordinators",
  "stage",
  "due_now",
  "contract_value",
  "received",
  "balance",
  "last_payment_on",
  "days_since_payment",
  "last_followup_on",
  "last_followup_outcome",
  "promised_on",
  "next_followup_on",
  "check_data",
] as const;

const money = (n: number) => round2(n).toFixed(2);

/**
 * The filtered list as rows. Free text (names, the reasons) goes through
 * `spreadsheetText`, so nothing typed into the app runs as a formula in Excel;
 * phone numbers are never written to a file.
 */
export function collectionsCsvRows(
  rows: readonly CollectionRow[],
  loggedOn: (createdAt: string) => string,
): string[][] {
  return [
    [...COLLECTIONS_CSV_HEADER],
    ...rows.map((r) => [
      spreadsheetText(r.clientName),
      spreadsheetText(r.coordinatorNames.join(" + ")),
      r.stageLabel,
      r.dueNow ? "yes" : "no",
      money(r.contractValue),
      money(r.received),
      money(r.balance),
      r.lastPaymentOn ?? "",
      r.daysSincePayment === null ? "" : String(r.daysSincePayment),
      r.followup ? loggedOn(r.followup.createdAt) : "",
      r.followup ? FOLLOWUP_OUTCOME_LABELS[r.followup.outcome] : "",
      r.followup?.promisedOn ?? "",
      r.followup?.nextFollowupOn ?? "",
      spreadsheetText(r.flags.map((f) => f.text).join(" | ")),
    ]),
  ];
}

/** bss-collections-2026-12-18.csv. */
export function collectionsFileName(today: string): string {
  return `bss-collections-${today}.csv`;
}
