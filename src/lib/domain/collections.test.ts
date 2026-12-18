import { describe, expect, it } from "vitest";
import type { ReportSale } from "./reports";
import { stillToCollect } from "./to-collect";
import {
  COLLECTIONS_CSV_HEADER,
  LARGE_BALANCE,
  checkDataFlags,
  collectionFiltersQuery,
  collectionRows,
  collectionSummary,
  collectionsCsvRows,
  filterCollections,
  followupState,
  medianPricePerKw,
  pageOf,
  parseCollectionFilters,
  parseFollowup,
  paymentReminderText,
  promiseBroken,
  sortCollections,
  type CollectionFilters,
  type LatestFollowup,
} from "./collections";
import { collectionAlertEvents, type CollectionFollowupWatch } from "./notifications";

const TODAY = "2026-12-18";
const loggedOn = (createdAt: string) => createdAt.slice(0, 10);

let seq = 0;
function sale(overrides: Partial<ReportSale> = {}): ReportSale {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    clientName: `Client ${seq}`,
    orderDate: "2026-11-20",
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
    currentStage: "material_dispatch",
    clientPhone: "9876543210",
    lastPaymentOn: null,
    financing: "self",
    loanBank: null,
    ...overrides,
  };
}

/** Five ordinary sales at ₹60,000/kW, so a median exists. */
const ordinary = () => Array.from({ length: 5 }, () => sale());

const FILTERS: CollectionFilters = parseCollectionFilters({});

function followup(workOrderId: string, overrides: Partial<LatestFollowup> = {}): LatestFollowup {
  return {
    id: `fu-${workOrderId}`,
    workOrderId,
    outcome: "called",
    note: null,
    promisedOn: null,
    nextFollowupOn: null,
    createdByName: "Office",
    createdAt: "2026-12-10T05:00:00Z",
    count: 1,
    ...overrides,
  };
}

describe("collectionRows: exactly what Still to collect counts", () => {
  it("keeps live owing sales only, and their balances add up to the report's total", () => {
    const sales = [
      sale({ projectState: "commissioned", balanceDue: 1000.5, currentStage: "plant_commissioning" }),
      sale({ balanceDue: 2000 }),
      sale({ balanceDue: 0 }),
      sale({ balanceDue: -50, projectState: "commissioned" }),
      sale({ projectState: "cancelled", balanceDue: 9000 }),
      sale({ projectState: "none", projectId: null, status: "pending", balanceDue: 7000 }),
    ];
    const rows = collectionRows(sales, new Map(), TODAY);
    const live = stillToCollect(sales, TODAY);
    expect(rows).toHaveLength(live.total.count);
    expect(pageOf(rows, 1).totalBalance).toBe(live.total.amount);
    expect(rows.filter((r) => r.dueNow)).toHaveLength(1);
    expect(rows.find((r) => r.dueNow)?.stageLabel).toBe("Commissioned");
  });

  it("takes the last money in from the last contract payment, else the advance", () => {
    const [paid, advance, nothing] = collectionRows(
      [
        sale({ lastPaymentOn: "2026-10-19" }),
        sale({ advancePaidOn: "2026-09-19" }),
        sale({ advanceAmount: 0, receivedToDate: 0, balanceDue: 300000 }),
      ],
      new Map(),
      TODAY,
    );
    expect(paid).toMatchObject({ lastPaymentOn: "2026-10-19", lastPaymentIsAdvance: false, daysSincePayment: 60 });
    expect(advance).toMatchObject({ lastPaymentOn: "2026-09-19", lastPaymentIsAdvance: true, daysSincePayment: 90 });
    expect(nothing).toMatchObject({ lastPaymentOn: null, daysSincePayment: null });
  });
});

