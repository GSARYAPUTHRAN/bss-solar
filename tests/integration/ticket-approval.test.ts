import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  anonClient,
  clientAs,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
  withDb,
  type Db,
} from "./helpers";
import { createAccounts, createFixtures, must, uniqueTag } from "./fixtures";
import type { TablesInsert, TablesUpdate } from "@/lib/supabase/database.types";

/**
 * A coordinator's ticket is a request that a supervisor or the office approves
 * (migration 20261226120000). Every refusal below is tried with the person's
 * own token straight against PostgREST, as someone bypassing the app would.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const people = createAccounts(svc);
const RUN = uniqueTag();
const TAG = `Approval suite ${RUN}`;

const RAHUL = USERS.rahul.id;
const ANIL = USERS.anil.id;
const SUPERVISOR = USERS.supervisor.id;

let sale: { workOrderId: string; projectId: string };
let rahul: Db;
let supervisor: Db;
let admin: Db;
let anil: Db;

beforeAll(async () => {
  sale = await fx.approvedProject({
    workOrder: { client_name: `Approval Client ${RUN}`, client_phone: "+91 90000 22222" },
  });
  [rahul, supervisor, admin, anil] = await Promise.all([
    signedInAs(USERS.rahul),
    signedInAs(USERS.supervisor),
    signedInAs(USERS.admin),
    signedInAs(USERS.anil),
  ]);
});

/** Each test starts with no ticket of the suite's, so the counts are its own. */
beforeEach(async () => {
  await svc.from("service_tickets").delete().like("nature_of_complaint", `${TAG}%`);
});

afterAll(async () => {
  await svc.from("service_tickets").delete().like("nature_of_complaint", `${TAG}%`);
  await fx.cleanup();
  await people.cleanup();
});

/** Exactly what the build live before this migration sends. */
function request(extra: Partial<TablesInsert<"service_tickets">> = {}): TablesInsert<"service_tickets"> {
  return {
    project_id: sale.projectId,
    ticket_type: "adhoc",
    status: "open",
    assigned_to: null,
    scheduled_date: null,
    nature_of_complaint: TAG,
    created_by: RAHUL,
    ...extra,
  };
}

async function raise(client: Db = rahul, extra: Partial<TablesInsert<"service_tickets">> = {}) {
  return must(
    await client.from("service_tickets").insert(request(extra)).select("*").single(),
    "request",
  );
}

async function row(id: string) {
  return must(await svc.from("service_tickets").select("*").eq("id", id).single(), "ticket");
}

async function reject(id: string, reason = "The plant is working") {
  const { error } = await supervisor.rpc("reject_ticket_request", { p_ticket_id: id, p_reason: reason });
  expect(error).toBeNull();
}

async function approve(id: string) {
  const { error } = await supervisor.rpc("approve_ticket_request", { p_ticket_id: id });
  expect(error).toBeNull();
}

const NOBODYS = { approval_by: null, approval_at: null, rejection_reason: null };

