import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * One ledger row per submitted money form (20261219120000): payments and
 * incentive instalments carry the form's request id, unique when set.
 *
 * - The tables: a second row with the same id is refused, as the office;
 *   rows without one (what the previous build and the imports write) are
 *   recorded as before, as many as are sent; a coordinator still records
 *   nothing; nobody rewrites an instalment's id.
 * - The app: the real server actions (recordPayment, writeOffBalance,
 *   recordIncentivePayment) run against the database as the office (the
 *   request's client swapped in for the cookie one). A form sent twice — one
 *   after the other, or several at once — records one row, answers every send
 *   with it and notifies once; a form without an id records every send, as
 *   before.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
const admin = vi.hoisted(() => ({
  id: "00000000-0000-0000-0000-000000000001",
  role: "admin",
  roles: ["admin"],
  full_name: "BSS Admin",
}));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(async () => admin),
  requireDeleter: vi.fn(async () => admin),
}));
vi.mock("@/server/notifications", () => ({ notify: vi.fn() }));

import { notify } from "@/server/notifications";
import { recordPayment, writeOffBalance } from "@/app/(app)/payments/actions";
import { recordIncentivePayment } from "@/app/(app)/projects/actions";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function paymentsOf(workOrderId: string) {
  return must(
    await svc
      .from("payments")
      .select("id, amount, purpose, request_id")
      .eq("work_order_id", workOrderId),
    "payments",
  );
}

async function instalmentsOf(workOrderId: string) {
  return must(
    await svc
      .from("coordinator_incentive_payments")
      .select("id, amount, request_id")
      .eq("work_order_id", workOrderId),
    "instalments",
  );
}

beforeAll(async () => {
  expect(admin.id).toBe(USERS.admin.id);
  session.current = await signedInAs(USERS.admin);
});

beforeEach(() => {
  vi.mocked(notify).mockClear();
});

afterAll(async () => {
  session.current = null;
  await fx.cleanup();
});

describe("the tables", () => {
  it("refuse a second payment with the same request id, as the office", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Request Id Table ${RUN}` });
    const office = await signedInAs(USERS.admin);
    const requestId = randomUUID();
    const entry = {
      work_order_id: workOrderId,
      amount: 5000,
      paid_on: "2026-12-01",
      request_id: requestId,
    };
    must(await office.from("payments").insert(entry).select("id"), "first send");
    const twin = await office.from("payments").insert(entry).select("id");
    expect(twin.error?.code).toBe("23505");
    expect(await paymentsOf(workOrderId)).toEqual([
      expect.objectContaining({ amount: 5000, request_id: requestId }),
    ]);
  });

  it("record every payment sent without an id, as the previous build and the imports do", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Request Id None ${RUN}` });
    const office = await signedInAs(USERS.admin);
    // Exactly the previous build's insert: no request_id key at all.
    const entry = { work_order_id: workOrderId, amount: 2500, paid_on: "2026-12-01" };
    must(await office.from("payments").insert(entry).select("id"), "first");
    must(await office.from("payments").insert(entry).select("id"), "second");
    const rows = await paymentsOf(workOrderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.request_id)).toEqual([null, null]);
  });

  it("let a coordinator record nothing, request id or not", async () => {
    const { workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Request Id Coordinator ${RUN}` },
    });
    const rahul = await signedInAs(USERS.rahul);
    const payment = await rahul.from("payments").insert({
      work_order_id: workOrderId,
      amount: 1000,
      paid_on: "2026-12-01",
      request_id: randomUUID(),
    });
    expect(payment.error?.code).toBe("42501");
    await fx.incentive(workOrderId, USERS.rahul.id, { amount: 3000 });
    const instalment = await rahul.from("coordinator_incentive_payments").insert({
      work_order_id: workOrderId,
      coordinator_id: USERS.rahul.id,
      amount: 1000,
      paid_on: "2026-12-01",
      request_id: randomUUID(),
    });
    expect(instalment.error?.code).toBe("42501");
    expect(await paymentsOf(workOrderId)).toEqual([]);
    expect(await instalmentsOf(workOrderId)).toEqual([]);
  });

  it("take an instalment's request id from the office on insert, never on update", async () => {
    const { workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Request Id Instalment ${RUN}` },
    });
    await fx.incentive(workOrderId, USERS.rahul.id, { amount: 3000 });
    const office = await signedInAs(USERS.admin);
    const requestId = randomUUID();
    const instalment = {
      work_order_id: workOrderId,
      coordinator_id: USERS.rahul.id,
      amount: 1000,
      paid_on: "2026-12-01",
      request_id: requestId,
    };
    const [{ id }] = must(
      await office.from("coordinator_incentive_payments").insert(instalment).select("id"),
      "first send",
    );
    const twin = await office.from("coordinator_incentive_payments").insert(instalment).select("id");
    expect(twin.error?.code).toBe("23505");

    const rewrite = await office
      .from("coordinator_incentive_payments")
      .update({ request_id: randomUUID() })
      .eq("id", id)
      .select("id");
    expect(rewrite.error?.code).toBe("42501");
    expect(await instalmentsOf(workOrderId)).toEqual([
      { id, amount: 1000, request_id: requestId },
    ]);
  });
});