describe("checkDataFlags", () => {
  const ctx = { today: TODAY, medianPerKw: 60000 };

  it("flags a balance above the contract value", () => {
    const flags = checkDataFlags(sale({ balanceDue: 310000, totalCost: 300000 }), ctx);
    expect(flags.map((f) => f.code)).toEqual(["balance_above_contract"]);
    expect(flags[0].text).toContain("more than the contract value");
  });

  it("flags money in but still at the first step more than 60 days after booking", () => {
    const stale = sale({
      currentStage: "kseb_portal_registration",
      orderDate: "2026-10-01",
      advanceAmount: 25000,
      receivedToDate: 70000,
    });
    const flagged = checkDataFlags(stale, ctx);
    expect(flagged.map((f) => f.code)).toEqual(["stuck_at_first_step"]);
    expect(flagged[0].text).toContain(
      "Payments beyond the advance came in but the project has not moved past the first step",
    );
    // A retired first step counts as the first step.
    expect(checkDataFlags({ ...stale, currentStage: "site_feasibility_survey" }, ctx)).toHaveLength(1);
    // 60 days is not more than 60; nothing received is not flagged; a later step is fine.
    expect(checkDataFlags({ ...stale, orderDate: "2026-10-19" }, ctx)).toEqual([]);
    expect(checkDataFlags({ ...stale, receivedToDate: 0, advanceAmount: 0 }, ctx)).toEqual([]);
    // Only the advance in (the usual sale at step 1) is not flagged; nor is a refund-reduced total.
    expect(checkDataFlags({ ...stale, receivedToDate: 25000 }, ctx)).toEqual([]);
    expect(checkDataFlags({ ...stale, receivedToDate: 25001 }, ctx)).toHaveLength(1);
    expect(checkDataFlags({ ...stale, currentStage: "material_dispatch" }, ctx)).toEqual([]);
    expect(checkDataFlags({ ...stale, projectState: "commissioned" }, ctx)).toEqual([]);
  });

  it("flags a price per kW more than 3x the median, or under a third of it", () => {
    expect(checkDataFlags(sale({ totalCost: 181 * 5000, balanceDue: 1000 }), ctx).map((f) => f.code)).toEqual([
      "price_per_kw",
    ]);
    expect(checkDataFlags(sale({ totalCost: 19000 * 5, balanceDue: 1000 }), ctx).map((f) => f.code)).toEqual([
      "price_per_kw",
    ]);
    expect(checkDataFlags(sale({ totalCost: 180000 * 5, balanceDue: 1000 }), ctx)).toEqual([]);
    // No median (too few sales), no price rule.
    expect(checkDataFlags(sale({ totalCost: 9_000_000, balanceDue: 1000 }), { ...ctx, medianPerKw: null })).toEqual([]);
    // A custom plan has no kW.
    expect(
      checkDataFlags(sale({ planType: "custom", capacityKw: null, totalCost: 9_000_000, balanceDue: 1000 }), ctx),
    ).toEqual([]);
  });

  it("flags a balance of 10 lakh or more on a plant of 10 kW or less", () => {
    const big = sale({ capacityKw: 10, totalCost: 1_500_000, balanceDue: LARGE_BALANCE });
    expect(checkDataFlags(big, { ...ctx, medianPerKw: 150000 }).map((f) => f.code)).toEqual([
      "large_balance_small_plant",
    ]);
    expect(checkDataFlags({ ...big, capacityKw: 11 }, { ...ctx, medianPerKw: 150000 })).toEqual([]);
    expect(checkDataFlags({ ...big, balanceDue: LARGE_BALANCE - 1 }, { ...ctx, medianPerKw: 150000 })).toEqual([]);
  });

  it("finds Nixon's kind of sale: 2 plants owing 80 lakh", () => {
    const sales = [...ordinary(), sale({ capacityKw: 5, totalCost: 4_000_000, balanceDue: 3_975_000 })];
    const rows = collectionRows(sales, new Map(), TODAY);
    const flagged = rows.filter((r) => r.flags.length > 0);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].flags.map((f) => f.code).sort()).toEqual(["large_balance_small_plant", "price_per_kw"]);
  });

  it("works the median out from live solar sales only, robust to outliers", () => {
    expect(medianPricePerKw(ordinary())).toBe(60000);
    expect(medianPricePerKw([...ordinary(), sale({ totalCost: 99_000_000 })])).toBe(60000);
    expect(medianPricePerKw(ordinary().slice(0, 4))).toBeNull();
    expect(
      medianPricePerKw([...ordinary(), ...Array.from({ length: 9 }, () => sale({ projectState: "cancelled", totalCost: 1 }))]),
    ).toBe(60000);
  });
});