describe("raising", () => {
  it("a coordinator's insert, shaped as the build already live sends it, waits for approval", async () => {
    const ticket = await raise();
    expect(ticket).toMatchObject({ approval: "pending", status: "open", assigned_to: null, ...NOBODYS });
    expect(ticket.ticket_no).toMatch(/^BSS-/);
  });

  it.each([
    { approval: "approved" as const },
    { approval: "approved" as const, approval_by: SUPERVISOR, approval_at: "2026-12-01T00:00:00Z" },
    { approval: "rejected" as const, rejection_reason: "x", status: "cancelled" as const },
  ])("a coordinator cannot insert one already decided: %j", async (claim) => {
    const { data } = await rahul
      .from("service_tickets")
      .insert(request(claim))
      .select("*")
      .maybeSingle();
    if (data) expect(data).toMatchObject({ approval: "pending", ...NOBODYS });
    const { count } = await svc
      .from("service_tickets")
      .select("id", { count: "exact", head: true })
      .eq("nature_of_complaint", TAG)
      .neq("approval", "pending");
    expect(count).toBe(0);
  });

  it("nor with an engineer already on it", async () => {
    const { error } = await rahul.from("service_tickets").insert(request({ assigned_to: ANIL }));
    expect(error).not.toBeNull();
  });

  it("the desk's and the server's tickets never wait", async () => {
    for (const [client, id] of [[supervisor, SUPERVISOR], [admin, USERS.admin.id], [svc, RAHUL]] as const) {
      const ticket = await raise(client, { created_by: id, approval: undefined });
      expect(ticket).toMatchObject({ approval: "approved", ...NOBODYS });
    }
  });

  it("the desk cannot insert one that claims an approval, or waits", async () => {
    const ticket = await raise(supervisor, {
      created_by: SUPERVISOR,
      approval: "pending",
      approval_by: USERS.admin.id,
      approval_at: "2026-12-01T00:00:00Z",
    });
    expect(ticket).toMatchObject({ approval: "approved", ...NOBODYS });
  });

  it("one submission of the form is one request", async () => {
    const request_id = crypto.randomUUID();
    const sends = await Promise.all(
      [1, 2].map(() => rahul.from("service_tickets").insert(request({ request_id })).select("id")),
    );
    expect(sends.filter((s) => s.error === null)).toHaveLength(1);
    expect(sends.find((s) => s.error)?.error?.code).toBe("23505");
  });

  it("the tickets there before count as approved", async () => {
    const seeded = must(
      await svc.from("service_tickets").select("approval, approval_at").like("ticket_no", "BSS-2606-%"),
      "seeded",
    );
    expect(seeded.length).toBeGreaterThan(0);
    for (const t of seeded) expect(t).toEqual({ approval: "approved", approval_at: null });
  });
});

describe("nobody decides around Approve and Reject", () => {
  it("the coordinator who raised it changes nothing on it", async () => {
    const { id } = await raise();
    for (const change of [
      { approval: "approved" },
      { assigned_to: ANIL },
      { status: "in_progress" },
      { nature_of_complaint: `${TAG} changed` },
    ] as TablesUpdate<"service_tickets">[]) {
      await rahul.from("service_tickets").update(change).eq("id", id);
    }
    expect(await row(id)).toMatchObject({
      approval: "pending", assigned_to: null, status: "open", nature_of_complaint: TAG,
    });
  });

  it("nor calls the functions: they are the desk's", async () => {
    const { id } = await raise();
    for (const client of [rahul, anil]) {
      const approved = await client.rpc("approve_ticket_request", { p_ticket_id: id });
      const rejected = await client.rpc("reject_ticket_request", { p_ticket_id: id, p_reason: "x" });
      expect(approved.error?.message).toMatch(/Only a supervisor or the office/);
      expect(rejected.error?.message).toMatch(/Only a supervisor or the office/);
      const waiting = await client.rpc("ticket_requests_waiting");
      expect(waiting.data ?? []).toEqual([]);
    }
    const anon = await anonClient().rpc("approve_ticket_request", { p_ticket_id: id });
    expect(anon.error).not.toBeNull();
    expect((await row(id)).approval).toBe("pending");
  });

  it.each(["pending", "rejected"] as const)(
    "a supervisor or the office cannot assign, move on, edit or approve a %s one directly",
    async (state) => {
      const { id } = await raise();
      if (state === "rejected") await reject(id);
      const before = await row(id);
      for (const client of [supervisor, admin]) {
        for (const change of [
          { assigned_to: ANIL },
          { status: "in_progress" },
          { status: "completed", service_date: "2026-12-20" },
          { scheduled_date: "2026-12-28", status: "scheduled" },
          { action_taken: "Reset", service_charge: 500 },
          { approval: "approved" },
          { approval: "approved", status: "open", rejection_reason: null, assigned_to: ANIL },
        ] as TablesUpdate<"service_tickets">[]) {
          const { error } = await client.from("service_tickets").update(change).eq("id", id);
          expect(error?.code, JSON.stringify(change)).toBe("42501");
        }
      }
      expect(await row(id)).toEqual(before);
    },
  );

  it("a decision cannot be rewritten afterwards, not by the office either", async () => {
    const { id } = await raise();
    await approve(id);
    for (const change of [
      { approval_by: USERS.admin.id },
      { approval_at: "2020-01-01T00:00:00Z" },
      { approval: "pending" },
      { rejection_reason: "x" },
    ] as TablesUpdate<"service_tickets">[]) {
      const { error } = await admin.from("service_tickets").update(change).eq("id", id);
      expect(error?.code, JSON.stringify(change)).toBe("42501");
    }
  });

  it("the CHECK holds even for the server: no request is ever a job", async () => {
    const { id } = await raise();
    await withDb(async (db) => {
      for (const set of [
        `assigned_to = '${ANIL}'`,
        "status = 'in_progress'",
        "approval = 'rejected', status = 'cancelled'",
        "approval = 'rejected', rejection_reason = 'x'",
      ]) {
        await expect(db.query(`update service_tickets set ${set} where id = $1`, [id])).rejects.toThrow(
          /service_tickets_approval_state/,
        );
      }
    });
  });
});

