import { describe, expect, it } from "vitest";
import type { ReportPayment, ReportProject, ReportSale } from "./reports";
import {
  MONTH_END_CSV_HEADER,
  balanceAsAt,
  monthEndCsvRows,
  monthEndFileName,
  monthEndState,
  stillToCollectAt,
} from "./to-collect-month-end";
import { stillToCollect } from "./to-collect";

const OCT_END = "2026-10-31";

let seq = 0;
function sale(overrides: Partial<ReportSale> = {}): ReportSale {
  seq += 1;
  return {
    id: `wo-${String(seq).padStart(4, "0")}`,
    clientName: `Client ${seq}`,
    orderDate: "2026-06-05",
    status: "approved",
    totalCost: 300000,
    capacityKw: 5,
    plan: "5kW",
    planType: "solar",
    advanceAmount: 25000,
    advancePaidOn: null,
    advanceMethod: null,
    advanceReference: null,
    receivedToDate: 25000,
    balanceDue: 275000,
    coordinatorIds: ["c-rahul"],
    coordinatorNames: ["Rahul Menon"],
    projectState: "active",
    projectId: `p-${seq}`,
    currentStage: "kseb_portal_registration",
    clientPhone: "9876543210",
    lastPaymentOn: null,
    financing: "self",
    loanBank: null,
    ...overrides,
  };
}

function project(s: ReportSale, overrides: Partial<ReportProject> = {}): ReportProject {
  return {
    workOrderId: s.id,
    isCompleted: s.projectState === "commissioned",
    completedAt: null,
    cancellation:
      s.projectState === "cancelled" || s.projectState === "refunded" ? s.projectState : null,
    cancelledOn: null,
    ...overrides,
  };
}

function pay(
  s: ReportSale,
  paidOn: string,
  amount: number,
  purpose: ReportPayment["purpose"] = "contract",
): ReportPayment {
  return { workOrderId: s.id, paidOn, amount, purpose, paidByOffice: false, method: "upi", reference: null };
}

describe("balanceAsAt: today's balance with what is dated after the day taken back out", () => {
  it("adds back contract payments and write-offs after the day, takes refunds after it off", () => {
    const s = sale({ balanceDue: 100000 });
    const after = [
      pay(s, "2026-11-02", 50000),
      pay(s, "2026-11-20", 10000, "write_off"),
      pay(s, "2026-12-01", 5000, "refund"),
      // KSEB fees never touch the balance.
      pay(s, "2026-11-03", 7000, "kseb_fees"),
    ];
    expect(balanceAsAt(s, after, OCT_END)).toBe(155000);
  });

  it("ignores entries dated on or before the day (already in it)", () => {
    const s = sale({ balanceDue: 100000 });
    expect(balanceAsAt(s, [pay(s, OCT_END, 50000), pay(s, "2026-10-01", 1)], OCT_END)).toBe(100000);
  });

  it("adds back an advance paid after the day; an undated advance counts from the order date", () => {
    expect(
      balanceAsAt(sale({ balanceDue: 1000, advancePaidOn: "2026-11-05", advanceAmount: 25000 }), [], OCT_END),
    ).toBe(26000);
    expect(balanceAsAt(sale({ balanceDue: 1000, advancePaidOn: null }), [], OCT_END)).toBe(1000);
    expect(
      balanceAsAt(sale({ balanceDue: 1000, advancePaidOn: null, orderDate: "2026-11-02" }), [], OCT_END),
    ).toBe(26000);
  });
});

describe("monthEndState", () => {
  it("leaves out sales with no project and sales booked after the day", () => {
    const pending = sale({ projectState: "none", projectId: null, status: "pending" });
    expect(monthEndState(pending, null, OCT_END)).toBeNull();
    const late = sale({ orderDate: "2026-11-01" });
    expect(monthEndState(late, project(late), OCT_END)).toBeNull();
  });

  it("counts a project cancelled after the day; not one cancelled by it or undated", () => {
    const s = sale({ projectState: "cancelled" });
    expect(monthEndState(s, project(s, { cancelledOn: "2026-11-10" }), OCT_END)).toBe("in_progress");
    expect(monthEndState(s, project(s, { cancelledOn: OCT_END }), OCT_END)).toBeNull();
    expect(monthEndState(s, project(s, { cancelledOn: null }), OCT_END)).toBeNull();
  });

  it("splits commissioned by the commissioning day in India time; undated counts as commissioned", () => {
    const s = sale({ projectState: "commissioned" });
    // 31 Oct 20:00 UTC is 1 Nov 01:30 IST: after the day.
    expect(monthEndState(s, project(s, { completedAt: "2026-10-31T20:00:00Z" }), OCT_END)).toBe(
      "in_progress",
    );
    expect(monthEndState(s, project(s, { completedAt: "2026-10-31T10:00:00Z" }), OCT_END)).toBe(
      "commissioned",
    );
    expect(monthEndState(s, project(s, { completedAt: null }), OCT_END)).toBe("commissioned_undated");
  });
});

