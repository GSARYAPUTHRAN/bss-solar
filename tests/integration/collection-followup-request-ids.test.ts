import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * One follow-up per submitted form (20261221120200): collection_followups
 * carries the form's request id, unique when set.
 *
 * - The table: a second row with the same id is refused, as the office; rows
 *   without one (the previous build) are logged as before; a coordinator logs
 *   nothing; nobody rewrites a logged id.
 * - The app: the real logFollowup action runs against the database as the
 *   office. A form sent twice — one after the other, or at once — logs one
 *   row and every send says so; a form without an id logs every send.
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
}));

import { logFollowup } from "@/app/(app)/collections/actions";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function followupsOf(workOrderId: string) {
  return must(
    await svc
      .from("collection_followups")
      .select("id, outcome, note, request_id")
      .eq("work_order_id", workOrderId),
    "follow-ups",
  );
}

const SAVED = { ok: true, data: { message: "Follow-up saved." } };

beforeAll(async () => {
  expect(admin.id).toBe(USERS.admin.id);
  session.current = await signedInAs(USERS.admin);
});

afterAll(async () => {
  session.current = null;
  await fx.cleanup();
});

describe("the table", () => {
  it("refuses a second follow-up with the same request id, as the office", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Table ${RUN}` });
    const office = await signedInAs(USERS.admin);
    const requestId = randomUUID();
    const entry = { work_order_id: workOrderId, outcome: "called", request_id: requestId };
    must(await office.from("collection_followups").insert(entry).select("id"), "first send");
    const twin = await office.from("collection_followups").insert(entry).select("id");
    expect(twin.error?.code).toBe("23505");
    expect(await followupsOf(workOrderId)).toEqual([
      expect.objectContaining({ outcome: "called", request_id: requestId }),
    ]);
  });

  it("logs every follow-up sent without an id, as the previous build does", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id None ${RUN}` });
    const office = await signedInAs(USERS.admin);
    const entry = { work_order_id: workOrderId, outcome: "called" };
    must(await office.from("collection_followups").insert(entry).select("id"), "first");
    must(await office.from("collection_followups").insert(entry).select("id"), "second");
    const rows = await followupsOf(workOrderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.request_id)).toEqual([null, null]);
  });

  it("lets a coordinator log nothing, and nobody rewrite a logged id", async () => {
    const { workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Followup Id Coordinator ${RUN}` },
    });
    const rahul = await signedInAs(USERS.rahul);
    const refused = await rahul.from("collection_followups").insert({
      work_order_id: workOrderId,
      outcome: "called",
      request_id: randomUUID(),
    });
    expect(refused.error?.code).toBe("42501");

    const office = await signedInAs(USERS.admin);
    const requestId = randomUUID();
    const [{ id }] = must(
      await office
        .from("collection_followups")
        .insert({ work_order_id: workOrderId, outcome: "called", request_id: requestId })
        .select("id"),
      "logged",
    );
    const rewrite = await office
      .from("collection_followups")
      .update({ request_id: randomUUID() })
      .eq("id", id)
      .select("id");
    expect(rewrite.error?.code).toBe("42501");
    expect(await followupsOf(workOrderId)).toEqual([
      expect.objectContaining({ id, request_id: requestId }),
    ]);
  });
});

describe("logging a follow-up", () => {
  const body = (workOrderId: string) => ({
    work_order_id: workOrderId,
    outcome: "called",
    note: `Rang ${RUN}`,
  });

  it("sent twice, one after the other, logs once and both sends say so", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Twice ${RUN}` });
    const sent = { ...body(workOrderId), request_id: randomUUID() };
    expect(await logFollowup(null, form(sent))).toEqual(SAVED);
    expect(await logFollowup(null, form(sent))).toEqual(SAVED);
    expect(await followupsOf(workOrderId)).toEqual([
      expect.objectContaining({ note: `Rang ${RUN}`, request_id: sent.request_id }),
    ]);
  });

  it("sent three times at once, logs once and every send says so", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Race ${RUN}` });
    const sent = { ...body(workOrderId), request_id: randomUUID() };
    const results = await Promise.all([1, 2, 3].map(() => logFollowup(null, form(sent))));
    for (const result of results) expect(result).toEqual(SAVED);
    expect(await followupsOf(workOrderId)).toHaveLength(1);
  });

  it("without a request id (a page from the previous build) logs every send, as before", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Legacy ${RUN}` });
    expect(await logFollowup(null, form(body(workOrderId)))).toEqual(SAVED);
    expect(await logFollowup(null, form(body(workOrderId)))).toEqual(SAVED);
    expect(await followupsOf(workOrderId)).toHaveLength(2);
  });

  it("a fresh opening of the form logs a second follow-up", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Fresh ${RUN}` });
    await logFollowup(null, form({ ...body(workOrderId), request_id: randomUUID() }));
    await logFollowup(null, form({ ...body(workOrderId), request_id: randomUUID() }));
    expect(await followupsOf(workOrderId)).toHaveLength(2);
  });

  it("with an id already used on another sale is refused, and nothing is written", async () => {
    const first = await fx.workOrder({ client_name: `Followup Id First ${RUN}` });
    const other = await fx.workOrder({ client_name: `Followup Id Other ${RUN}` });
    const requestId = randomUUID();
    expect(await logFollowup(null, form({ ...body(first), request_id: requestId }))).toEqual(SAVED);
    expect(await logFollowup(null, form({ ...body(other), request_id: requestId }))).toEqual({
      ok: false,
      error: "This form was already used for another entry — close it and open it again.",
    });
    expect(await followupsOf(other)).toEqual([]);
  });

  it("sent again with other values is refused, and the first stays", async () => {
    const workOrderId = await fx.workOrder({ client_name: `Followup Id Edited ${RUN}` });
    const requestId = randomUUID();
    await logFollowup(null, form({ ...body(workOrderId), request_id: requestId }));
    const result = await logFollowup(
      null,
      form({ ...body(workOrderId), outcome: "no_answer", request_id: requestId }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(await followupsOf(workOrderId)).toEqual([expect.objectContaining({ outcome: "called" })]);
  });
});
