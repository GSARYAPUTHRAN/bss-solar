import { describe, expect, it } from "vitest";
import type { ReportSale } from "./reports";
import {
  FIRST_STAGE,
  LARGEST_COUNT,
  NO_COORDINATOR_ROW,
  TO_COLLECT_CSV_HEADER,
  TO_COLLECT_LINKS,
  coordinatorToCollectHref,
  dueState,
  stillToCollect,
  toCollectCsvRows,
  toCollectFileName,
} from "./to-collect";

const TODAY = "2026-12-18";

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

describe("dueState: by the project's state, never the work order's status", () => {
  it("counts a live project's positive balance, commissioned or in progress", () => {
    expect(dueState(sale({ projectState: "commissioned", balanceDue: 1 }))).toBe("commissioned");
    expect(dueState(sale({ projectState: "active", balanceDue: 1 }))).toBe("in_progress");
  });

  it("calls a live project paid above its contract overpaid, and a settled one nothing", () => {
    expect(dueState(sale({ projectState: "commissioned", balanceDue: -0.01 }))).toBe("overpaid");
    expect(dueState(sale({ projectState: "active", balanceDue: 0 }))).toBeNull();
  });

  it("leaves cancelled and refunded projects out, whatever their balance", () => {
    expect(dueState(sale({ projectState: "cancelled", balanceDue: 50000 }))).toBeNull();
    expect(dueState(sale({ projectState: "refunded", balanceDue: 50000 }))).toBeNull();
    expect(dueState(sale({ projectState: "refunded", balanceDue: -500 }))).toBeNull();
  });

  it("keeps a pending sale with a balance apart; a rejected one without a project is nothing", () => {
    const none = { projectState: "none" as const, projectId: null, balanceDue: 1000 };
    expect(dueState(sale({ ...none, status: "pending" }))).toBe("awaiting_approval");
    expect(dueState(sale({ ...none, status: "rejected" }))).toBeNull();
    // Approved, but its project was deleted: in neither total (as dashboard_metrics).
    expect(dueState(sale({ ...none, status: "approved" }))).toBeNull();
  });

  it("classifies a rejected sale that still has a live project by its project", () => {
    expect(
      dueState(sale({ status: "rejected", projectState: "commissioned", balanceDue: 10 })),
    ).toBe("commissioned");
  });
});