describe("parseFollowup", () => {
  const base = {
    workOrderId: "00000000-0000-4000-8000-000000000001",
    outcome: "called",
    note: null,
    promisedOn: null,
    nextFollowupOn: null,
  };

  it("takes a plain call", () => {
    expect(parseFollowup(base, TODAY)).toEqual({
      ok: true,
      data: { ...base, outcome: "called" },
    });
  });

  it("refuses an unknown outcome, a bad id, a promise with no day, an 'other' with no note", () => {
    expect(parseFollowup({ ...base, outcome: "shouted" }, TODAY).ok).toBe(false);
    expect(parseFollowup({ ...base, workOrderId: "x" }, TODAY).ok).toBe(false);
    expect(parseFollowup({ ...base, outcome: "promised" }, TODAY)).toMatchObject({
      ok: false,
      error: "Enter the day the client promised to pay.",
    });
    expect(parseFollowup({ ...base, outcome: "other", note: "  " }, TODAY).ok).toBe(false);
  });

  it("refuses days in the past, more than a year ahead, or not real", () => {
    expect(parseFollowup({ ...base, nextFollowupOn: "2026-12-17" }, TODAY).ok).toBe(false);
    expect(parseFollowup({ ...base, promisedOn: "2028-01-01" }, TODAY).ok).toBe(false);
    expect(parseFollowup({ ...base, promisedOn: "2026-02-30" }, TODAY).ok).toBe(false);
    expect(parseFollowup({ ...base, outcome: "promised", promisedOn: TODAY }, TODAY).ok).toBe(true);
  });

  it("trims the note and caps it at 1000 characters", () => {
    const parsed = parseFollowup({ ...base, note: "  will pay  " }, TODAY);
    expect(parsed.ok && parsed.data.note).toBe("will pay");
    expect(parseFollowup({ ...base, note: "x".repeat(1001) }, TODAY).ok).toBe(false);
  });
});

describe("follow-up state and broken promises", () => {
  it("is overdue, due today, scheduled or none", () => {
    expect(followupState(null, TODAY)).toBe("none");
    expect(followupState({ nextFollowupOn: null }, TODAY)).toBe("none");
    expect(followupState({ nextFollowupOn: "2026-12-17" }, TODAY)).toBe("overdue");
    expect(followupState({ nextFollowupOn: TODAY }, TODAY)).toBe("due_today");
    expect(followupState({ nextFollowupOn: "2026-12-19" }, TODAY)).toBe("scheduled");
  });

  it("calls a promise broken once its day passed with no payment since it was logged", () => {
    const f = { promisedOn: "2026-12-15", createdAt: "2026-12-10T05:00:00Z" };
    expect(promiseBroken(f, null, TODAY, loggedOn)).toBe(true);
    expect(promiseBroken(f, "2026-12-09", TODAY, loggedOn)).toBe(true);
    expect(promiseBroken(f, "2026-12-10", TODAY, loggedOn)).toBe(false);
    expect(promiseBroken({ ...f, promisedOn: TODAY }, null, TODAY, loggedOn)).toBe(false);
  });
});

