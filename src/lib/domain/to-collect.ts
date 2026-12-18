import { spreadsheetText } from "@/lib/csv";
import { STAGE_ORDER, STAGE_LABELS, currentStageOf } from "@/lib/constants";
import type { ProjectStage } from "@/lib/types";
import type { ReportSale } from "./reports";
import { round2, splitUnits } from "./rounding";

/**
 * "Still to collect": the money clients still owe BSS on their contracts, as of
 * today, for the monthly report (/reports, its PDF and a small CSV).
 *
 * The balance is the app's own, the `balance_due` of `work_orders_list` (the
 * same expression as `projects_list` and `paymentSummary` in payment.ts):
 *
 *   balance due = total cost − advance − Σ contract payments + Σ refunds − Σ write-offs
 *
 * KSEB fees, whoever paid them, are never part of it.
 *
 * What counts — by the PROJECT's state, never by the work order's status (no
 * database guard stops a rejected status on a sale that has a project, and
 * `dashboard_metrics()` and `projects_list` look only at the project):
 * - a live project (not cancelled or refunded) with a balance above zero is in
 *   the total: "commissioned · due now" once commissioned (a custom plan once
 *   handed over), "in progress" before. The commissioned part is, by
 *   construction, the dashboard's Outstanding Collections
 *   (`dashboard_metrics().outstanding_amount`, `commissioned_unpaid`);
 * - a live project paid more than its contract is "overpaid": shown apart and
 *   never netted against what others owe;
 * - a sale awaiting approval (no project yet) with a balance is shown apart,
 *   outside the total;
 * - cancelled and refunded projects owe nothing (the app-wide rule), and a
 *   rejected sale without a project was never owed.
 *
 * By stage (`byStage`): every LIVE project (not cancelled or refunded; sales
 * awaiting approval have no project yet) in the step it stands at — the eight
 * solar steps, then "Commissioned" — with its contract value, what was
 * received and what is still to collect. A custom plan has one step, its
 * Handover: while open it counts under the last solar step (Plant
 * Commissioning), once handed over under Commissioned. The still-to-collect
 * column is exactly the balances counted in the total above, so its footer
 * equals the "Still to collect" total (overpaid projects owe 0 there, never
 * a negative).
 *
 * Each sale counts once, however many coordinators share it. Sums are in whole
 * paise, so they agree with SQL's `sum(numeric)` to the paisa.
 *
 * Live, not "as at the end of the month": contracts are not versioned and many
 * imported projects have no commissioning or cancellation date, so a past
 * month's figure cannot be rebuilt truthfully.
 */

/** A count of projects (or sales) and their amount, to the paisa. */
export interface DueTotal {
  count: number;
  amount: number;
}

/** The stage every solar project starts at: the stale imports wait here. */
export const FIRST_STAGE: ProjectStage = STAGE_ORDER[0];

export const NO_COORDINATOR_ROW = "No coordinator";

/** One person's share of what is still owed on their sales. */
export interface ToCollectCoordinatorRow {
  /** Null for the "No coordinator" row. */
  id: string | null;
  name: string;
  /** Their live projects with a balance (a shared one counts for each person). */
  projects: number;
  /** Of those, how many they share with someone else. */
  shared: number;
  /** Their share of the commissioned balances. */
  dueNow: number;
  /** Their share of the in-progress balances. */
  inProgress: number;
  total: number;
}

/** One commissioned project with a balance (the largest are listed). */
export interface ToCollectLine {
  workOrderId: string;
  projectId: string;
  clientName: string;
  /** On screen only (tap to call): never printed in the PDF or the CSV. */
  clientPhone: string | null;
  coordinatorNames: string[];
  balanceDue: number;
  /** The last contract instalment (the advance is not counted); null when none. */
  lastPaymentOn: string | null;
}

/** The by-stage table's last row: live projects that are commissioned (a custom plan: handed over). */
export const BY_STAGE_COMMISSIONED = "commissioned" as const;
export type ByStageKey = ProjectStage | typeof BY_STAGE_COMMISSIONED;

