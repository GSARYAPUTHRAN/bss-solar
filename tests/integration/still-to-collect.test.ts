import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { istToday, serviceClient, signedInAs, USERS, type SeedUser } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * "Still to collect" on the monthly report, through the app's own report read
 * (the request's client swapped for a signed-in one) against the real
 * database: every kind of sale lands where it should, the commissioned part is
 * exactly the dashboard's Outstanding Collections, the total is exactly the
 * live positive balances of projects_list, the drill-down lists show exactly
 * the rows counted, and only the office sees the whole business.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import { reportsRepository } from "@/server/data/reports.repository";
import { metricsRepository } from "@/server/data/metrics.repository";
import { projectsRepository } from "@/server/data/projects.repository";
import { workOrdersRepository } from "@/server/data/work-orders.repository";
import { dueState, stillToCollect, type ToCollect } from "@/lib/domain/to-collect";
import type { ReportSale } from "@/lib/domain/reports";
import type { PageParams } from "@/lib/pagination";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

const RAHUL = USERS.rahul.id;
const PRIYA = USERS.priya.id;

const units = (n: number | string | null) => Math.round(Number(n ?? 0) * 100);

async function as(user: SeedUser): Promise<void> {
  session.current = await signedInAs(user);
}

function params(filters: Record<string, string>): PageParams {
  return { page: 1, pageSize: 10, q: "", sort: null, dir: "desc", filters };
}

let today: string;
const RANGE = { from: "2026-04-01", to: "2026-12-31" };

/** The fixtures' work order ids, by what each is. */
const ids: Record<string, string> = {};

const COMMISSIONED = {
  is_completed: true,
  current_stage: "plant_commissioning" as const,
  completed_at: "2026-03-01T06:30:00Z",
};

beforeAll(async () => {
  today = await istToday();
  const name = (what: string) => `To Collect ${what} ${RUN}`;

  // (a) In progress, part paid, with KSEB fees both ways (never in the balance).
  ids.inProgress = (
    await fx.approvedProject({
      workOrder: { client_name: name("In Progress"), total_cost: 300000, advance_amount: 25000 },
    })
  ).workOrderId;
  await fx.payment(ids.inProgress, { amount: 50000, purpose: "contract" });
  await fx.payment(ids.inProgress, { amount: 4720, purpose: "kseb_fees" });
  await fx.payment(ids.inProgress, { amount: 5720, purpose: "kseb_fees", paid_by_office: true });

  // (b) Commissioned with a balance.
  ids.commissioned = (
    await fx.approvedProject({
      workOrder: { client_name: name("Commissioned"), total_cost: 200000, advance_amount: 20000 },
      project: COMMISSIONED,
    })
  ).workOrderId;
  await fx.payment(ids.commissioned, { amount: 30000.55, purpose: "contract", paid_on: "2026-05-04" });

  // (c) Commissioned, paid more than the contract.
  ids.overpaid = (
    await fx.approvedProject({
      workOrder: { client_name: name("Overpaid"), total_cost: 100000, advance_amount: 20000 },
      project: COMMISSIONED,
    })
  ).workOrderId;
  await fx.payment(ids.overpaid, { amount: 90000, purpose: "contract" });

  // (d) Cancelled, a positive balance left on the ledger.
  ids.cancelled = (
    await fx.approvedProject({
      workOrder: { client_name: name("Cancelled"), total_cost: 250000, advance_amount: 10000 },
      project: { cancellation: "cancelled", cancelled_on: "2026-06-01" },
    })
  ).workOrderId;

  // (e) Refunded after commissioning.
  ids.refunded = (
    await fx.approvedProject({
      workOrder: { client_name: name("Refunded"), total_cost: 150000, advance_amount: 50000 },
      project: { ...COMMISSIONED, cancellation: "refunded", cancelled_on: "2026-06-02" },
    })
  ).workOrderId;
  await fx.payment(ids.refunded, { amount: 50000, purpose: "refund", method: "bank_transfer" });

  // (f) Written off to nothing.
  ids.writtenOff = (
    await fx.approvedProject({
      workOrder: { client_name: name("Written Off"), total_cost: 100000, advance_amount: 20000 },
      project: COMMISSIONED,
    })
  ).workOrderId;
  await fx.payment(ids.writtenOff, { amount: 70000, purpose: "contract" });
  await fx.payment(ids.writtenOff, { amount: 10000, purpose: "write_off", notes: "Waived" });

  // (g) A refund raises the balance again.
  ids.refundRaised = (
    await fx.approvedProject({
      workOrder: { client_name: name("Refund Raised"), total_cost: 100000, advance_amount: 20000 },
    })
  ).workOrderId;
  await fx.payment(ids.refundRaised, { amount: 80000, purpose: "contract" });
  await fx.payment(ids.refundRaised, { amount: 5000, purpose: "refund" });

  // (i) Awaiting approval, with an advance.
  ids.pending = await fx.workOrder({
    client_name: name("Pending"),
    status: "pending",
    total_cost: 300000,
    advance_amount: 25000,
  });

  // (j) Rejected, a balance on paper.
  ids.rejected = await fx.workOrder({
    client_name: name("Rejected"),
    status: "rejected",
    total_cost: 120000,
    advance_amount: 0,
  });

  // (k) Shared by Rahul and Priya, an odd paisa.
  ids.shared = (
    await fx.approvedProject({
      workOrder: { client_name: name("Shared"), total_cost: 100000.01, advance_amount: 0 },
      partners: [PRIYA],
    })
  ).workOrderId;

  // (l) A custom plan handed over with a balance.
  ids.custom = (
    await fx.approvedProject({
      workOrder: {
        client_name: name("Custom"),
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
        total_cost: 60000,
        advance_amount: 10000,
      },
      project: { is_completed: true, completed_at: "2026-05-01T06:30:00Z" },
    })
  ).workOrderId;

  // (m) Commissioned, no commissioning date (an import).
  ids.undated = (
    await fx.approvedProject({
      workOrder: { client_name: name("Undated"), total_cost: 180000, advance_amount: 30000 },
      project: { is_completed: true, current_stage: "plant_commissioning", completed_at: null },
    })
  ).workOrderId;

  // (n) Rejected on paper, but its project is live: counted by the project.
  ids.rejectedLive = (
    await fx.approvedProject({
      workOrder: { client_name: name("Rejected Live"), total_cost: 90000, advance_amount: 10000 },
    })
  ).workOrderId;
  must(
    await svc
      .from("work_orders")
      .update({ status: "rejected" })
      .eq("id", ids.rejectedLive)
      .select("id"),
    "reject a sale with a project",
  );

  // (o) Approved, its project gone: in neither total (as dashboard_metrics).
  ids.noProject = await fx.workOrder({
    client_name: name("No Project"),
    status: "approved",
    total_cost: 70000,
    advance_amount: 0,
  });
});

afterAll(() => fx.cleanup());

async function officeFigures(): Promise<{ sales: ReportSale[]; t: ToCollect }> {
  const { sales } = await reportsRepository.load(RANGE);
  return { sales, t: stillToCollect(sales, today) };
}

describe("still to collect — each kind of sale", () => {
  it("lands where it should, at the app's balance", async () => {
    await as(USERS.admin);
    const { sales } = await officeFigures();
    const byId = new Map(sales.map((s) => [s.id, s]));
    const placed = (id: string) => {
      const s = byId.get(id);
      if (!s) throw new Error(`fixture ${id} not read`);
      return { state: dueState(s), balance: s.balanceDue };
    };
    expect(placed(ids.inProgress)).toEqual({ state: "in_progress", balance: 225000 });
    expect(placed(ids.commissioned)).toEqual({ state: "commissioned", balance: 149999.45 });
    expect(placed(ids.overpaid)).toEqual({ state: "overpaid", balance: -10000 });
    expect(placed(ids.cancelled).state).toBeNull();
    expect(placed(ids.refunded).state).toBeNull();
    expect(placed(ids.writtenOff)).toEqual({ state: null, balance: 0 });
    expect(placed(ids.refundRaised)).toEqual({ state: "in_progress", balance: 5000 });
    expect(placed(ids.pending)).toEqual({ state: "awaiting_approval", balance: 275000 });
    expect(placed(ids.rejected).state).toBeNull();
    expect(placed(ids.shared)).toEqual({ state: "in_progress", balance: 100000.01 });
    expect(placed(ids.custom)).toEqual({ state: "commissioned", balance: 50000 });
    expect(placed(ids.undated)).toEqual({ state: "commissioned", balance: 150000 });
    expect(placed(ids.rejectedLive)).toEqual({ state: "in_progress", balance: 80000 });
    expect(placed(ids.noProject).state).toBeNull();
  });

  it("counts the shared sale once, and splits it to the paisa by coordinator", async () => {
    await as(USERS.admin);
    const { sales } = await officeFigures();
    const shared = stillToCollect(
      sales.filter((s) => s.id === ids.shared),
      today,
    );
    expect(shared.total).toEqual({ count: 1, amount: 100000.01 });
    expect(shared.coordinators.totals.projects).toBe(1);
    const rows = Object.fromEntries(shared.coordinators.rows.map((r) => [r.id, r]));
    expect(rows[RAHUL]).toMatchObject({ projects: 1, shared: 1, inProgress: 50000.01 });
    expect(rows[PRIYA]).toMatchObject({ projects: 1, shared: 1, inProgress: 50000 });
  });

  it("lists the commissioned fixture with its last contract payment", async () => {
    await as(USERS.admin);
    const { sales } = await officeFigures();
    const mine = stillToCollect(
      sales.filter((s) => Object.values(ids).includes(s.id)),
      today,
    );
    const line = mine.largest.find((l) => l.workOrderId === ids.commissioned);
    expect(line).toMatchObject({ balanceDue: 149999.45, lastPaymentOn: "2026-05-04" });
    expect(mine.largest.map((l) => l.workOrderId)).toEqual([
      ids.undated,
      ids.commissioned,
      ids.custom,
    ]);
  });
});

describe("still to collect — agrees with the rest of the app", () => {
  it("commissioned is exactly dashboard_metrics(): Outstanding Collections, for admin and superadmin", async () => {
    for (const user of [USERS.admin, USERS.superadmin]) {
      await as(user);
      const { t } = await officeFigures();
      const metrics = await metricsRepository.dashboardOrThrow();
      expect(t.commissioned.count, user.email).toBe(metrics.commissionedUnpaid);
      expect(units(t.commissioned.amount), user.email).toBe(units(metrics.outstandingAmount));
      expect(t.commissioned.count).toBeGreaterThanOrEqual(3);
    }
  });

  it("the total is exactly projects_list's live positive balances, to the paisa", async () => {
    await as(USERS.admin);
    const { t } = await officeFigures();
    const rows = must(
      await svc
        .from("projects_list")
        .select("id, balance_due, is_completed")
        .is("cancellation", null)
        .gt("balance_due", 0)
        .range(0, 9999),
      "projects_list",
    );
    expect(t.total.count).toBe(rows.length);
    expect(units(t.total.amount)).toBe(rows.reduce((n, r) => n + units(r.balance_due), 0));
    const done = rows.filter((r) => r.is_completed);
    expect(t.commissioned.count).toBe(done.length);
    expect(units(t.commissioned.amount)).toBe(done.reduce((n, r) => n + units(r.balance_due), 0));
    expect(units(t.total.amount)).toBe(units(t.commissioned.amount) + units(t.inProgress.amount));
  });

  it("each drill-down list shows exactly the rows counted", async () => {
    await as(USERS.admin);
    const { t } = await officeFigures();
    const total = async (filters: Record<string, string>) =>
      (await projectsRepository.page(params(filters))).total;
    expect(await total({ payment: "pending" })).toBe(t.total.count);
    expect(await total({ payment: "pending", status: "active" })).toBe(t.inProgress.count);
    expect(await total({ status: "payment_pending" })).toBe(t.commissioned.count);
    expect(
      (await workOrdersRepository.page(params({ status: "pending", payment: "pending" }))).total,
    ).toBe(t.awaitingApproval.count);
    // A coordinator's row opens their sales with a balance (each sale whole).
    for (const row of t.coordinators.rows) {
      if (row.id === null) continue;
      expect(await total({ payment: "pending", coordinator: row.id }), row.name).toBe(row.projects);
    }
  });

  it("the work-orders Balance outstanding leaves the rejected sale out", async () => {
    await as(USERS.admin);
    const rows = (
      await workOrdersRepository.page({
        ...params({ payment: "pending" }),
        q: `To Collect Rejected ${RUN}`,
      })
    ).rows;
    expect(rows.map((r) => r.id)).toEqual([]);
    const pending = (
      await workOrdersRepository.page({
        ...params({ payment: "pending" }),
        q: `To Collect Pending ${RUN}`,
      })
    ).rows;
    expect(pending.map((r) => r.id)).toEqual([ids.pending]);
  });
});

describe("still to collect — who sees it", () => {
  it("a coordinator's read holds only their own sales, never the business's", async () => {
    await as(USERS.admin);
    const office = (await officeFigures()).t;
    await as(USERS.sneha);
    const { sales, t } = await officeFigures().catch(() => ({ sales: [], t: null }));
    expect(sales.every((s) => s.coordinatorIds.includes(USERS.sneha.id))).toBe(true);
    expect(sales.map((s) => s.id)).not.toContain(ids.shared);
    if (t) expect(t.total.count).toBeLessThan(office.total.count);
  });

  it.each([
    ["supervisor", USERS.supervisor],
    ["service engineer", USERS.anil],
  ] as const)("a %s reads no sale and no balance", async (_label, user) => {
    await as(user);
    const read = await reportsRepository.load(RANGE).then(
      (data) => data.sales,
      () => [] as ReportSale[],
    );
    expect(read).toEqual([]);
    const { data } = await (await signedInAs(user))
      .from("work_orders_list")
      .select("id, balance_due")
      .limit(5);
    expect(data ?? []).toEqual([]);
  });
});