describe("filters, sort and pages", () => {
  const SUDHEESH = "00000000-0000-4000-8000-0000000000c1";
  const a = sale({ clientName: "Anil", totalCost: 600000, balanceDue: 500000, coordinatorIds: [SUDHEESH], coordinatorNames: ["Sudheesh"], lastPaymentOn: "2026-12-01" });
  const b = sale({ clientName: "Beena", balanceDue: 50000, projectState: "commissioned", clientPhone: "+91 98460 12345" });
  const c = sale({ clientName: "Chacko", balanceDue: 1_200_000, currentStage: "kseb_portal_registration", orderDate: "2026-06-01", advancePaidOn: "2026-06-01" });
  const followups = new Map([
    [a.id, followup(a.id, { nextFollowupOn: TODAY })],
    [b.id, followup(b.id, { nextFollowupOn: "2026-12-01", promisedOn: "2026-12-12" })],
  ]);
  const rows = collectionRows([...ordinary().map((s) => ({ ...s, balanceDue: 0 })), a, b, c], followups, TODAY);
  const names = (list: { clientName: string }[]) => list.map((r) => r.clientName);
  const keep = (sp: Record<string, string>) =>
    names(sortCollections(filterCollections(rows, parseCollectionFilters(sp), TODAY, loggedOn), parseCollectionFilters(sp).sort));

  it("sorts by balance by default, by oldest payment, or by next follow-up", () => {
    expect(keep({})).toEqual(["Chacko", "Anil", "Beena"]);
    expect(keep({ sort: "oldest_payment" })).toEqual(["Chacko", "Beena", "Anil"]);
    expect(keep({ sort: "next_followup" })).toEqual(["Beena", "Anil", "Chacko"]);
  });

  it("filters by coordinator, stage group or step, balance band, quiet days, follow-up and check data", () => {
    expect(keep({ coordinator: SUDHEESH })).toEqual(["Anil"]);
    expect(keep({ coordinator: "c-1" })).toEqual(["Chacko", "Anil", "Beena"]); // not an id: ignored
    expect(keep({ stage: "due_now" })).toEqual(["Beena"]);
    expect(keep({ stage: "in_progress" })).toEqual(["Chacko", "Anil"]);
    expect(keep({ stage: "kseb_portal_registration" })).toEqual(["Chacko"]);
    expect(keep({ balance: "10l+" })).toEqual(["Chacko"]);
    expect(keep({ balance: "lt1l" })).toEqual(["Beena"]);
    expect(keep({ quiet: "90" })).toEqual(["Chacko"]);
    expect(keep({ followup: "due_today" })).toEqual(["Anil"]);
    expect(keep({ followup: "overdue" })).toEqual(["Beena"]);
    expect(keep({ followup: "due" })).toEqual(["Anil", "Beena"]);
    expect(keep({ followup: "none" })).toEqual(["Chacko"]);
    expect(keep({ followup: "broken" })).toEqual(["Beena"]);
    expect(keep({ check: "1" })).toEqual(["Chacko"]);
  });

  it("searches name, coordinator and phone digits", () => {
    expect(keep({ q: "anil" })).toEqual(["Anil"]);
    expect(keep({ q: "sudhee" })).toEqual(["Anil"]);
    expect(keep({ q: "98460 12345" })).toEqual(["Beena"]);
  });

  it("drops unknown filter values and round-trips the query", () => {
    const f = parseCollectionFilters({ stage: "nope", balance: "x", sort: "y", page: "-3", coordinator: "c-1" });
    expect(f).toEqual(FILTERS);
    const id = "00000000-0000-4000-8000-000000000999";
    const g = parseCollectionFilters({ coordinator: id, stage: "due_now", check: "1", page: "2", sort: "oldest_payment" });
    expect(parseCollectionFilters(Object.fromEntries(new URLSearchParams(collectionFiltersQuery(g))))).toEqual(g);
  });

  it("pages 20 at a time, clamping a page past the end", () => {
    const many = collectionRows(Array.from({ length: 45 }, () => sale()), new Map(), TODAY);
    expect(pageOf(many, 1)).toMatchObject({ total: 45, pages: 3, page: 1 });
    expect(pageOf(many, 1).rows).toHaveLength(20);
    expect(pageOf(many, 9)).toMatchObject({ page: 3 });
    expect(pageOf(many, 9).rows).toHaveLength(5);
  });

  it("summarises the follow-ups due, overdue, broken promises and sales to check", () => {
    const summary = collectionSummary(stillToCollect([a, b, c], TODAY), rows, 12345, TODAY, loggedOn);
    expect(summary).toMatchObject({
      followupsDueToday: 1,
      followupsOverdue: 1,
      brokenPromises: 1,
      checkData: 1,
      collectedThisMonth: 12345,
    });
    expect(summary.total.count).toBe(3);
  });
});