describe("stillToCollect", () => {
  it("adds commissioned and in progress; the rest stays outside the total", () => {
    const t = stillToCollect(
      [
        sale({ projectState: "commissioned", balanceDue: 40000 }),
        sale({ projectState: "commissioned", balanceDue: 10000 }),
        sale({ projectState: "active", balanceDue: 200000 }),
        // Not in the total:
        sale({ projectState: "commissioned", balanceDue: -5000 }),
        sale({ projectState: "active", balanceDue: 0 }),
        sale({ projectState: "cancelled", balanceDue: 90000 }),
        sale({ projectState: "refunded", balanceDue: 80000 }),
        sale({ projectState: "none", projectId: null, status: "pending", balanceDue: 275000 }),
        sale({ projectState: "none", projectId: null, status: "rejected", balanceDue: 99000 }),
      ],
      TODAY,
    );
    expect(t.asOf).toBe(TODAY);
    expect(t.commissioned).toEqual({ count: 2, amount: 50000 });
    expect(t.inProgress).toEqual({ count: 1, amount: 200000 });
    expect(t.total).toEqual({ count: 3, amount: 250000 });
    expect(t.awaitingApproval).toEqual({ count: 1, amount: 275000 });
    expect(t.overpaid).toEqual({ count: 1, amount: 5000 });
  });

  it("never nets an overpayment against what others owe", () => {
    const t = stillToCollect(
      [
        sale({ projectState: "commissioned", balanceDue: -5000 }),
        sale({ projectState: "commissioned", balanceDue: 10000 }),
      ],
      TODAY,
    );
    expect(t.total.amount).toBe(10000);
    expect(t.overpaid).toEqual({ count: 1, amount: 5000 });
  });

  it("adds to the paisa, small and large", () => {
    const t = stillToCollect(
      [
        sale({ balanceDue: 0.1 }),
        sale({ balanceDue: 0.2 }),
        sale({ projectState: "commissioned", balanceDue: 1234567.89 }),
        sale({ projectState: "commissioned", balanceDue: 9876543.21 }),
      ],
      TODAY,
    );
    expect(t.inProgress.amount).toBe(0.3);
    expect(t.commissioned.amount).toBe(11111111.1);
    expect(t.total.amount).toBe(11111111.4);
  });

  it("counts a sale once even when a read handed it over twice", () => {
    const twice = sale({ balanceDue: 1000 });
    expect(stillToCollect([twice, twice], TODAY).total).toEqual({ count: 1, amount: 1000 });
  });

  it("says how many in-progress solar projects are still at the first stage", () => {
    const t = stillToCollect(
      [
        sale({ currentStage: FIRST_STAGE, balanceDue: 100 }),
        sale({ currentStage: FIRST_STAGE, balanceDue: 200 }),
        sale({ currentStage: "panel_installation", balanceDue: 400 }),
        // A custom plan keeps the default stage: it is not a stale solar import.
        sale({ planType: "custom", currentStage: FIRST_STAGE, balanceDue: 800 }),
        // Paid up at the first stage: nothing to collect, not counted.
        sale({ currentStage: FIRST_STAGE, balanceDue: 0 }),
      ],
      TODAY,
    );
    expect(t.inProgressFirstStage).toEqual({ count: 2, amount: 300 });
    expect(t.inProgress).toEqual({ count: 4, amount: 1500 });
  });

  it("is all zeros for a business with nothing owed", () => {
    const t = stillToCollect([sale({ balanceDue: 0 })], TODAY);
    expect(t.total).toEqual({ count: 0, amount: 0 });
    expect(t.coordinators.rows).toEqual([]);
    expect(t.largest).toEqual([]);
  });
});

describe("stillToCollect — by coordinator", () => {
  const SHARED = {
    coordinatorIds: ["c-rahul", "c-priya"],
    coordinatorNames: ["Rahul Menon", "Priya Suresh"],
  };

  it("splits a shared balance evenly, the odd paisa to the first named", () => {
    const t = stillToCollect([sale({ ...SHARED, balanceDue: 1000.01 })], TODAY);
    const byName = Object.fromEntries(t.coordinators.rows.map((r) => [r.name, r]));
    expect(byName["Rahul Menon"]).toMatchObject({ projects: 1, shared: 1, inProgress: 500.01 });
    expect(byName["Priya Suresh"]).toMatchObject({ projects: 1, shared: 1, inProgress: 500 });
  });

  it("counts a shared sale once in the total and the footer, once per person in the rows", () => {
    const t = stillToCollect(
      [
        sale({ ...SHARED, projectState: "commissioned", balanceDue: 3000 }),
        sale({ coordinatorIds: ["c-priya"], coordinatorNames: ["Priya Suresh"], balanceDue: 500 }),
      ],
      TODAY,
    );
    expect(t.total.count).toBe(2);
    expect(t.coordinators.totals).toEqual({
      projects: 2,
      shared: 1,
      dueNow: 3000,
      inProgress: 500,
      total: 3500,
    });
    expect(t.coordinators.rows.reduce((n, r) => n + r.projects, 0)).toBe(3);
  });

  it("adds up exactly to the tiles, rows sorted by total with No coordinator kept", () => {
    const t = stillToCollect(
      [
        sale({ ...SHARED, projectState: "commissioned", balanceDue: 1000.01 }),
        sale({
          coordinatorIds: ["c-a", "c-b", "c-c"],
          coordinatorNames: ["Anu", "Binu", "Cini"],
          balanceDue: 100000,
        }),
        sale({ coordinatorIds: [], coordinatorNames: [], balanceDue: 77.77 }),
        sale({ coordinatorIds: ["c-priya"], coordinatorNames: ["Priya Suresh"], balanceDue: 0.03 }),
      ],
      TODAY,
    );
    const units = (n: number) => Math.round(n * 100);
    const sum = (pick: (r: (typeof t.coordinators.rows)[number]) => number) =>
      t.coordinators.rows.reduce((n, r) => n + units(pick(r)), 0) / 100;
    expect(sum((r) => r.dueNow)).toBe(t.commissioned.amount);
    expect(sum((r) => r.inProgress)).toBe(t.inProgress.amount);
    expect(sum((r) => r.total)).toBe(t.total.amount);
    expect(t.coordinators.rows.map((r) => r.name)).toEqual([
      "Anu",
      "Binu",
      "Cini",
      // ₹500.00 of the shared sale + ₹0.03 of her own, against his ₹500.01.
      "Priya Suresh",
      "Rahul Menon",
      NO_COORDINATOR_ROW,
    ]);
    const anu = t.coordinators.rows[0];
    expect(anu.inProgress).toBe(33333.34);
    expect(t.coordinators.rows.at(-1)).toMatchObject({ id: null, total: 77.77 });
  });
});

