import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays } from "@/lib/domain/dates";
import { istToday, rolledBack, serviceClient, USERS } from "./helpers";
import { createFixtures, uniqueTag } from "./fixtures";

/**
 * dashboard_metrics() was rewritten (20261219120100) to read projects_list once
 * instead of five times. The KPIs must not move: the 2026-12-17 definition
 * (20261217120200) is kept below, word for word, installed beside the new one
 * inside a transaction that is rolled back, and the two are compared in one
 * statement (one snapshot) as every kind of caller — the office, the Super
 * Admin, each coordinator, the engineers, the supervisor, a signed-out visitor
 * and a server context — over the seed plus a set of sales that reaches every
 * branch: pending, rejected and approved orders with and without a project;
 * live, commissioned, cancelled and refunded projects; shared sales; every
 * kind of ledger entry; paid, unpaid, overpaid and written-off balances;
 * feasibilities expiring, expired and far off; documents due, handed over and
 * handed over before tracking; incentives set, part-paid, paid and unset; and
 * tickets in every status. Rows are compared as JSON text, so a figure that
 * changes its scale ("0" against "0.00") fails too.
 *
 * Since 20261226120000 the function also answers ticket_requests_pending, last,
 * and leaves coordinators' requests out of open_tickets. No request is among
 * the tickets here, so the figures before it must still not move.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

const { rahul: RAHUL, priya: PRIYA, arun: ARUN, sneha: SNEHA } = USERS;

/** The 2026-12-17 definition, as 20261217120200 ships it (renamed). */
const PREVIOUS = `create function public.dashboard_metrics()
returns table (
  total_work_orders bigint,
  pending_approvals bigint,
  active_projects bigint,
  commissioned bigint,
  open_tickets bigint,
  approved_pipeline numeric,
  commissioned_unpaid bigint,
  outstanding_amount numeric,
  feasibility_expiring bigint,
  feasibility_extension_cost numeric,
  incentive_pending numeric,
  cancelled_projects bigint,
  refunded_projects bigint,
  feasibility_expired bigint,
  documents_pending bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    (select count(*) from work_orders)::bigint,
    (select count(*) from work_orders where status = 'pending')::bigint,
    (select count(*) from projects where not is_completed and cancellation is null)::bigint,
    (select count(*) from projects where is_completed and cancellation is null)::bigint,
    (select count(*) from service_tickets
       where status in ('open', 'scheduled', 'in_progress'))::bigint,
    coalesce(
      (select sum(w.total_cost) from work_orders w
        where w.status = 'approved'
          and not exists (
            select 1 from projects p
            where p.work_order_id = w.id and p.cancellation is not null)), 0
    )::numeric,
    (select count(*) from projects_list where payment_pending)::bigint,
    coalesce(
      (select sum(balance_due) from projects_list where payment_pending), 0
    )::numeric,
    (select count(*) from projects_list
       where feasibility_days_left between 0 and feasibility_warning_days())::bigint,
    -- DEPRECATED: KSEB no longer renews a feasibility, so nothing is borne.
    0.00::numeric,
    -- Every coordinator's agreed incentive not yet paid out in instalments (a
    -- coordinator's call: their own).
    coalesce(
      (select sum(i.amount - coalesce((
                select sum(ip.amount) from coordinator_incentive_payments ip
                where ip.work_order_id = i.work_order_id
                  and ip.coordinator_id = i.coordinator_id), 0))
         from coordinator_incentives i
         join projects p on p.work_order_id = i.work_order_id
        where i.amount is not null), 0
    )::numeric,
    (select count(*) from projects where cancellation = 'cancelled')::bigint,
    (select count(*) from projects where cancellation = 'refunded')::bigint,
    (select count(*) from projects_list where feasibility_expired)::bigint,
    (select count(*) from projects_list where documents_pending)::bigint;
$$;`;

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

function migration(name: string): string {
  return readFileSync(`${MIGRATIONS_DIR}${name}`, "utf8").replace(/\r\n/g, "\n");
}

/** Who calls it: a seeded user through RLS, a signed-out visitor, or the server. */
type Caller = { name: string; id: string | null; role: "authenticated" | "anon" | null };

const CALLERS: Caller[] = [
  ...Object.entries(USERS).map(([name, user]) => ({
    name,
    id: user.id,
    role: "authenticated" as const,
  })),
  { name: "signed-out visitor", id: null, role: "anon" },
  { name: "server context (no RLS)", id: null, role: null },
];

