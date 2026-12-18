import { spreadsheetText } from "@/lib/csv";
import { istDateOf } from "./dates";
import type { ReportPayment, ReportProject, ReportSale } from "./reports";
import { round2, splitUnits } from "./rounding";
import { NO_COORDINATOR_ROW, type DueTotal, type ToCollectCoordinatorRow } from "./to-collect";

/**
 * "Still to collect — as at the end of a past month": what clients owed BSS on
 * their contracts on the last day of that month, rebuilt from the ledger. The
 * live figure (`stillToCollect`, as of today) stays beside it.
 *
 * Who counts (the rules the "how counted" note prints):
 * - a sale with a project today (it was approved) whose ORDER DATE is on or
 *   before the month end. The order date is the contract's date; the app keeps
 *   no approval date of its own (a project's creation is the approval, and the
 *   imported projects were all created on the import day), so a sale booked by
 *   the month end and approved later counts as owed at the month end;
 * - not cancelled or refunded by the month end: a project cancelled after it
 *   counts (it was live then); one cancelled on or before it, or with no
 *   cancellation day on record, does not;
 * - sales awaiting approval, rejected sales and KSEB fees never count.
 *
 * The balance at the month end, from today's balance and the ledger:
 *   contract total − advance (when paid by the month end; an advance with no
 *   day recorded counts from the order date) − contract payments dated on or
 *   before the month end + refunds dated on or before it − write-offs dated on
 *   or before it.
 * Worked from today's balance by adding back what is dated after the month
 * end, so only those entries need to be read. Only balances above zero count
 * (an overpaid sale never lowers the total).
 *
 * Commissioned or in progress as at the month end: by the commissioning day
 * (India time) when it is on record. A plant commissioned with no day on
 * record (the imported ones) is counted as commissioned — it was sold by the
 * month end and is commissioned now, and nothing says when.
 *
 * Not recorded, so taken as they are today: the contract total (contracts are
 * not versioned), who is on the sale (by coordinator), and the step a project
 * stood at (so "by stage" is only ever as of today).
 */

export interface ToCollectAtMonthEnd {
  /** The month's last day (YYYY-MM-DD). */
  asAt: string;
  /** Commissioned + in progress, as at the month end. */
  total: DueTotal;
  commissioned: DueTotal;
  inProgress: DueTotal;
  /** Of the commissioned: counted so without a commissioning day on record. */
  commissionedUndated: DueTotal;
  coordinators: {
    rows: ToCollectCoordinatorRow[];
    totals: { projects: number; shared: number; dueNow: number; inProgress: number; total: number };
  };
}

const toUnits = (value: number) => Math.round(value * 100);
const fromUnits = (units: number) => round2(units / 100);

type Units = { count: number; units: number };
const zero = (): Units => ({ count: 0, units: 0 });
const done = (t: Units): DueTotal => ({ count: t.count, amount: fromUnits(t.units) });

/**
 * The balance a sale had at the end of the day `asAt`: today's balance with
 * everything dated after it taken back out. `after` holds the sale's ledger
 * entries dated after `asAt` (any others are ignored).
 */
export function balanceAsAt(
  sale: Pick<ReportSale, "balanceDue" | "advanceAmount" | "advancePaidOn" | "orderDate">,
  after: readonly Pick<ReportPayment, "paidOn" | "amount" | "purpose">[],
  asAt: string,
): number {
  let units = toUnits(sale.balanceDue);
  const advanceOn = sale.advancePaidOn ?? sale.orderDate;
  if (sale.advanceAmount > 0 && advanceOn > asAt) units += toUnits(sale.advanceAmount);
  for (const p of after) {
    if (p.paidOn <= asAt) continue;
    if (p.purpose === "contract" || p.purpose === "write_off") units += toUnits(p.amount);
    else if (p.purpose === "refund") units -= toUnits(p.amount);
  }
  return fromUnits(units);
}

/** Where a sale stood at the month end: owing as commissioned, as in progress, or not counted. */
export type MonthEndState = "commissioned" | "commissioned_undated" | "in_progress" | null;

export function monthEndState(
  sale: Pick<ReportSale, "projectState" | "orderDate">,
  project: Pick<ReportProject, "isCompleted" | "completedAt" | "cancellation" | "cancelledOn"> | null,
  asAt: string,
): MonthEndState {
  if (sale.projectState === "none" || !project) return null;
  if (!sale.orderDate || sale.orderDate > asAt) return null;
  if (project.cancellation && (!project.cancelledOn || project.cancelledOn <= asAt)) return null;
  if (!project.isCompleted) return "in_progress";
  if (!project.completedAt) return "commissioned_undated";
  return istDateOf(project.completedAt) <= asAt ? "commissioned" : "in_progress";
}

/**
 * The figures as at `asAt` (a past month's last day), in one pass over the
 * sales. `projects` are every project (by work order); `paymentsAfter` every
 * ledger entry dated after `asAt` (earlier ones may be included: ignored).
 */