describe("an engineer", () => {
  it.each(["pending", "rejected"] as const)("never sees a %s request, by any road", async (state) => {
    const { id } = await raise();
    if (state === "rejected") await reject(id);
    const table = await anil.from("service_tickets").select("id").eq("id", id);
    const list = await anil.from("service_tickets_list").select("id").eq("id", id);
    const jobs = await anil.rpc("engineer_tickets");
    expect(table.data ?? []).toEqual([]);
    expect(list.data ?? []).toEqual([]);
    expect(must(jobs, "jobs").map((j) => j.id)).not.toContain(id);
  });

  it("is not told of requests in the site's earlier visits; the desk is", async () => {
    const job = await raise(supervisor, { created_by: SUPERVISOR, assigned_to: ANIL });
    const waiting = await raise();
    const seen = async (client: Db) =>
      must(await client.rpc("ticket_site_history", { p_ticket_id: job.id }), "history").map((v) => v.id);
    expect(await seen(anil)).not.toContain(waiting.id);
    expect(await seen(supervisor)).toContain(waiting.id);
  });
});

describe("approving", () => {
  it("with an engineer and a date makes it that engineer's job, and records who and when", async () => {
    const { id } = await raise();
    const { error } = await supervisor.rpc("approve_ticket_request", {
      p_ticket_id: id,
      p_assigned_to: ANIL,
      p_scheduled_date: "2026-12-28",
    });
    expect(error).toBeNull();
    const ticket = await row(id);
    expect(ticket).toMatchObject({
      approval: "approved",
      approval_by: SUPERVISOR,
      status: "scheduled",
      assigned_to: ANIL,
      scheduled_date: "2026-12-28",
      created_by: RAHUL,
      nature_of_complaint: TAG,
    });
    expect(Math.abs(Date.now() - Date.parse(ticket.approval_at!))).toBeLessThan(60_000);
    expect(must(await anil.rpc("engineer_tickets"), "jobs").map((j) => j.id)).toContain(id);
    // From here on it is an ordinary ticket.
    const moved = await supervisor.from("service_tickets").update({ status: "in_progress" }).eq("id", id);
    expect(moved.error).toBeNull();
  });

  it("with both left for later leaves it open; only someone who takes jobs can be put on it", async () => {
    const { id } = await raise();
    const wrong = await admin.rpc("approve_ticket_request", { p_ticket_id: id, p_assigned_to: RAHUL });
    expect(wrong.error).not.toBeNull();
    expect((await row(id)).approval).toBe("pending");
    expect((await admin.rpc("approve_ticket_request", { p_ticket_id: id })).error).toBeNull();
    expect(await row(id)).toMatchObject({ approval: "approved", status: "open", assigned_to: null });
  });

  it("refuses a ticket that never waited", async () => {
    const { id } = await raise(supervisor, { created_by: SUPERVISOR });
    const { error } = await admin.rpc("approve_ticket_request", { p_ticket_id: id });
    expect(error?.message).toBe("This ticket does not need approval.");
    const rejected = await admin.rpc("reject_ticket_request", { p_ticket_id: id, p_reason: "x" });
    expect(rejected.error?.message).toBe("This ticket does not need approval.");
  });

  it("two supervisors at once: one decision stands, the other is told", async () => {
    for (let round = 0; round < 5; round++) {
      const { id } = await raise();
      const [approved, rejected] = await Promise.all([
        supervisor.rpc("approve_ticket_request", { p_ticket_id: id, p_assigned_to: ANIL }),
        admin.rpc("reject_ticket_request", { p_ticket_id: id, p_reason: "Not needed" }),
      ]);
      const failed = [approved, rejected].filter((r) => r.error);
      expect(failed).toHaveLength(1);
      expect(failed[0].error?.message).toMatch(/already (approved|rejected) by /);
      const ticket = await row(id);
      expect(ticket.approval).toBe(approved.error ? "rejected" : "approved");
      expect(ticket.assigned_to).toBe(approved.error ? null : ANIL);
    }
  });
});