/** The current answer as text, less its last column (which the old one never had). */
const WITHOUT_REQUESTS = `regexp_replace(row_to_json(n)::text, ',"ticket_requests_pending":[0-9]+}$', '}')`;

/** A definition's answer: its row as JSON text, or the error it raised. */
type Outcome = { row: string } | { error: string };

/**
 * Both definitions' answers as `caller`: read in one statement (one snapshot)
 * when both answer; when that statement fails, each is run on its own so the
 * two errors can be compared — a signed-out visitor, who may not read the
 * incentive instalments, gets an error from both.
 */
async function bothAs(
  db: pg.Client,
  caller: Caller,
): Promise<{ previous: Outcome; current: Outcome }> {
  const as = async <T>(sql: string): Promise<{ rows: T[] } | { error: string }> => {
    await db.query("savepoint caller");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        caller.id ? JSON.stringify({ sub: caller.id, role: caller.role }) : "",
      ]);
      if (caller.role) await db.query(`set local role ${caller.role}`);
      const { rows } = await db.query(sql);
      await db.query("reset role");
      await db.query("select set_config('request.jwt.claims', '', true)");
      await db.query("release savepoint caller");
      return { rows: rows as T[] };
    } catch (error) {
      await db.query("rollback to savepoint caller");
      return { error: (error as Error).message };
    }
  };
  const both = await as<{ previous: string; current: string }>(
    `select
       (select row_to_json(o)::text from public.dashboard_metrics_previous() o) as previous,
       (select ${WITHOUT_REQUESTS} from public.dashboard_metrics() n) as current`,
  );
  if ("rows" in both) {
    return { previous: { row: both.rows[0].previous }, current: { row: both.rows[0].current } };
  }
  const one = async (fn: string, row: string): Promise<Outcome> => {
    const result = await as<{ row: string }>(`select ${row} as row from ${fn}() n`);
    return "rows" in result ? { row: result.rows[0].row } : result;
  };
  return {
    previous: await one("public.dashboard_metrics_previous", "row_to_json(n)::text"),
    current: await one("public.dashboard_metrics", WITHOUT_REQUESTS),
  };
}