export function stillToCollectAt(
  sales: readonly ReportSale[],
  projects: readonly ReportProject[],
  paymentsAfter: readonly ReportPayment[],
  asAt: string,
): ToCollectAtMonthEnd {
  const projectOf = new Map(projects.map((p) => [p.workOrderId, p]));
  const laterOf = new Map<string, ReportPayment[]>();
  for (const p of paymentsAfter) {
    if (p.paidOn <= asAt) continue;
    const list = laterOf.get(p.workOrderId);
    if (list) list.push(p);
    else laterOf.set(p.workOrderId, [p]);
  }

  const commissioned = zero();
  const undated = zero();
  const inProgress = zero();
  let shared = 0;

  const KEY_NONE = "\u0000none";
  type RowUnits = Omit<ToCollectCoordinatorRow, "total">;
  const rows = new Map<string, RowUnits>();
  const rowFor = (id: string | null, name: string): RowUnits => {
    const key = id ?? KEY_NONE;
    let row = rows.get(key);
    if (!row) {
      row = { id, name, projects: 0, shared: 0, dueNow: 0, inProgress: 0 };
      rows.set(key, row);
    }
    return row;
  };

  const seen = new Set<string>();
  for (const sale of sales) {
    if (seen.has(sale.id)) continue;
    seen.add(sale.id);
    const state = monthEndState(sale, projectOf.get(sale.id) ?? null, asAt);
    if (state === null) continue;
    const units = toUnits(balanceAsAt(sale, laterOf.get(sale.id) ?? [], asAt));
    if (units <= 0) continue;

    const isCommissioned = state !== "in_progress";
    const t = isCommissioned ? commissioned : inProgress;
    t.count += 1;
    t.units += units;
    if (state === "commissioned_undated") {
      undated.count += 1;
      undated.units += units;
    }

    const people =
      sale.coordinatorIds.length > 0
        ? sale.coordinatorIds.map((id, i) => rowFor(id, sale.coordinatorNames[i] ?? "Unknown"))
        : [rowFor(null, NO_COORDINATOR_ROW)];
    const isShared = people.length > 1;
    if (isShared) shared += 1;
    const parts = splitUnits(units, people.length);
    people.forEach((row, i) => {
      row.projects += 1;
      if (isShared) row.shared += 1;
      if (isCommissioned) row.dueNow += parts[i];
      else row.inProgress += parts[i];
    });
  }

  const coordinatorRows: ToCollectCoordinatorRow[] = [...rows.values()]
    .map((row) => ({
      ...row,
      dueNow: fromUnits(row.dueNow),
      inProgress: fromUnits(row.inProgress),
      total: fromUnits(row.dueNow + row.inProgress),
    }))
    .sort(
      (a, b) =>
        b.total - a.total ||
        Number(a.id === null) - Number(b.id === null) ||
        a.name.localeCompare(b.name),
    );

  const total = {
    count: commissioned.count + inProgress.count,
    units: commissioned.units + inProgress.units,
  };
  return {
    asAt,
    total: done(total),
    commissioned: done(commissioned),
    inProgress: done(inProgress),
    commissionedUndated: done(undated),
    coordinators: {
      rows: coordinatorRows,
      totals: {
        projects: total.count,
        shared,
        dueNow: fromUnits(commissioned.units),
        inProgress: fromUnits(inProgress.units),
        total: fromUnits(total.units),
      },
    },
  };
}

/** How the month-end figure is counted, in plain words (screen, PDF and CSV note). */
export const MONTH_END_NOTE =
  "Rebuilt from the ledger: sales booked (order date) by the month end and approved, not cancelled or refunded by then; contract total less the advance (if paid by then), contract payments and write-offs dated by then, plus refunds dated by then; only balances above zero. Commissioned by the commissioning day; a plant commissioned with no day on record (imported) counts as commissioned. The contract total and who is on each sale are as they are today; the step a project stood at on a past day is not recorded, so by stage is as of today only.";

// ---------------------------------------------------------------------------
// The CSV
// ---------------------------------------------------------------------------

export const MONTH_END_CSV_HEADER = [
  "as_at",
  "section",
  "name",
  "projects",
  "commissioned_due",
  "in_progress",
  "total",
] as const;

const money = (n: number) => round2(n).toFixed(2);

/** The month-end figures as rows: the summary, then by coordinator with its total. */
export function monthEndCsvRows(t: ToCollectAtMonthEnd): string[][] {
  const line = (
    section: string,
    name: string,
    projects: number,
    due: number | null,
    inProgress: number | null,
    total: number,
  ) => [
    t.asAt,
    section,
    spreadsheetText(name),
    String(projects),
    due === null ? "" : money(due),
    inProgress === null ? "" : money(inProgress),
    money(total),
  ];
  const c = t.coordinators;
  return [
    [...MONTH_END_CSV_HEADER],
    line("summary", "Still to collect", t.total.count, t.commissioned.amount, t.inProgress.amount, t.total.amount),
    line("summary", "Commissioned", t.commissioned.count, t.commissioned.amount, null, t.commissioned.amount),
    line(
      "summary",
      "Commissioned - no day on record",
      t.commissionedUndated.count,
      t.commissionedUndated.amount,
      null,
      t.commissionedUndated.amount,
    ),
    line("summary", "In progress", t.inProgress.count, null, t.inProgress.amount, t.inProgress.amount),
    ...c.rows.map((r) => line("by_coordinator", r.name, r.projects, r.dueNow, r.inProgress, r.total)),
    line("by_coordinator_total", "Total", c.totals.projects, c.totals.dueNow, c.totals.inProgress, c.totals.total),
  ];
}

/** bss-to-collect-at-2026-10-31.csv. */
export function monthEndFileName(asAt: string): string {
  return `bss-to-collect-at-${asAt}.csv`;
}