/** One step of the by-stage table. */
export interface ByStageRow {
  key: ByStageKey;
  label: string;
  /** Live projects standing at this step (paid up or not). */
  projects: number;
  /** Σ their contract value (total cost). */
  contractValue: number;
  /** Σ net received (advance + contract payments − refunds). */
  received: number;
  /** Σ their balance still due (never negative). */
  toCollect: number;
}

export interface ToCollect {
  /** Today (India): the figures are live whichever month is selected. */
  asOf: string;
  /** Commissioned + in progress. */
  total: DueTotal;
  commissioned: DueTotal;
  inProgress: DueTotal;
  /** Of the in-progress ones, solar projects still at the first stage. */
  inProgressFirstStage: DueTotal;
  /** Not in the total: sales awaiting approval with a balance. */
  awaitingApproval: DueTotal;
  /** Not in the total: live projects paid above their contract (amount = what they hold above it). */
  overpaid: DueTotal;
  coordinators: {
    rows: ToCollectCoordinatorRow[];
    /** Each project once: equal to the tiles. */
    totals: { projects: number; shared: number; dueNow: number; inProgress: number; total: number };
  };
  /** The largest commissioned balances, biggest first. */
  largest: ToCollectLine[];
  /** Live projects per step, as of today; the footer's `toCollect` equals `total.amount`. */
  byStage: { rows: ByStageRow[]; totals: Omit<ByStageRow, "key" | "label"> };
}

/** How many of the largest commissioned balances are listed. */
export const LARGEST_COUNT = 10;

const toUnits = (value: number) => Math.round(value * 100);
const fromUnits = (units: number) => round2(units / 100);

type Units = { count: number; units: number };
const zero = (): Units => ({ count: 0, units: 0 });
const tally = (t: Units, units: number) => {
  t.count += 1;
  t.units += units;
};
const done = (t: Units): DueTotal => ({ count: t.count, amount: fromUnits(t.units) });

/** Where a sale stands for "still to collect". */
export type DueState = "commissioned" | "in_progress" | "overpaid" | "awaiting_approval" | null;

/**
 * A sale's place in the figures: by its project when it has a live one, else
 * awaiting approval when it is pending with a balance, else nothing.
 */
export function dueState(
  sale: Pick<ReportSale, "projectState" | "status" | "balanceDue">,
): DueState {
  const units = toUnits(sale.balanceDue);
  if (sale.projectState === "active" || sale.projectState === "commissioned") {
    if (units > 0) return sale.projectState === "commissioned" ? "commissioned" : "in_progress";
    return units < 0 ? "overpaid" : null;
  }
  if (sale.projectState === "none" && sale.status === "pending" && units > 0) {
    return "awaiting_approval";
  }
  return null;
}