beforeAll(async () => {
  const today = await istToday();
  const commissioned = {
    is_completed: true,
    current_stage: "plant_commissioning" as const,
    completed_at: new Date().toISOString(),
    panel_brand: "Waaree",
    inverter_brand: "Growatt",
  };
  const sale = (name: string) => `Single Pass ${name} ${RUN}`;

  // Orders without a project: pending, rejected, approved (in the pipeline).
  await fx.workOrder({ client_name: sale("Pending"), status: "pending", coordinator_id: RAHUL.id });
  await fx.workOrder({ client_name: sale("Rejected"), status: "rejected", coordinator_id: PRIYA.id });
  const approvedOnly = await fx.workOrder({
    client_name: sale("Approved No Project"),
    status: "approved",
    coordinator_id: ARUN.id,
    total_cost: 210000,
  });
  // An incentive on a sale without a project is not in incentive_pending.
  await fx.incentive(approvedOnly, ARUN.id, { amount: 1000 });

  // Live, feasibility ending within the warning window (deadline in 4 days).
  await fx.approvedProject({
    workOrder: { client_name: sale("Expiring"), total_cost: 250000, advance_amount: 50000 },
    project: { feasibility_date: addDays(today, -26) },
  });
  // Live, deadline today (0 days left: still expiring, not expired).
  await fx.approvedProject({
    workOrder: { client_name: sale("Deadline Today"), coordinator_id: SNEHA.id },
    project: { feasibility_date: addDays(today, -30) },
  });
  // Live and shared, feasibility expired, a full ledger, incentives part-paid.
  const shared = await fx.approvedProject({
    workOrder: { client_name: sale("Shared Expired"), total_cost: 480000, advance_amount: 40000 },
    partners: [PRIYA.id],
    project: { feasibility_date: addDays(today, -45) },
  });
  await fx.payment(shared.workOrderId, { amount: 120000, purpose: "contract" });
  await fx.payment(shared.workOrderId, { amount: 8000, purpose: "kseb_fees" });
  await fx.payment(shared.workOrderId, {
    amount: 3500,
    purpose: "kseb_fees",
    paid_by_office: true,
  });
  await fx.payment(shared.workOrderId, { amount: 10000, purpose: "refund" });
  await fx.incentive(shared.workOrderId, RAHUL.id, { amount: 5000 });
  await fx.incentivePayment(shared.workOrderId, RAHUL.id, { amount: 2000, paid_on: "2026-11-01" });
  await fx.incentive(shared.workOrderId, PRIYA.id, { amount: 3000 });
  // Live, feasibility far off (neither expiring nor expired).
  await fx.approvedProject({
    workOrder: { client_name: sale("Far Off"), coordinator_id: ARUN.id },
    project: { feasibility_date: addDays(today, -2) },
  });
  // Live custom plan (no feasibility at all).
  await fx.approvedProject({
    workOrder: { client_name: sale("Custom"), plan_type: "custom", total_cost: 40000 },
  });

  // Commissioned, balance still due (payment pending), part written off.
  const unpaid = await fx.approvedProject({
    workOrder: {
      client_name: sale("Unpaid"),
      total_cost: 300000,
      advance_amount: 60000,
      coordinator_id: PRIYA.id,
    },
    project: commissioned,
  });
  await fx.payment(unpaid.workOrderId, { amount: 100000, purpose: "contract" });
  await fx.payment(unpaid.workOrderId, {
    amount: 500,
    purpose: "write_off",
    method: "other",
    notes: "Rounded off at handover",
  });
  // Commissioned and paid in full: documents due.
  const paid = await fx.approvedProject({
    workOrder: {
      client_name: sale("Paid"),
      total_cost: 200000,
      advance_amount: 50000,
      coordinator_id: ARUN.id,
    },
    project: commissioned,
  });
  await fx.payment(paid.workOrderId, { amount: 150000, purpose: "contract" });
  await fx.incentive(paid.workOrderId, ARUN.id, { amount: 4000, paid_on: "2026-11-20" });
  // Paid in full by a write-off of the last few rupees.
  const writtenOff = await fx.approvedProject({
    workOrder: { client_name: sale("Written Off"), total_cost: 100000, advance_amount: 99200 },
    project: commissioned,
  });
  await fx.payment(writtenOff.workOrderId, {
    amount: 800,
    purpose: "write_off",
    method: "other",
    notes: "Customer was short",
  });
  // Paid, documents handed over on a day / before the app tracked handovers.
  await fx.approvedProject({
    workOrder: { client_name: sale("Handed Over"), total_cost: 150000, advance_amount: 150000 },
    project: { ...commissioned, documents_handed_over_on: addDays(today, -3) },
  });
  await fx.approvedProject({
    workOrder: { client_name: sale("Before Tracking"), total_cost: 150000, advance_amount: 150000 },
    project: { ...commissioned, documents_handed_over_before_tracking: true },
  });
  // Overpaid (the cap is the app's; a server context can overpay): never "due".
  const overpaid = await fx.approvedProject({
    workOrder: { client_name: sale("Overpaid"), total_cost: 120000, advance_amount: 20000 },
    project: commissioned,
  });
  await fx.payment(overpaid.workOrderId, { amount: 105000, purpose: "contract" });

  // Cancelled while live with a balance (shared), and refunded once commissioned.
  const cancelled = await fx.approvedProject({
    workOrder: { client_name: sale("Cancelled"), total_cost: 330000, advance_amount: 30000 },
    partners: [ARUN.id],
    project: {
      feasibility_date: addDays(today, -40),
      cancellation: "cancelled",
      cancelled_on: addDays(today, -5),
    },
  });
  await fx.incentive(cancelled.workOrderId, ARUN.id, { amount: 1500 });
  const refunded = await fx.approvedProject({
    workOrder: {
      client_name: sale("Refunded"),
      total_cost: 280000,
      advance_amount: 80000,
      coordinator_id: PRIYA.id,
    },
    project: { ...commissioned, cancellation: "refunded", cancelled_on: addDays(today, -1) },
  });
  await fx.payment(refunded.workOrderId, { amount: 80000, purpose: "refund" });

  // Tickets in every status, on projects and on none.
  const statuses = ["open", "scheduled", "in_progress", "completed", "cancelled"] as const;
  for (const [i, status] of statuses.entries()) {
    await fx.ticket({
      project_id: [shared.projectId, unpaid.projectId, paid.projectId][i % 3],
      status,
      assigned_to: i % 2 ? USERS.anil.id : USERS.vineeth.id,
    });
  }
  await fx.ticket({ status: "open" });
});

afterAll(() => fx.cleanup());

