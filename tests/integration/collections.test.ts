import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { anonClient, istToday, serviceClient, signedInAs, USERS, type Db } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * The collection desk's follow-ups (migration 20261221120000):
 *   - collection_followups: office only (is_admin()) to read and write;
 *     nobody updates or deletes one from the app; who and when are stamped
 *     by the database; the outcome, note and dates are checked;
 *   - collection_followups_latest: each sale's latest follow-up with the
 *     count, under the table's RLS (security invoker);
 *   - collection_followups_due(): the follow-ups due today and overdue on live
 *     sales that still owe money — zero for anyone outside the office;
 *   - a follow-up goes with its sale, and the delete is logged.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

let today = "";
let sale: { workOrderId: string; projectId: string };
let otherSale: { workOrderId: string; projectId: string };
let watermark = 0;

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  today = await istToday();
  const last = must(
    await svc.from("deleted_records").select("id").order("id", { ascending: false }).limit(1),
    "log watermark",
  );
  watermark = last[0]?.id ?? 0;
  sale = await fx.approvedProject({ workOrder: { client_name: `Collect ${RUN}` } });
  otherSale = await fx.approvedProject({ workOrder: { client_name: `Collect Other ${RUN}` } });
});

afterAll(async () => {
  await fx.cleanup();
  await svc.from("deleted_records").delete().gt("id", watermark);
});

async function insertAs(db: Db, values: Record<string, unknown>) {
  return db
    .from("collection_followups")
    .insert({ work_order_id: sale.workOrderId, outcome: "called", ...values } as never)
    .select("*")
    .single();
}

describe("collection_followups — the office logs them", () => {
  it("an admin logs one; who and when are the database's, whatever is sent", async () => {
    const admin = await signedInAs(USERS.admin);
    const row = must(
      await insertAs(admin, {
        outcome: "promised",
        promised_on: addDays(today, 3),
        next_followup_on: addDays(today, 4),
        note: "Will pay after salary",
        created_by: USERS.rahul.id,
        created_at: "2020-01-01T00:00:00Z",
      }),
      "admin follow-up",
    );
    expect(row.created_by).toBe(USERS.admin.id);
    expect(row.created_at.startsWith("2020")).toBe(false);
  });

  it("the superadmin logs and reads them too", async () => {
    const sup = await signedInAs(USERS.superadmin);
    must(await insertAs(sup, { outcome: "no_answer", next_followup_on: today }), "superadmin follow-up");
    const rows = must(
      await sup.from("collection_followups").select("id").eq("work_order_id", sale.workOrderId),
      "superadmin read",
    );
    expect(rows.length).toBe(2);
  });

  it("refuses a promise with no day, an 'other' with no note, an empty or overlong note, an unknown outcome", async () => {
    const admin = await signedInAs(USERS.admin);
    expect((await insertAs(admin, { outcome: "promised" })).error).not.toBeNull();
    expect((await insertAs(admin, { outcome: "other" })).error).not.toBeNull();
    expect((await insertAs(admin, { note: "   " })).error).not.toBeNull();
    expect((await insertAs(admin, { note: "x".repeat(1001) })).error).not.toBeNull();
    expect((await insertAs(admin, { outcome: "shouted" })).error).not.toBeNull();
  });

  it("nobody changes or deletes one from the app — not even the office", async () => {
    const admin = await signedInAs(USERS.admin);
    const [row] = must(
      await admin.from("collection_followups").select("id").eq("work_order_id", sale.workOrderId).limit(1),
      "a follow-up",
    );
    const update = await admin.from("collection_followups").update({ note: "changed" }).eq("id", row.id).select("id");
    expect(update.error).not.toBeNull();
    const removal = await admin.from("collection_followups").delete().eq("id", row.id).select("id");
    expect(removal.error).not.toBeNull();
    expect(
      must(await svc.from("collection_followups").select("note").eq("id", row.id).single(), "unchanged").note,
    ).not.toBe("changed");
  });
});

describe("collection_followups — nobody outside the office", () => {
  const outsiders = [
    ["the sale's own coordinator", USERS.rahul],
    ["a service engineer", USERS.anil],
    ["a supervisor", USERS.supervisor],
  ] as const;

  it.each(outsiders)("%s reads none and logs none", async (_who, user) => {
    const db = await signedInAs(user);
    expect(must(await db.from("collection_followups").select("id"), "table read")).toEqual([]);
    expect(must(await db.from("collection_followups_latest").select("id"), "view read")).toEqual([]);
    const insert = await insertAs(db, { note: "sneaky" });
    expect(insert.error).not.toBeNull();
    const due = must(await db.rpc("collection_followups_due"), "due counts");
    expect(due).toEqual([{ due_today: 0, overdue: 0 }]);
  });

  it("anon reads and writes nothing, and cannot ask for the counts", async () => {
    const anon = anonClient();
    const read = await anon.from("collection_followups").select("id");
    expect(read.data ?? []).toEqual([]);
    expect((await insertAs(anon, {})).error).not.toBeNull();
    expect((await anon.rpc("collection_followups_due")).error).not.toBeNull();
  });
});

describe("collection_followups_latest and collection_followups_due()", () => {
  it("gives each sale its latest follow-up and how many there are", async () => {
    const admin = await signedInAs(USERS.admin);
    const latest = must(
      await admin
        .from("collection_followups_latest")
        .select("work_order_id, outcome, next_followup_on, followups, created_by_name")
        .eq("work_order_id", sale.workOrderId),
      "latest",
    );
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({ outcome: "no_answer", next_followup_on: today, followups: 2 });
    expect(latest[0].created_by_name).toBeTruthy();
  });

  it("counts a sale whose follow-up is due today, and one overdue, while they owe money", async () => {
    const admin = await signedInAs(USERS.admin);
    const before = must(await admin.rpc("collection_followups_due"), "due before")[0];
    must(
      await svc.from("collection_followups").insert({
        work_order_id: otherSale.workOrderId,
        outcome: "called",
        next_followup_on: addDays(today, -2),
      }).select("id"),
      "overdue follow-up",
    );
    const after = must(await admin.rpc("collection_followups_due"), "due after")[0];
    expect(Number(after.overdue)).toBe(Number(before.overdue) + 1);
    expect(Number(after.due_today)).toBeGreaterThanOrEqual(1);

    // Paid in full: it no longer counts.
    await fx.payment(otherSale.workOrderId, { amount: 300000, paid_on: today });
    const paid = must(await admin.rpc("collection_followups_due"), "due paid")[0];
    expect(Number(paid.overdue)).toBe(Number(before.overdue));
  });
});

describe("a follow-up goes with its sale", () => {
  it("deleting the sale removes its follow-ups, and the log keeps them", async () => {
    const sup = await signedInAs(USERS.superadmin);
    const ids = must(
      await svc.from("collection_followups").select("id").eq("work_order_id", sale.workOrderId),
      "follow-ups",
    ).map((r) => r.id);
    expect(ids.length).toBeGreaterThan(0);
    must(await sup.from("work_orders").delete().eq("id", sale.workOrderId).select("id"), "delete sale");
    expect(
      must(await svc.from("collection_followups").select("id").in("id", ids), "after delete"),
    ).toEqual([]);
    const logged = must(
      await svc
        .from("deleted_records")
        .select("table_name, record_id")
        .in("record_id", ids)
        .gt("id", watermark),
      "log",
    );
    expect(logged.map((r) => r.table_name)).toEqual(ids.map(() => "collection_followups"));
  });
});