describe("stillToCollectAt", () => {
  it("excludes payments after the month end from what was received by then", () => {
    // Paid in full in November: owed the whole balance at the end of October.
    const s = sale({ balanceDue: 0, receivedToDate: 300000 });
    const later = [pay(s, "2026-11-15", 275000)];
    const t = stillToCollectAt([s], [project(s)], later, OCT_END);
    expect(t.total).toEqual({ count: 1, amount: 275000 });
    expect(t.inProgress.amount).toBe(275000);
    // Live today: nothing.
    expect(stillToCollect([s], "2026-12-18").total.count).toBe(0);
  });

  it("matches the live figure when nothing changed after the month end", () => {
    const a = sale({ balanceDue: 100000, projectState: "commissioned" });
    const b = sale({ balanceDue: 50000 });
    const c = sale({ balanceDue: -100, projectState: "commissioned" }); // overpaid: never counted
    const projects = [
      project(a, { completedAt: "2026-09-01T06:00:00Z" }),
      project(b),
      project(c, { completedAt: "2026-09-01T06:00:00Z" }),
    ];
    const atEnd = stillToCollectAt([a, b, c], projects, [], OCT_END);
    const live = stillToCollect([a, b, c], "2026-12-18");
    expect(atEnd.total).toEqual(live.total);
    expect(atEnd.commissioned).toEqual(live.commissioned);
    expect(atEnd.inProgress).toEqual(live.inProgress);
  });

  it("counts a plant commissioned in November as in progress at the end of October", () => {
    const s = sale({ balanceDue: 40000, projectState: "commissioned" });
    const t = stillToCollectAt([s], [project(s, { completedAt: "2026-11-05T06:00:00Z" })], [], OCT_END);
    expect(t.commissioned.count).toBe(0);
    expect(t.inProgress).toEqual({ count: 1, amount: 40000 });
  });

  it("reports undated commissioned plants apart, inside the commissioned figure", () => {
    const s = sale({ balanceDue: 40000, projectState: "commissioned" });
    const t = stillToCollectAt([s], [project(s)], [], OCT_END);
    expect(t.commissioned).toEqual({ count: 1, amount: 40000 });
    expect(t.commissionedUndated).toEqual({ count: 1, amount: 40000 });
  });

  it("splits a shared sale between its coordinators; rows add up to the totals", () => {
    const s = sale({
      balanceDue: 100001,
      coordinatorIds: ["c-a", "c-b"],
      coordinatorNames: ["Anu", "Biju"],
    });
    const lone = sale({ balanceDue: 1000, coordinatorIds: [], coordinatorNames: [] });
    const t = stillToCollectAt([s, lone], [project(s), project(lone)], [], OCT_END);
    const rows = t.coordinators.rows;
    expect(rows.map((r) => r.name)).toEqual(["Anu", "Biju", "No coordinator"]);
    expect(rows[0].inProgress + rows[1].inProgress).toBeCloseTo(100001, 2);
    expect(t.coordinators.totals).toMatchObject({ projects: 2, shared: 1, total: 101001 });
  });

  it("counts each sale once and skips a balance that was not above zero", () => {
    const s = sale({ balanceDue: 0 });
    const t = stillToCollectAt([s, s], [project(s)], [], OCT_END);
    expect(t.total.count).toBe(0);
  });
});

describe("the month-end CSV", () => {
  it("has the header, the summary and by coordinator; names are spreadsheet-safe", () => {
    const s = sale({ balanceDue: 5000, coordinatorNames: ["=HYPERLINK(1)"], coordinatorIds: ["x"] });
    const rows = monthEndCsvRows(stillToCollectAt([s], [project(s)], [], OCT_END));
    expect(rows[0]).toEqual([...MONTH_END_CSV_HEADER]);
    expect(rows[1]).toEqual([OCT_END, "summary", "Still to collect", "1", "0.00", "5000.00", "5000.00"]);
    const coordinator = rows.find((r) => r[1] === "by_coordinator");
    expect(coordinator?.[2].startsWith("'")).toBe(true);
    expect(rows.at(-1)?.[1]).toBe("by_coordinator_total");
    expect(monthEndFileName(OCT_END)).toBe("bss-to-collect-at-2026-10-31.csv");
  });
});