describe("stillToCollect — the largest commissioned balances", () => {
  it("lists commissioned only, at most ten, biggest first, then by name", () => {
    const sales = [
      sale({ projectState: "active", balanceDue: 9_999_999 }),
      ...Array.from({ length: 12 }, (_, i) =>
        sale({ projectState: "commissioned", balanceDue: (i + 1) * 1000, clientName: `C${i}` }),
      ),
      sale({ projectState: "commissioned", balanceDue: 12000, clientName: "A tie" }),
    ];
    const t = stillToCollect(sales, TODAY);
    expect(t.largest).toHaveLength(LARGEST_COUNT);
    expect(t.largest.map((l) => l.balanceDue).slice(0, 3)).toEqual([12000, 12000, 11000]);
    expect(t.largest[0].clientName).toBe("A tie");
    expect(t.largest.every((l) => l.balanceDue >= 3000)).toBe(true);
  });

  it("carries what the list shows: the project, the team, the last payment, the phone", () => {
    const s = sale({
      projectState: "commissioned",
      balanceDue: 5000,
      lastPaymentOn: "2026-10-01",
      coordinatorNames: ["Rahul Menon", "Priya Suresh"],
      coordinatorIds: ["c-rahul", "c-priya"],
    });
    expect(stillToCollect([s], TODAY).largest).toEqual([
      {
        workOrderId: s.id,
        projectId: s.projectId,
        clientName: s.clientName,
        clientPhone: "9876543210",
        coordinatorNames: ["Rahul Menon", "Priya Suresh"],
        balanceDue: 5000,
        lastPaymentOn: "2026-10-01",
      },
    ]);
  });

  it("sends no other phone numbers: only the listed balances carry one", () => {
    const t = stillToCollect(
      Array.from({ length: 30 }, (_, i) =>
        sale({ clientPhone: `90000000${String(i).padStart(2, "0")}`, balanceDue: 100 + i }),
      ),
      TODAY,
    );
    // In-progress balances are never listed, so no phone leaves with the report.
    expect(JSON.stringify(t)).not.toMatch(/90000000/);
  });
});

describe("links", () => {
  it("land on exactly the rows counted", () => {
    expect(TO_COLLECT_LINKS.total).toBe(
      "/projects?view=list&payment=pending&sort=balance_due&dir=desc",
    );
    expect(TO_COLLECT_LINKS.commissioned).toBe(
      "/projects?view=list&status=payment_pending&sort=balance_due&dir=desc",
    );
    expect(TO_COLLECT_LINKS.inProgress).toBe(
      "/projects?view=list&status=active&payment=pending&sort=balance_due&dir=desc",
    );
    expect(TO_COLLECT_LINKS.awaitingApproval).toBe("/work-orders?status=pending&payment=pending");
    expect(coordinatorToCollectHref("c 1")).toBe(
      "/projects?view=list&payment=pending&coordinator=c%201&sort=balance_due&dir=desc",
    );
  });
});