describe("recording a payment", () => {
  let workOrderId: string;
  const body = () => ({
    work_order_id: workOrderId,
    kind: "contract",
    amount: "45000",
    paid_on: "2026-12-01",
    method: "upi",
    reference: `UTR ${RUN}`,
  });

  beforeEach(async () => {
    ({ workOrderId } = await fx.approvedProject({
      workOrder: {
        client_name: `Request Id Payment ${RUN} ${uniqueTag()}`,
        total_cost: 300000,
        advance_amount: 60000,
      },
    }));
  });

  it("sent twice, one after the other, is recorded once and both sends say so", async () => {
    const sent = { ...body(), request_id: randomUUID() };
    const first = await recordPayment(null, form(sent));
    const second = await recordPayment(null, form(sent));
    expect(first).toEqual({ ok: true, data: { message: "Payment of ₹45,000.00 recorded." } });
    expect(second).toEqual(first);
    expect(await paymentsOf(workOrderId)).toEqual([
      expect.objectContaining({ amount: 45000, request_id: sent.request_id }),
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("sent three times at once, is recorded once and every send says so", async () => {
    const sent = { ...body(), request_id: randomUUID() };
    const results = await Promise.all([1, 2, 3].map(() => recordPayment(null, form(sent))));
    for (const result of results) {
      expect(result).toEqual({ ok: true, data: { message: "Payment of ₹45,000.00 recorded." } });
    }
    expect(await paymentsOf(workOrderId)).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("that settled the contract, sent again, is answered with it — not refused as an overpayment", async () => {
    const sent = { ...body(), amount: "240000", request_id: randomUUID() };
    expect(await recordPayment(null, form(sent))).toMatchObject({ ok: true });
    expect(await recordPayment(null, form(sent))).toEqual({
      ok: true,
      data: { message: "Payment of ₹2,40,000.00 recorded." },
    });
    expect(await paymentsOf(workOrderId)).toHaveLength(1);
  });

  it("without a request id (a page from the previous build) records every send, as before", async () => {
    const sent = body();
    expect(await recordPayment(null, form(sent))).toMatchObject({ ok: true });
    expect(await recordPayment(null, form(sent))).toMatchObject({ ok: true });
    const rows = await paymentsOf(workOrderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.request_id)).toEqual([null, null]);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("a fresh opening of the form records a second payment of the same amount", async () => {
    await recordPayment(null, form({ ...body(), request_id: randomUUID() }));
    await recordPayment(null, form({ ...body(), request_id: randomUUID() }));
    expect(await paymentsOf(workOrderId)).toHaveLength(2);
  });

  it("with an id already used on another sale is refused, and nothing is written", async () => {
    const requestId = randomUUID();
    expect(await recordPayment(null, form({ ...body(), request_id: requestId }))).toMatchObject({
      ok: true,
    });
    const other = await fx.approvedProject({
      workOrder: { client_name: `Request Id Other ${RUN}` },
    });
    expect(
      await recordPayment(
        null,
        form({ ...body(), work_order_id: other.workOrderId, request_id: requestId }),
      ),
    ).toEqual({
      ok: false,
      error: "This form was already used for another entry — close it and open it again.",
    });
    expect(await paymentsOf(other.workOrderId)).toEqual([]);
  });
});

describe("writing a balance off", () => {
  it("sent twice at once, writes it off once", async () => {
    const { workOrderId } = await fx.approvedProject({
      workOrder: {
        client_name: `Request Id Write Off ${RUN}`,
        total_cost: 100800,
        advance_amount: 100000,
      },
    });
    const sent = {
      work_order_id: workOrderId,
      amount: "800",
      paid_on: "2026-12-01",
      reason: "Customer was ₹800 short at handover",
      request_id: randomUUID(),
    };
    const results = await Promise.all([
      writeOffBalance(null, form(sent)),
      writeOffBalance(null, form(sent)),
    ]);
    for (const result of results) {
      expect(result).toEqual({
        ok: true,
        data: { message: "₹800.00 written off — the balance is settled." },
      });
    }
    expect(await paymentsOf(workOrderId)).toEqual([
      expect.objectContaining({ amount: 800, purpose: "write_off" }),
    ]);
  });
});

describe("paying an incentive instalment", () => {
  let projectId: string;
  let workOrderId: string;
  const body = () => ({
    project_id: projectId,
    coordinator_id: USERS.rahul.id,
    amount: "1500",
    paid_on: "2026-12-01",
    note: `UPI ${RUN}`,
  });
  const recorded = {
    ok: true,
    data: { message: "₹1,500.00 recorded for Rahul Menon — ₹4,500.00 still to pay." },
  };

  beforeEach(async () => {
    ({ workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Request Id Incentive ${RUN} ${uniqueTag()}` },
    }));
    await fx.incentive(workOrderId, USERS.rahul.id, { amount: 6000 });
  });

  it("sent twice, one after the other, pays once and tells the coordinator once", async () => {
    const sent = { ...body(), request_id: randomUUID() };
    expect(await recordIncentivePayment(null, form(sent))).toEqual(recorded);
    expect(await recordIncentivePayment(null, form(sent))).toEqual(recorded);
    expect(await instalmentsOf(workOrderId)).toEqual([
      expect.objectContaining({ amount: 1500, request_id: sent.request_id }),
    ]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("sent three times at once, pays once and every send says so", async () => {
    const sent = { ...body(), request_id: randomUUID() };
    const results = await Promise.all(
      [1, 2, 3].map(() => recordIncentivePayment(null, form(sent))),
    );
    for (const result of results) expect(result).toEqual(recorded);
    expect(await instalmentsOf(workOrderId)).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("that paid it in full, sent again, is answered with it — not refused as over the incentive", async () => {
    const sent = { ...body(), amount: "6000", request_id: randomUUID() };
    const paidInFull = {
      ok: true,
      data: { message: "₹6,000.00 recorded for Rahul Menon — fully paid." },
    };
    expect(await recordIncentivePayment(null, form(sent))).toEqual(paidInFull);
    expect(await recordIncentivePayment(null, form(sent))).toEqual(paidInFull);
    expect(await instalmentsOf(workOrderId)).toHaveLength(1);
  });

  it("without a request id (a page from the previous build) pays every send, as before", async () => {
    expect(await recordIncentivePayment(null, form(body()))).toMatchObject({ ok: true });
    expect(await recordIncentivePayment(null, form(body()))).toMatchObject({ ok: true });
    const rows = await instalmentsOf(workOrderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.request_id)).toEqual([null, null]);
  });
});