describe("rejecting", () => {
  it("needs a reason of 1 to 500 characters, which the coordinator reads; the request is kept", async () => {
    const { id } = await raise();
    for (const p_reason of ["", " \n ", "x".repeat(501)]) {
      const { error } = await supervisor.rpc("reject_ticket_request", { p_ticket_id: id, p_reason });
      expect(error?.message).toMatch(/Give the reason/);
    }
    await reject(id, "  I called, the plant is working.  ");
    const seen = must(
      await rahul
        .from("service_tickets_list")
        .select("approval, approval_by_name, rejection_reason, status")
        .eq("id", id)
        .single(),
      "coordinator's row",
    );
    expect(seen).toEqual({
      approval: "rejected",
      approval_by_name: expect.any(String),
      rejection_reason: "I called, the plant is working.",
      status: "cancelled",
    });
  });

  it("can be approved after all, but only by someone who saw it was rejected", async () => {
    const { id } = await raise();
    await reject(id);
    const unaware = await admin.rpc("approve_ticket_request", { p_ticket_id: id });
    expect(unaware.error?.message).toMatch(/already rejected by/);
    const aware = await admin.rpc("approve_ticket_request", { p_ticket_id: id, p_was_rejected: true });
    expect(aware.error).toBeNull();
    expect(await row(id)).toMatchObject({
      approval: "approved", approval_by: USERS.admin.id, rejection_reason: null, status: "open", closed_at: null,
    });
    // The rejection is not lost: the audit log has both decisions, and who made them.
    const log = await withDb(async (db) =>
      (
        await db.query<{ actor_id: string; decision: string }>(
          `select actor_id, changed->'approval'->>'new' as decision from audit_log
            where table_name = 'service_tickets' and record_id = $1::text
              and operation = 'UPDATE' and changed ? 'approval'
            order by at, id`,
          [id],
        )
      ).rows,
    );
    expect(log).toEqual([
      { actor_id: SUPERVISOR, decision: "rejected" },
      { actor_id: USERS.admin.id, decision: "approved" },
    ]);
  });
});

describe("someone who is both coordinator and supervisor", () => {
  it("cannot approve or reject their own request, whichever role they work in; the office can", async () => {
    const both = await people.account(["coordinator", "supervisor"], "coordinator");
    const own = await fx.approvedProject({
      workOrder: { client_name: `Approval Both ${RUN}`, coordinator_id: both.id },
    });
    const client = await clientAs(both.email, both.password);
    const mine = await raise(client, { project_id: own.projectId, created_by: both.id });
    const others = await raise();
    expect(mine.approval).toBe("pending");

    const asCoordinator = await client.rpc("approve_ticket_request", { p_ticket_id: mine.id });
    expect(asCoordinator.error?.message).toMatch(/Only a supervisor or the office/);

    must(await svc.from("profiles").update({ role: "supervisor" }).eq("id", both.id).select("id"), "switch");
    const approve = await client.rpc("approve_ticket_request", { p_ticket_id: mine.id });
    const decline = await client.rpc("reject_ticket_request", { p_ticket_id: mine.id, p_reason: "x" });
    expect(approve.error?.message).toMatch(/another supervisor or the office must decide it/);
    expect(decline.error?.message).toMatch(/another supervisor or the office must decide it/);
    expect((await row(mine.id)).approval).toBe("pending");
    // Someone else's is theirs to decide, and theirs is anyone else's.
    expect((await client.rpc("approve_ticket_request", { p_ticket_id: others.id })).error).toBeNull();
    expect((await supervisor.rpc("approve_ticket_request", { p_ticket_id: mine.id })).error).toBeNull();
  });

  it("an office member decides one they raised", async () => {
    const office = await people.account("admin");
    const { id } = await raise();
    await svc.from("service_tickets").update({ created_by: office.id }).eq("id", id);
    const client = await clientAs(office.email, office.password);
    expect((await client.rpc("approve_ticket_request", { p_ticket_id: id })).error).toBeNull();
  });
});