describe("the WhatsApp reminder and the CSV", () => {
  it("is polite, from the sale's own figures, with the office number", () => {
    const text = paymentReminderText({
      clientName: "Anil Kumar",
      plan: "5kW",
      planType: "solar",
      balance: 45000,
      dueNow: true,
    });
    expect(text).toMatch(/^Dear Anil Kumar,/);
    expect(text).toContain("₹45,000");
    expect(text).toContain("5kW solar plant");
    expect(text).toContain("0471-2439322");
    expect(text).toContain("— BSS Solar");
  });

  it("does not call a custom plan a solar plant", () => {
    const row = { clientName: "Anil Kumar", balance: 45000, dueNow: true };
    const described = paymentReminderText({ ...row, plan: "Rooftop shed repair", planType: "custom" });
    expect(described).toContain("due on your order (Rooftop shed repair).");
    expect(described).not.toContain("solar plant");
    const bare = paymentReminderText({ ...row, plan: " ", planType: "custom" });
    expect(bare).toContain("due on your order.");
    expect(bare).not.toContain("solar plant");
  });

  it("writes no phone numbers and escapes formulas", () => {
    const row = collectionRows([sale({ clientName: "=cmd|' /C calc'!A0", clientPhone: "9846012345" })], new Map(), TODAY);
    const csv = collectionsCsvRows(row, loggedOn);
    expect(csv[0]).toEqual([...COLLECTIONS_CSV_HEADER]);
    expect(csv[1][0].startsWith("'=")).toBe(true);
    expect(csv.flat().join(",")).not.toContain("9846012345");
  });
});

describe("collectionAlertEvents", () => {
  const watch = (overrides: Partial<CollectionFollowupWatch> = {}): CollectionFollowupWatch => ({
    followupId: "fu-1",
    workOrderId: "wo-1",
    clientName: "Anil",
    owing: true,
    balanceDue: 1000,
    nextFollowupOn: null,
    promisedOn: null,
    loggedOn: "2026-12-10",
    lastPaymentOn: null,
    ...overrides,
  });

  it("sends one digest of follow-ups due today and overdue, owing sales only", () => {
    const events = collectionAlertEvents(
      [
        watch({ nextFollowupOn: TODAY }),
        watch({ nextFollowupOn: "2026-12-01" }),
        watch({ nextFollowupOn: "2026-12-30" }),
        watch({ nextFollowupOn: TODAY, owing: false }),
      ],
      TODAY,
    );
    expect(events).toEqual([
      { type: "collection.followups_due", actorId: null, date: TODAY, dueToday: 1, overdue: 1 },
    ]);
    expect(collectionAlertEvents([watch()], TODAY)).toEqual([]);
  });

  it("alerts a promise passed with no payment since it was logged, within a week", () => {
    const events = collectionAlertEvents(
      [
        watch({ followupId: "a", promisedOn: "2026-12-15" }),
        watch({ followupId: "b", promisedOn: "2026-12-15", lastPaymentOn: "2026-12-12" }),
        watch({ followupId: "c", promisedOn: TODAY }),
        watch({ followupId: "d", promisedOn: "2026-12-01" }),
      ],
      TODAY,
    );
    expect(events.map((e) => (e.type === "collection.promise_missed" ? e.followupId : e.type))).toEqual(["a"]);
  });
});