export function stillToCollect(
  sales: readonly ReportSale[],
  today: string,
  opts: { largest?: number } = {},
): ToCollect {
  const commissioned = zero();
  const inProgress = zero();
  const firstStage = zero();
  const awaiting = zero();
  const overpaid = zero();
  let shared = 0;

  const KEY_NONE = "\u0000none";
  type RowUnits = Omit<ToCollectCoordinatorRow, "dueNow" | "inProgress" | "total"> & {
    dueNow: number;
    inProgress: number;
  };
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

  type StageUnits = { projects: number; value: number; received: number; owed: number };
  const stages = new Map<ByStageKey, StageUnits>(
    [...STAGE_ORDER, BY_STAGE_COMMISSIONED].map((k) => [
      k,
      { projects: 0, value: 0, received: 0, owed: 0 },
    ]),
  );

  const owing: { sale: ReportSale; units: number }[] = [];
  const seen = new Set<string>();
  for (const sale of sales) {
    // Each sale once, even if a read handed it over twice.
    if (seen.has(sale.id)) continue;
    seen.add(sale.id);
    if (sale.projectState === "active" || sale.projectState === "commissioned") {
      const key: ByStageKey =
        sale.projectState === "commissioned"
          ? BY_STAGE_COMMISSIONED
          : currentStageOf(sale.currentStage ?? FIRST_STAGE);
      const row = stages.get(key) ?? (stages.get(FIRST_STAGE) as StageUnits);
      row.projects += 1;
      row.value += toUnits(sale.totalCost);
      row.received += toUnits(sale.receivedToDate);
      row.owed += Math.max(0, toUnits(sale.balanceDue));
    }
    const state = dueState(sale);
    if (state === null) continue;
    const units = toUnits(sale.balanceDue);
    if (state === "awaiting_approval") {
      tally(awaiting, units);
      continue;
    }
    if (state === "overpaid") {
      tally(overpaid, -units);
      continue;
    }

    const isCommissioned = state === "commissioned";
    if (isCommissioned) {
      tally(commissioned, units);
      if (sale.projectId) owing.push({ sale, units });
    } else {
      tally(inProgress, units);
      if (sale.planType === "solar" && sale.currentStage === FIRST_STAGE) tally(firstStage, units);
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

  const largest = owing
    .sort(
      (a, b) =>
        b.units - a.units ||
        a.sale.clientName.localeCompare(b.sale.clientName) ||
        a.sale.id.localeCompare(b.sale.id),
    )
    .slice(0, opts.largest ?? LARGEST_COUNT)
    .map(
      ({ sale, units }): ToCollectLine => ({
        workOrderId: sale.id,
        projectId: sale.projectId as string,
        clientName: sale.clientName,
        clientPhone: sale.clientPhone,
        coordinatorNames: sale.coordinatorNames,
        balanceDue: fromUnits(units),
        lastPaymentOn: sale.lastPaymentOn,
      }),
    );

  const stageRows: ByStageRow[] = [...stages.entries()].map(([key, u]) => ({
    key,
    label: key === BY_STAGE_COMMISSIONED ? "Commissioned" : STAGE_LABELS[key],
    projects: u.projects,
    contractValue: fromUnits(u.value),
    received: fromUnits(u.received),
    toCollect: fromUnits(u.owed),
  }));
  const stageSum = [...stages.values()].reduce(
    (a, u) => ({
      projects: a.projects + u.projects,
      value: a.value + u.value,
      received: a.received + u.received,
      owed: a.owed + u.owed,
    }),
    { projects: 0, value: 0, received: 0, owed: 0 },
  );

  const total = {
    count: commissioned.count + inProgress.count,
    units: commissioned.units + inProgress.units,
  };
  return {
    asOf: today,
    total: done(total),
    commissioned: done(commissioned),
    inProgress: done(inProgress),
    inProgressFirstStage: done(firstStage),
    awaitingApproval: done(awaiting),
    overpaid: done(overpaid),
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
    largest,
    byStage: {
      rows: stageRows,
      totals: {
        projects: stageSum.projects,
        contractValue: fromUnits(stageSum.value),
        received: fromUnits(stageSum.received),
        toCollect: fromUnits(stageSum.owed),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Drill-down links: each lands on exactly the rows counted
// ---------------------------------------------------------------------------

const BY_BALANCE = "sort=balance_due&dir=desc";

export const TO_COLLECT_LINKS = {
  /** Every live project with a balance (projects list, `payment=pending`). */
  total: `/projects?view=list&payment=pending&${BY_BALANCE}`,
  /** The dashboard's Outstanding Collections list. */
  commissioned: `/projects?view=list&status=payment_pending&${BY_BALANCE}`,
  inProgress: `/projects?view=list&status=active&payment=pending&${BY_BALANCE}`,
  awaitingApproval: "/work-orders?status=pending&payment=pending",
  /** Nothing left to collect, the most overpaid first. */
  overpaid: "/projects?view=list&payment=settled&sort=balance_due&dir=asc",
} as const;

/** One coordinator's sales with a balance (each at its whole balance). */
export function coordinatorToCollectHref(id: string): string {
  return `/projects?view=list&payment=pending&coordinator=${encodeURIComponent(id)}&${BY_BALANCE}`;
}

// ---------------------------------------------------------------------------
// The CSV: the figures on screen, small (no line per project), no phones
// ---------------------------------------------------------------------------

export const TO_COLLECT_CSV_HEADER = [
  "as_of",
  "section",
  "name",
  "coordinators",
  "projects",
  "commissioned_due_now",
  "in_progress",
  "total",
  "last_payment_on",
  "contract_value",
  "received",
] as const;

const money = (n: number) => round2(n).toFixed(2);

/**
 * The still-to-collect figures as rows: the summary (in the total, then what
 * is kept outside it), the by-coordinator table with its total, and the
 * largest commissioned balances. Free text goes through `spreadsheetText`;
 * phone numbers are never written to a file.
 */
export function toCollectCsvRows(t: ToCollect): string[][] {
  const line = (
    section: string,
    name: string,
    coordinators: string,
    projects: number,
    dueNow: number | null,
    inProgress: number | null,
    total: number,
    lastPaymentOn = "",
    contractValue: number | null = null,
    received: number | null = null,
  ) => [
    t.asOf,
    section,
    spreadsheetText(name),
    spreadsheetText(coordinators),
    String(projects),
    dueNow === null ? "" : money(dueNow),
    inProgress === null ? "" : money(inProgress),
    money(total),
    lastPaymentOn,
    contractValue === null ? "" : money(contractValue),
    received === null ? "" : money(received),
  ];
  const c = t.coordinators;
  return [
    [...TO_COLLECT_CSV_HEADER],
    line(
      "summary",
      "Still to collect",
      "",
      t.total.count,
      t.commissioned.amount,
      t.inProgress.amount,
      t.total.amount,
    ),
    line(
      "summary",
      "Commissioned - due now",
      "",
      t.commissioned.count,
      t.commissioned.amount,
      null,
      t.commissioned.amount,
    ),
    line(
      "summary",
      "In progress",
      "",
      t.inProgress.count,
      null,
      t.inProgress.amount,
      t.inProgress.amount,
    ),
    line(
      "summary",
      "In progress - at the first stage",
      "",
      t.inProgressFirstStage.count,
      null,
      t.inProgressFirstStage.amount,
      t.inProgressFirstStage.amount,
    ),
    line(
      "not_in_total",
      "Awaiting approval",
      "",
      t.awaitingApproval.count,
      null,
      null,
      t.awaitingApproval.amount,
    ),
    line(
      "not_in_total",
      "Overpaid (held above contract)",
      "",
      t.overpaid.count,
      null,
      null,
      t.overpaid.amount,
    ),
    ...c.rows.map((r) =>
      line("by_coordinator", r.name, "", r.projects, r.dueNow, r.inProgress, r.total),
    ),
    line(
      "by_coordinator_total",
      "Total",
      "",
      c.totals.projects,
      c.totals.dueNow,
      c.totals.inProgress,
      c.totals.total,
    ),
    // Live projects per step (the to-collect column is the total's balances).
    ...t.byStage.rows.map((r) =>
      line("by_stage", r.label, "", r.projects, null, null, r.toCollect, "", r.contractValue, r.received),
    ),
    line(
      "by_stage_total",
      "Total",
      "",
      t.byStage.totals.projects,
      null,
      null,
      t.byStage.totals.toCollect,
      "",
      t.byStage.totals.contractValue,
      t.byStage.totals.received,
    ),
    ...t.largest.map((l) =>
      line(
        "largest_commissioned",
        l.clientName,
        l.coordinatorNames.join(" + "),
        1,
        l.balanceDue,
        null,
        l.balanceDue,
        l.lastPaymentOn ?? "",
      ),
    ),
  ];
}

/** bss-to-collect-2026-12-18.csv: dated by the day, not the month. */
export function toCollectFileName(asOf: string): string {
  return `bss-to-collect-${asOf}.csv`;
}