describe("dashboard_metrics(), one pass over projects_list", () => {
  it("keeps the 2026-12-17 body here word for word", () => {
    // What this suite compares against is what production ran.
    const shipped = migration("20261217120200_team_feedback_views.sql");
    expect(shipped).toContain(PREVIOUS.replace("create function public.dashboard_metrics()", ""));
    expect(shipped).toContain("create function public.dashboard_metrics()");
  });

  it("reads projects_list once (it read it five times)", () => {
    const body = migration("20261219120100_dashboard_metrics_single_pass.sql");
    const fn = body.slice(body.indexOf("as $$"), body.lastIndexOf("$$;"));
    expect(fn.match(/\bfrom projects_list\b/g)).toHaveLength(1);
    expect(PREVIOUS.match(/\bfrom projects_list\b/g)).toHaveLength(5);
  });

  it("returns exactly what the old definition returned, for every kind of caller", async () => {
    await rolledBack(async (db) => {
      await db.query("delete from public.service_tickets where approval <> 'approved'");
      await db.query(
        PREVIOUS.replace(
          "create function public.dashboard_metrics()",
          "create function public.dashboard_metrics_previous()",
        ),
      );
      const figures = new Map<string, Record<string, number>>();
      for (const caller of CALLERS) {
        const { previous, current } = await bothAs(db, caller);
        expect(current, caller.name).toEqual(previous);
        if ("row" in current) figures.set(caller.name, JSON.parse(current.row));
      }
      // Everyone signed in gets figures; a signed-out visitor never did (the
      // instalments are not theirs to read) and still does not.
      expect([...figures.keys()]).toEqual(
        CALLERS.map((c) => c.name).filter((n) => n !== "signed-out visitor"),
      );
      // Each caller really was compared through their own RLS: a coordinator
      // sees a part of the office's sales, an engineer none.
      const total = (name: string) => Number(figures.get(name)?.total_work_orders);
      expect(total("admin")).toBe(total("server context (no RLS)"));
      expect(total("rahul")).toBeGreaterThan(0);
      expect(total("rahul")).toBeLessThan(total("admin"));
      expect(total("priya")).not.toBe(total("rahul"));
      expect(total("anil")).toBe(0);

      // A real comparison, not rows of zeros: the office's figures cover every KPI.
      const { previous } = await bothAs(db, CALLERS.find((c) => c.name === "admin")!);
      if (!("row" in previous)) throw new Error(previous.error);
      const office = JSON.parse(previous.row) as Record<string, number>;
      for (const kpi of [
        "total_work_orders",
        "pending_approvals",
        "active_projects",
        "commissioned",
        "open_tickets",
        "approved_pipeline",
        "commissioned_unpaid",
        "outstanding_amount",
        "feasibility_expiring",
        "incentive_pending",
        "cancelled_projects",
        "refunded_projects",
        "feasibility_expired",
        "documents_pending",
      ]) {
        expect(Number(office[kpi]), kpi).toBeGreaterThan(0);
      }
    });
  });

  it("is unchanged in what it is: the same columns and the requests waiting, SECURITY INVOKER, STABLE, its grants", async () => {
    const { rows } = await rolledBack((db) =>
      db.query<{
        args: string;
        result: string;
        definer: boolean;
        volatile: string;
        config: string[] | null;
        authenticated: boolean;
        anon: boolean;
      }>(
        `select pg_get_function_identity_arguments(p.oid) as args,
                pg_get_function_result(p.oid) as result,
                p.prosecdef as definer,
                p.provolatile as volatile,
                p.proconfig as config,
                has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                has_function_privilege('anon', p.oid, 'execute') as anon
           from pg_proc p
          where p.oid = 'public.dashboard_metrics()'::regprocedure`,
      ),
    );
    expect(rows).toEqual([
      {
        args: "",
        result:
          "TABLE(total_work_orders bigint, pending_approvals bigint, active_projects bigint, commissioned bigint, open_tickets bigint, approved_pipeline numeric, commissioned_unpaid bigint, outstanding_amount numeric, feasibility_expiring bigint, feasibility_extension_cost numeric, incentive_pending numeric, cancelled_projects bigint, refunded_projects bigint, feasibility_expired bigint, documents_pending bigint, ticket_requests_pending bigint)",
        definer: false,
        volatile: "s",
        config: ["search_path=public"],
        authenticated: true,
        anon: true,
      },
    ]);
  });
});