describe("by stage", () => {
  const row = (t: ReturnType<typeof stillToCollect>, key: string) =>
    t.byStage.rows.find((r) => r.key === key);

  it("has a row for each of the eight steps and Commissioned, in order, even when empty", () => {
    const t = stillToCollect([], TODAY);
    expect(t.byStage.rows.map((r) => r.key)).toEqual([
      "kseb_portal_registration",
      "material_dispatch",
      "structure_fabrication",
      "panel_installation",
      "wcr_submitted",
      "meter_installation",
      "kseb_inspection_meter",
      "plant_commissioning",
      "commissioned",
    ]);
    expect(t.byStage.totals).toEqual({ projects: 0, contractValue: 0, received: 0, toCollect: 0 });
  });

  it("counts live projects per step with their value, received and what is still owed", () => {
    const t = stillToCollect(
      [
        sale({ currentStage: "meter_installation", totalCost: 200000, receivedToDate: 150000, balanceDue: 50000 }),
        sale({ currentStage: "meter_installation", totalCost: 100000, receivedToDate: 100000, balanceDue: 0 }),
        sale({ currentStage: "panel_installation", totalCost: 300000, receivedToDate: 25000, balanceDue: 275000 }),
        sale({ projectState: "commissioned", currentStage: "plant_commissioning", totalCost: 150000, receivedToDate: 100000, balanceDue: 50000 }),
      ],
      TODAY,
    );
    expect(row(t, "meter_installation")).toMatchObject({
      projects: 2,
      contractValue: 300000,
      received: 250000,
      toCollect: 50000,
    });
    expect(row(t, "panel_installation")).toMatchObject({ projects: 1, toCollect: 275000 });
    expect(row(t, "commissioned")).toMatchObject({ projects: 1, toCollect: 50000 });
    expect(row(t, "plant_commissioning")?.projects).toBe(0);
  });

  it("the footer's to-collect equals the Still-to-collect total", () => {
    const t = stillToCollect(
      [
        sale({ currentStage: "wcr_submitted", balanceDue: 1234.56 }),
        sale({ currentStage: "kseb_portal_registration", balanceDue: 0.1 }),
        sale({ projectState: "commissioned", balanceDue: 99.99 }),
        sale({ projectState: "commissioned", balanceDue: 0 }),
      ],
      TODAY,
    );
    expect(t.byStage.totals.toCollect).toBe(t.total.amount);
    expect(t.byStage.rows.reduce((n, r) => n + r.projects, 0)).toBe(t.byStage.totals.projects);
    expect(t.byStage.totals.projects).toBe(4);
  });

  it("leaves out cancelled, refunded, pending and project-less sales", () => {
    const t = stillToCollect(
      [
        sale({ projectState: "cancelled", balanceDue: 500 }),
        sale({ projectState: "refunded", balanceDue: 500 }),
        sale({ projectState: "none", projectId: null, status: "pending", balanceDue: 300 }),
        sale({ currentStage: "wcr_submitted", balanceDue: 10 }),
      ],
      TODAY,
    );
    expect(t.byStage.totals.projects).toBe(1);
    expect(t.byStage.totals.toCollect).toBe(10);
  });

  it("an overpayment never lowers what is still to collect", () => {
    const t = stillToCollect([sale({ currentStage: "wcr_submitted", receivedToDate: 310000, balanceDue: -10000 })], TODAY);
    expect(row(t, "wcr_submitted")).toMatchObject({ projects: 1, toCollect: 0, received: 310000 });
  });

  it("a custom plan's Handover folds into Plant Commissioning while open, Commissioned once handed over", () => {
    const t = stillToCollect(
      [
        sale({ planType: "custom", currentStage: "plant_commissioning", balanceDue: 70 }),
        sale({ planType: "custom", projectState: "commissioned", currentStage: "plant_commissioning", balanceDue: 30 }),
      ],
      TODAY,
    );
    expect(row(t, "plant_commissioning")).toMatchObject({ projects: 1, toCollect: 70 });
    expect(row(t, "commissioned")).toMatchObject({ projects: 1, toCollect: 30 });
  });

  it("a project still on a retired stage counts at the first step", () => {
    const t = stillToCollect([sale({ currentStage: "site_feasibility_survey", balanceDue: 5 })], TODAY);
    expect(row(t, "kseb_portal_registration")?.projects).toBe(1);
  });

  it("each sale once, even if handed over twice", () => {
    const s = sale({ currentStage: "wcr_submitted", balanceDue: 5 });
    expect(stillToCollect([s, s], TODAY).byStage.totals.projects).toBe(1);
  });

  it("the CSV carries the rows and the footer, equal to the total, with no phone", () => {
    const t = stillToCollect([sale({ currentStage: "meter_installation", totalCost: 200000, receivedToDate: 150000, balanceDue: 50000 })], TODAY);
    const rows = toCollectCsvRows(t);
    const idx = (c: string) => TO_COLLECT_CSV_HEADER.indexOf(c as never);
    const meter = rows.find((r) => r[1] === "by_stage" && r[2] === "Meter Installation");
    expect(meter?.[idx("projects")]).toBe("1");
    expect(meter?.[idx("contract_value")]).toBe("200000.00");
    expect(meter?.[idx("received")]).toBe("150000.00");
    expect(meter?.[idx("total")]).toBe("50000.00");
    const foot = rows.find((r) => r[1] === "by_stage_total");
    expect(foot?.[idx("total")]).toBe("50000.00");
    expect(rows.filter((r) => r[1] === "by_stage")).toHaveLength(9);
  });
});