describe("what lists and counts tickets", () => {
  const metrics = async () => {
    const data = must(await admin.rpc("dashboard_metrics"), "metrics");
    const m = Array.isArray(data) ? data[0] : data;
    return { open: Number(m.open_tickets), waiting: Number(m.ticket_requests_pending) };
  };

  it("the dashboard counts a request apart, as an open ticket only once approved", async () => {
    const before = await metrics();
    const { id } = await raise();
    expect(await metrics()).toEqual({ open: before.open, waiting: before.waiting + 1 });
    await approve(id);
    expect(await metrics()).toEqual({ open: before.open + 1, waiting: before.waiting });
  });

  it("the site picker warns of the waiting request, not of an open ticket", async () => {
    const waiting = await raise();
    const option = async () =>
      must(
        await rahul
          .from("ticket_site_options")
          .select("open_tickets, pending_ticket_id, pending_ticket_no")
          .eq("id", sale.projectId)
          .single(),
        "site",
      );
    expect(await option()).toEqual({
      open_tickets: 0,
      pending_ticket_id: waiting.id,
      pending_ticket_no: waiting.ticket_no,
    });
    await reject(waiting.id);
    expect(await option()).toMatchObject({ open_tickets: 0, pending_ticket_id: null });
  });

  it("gives an approver who raised it, their rejections before, and the plant's other tickets", async () => {
    const before = must(
      await svc.from("service_tickets").select("id").eq("created_by", RAHUL).eq("approval", "rejected"),
      "rejected before",
    ).length;
    const first = await raise();
    await reject(first.id);
    const second = await raise(rahul, { nature_of_complaint: `${TAG} again` });
    const waiting = must(await supervisor.rpc("ticket_requests_waiting"), "waiting");
    const mine = waiting.find((w) => w.id === second.id);
    expect(mine).toMatchObject({
      ticket_no: second.ticket_no,
      client_name: `Approval Client ${RUN}`,
      client_phone: "+91 90000 22222",
      nature_of_complaint: `${TAG} again`,
      created_by: RAHUL,
      rejected_before: before + 1,
      site_ticket_count: 1,
      site_tickets: [expect.objectContaining({ id: first.id, approval: "rejected" })],
    });
    expect(waiting.map((w) => w.id)).not.toContain(first.id);
    const at = waiting.map((w) => Date.parse(w.created_at));
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});

describe("deleting around a request", () => {
  it("the project can still be deleted; its request can then only be rejected", async () => {
    await rolledBack(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `insert into service_tickets (project_id, created_by, approval, nature_of_complaint)
         values ($1, $2, 'pending', $3) returning id`,
        [sale.projectId, RAHUL, TAG],
      );
      await db.query("delete from projects where id = $1", [sale.projectId]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: SUPERVISOR, role: "authenticated" }),
      ]);
      await db.query("set local role authenticated");
      await db.query("savepoint s");
      await expect(db.query("select approve_ticket_request($1)", [rows[0].id])).rejects.toThrow(
        /project of this request was deleted/,
      );
      await db.query("rollback to savepoint s");
      await db.query("select reject_ticket_request($1, 'Project deleted')", [rows[0].id]);
    });
  });
});