describe("the CSV", () => {
  it("has the summary, the coordinators and the largest balances, and no phone", () => {
    const t = stillToCollect(
      [
        sale({ projectState: "commissioned", balanceDue: 1500.5, lastPaymentOn: "2026-11-02" }),
        sale({ balanceDue: 2000 }),
        sale({ projectState: "none", projectId: null, status: "pending", balanceDue: 300 }),
      ],
      TODAY,
    );
    const rows = toCollectCsvRows(t);
    expect(rows[0]).toEqual([...TO_COLLECT_CSV_HEADER]);
    expect(rows[1]).toEqual([
      TODAY,
      "summary",
      "Still to collect",
      "",
      "2",
      "1500.50",
      "2000.00",
      "3500.50",
      "",
      "",
      "",
    ]);
    expect(rows.find((r) => r[2] === "Awaiting approval")).toEqual([
      TODAY,
      "not_in_total",
      "Awaiting approval",
      "",
      "1",
      "",
      "",
      "300.00",
      "",
      "",
      "",
    ]);
    expect(rows.find((r) => r[1] === "by_coordinator_total")?.slice(4)).toEqual([
      "2",
      "1500.50",
      "2000.00",
      "3500.50",
      "",
      "",
      "",
    ]);
    const largest = rows.filter((r) => r[1] === "largest_commissioned");
    expect(largest).toHaveLength(1);
    expect(largest[0][TO_COLLECT_CSV_HEADER.indexOf("last_payment_on")]).toBe("2026-11-02");
    expect(rows.every((r) => r.length === TO_COLLECT_CSV_HEADER.length)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("9876543210");
  });

  it("escapes names that a spreadsheet would run as a formula", () => {
    const t = stillToCollect(
      [
        sale({
          projectState: "commissioned",
          balanceDue: 10,
          clientName: '=HYPERLINK("http://x")',
          coordinatorNames: ["+Evil"],
        }),
      ],
      TODAY,
    );
    const rows = toCollectCsvRows(t);
    const line = rows.find((r) => r[1] === "largest_commissioned")!;
    expect(line[2].startsWith("=")).toBe(false);
    expect(line[3].startsWith("+")).toBe(false);
    expect(rows.find((r) => r[1] === "by_coordinator")?.[2].startsWith("+")).toBe(false);
  });

  it("is named by the day, not the month", () => {
    expect(toCollectFileName("2026-12-18")).toBe("bss-to-collect-2026-12-18.csv");
  });
});
