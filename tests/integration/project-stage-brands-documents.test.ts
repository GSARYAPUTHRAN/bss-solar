import type pg from "pg";
import { describe, it, expect, afterEach } from "vitest";
import {
  anonClient,
  istToday,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
} from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import { addDays } from "@/lib/domain/dates";
import { isDocumentsReady } from "@/lib/domain/documents-handover";
import {
  COMMISSIONING_BRANDS_ERROR,
  brandFilterPattern,
  brandSuggestions,
  canonicalBrand,
  parsePlantEquipment,
  toRecordedBrands,
} from "@/lib/domain/equipment";
import { paymentSummary, withLedger } from "@/lib/domain/payment";
import { daysInStage } from "@/lib/domain/stage-clock";
import type { Json, TablesUpdate } from "@/lib/supabase/database.types";
import type { Payment } from "@/lib/types";

/**
 * A project's stage clock, plant equipment and documents handover (migrations
 * 20261217120100 / 20261217120200):
 *   - stage_entered_at is restamped whenever the stage changes and when a
 *     project is reinstated or un-commissioned (a set-up in the transaction
 *     that created it — the import — is dated by its milestones), and
 *     projects_list.days_in_stage counts from it while the project is live;
 *   - a solar plant is commissioned with its panel and inverter brands on
 *     record, refused on the project and on its last open step (custom plans,
 *     inserts and same-transaction set-ups are exempt);
 *   - who handed the documents over is stamped from the session (a restore
 *     keeps the name it brings), and documents_pending flags a commissioned,
 *     fully-paid plant without them;
 *   - equipment_brand_stats() counts live commissioned plants per brand (one
 *     brand in any case), and equipment_brands() lists every brand on record,
 *     for the office and supervisors only.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterEach(() => fx.cleanup());

const ADMIN = USERS.admin.id;

async function stored(projectId: string) {
  return must(
    await svc
      .from("projects")
      .select(
        "current_stage, stage_entered_at, started_at, is_completed, panel_brand, inverter_brand, documents_handed_over_on, documents_handed_over_by, documents_note, documents_handed_over_before_tracking, updated_at",
      )
      .eq("id", projectId)
      .single(),
    "project",
  );
}

async function listRow(projectId: string) {
  return must(
    await svc
      .from("projects_list")
      .select(
        "stage_entered_at, days_in_stage, panel_brand, inverter_brand, documents_handed_over_on, documents_pending",
      )
      .eq("id", projectId)
      .single(),
    "projects_list",
  );
}

/** Statements from here on run through RLS as this user (as PostgREST does). */
async function actAs(db: pg.Client, userId: string): Promise<void> {
  await db.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  await db.query("set local role authenticated");
}

describe("the stage clock", () => {
  it("starts with the project and restarts on every change of stage, and only then", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Stage Clock ${RUN}` },
    });
    const fresh = await stored(projectId);
    expect(Date.now() - Date.parse(fresh.stage_entered_at)).toBeLessThan(10 * 60_000);

    // Back-date it, then edit something else: it stays.
    must(
      await svc
        .from("projects")
        .update({ stage_entered_at: "2026-01-01T00:00:00Z" })
        .eq("id", projectId)
        .select("id"),
      "back-date",
    );
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({ feasibility_date: "2026-12-01" })
        .eq("id", projectId)
        .select("id"),
      "other edit",
    );
    expect(Date.parse((await stored(projectId)).stage_entered_at)).toBe(
      Date.parse("2026-01-01T00:00:00Z"),
    );

    // Same stage written again: still no restart.
    must(
      await admin
        .from("projects")
        .update({ current_stage: "kseb_portal_registration" })
        .eq("id", projectId)
        .select("id"),
      "same stage",
    );
    expect(Date.parse((await stored(projectId)).stage_entered_at)).toBe(
      Date.parse("2026-01-01T00:00:00Z"),
    );

    must(
      await admin
        .from("projects")
        .update({ current_stage: "material_dispatch" })
        .eq("id", projectId)
        .select("id"),
      "next stage",
    );
    const moved = await stored(projectId);
    expect(Date.now() - Date.parse(moved.stage_entered_at)).toBeLessThan(10 * 60_000);
  });

  it("keeps a value given on insert (a restore), else falls back to the start", async () => {
    const given = await fx.approvedProject({
      workOrder: { client_name: `Stage Given ${RUN}` },
      project: { stage_entered_at: "2026-03-04T05:06:07Z" },
    });
    expect(Date.parse((await stored(given.projectId)).stage_entered_at)).toBe(
      Date.parse("2026-03-04T05:06:07Z"),
    );

    // A snapshot from before the column: NULL → the project's start.
    const workOrderId = await fx.workOrder({ client_name: `Stage Null ${RUN}` });
    await rolledBack(async (db) => {
      const { rows } = await db.query<{ same: boolean }>(
        `insert into public.projects (work_order_id, coordinator_id, started_at, stage_entered_at)
         values ($1, $2, '2026-02-01T00:00:00Z', null)
         returning stage_entered_at = started_at as same`,
        [workOrderId, USERS.rahul.id],
      );
      expect(rows).toEqual([{ same: true }]);
    });
  });

  it("restarts when a project comes back — reinstated or un-commissioned — not when it closes", async () => {
    const today = await istToday();
    const twelveDaysAgo = `${addDays(today, -12)}T12:00:00+05:30`;
    const admin = await signedInAs(USERS.admin);
    const update = async (projectId: string, change: TablesUpdate<"projects">, what: string) =>
      must(await admin.from("projects").update(change).eq("id", projectId).select("id"), what);
    const stamp = async (projectId: string) => Date.parse((await stored(projectId)).stage_entered_at);

    // Cancelling, and commissioning without a change of stage, keep the clock…
    const live = await fx.approvedProject({
      workOrder: { client_name: `Clock Cancel ${RUN}` },
      project: { stage_entered_at: twelveDaysAgo },
    });
    await update(live.projectId, { cancellation: "cancelled", cancelled_on: today }, "cancel");
    expect(await stamp(live.projectId)).toBe(Date.parse(twelveDaysAgo));

    const lastStep = await fx.approvedProject({
      workOrder: { client_name: `Clock Commission ${RUN}` },
      project: {
        stage_entered_at: twelveDaysAgo,
        current_stage: "plant_commissioning",
        panel_brand: "Suite Panels",
        inverter_brand: "Suite Inverters",
      },
    });
    await update(lastStep.projectId, { is_completed: true, completed_at: new Date().toISOString() }, "commission");
    expect(await stamp(lastStep.projectId)).toBe(Date.parse(twelveDaysAgo));

    // …but the time spent cancelled or commissioned is not time in the stage.
    const cancelled = await fx.approvedProject({
      workOrder: { client_name: `Clock Reinstate ${RUN}` },
      project: { stage_entered_at: twelveDaysAgo, cancellation: "cancelled", cancelled_on: today },
    });
    expect((await listRow(cancelled.projectId)).days_in_stage).toBeNull();
    await update(
      cancelled.projectId,
      { cancellation: null, cancelled_on: null, cancellation_remarks: null },
      "reinstate",
    );
    expect(Date.now() - (await stamp(cancelled.projectId))).toBeLessThan(10 * 60_000);
    expect((await listRow(cancelled.projectId)).days_in_stage).toBe(0);

    const commissioned = await fx.approvedProject({
      workOrder: { client_name: `Clock Reopen ${RUN}` },
      project: {
        stage_entered_at: twelveDaysAgo,
        current_stage: "plant_commissioning",
        is_completed: true,
        completed_at: new Date().toISOString(),
        panel_brand: "Suite Panels",
        inverter_brand: "Suite Inverters",
      },
    });
    await update(commissioned.projectId, { is_completed: false, completed_at: null }, "un-commission");
    expect(Date.now() - (await stamp(commissioned.projectId))).toBeLessThan(10 * 60_000);
    expect((await listRow(commissioned.projectId)).days_in_stage).toBe(0);
  });

  it("dates a project set up in the transaction that made it by its milestones, as the backfill did", async () => {
    // Imported after the release: dated from the order (its start), like the
    // projects imported before it — not "in stage since today".
    const admin = await signedInAs(USERS.admin);
    const row = (n: number, values: Record<string, Json>) => ({
      row_no: n,
      client_name: `Stage Import ${n} ${RUN}`,
      plant_capacity: "5kW",
      plan_type: "solar",
      total_cost: 300000,
      advance_amount: 0,
      order_date: "2026-03-10",
      coordinator_ids: [USERS.rahul.id],
      consumer_number: `STG-${RUN}-${n}`,
      current_stage: "kseb_portal_registration",
      is_completed: false,
      incentives: [],
      payments: [],
      ...values,
    });
    const results = must(
      await admin.rpc("import_projects", {
        p_rows: [
          row(1, { current_stage: "kseb_inspection_meter" }),
          row(2, {}),
          // Commissioned without brands: the import is exempt from the guards.
          row(3, { is_completed: true, commissioned_on: "2026-04-01" }),
        ],
        p_default_coordinator: USERS.priya.id,
        p_skip_existing: true,
      }),
      "import_projects",
    );
    for (const r of results) if (r.work_order_id) fx.trackWorkOrder(r.work_order_id);
    expect(results.map((r) => [r.row_no, r.status, r.message])).toEqual([
      [1, "imported", null],
      [2, "imported", null],
      [3, "imported", null],
    ]);
    const imported = async (n: number) =>
      must(
        await svc
          .from("projects")
          .select("id, started_at, stage_entered_at, is_completed")
          .eq("work_order_id", results.find((r) => r.row_no === n)!.work_order_id!)
          .single(),
        `imported ${n}`,
      );
    const today = await istToday();
    for (const n of [1, 2]) {
      const project = await imported(n);
      expect(Date.parse(project.stage_entered_at), `row ${n}`).toBe(
        Date.parse("2026-03-10T00:00:00+05:30"),
      );
      expect(project.started_at).toBe(project.stage_entered_at);
      expect((await listRow(project.id)).days_in_stage).toBe(
        (Date.parse(today) - Date.parse("2026-03-10")) / 86_400_000,
      );
    }
    // The steps before plant commissioning were completed on the day (noon IST).
    const done = await imported(3);
    expect(done.is_completed).toBe(true);
    expect(Date.parse(done.stage_entered_at)).toBe(Date.parse("2026-04-01T12:00:00+05:30"));

    // The rule itself: the latest completion before the stage, never before the start.
    const workOrderId = await fx.workOrder({ client_name: `Stage Same Tx ${RUN}` });
    await rolledBack(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.projects (work_order_id, coordinator_id, started_at)
         values ($1, $2, '2026-02-01T00:00:00Z') returning id`,
        [workOrderId, USERS.rahul.id],
      );
      const id = rows[0].id;
      await db.query(
        `update public.project_milestones
            set status = 'completed',
                completed_at = '2026-02-01T00:00:00Z'::timestamptz + sort_order * interval '1 day'
          where project_id = $1 and sort_order < 3`,
        [id],
      );
      // Structure fabrication (sort 3) after the steps completed on 2 and 3 Feb.
      const { rows: moved } = await db.query<{ same: boolean }>(
        `update public.projects set current_stage = 'structure_fabrication' where id = $1
         returning stage_entered_at = '2026-02-03T00:00:00Z' as same`,
        [id],
      );
      expect(moved).toEqual([{ same: true }]);
    });
  });

  it("is counted in days while the project is live, and not once it is closed", async () => {
    const today = await istToday();
    const live = await fx.approvedProject({
      workOrder: { client_name: `Days Live ${RUN}` },
      // 12 days ago, noon in Kerala.
      project: { stage_entered_at: `${addDays(today, -12)}T12:00:00+05:30` },
    });
    expect((await listRow(live.projectId)).days_in_stage).toBe(12);

    const done = await fx.approvedProject({
      workOrder: { client_name: `Days Done ${RUN}` },
      project: {
        stage_entered_at: `${addDays(today, -12)}T12:00:00+05:30`,
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: new Date().toISOString(),
      },
    });
    const cancelled = await fx.approvedProject({
      workOrder: { client_name: `Days Cancelled ${RUN}` },
      project: {
        stage_entered_at: `${addDays(today, -12)}T12:00:00+05:30`,
        cancellation: "cancelled",
      },
    });
    for (const { projectId } of [done, cancelled]) {
      const row = await listRow(projectId);
      expect(row.days_in_stage).toBeNull();
      expect(row.stage_entered_at).not.toBeNull();
    }
  });
});

describe("commissioning a solar plant", () => {
  const MESSAGE = "Record the panel and inverter brands before commissioning";
  const COMMISSION = { is_completed: true, current_stage: "plant_commissioning" } as const;

  it("is refused without both brands, for anyone — the office and the service role included", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Commission Bare ${RUN}` },
    });
    const admin = await signedInAs(USERS.admin);
    for (const [client, brands] of [
      [admin, {}],
      [admin, { panel_brand: "Suite Panels" }],
      [admin, { inverter_brand: "Suite Inverters" }],
      [svc, {}],
    ] as const) {
      const { error } = await client
        .from("projects")
        .update({ ...COMMISSION, ...brands })
        .eq("id", projectId);
      expect(error?.code, JSON.stringify(brands)).toBe("23514");
      expect(error?.message).toBe(MESSAGE);
    }
    expect((await stored(projectId)).is_completed).toBe(false);
  });

  it("goes through with both brands — given with it or already on record", async () => {
    const admin = await signedInAs(USERS.admin);
    const together = await fx.approvedProject({
      workOrder: { client_name: `Commission Together ${RUN}` },
    });
    const { error } = await admin
      .from("projects")
      .update({ ...COMMISSION, panel_brand: "Suite Panels", inverter_brand: "Suite Inverters" })
      .eq("id", together.projectId);
    expect(error).toBeNull();

    const before = await fx.approvedProject({
      workOrder: { client_name: `Commission Before ${RUN}` },
      project: { panel_brand: "Suite Panels", inverter_brand: "Suite Inverters" },
    });
    const later = await admin.from("projects").update(COMMISSION).eq("id", before.projectId);
    expect(later.error).toBeNull();
    expect((await stored(before.projectId)).is_completed).toBe(true);

    // Un-commissioning and editing a commissioned plant are not commissioning.
    const back = await admin
      .from("projects")
      .update({ is_completed: false })
      .eq("id", before.projectId);
    expect(back.error).toBeNull();
  });

  it("refuses the last open step too, before it is saved — never every step done on a plant not commissioned", async () => {
    type Step = { id: string; sort_order: number; status: string };
    const steps = async (projectId: string): Promise<Step[]> =>
      must(
        await svc
          .from("project_milestones")
          .select("id, sort_order, status")
          .eq("project_id", projectId)
          .order("sort_order"),
        "milestones",
      );
    const admin = await signedInAs(USERS.admin);
    const complete = (ids: string[]) =>
      admin.from("project_milestones").update({ status: "completed" }).in("id", ids).select("id");

    // The previous build: every step but the last done, then the last one.
    const bare = await fx.approvedProject({ workOrder: { client_name: `Last Step Bare ${RUN}` } });
    const all = await steps(bare.projectId);
    must(await complete(all.slice(0, -1).map((s) => s.id)), "the first seven");
    const last = await complete([all[7].id]);
    expect(last.error?.code).toBe("23514");
    expect(last.error?.message).toBe(MESSAGE);
    expect((await steps(bare.projectId))[7].status).toBe("pending");
    expect((await stored(bare.projectId)).is_completed).toBe(false);

    // All eight in one statement: refused whole.
    const atOnce = await fx.approvedProject({ workOrder: { client_name: `Last Step Once ${RUN}` } });
    const eight = await steps(atOnce.projectId);
    const once = await complete(eight.map((s) => s.id));
    expect(once.error?.code).toBe("23514");
    expect((await steps(atOnce.projectId)).every((s) => s.status === "pending")).toBe(true);

    // Not the last open one: fine, in any order.
    const outOfOrder = await fx.approvedProject({
      workOrder: { client_name: `Last Step Early ${RUN}` },
    });
    const early = await steps(outOfOrder.projectId);
    must(await complete([early[7].id]), "the last step while others are open");

    // With both brands on record (the app records them first): the step, then
    // the project, both go through.
    const branded = await fx.approvedProject({
      workOrder: { client_name: `Last Step Brands ${RUN}` },
      project: { panel_brand: "Suite Panels", inverter_brand: "Suite Inverters" },
    });
    const ready = await steps(branded.projectId);
    must(await complete(ready.map((s) => s.id)), "every step");
    must(
      await admin
        .from("projects")
        .update({ ...COMMISSION, completed_at: new Date().toISOString() })
        .eq("id", branded.projectId)
        .select("id"),
      "commission",
    );

    // Custom plans and cancelled projects are not checked here.
    const custom = await fx.approvedProject({
      workOrder: {
        client_name: `Last Step Custom ${RUN}`,
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
      },
    });
    must(await complete((await steps(custom.projectId)).map((s) => s.id)), "custom handover");
    const cancelled = await fx.approvedProject({
      workOrder: { client_name: `Last Step Cancelled ${RUN}` },
      project: { cancellation: "cancelled" },
    });
    must(await complete((await steps(cancelled.projectId)).map((s) => s.id)), "cancelled");
  });

  it("does not apply to a custom plan, to an insert, or to a set-up in the transaction that made it", async () => {
    const admin = await signedInAs(USERS.admin);
    const custom = await fx.approvedProject({
      workOrder: {
        client_name: `Commission Custom ${RUN}`,
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
      },
    });
    const { error } = await admin
      .from("projects")
      .update({ is_completed: true })
      .eq("id", custom.projectId);
    expect(error).toBeNull();

    // Inserted commissioned (the import, the seed, older fixtures).
    const inserted = await fx.approvedProject({
      workOrder: { client_name: `Commission Insert ${RUN}` },
      project: { ...COMMISSION, completed_at: new Date().toISOString() },
    });
    expect((await stored(inserted.projectId)).is_completed).toBe(true);

    // The import inserts the row, completes its steps, then moves it to its
    // stage: one transaction.
    const workOrderId = await fx.workOrder({ client_name: `Commission Same Tx ${RUN}` });
    await rolledBack(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        "insert into public.projects (work_order_id, coordinator_id) values ($1, $2) returning id",
        [workOrderId, USERS.rahul.id],
      );
      const { rows: steps } = await db.query(
        "update public.project_milestones set status = 'completed' where project_id = $1 returning id",
        [rows[0].id],
      );
      expect(steps).toHaveLength(8);
      const { rows: done } = await db.query(
        "update public.projects set is_completed = true, current_stage = 'plant_commissioning' where id = $1 returning id",
        [rows[0].id],
      );
      expect(done).toHaveLength(1);
    });
  });
});

describe("the brand columns", () => {
  it("refuse blank, padded or over-long names", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Brand Checks ${RUN}` },
    });
    for (const change of [
      { panel_brand: "" },
      { panel_brand: " Padded" },
      { inverter_brand: "Padded " },
      { inverter_brand: "x".repeat(81) },
    ]) {
      const { error } = await svc.from("projects").update(change).eq("id", projectId);
      expect(error?.code, JSON.stringify(change)).toBe("23514");
    }
    const ok = await svc
      .from("projects")
      .update({ panel_brand: "x".repeat(80), inverter_brand: "Inverter Co" })
      .eq("id", projectId);
    expect(ok.error).toBeNull();
  });

  it("are the office's to write, never a coordinator's", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Brand Owner ${RUN}` },
    });
    const rahul = await signedInAs(USERS.rahul);
    const { data } = await rahul
      .from("projects")
      .update({ panel_brand: "By Rahul" })
      .eq("id", projectId)
      .select("id");
    expect(data ?? []).toEqual([]);
    expect((await stored(projectId)).panel_brand).toBeNull();
  });
});

describe("the documents handover", () => {
  it("stamps who marked it from the session, clears it with the date, and puts back a forged value", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Documents ${RUN}` },
    });
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({
          documents_handed_over_on: "2026-12-10",
          documents_handed_over_by: USERS.rahul.id,
          documents_note: "Invoice and warranty cards",
        })
        .eq("id", projectId)
        .select("id"),
      "hand over",
    );
    expect(await stored(projectId)).toMatchObject({
      documents_handed_over_on: "2026-12-10",
      documents_handed_over_by: ADMIN,
      documents_note: "Invoice and warranty cards",
    });

    // A forged value alone is put back.
    must(
      await admin
        .from("projects")
        .update({ documents_handed_over_by: USERS.rahul.id })
        .eq("id", projectId)
        .select("id"),
      "forge",
    );
    expect((await stored(projectId)).documents_handed_over_by).toBe(ADMIN);

    // The SuperAdmin re-dates it: theirs now.
    const su = await signedInAs(USERS.superadmin);
    must(
      await su
        .from("projects")
        .update({ documents_handed_over_on: "2026-12-11" })
        .eq("id", projectId)
        .select("id"),
      "re-date",
    );
    expect((await stored(projectId)).documents_handed_over_by).toBe(USERS.superadmin.id);

    must(
      await admin
        .from("projects")
        .update({ documents_handed_over_on: null })
        .eq("id", projectId)
        .select("id"),
      "undo",
    );
    expect(await stored(projectId)).toMatchObject({
      documents_handed_over_on: null,
      documents_handed_over_by: null,
    });

    // A server context has no session: nobody is stamped.
    must(
      await svc
        .from("projects")
        .update({ documents_handed_over_on: "2026-12-12", documents_handed_over_by: ADMIN })
        .eq("id", projectId)
        .select("id"),
      "service role",
    );
    expect((await stored(projectId)).documents_handed_over_by).toBeNull();
  });

  it("keeps who a server-context insert names (a restore) while that member exists, and nobody else's", async () => {
    const workOrders = await Promise.all(
      ["Kept", "Gone", "No Date", "Signed In"].map((name) =>
        fx.workOrder({ client_name: `Documents Restore ${name} ${RUN}` }),
      ),
    );
    await rolledBack(async (db) => {
      const insert = async (workOrderId: string, on: string | null, by: string) =>
        (
          await db.query<{ by: string | null }>(
            `insert into public.projects
               (work_order_id, coordinator_id, documents_handed_over_on, documents_handed_over_by)
             values ($1, $2, $3, $4) returning documents_handed_over_by as by`,
            [workOrderId, USERS.rahul.id, on, by],
          )
        ).rows[0].by;

      // The SQL Editor: postgres, nobody signed in.
      expect(await insert(workOrders[0], "2026-12-10", USERS.priya.id)).toBe(USERS.priya.id);
      // Someone since deleted: blank, rather than a broken reference.
      expect(await insert(workOrders[1], "2026-12-10", "00000000-0000-0000-0000-0000000000ff")).toBeNull();
      // Nothing handed over: nobody.
      expect(await insert(workOrders[2], null, USERS.priya.id)).toBeNull();

      // Signed in, the session is stamped whatever the request says.
      await actAs(db, ADMIN);
      expect(await insert(workOrders[3], "2026-12-10", USERS.priya.id)).toBe(ADMIN);
    });
  });

  it("limits the note to 500 characters", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Documents Note ${RUN}` },
    });
    const long = await svc
      .from("projects")
      .update({ documents_note: "x".repeat(501) })
      .eq("id", projectId);
    expect(long.error?.code).toBe("23514");
  });

  it("is pending for a commissioned, live, fully-paid plant without it — and counted", async () => {
    const kpi = async () =>
      Number(
        must(
          await (await signedInAs(USERS.admin)).rpc("dashboard_metrics").single(),
          "dashboard_metrics",
        ).documents_pending,
      );
    const before = await kpi();

    const commissioned = {
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: new Date().toISOString(),
    } as const;
    const paid = await fx.approvedProject({
      workOrder: { client_name: `Docs Paid ${RUN}`, total_cost: 100000, advance_amount: 100000 },
      project: commissioned,
    });
    const owing = await fx.approvedProject({
      workOrder: { client_name: `Docs Owing ${RUN}`, total_cost: 100000, advance_amount: 50000 },
      project: commissioned,
    });
    const live = await fx.approvedProject({
      workOrder: { client_name: `Docs Live ${RUN}`, total_cost: 100000, advance_amount: 100000 },
    });
    const refunded = await fx.approvedProject({
      workOrder: { client_name: `Docs Refunded ${RUN}`, total_cost: 100000, advance_amount: 100000 },
      project: { ...commissioned, cancellation: "refunded" },
    });
    const handed = await fx.approvedProject({
      workOrder: { client_name: `Docs Handed ${RUN}`, total_cost: 100000, advance_amount: 100000 },
      project: { ...commissioned, documents_handed_over_on: "2026-12-01" },
    });

    expect((await listRow(paid.projectId)).documents_pending).toBe(true);
    for (const { projectId } of [owing, live, refunded, handed]) {
      expect((await listRow(projectId)).documents_pending).toBe(false);
    }
    expect(await kpi()).toBe(before + 1);

    // Collecting the rest of the owing one makes it pending too.
    await fx.payment(owing.workOrderId, { amount: 50000 });
    expect((await listRow(owing.projectId)).documents_pending).toBe(true);
  });
});

describe("equipment_brand_stats()", () => {
  type Stat = { kind: string; brand: string; plants: number };

  async function stats(client = svc): Promise<Stat[]> {
    return must(await client.rpc("equipment_brand_stats"), "equipment_brand_stats").map(
      (r) => ({ ...r, plants: Number(r.plants) }),
    );
  }

  it("counts live commissioned plants per panel and inverter brand", async () => {
    const panel = `Panels ${RUN}`;
    const inverter = `Inverters ${RUN}`;
    const commissioned = {
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: new Date().toISOString(),
    } as const;
    for (const name of ["A", "B"]) {
      await fx.approvedProject({
        workOrder: { client_name: `Brands ${name} ${RUN}` },
        project: { ...commissioned, panel_brand: panel, inverter_brand: inverter },
      });
    }
    // Not counted: a live plant not yet commissioned, and a refunded one.
    await fx.approvedProject({
      workOrder: { client_name: `Brands Live ${RUN}` },
      project: { panel_brand: panel, inverter_brand: inverter },
    });
    await fx.approvedProject({
      workOrder: { client_name: `Brands Refunded ${RUN}` },
      project: {
        ...commissioned,
        panel_brand: panel,
        inverter_brand: `Other ${inverter}`,
        cancellation: "refunded",
      },
    });

    const rows = await stats();
    expect(rows.filter((r) => r.brand === panel)).toEqual([
      { kind: "panel", brand: panel, plants: 2 },
    ]);
    expect(rows.filter((r) => r.brand.endsWith(inverter))).toEqual([
      { kind: "inverter", brand: inverter, plants: 2 },
    ]);
    // Inverters first, then panels; most plants first within each.
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual([...kinds].sort());
    for (const kind of ["inverter", "panel"]) {
      const counts = rows.filter((r) => r.kind === kind).map((r) => r.plants);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
    }
  });

  it("counts one brand typed in two cases as one, in its most common spelling", async () => {
    const panel = `Case Panels ${RUN}`;
    const inverter = `Case Inverters ${RUN}`;
    const commissioned = {
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: new Date().toISOString(),
    } as const;
    for (const [i, [p, inv]] of [
      [panel, inverter],
      [panel, inverter.toUpperCase()],
      [panel.toUpperCase(), inverter.toLowerCase()],
    ].entries()) {
      await fx.approvedProject({
        workOrder: { client_name: `Case Brands ${i} ${RUN}` },
        project: { ...commissioned, panel_brand: p, inverter_brand: inv },
      });
    }
    const rows = (await stats()).filter((r) => r.brand.toLowerCase().endsWith(RUN.toLowerCase()));
    expect(rows.filter((r) => r.kind === "panel")).toEqual([
      { kind: "panel", brand: panel, plants: 3 },
    ]);
    // Three spellings once each: one row, in one of them.
    const inverters = rows.filter((r) => r.kind === "inverter");
    expect(inverters).toHaveLength(1);
    expect(inverters[0].plants).toBe(3);
    expect([inverter, inverter.toUpperCase(), inverter.toLowerCase()]).toContain(inverters[0].brand);
  });

  it("matches the seeded plants", async () => {
    const rows = await stats();
    expect(rows).toEqual(
      expect.arrayContaining([
        { kind: "panel", brand: "Demo Panels A", plants: 3 },
        { kind: "panel", brand: "Demo Panels B", plants: 1 },
        { kind: "inverter", brand: "Demo Inverters X", plants: 3 },
        { kind: "inverter", brand: "Demo Inverters Y", plants: 1 },
      ]),
    );
  });

  it("is the office's and the supervisors' only", async () => {
    for (const user of [USERS.admin, USERS.superadmin, USERS.supervisor]) {
      const { error } = await (await signedInAs(user)).rpc("equipment_brand_stats");
      expect(error, user.email).toBeNull();
    }
    for (const user of [USERS.rahul, USERS.vineeth]) {
      const { error } = await (await signedInAs(user)).rpc("equipment_brand_stats");
      expect(error?.code, user.email).toBe("42501");
      expect(error?.message).toBe("Only the office and supervisors can read the brand figures");
    }
    const { error } = await anonClient().rpc("equipment_brand_stats");
    expect(error).not.toBeNull();
  });

  it("is refused to a coordinator even over a direct connection", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.rahul.id);
      await expect(db.query("select * from public.equipment_brand_stats()")).rejects.toMatchObject(
        { code: "42501" },
      );
    });
  });
});

describe("equipment_brands()", () => {
  type Brand = { kind: string; brand: string };

  async function brands(client = svc): Promise<Brand[]> {
    return must(await client.rpc("equipment_brands"), "equipment_brands");
  }

  it("lists every brand on record, whatever the plant's status, each spelling once", async () => {
    const panel = `Recorded Panels ${RUN}`;
    const inverter = `Recorded Inverters ${RUN}`;
    // In progress, cancelled and commissioned plants all count; so does a
    // second plant with the same brands, once.
    await fx.approvedProject({
      workOrder: { client_name: `Recorded Live ${RUN}` },
      project: { panel_brand: panel },
    });
    await fx.approvedProject({
      workOrder: { client_name: `Recorded Cancelled ${RUN}` },
      project: { inverter_brand: inverter, cancellation: "cancelled" },
    });
    await fx.approvedProject({
      workOrder: { client_name: `Recorded Done ${RUN}` },
      project: {
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: new Date().toISOString(),
        panel_brand: panel,
        inverter_brand: inverter.toUpperCase(),
      },
    });
    const rows = await brands();
    const byKindAndBrand = (a: Brand, b: Brand) =>
      `${a.kind}|${a.brand}` < `${b.kind}|${b.brand}` ? -1 : 1;
    expect(
      rows.filter((r) => r.brand.toLowerCase().endsWith(RUN.toLowerCase())).sort(byKindAndBrand),
    ).toEqual(
      [
        { kind: "inverter", brand: inverter },
        { kind: "inverter", brand: inverter.toUpperCase() },
        { kind: "panel", brand: panel },
      ].sort(byKindAndBrand),
    );
    // Inverters first, then panels.
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual([...kinds].sort());
    // The seeded plants' brands are there too.
    expect(rows).toEqual(
      expect.arrayContaining([
        { kind: "panel", brand: "Demo Panels A" },
        { kind: "inverter", brand: "Demo Inverters Y" },
      ]),
    );
  });

  it("is the office's and the supervisors' only", async () => {
    for (const user of [USERS.admin, USERS.superadmin, USERS.supervisor]) {
      const { error } = await (await signedInAs(user)).rpc("equipment_brands");
      expect(error, user.email).toBeNull();
    }
    for (const user of [USERS.rahul, USERS.vineeth]) {
      const { error } = await (await signedInAs(user)).rpc("equipment_brands");
      expect(error?.code, user.email).toBe("42501");
      expect(error?.message).toBe("Only the office and supervisors can read the brand figures");
    }
    const { error } = await anonClient().rpc("equipment_brands");
    expect(error).not.toBeNull();
  });
});

/**
 * The app's twins of the database rules: the project page counts the days in
 * stage and decides the documents section itself; both must read as the lists
 * (projects_list) do, and what the brand form stores must pass the CHECKs.
 */
describe("the app reads these as the database does", () => {
  it("daysInStage counts the IST days projects_list.days_in_stage does, around midnight too", async () => {
    const today = await istToday();
    const stamps = [
      `${today}T00:01:00+05:30`,
      `${addDays(today, -1)}T23:59:00+05:30`,
      `${addDays(today, -3)}T00:05:00+05:30`,
      `${addDays(today, -15)}T18:45:00Z`,
    ];
    for (const [i, stamp] of stamps.entries()) {
      const { projectId } = await fx.approvedProject({
        workOrder: { client_name: `Days Twin ${i} ${RUN}` },
        project: { stage_entered_at: stamp },
      });
      const row = await listRow(projectId);
      expect(
        daysInStage({
          stageEnteredAt: row.stage_entered_at,
          isCompleted: false,
          cancelled: false,
          today,
        }),
        stamp,
      ).toBe(row.days_in_stage);
    }
  });

  it("isDocumentsReady over the ledger is projects_list.documents_pending", async () => {
    const commissioned = {
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: new Date().toISOString(),
    } as const;
    const terms = { total_cost: 100000, advance_amount: 20000 };
    const written = await fx.approvedProject({
      workOrder: { client_name: `Docs Twin Write-off ${RUN}`, ...terms },
      project: commissioned,
    });
    await fx.payment(written.workOrderId, { amount: 79200 });
    await fx.payment(written.workOrderId, {
      amount: 800,
      purpose: "write_off",
      method: "other",
      notes: "Short at handover",
    });

    const refunded = await fx.approvedProject({
      workOrder: { client_name: `Docs Twin Refund ${RUN}`, ...terms },
      project: commissioned,
    });
    await fx.payment(refunded.workOrderId, { amount: 80000 });
    await fx.payment(refunded.workOrderId, { amount: 5000, purpose: "refund" });

    const officeFee = await fx.approvedProject({
      workOrder: { client_name: `Docs Twin Fee ${RUN}`, ...terms },
      project: commissioned,
    });
    await fx.payment(officeFee.workOrderId, { amount: 80000 });
    await fx.payment(officeFee.workOrderId, {
      amount: 5720,
      purpose: "kseb_fees",
      paid_by_office: true,
    });

    for (const { projectId, workOrderId } of [written, refunded, officeFee]) {
      const ledger = must(
        await svc.from("payments").select("*").eq("work_order_id", workOrderId),
        "ledger",
      ) as unknown as Payment[];
      const project = await stored(projectId);
      const balanceDue = paymentSummary(withLedger(terms, ledger)).balanceDue;
      const ready = isDocumentsReady({
        isCompleted: project.is_completed,
        cancellation: null,
        balanceDue,
        handedOverOn: project.documents_handed_over_on,
        handedOverBeforeTracking: project.documents_handed_over_before_tracking,
      });
      expect(ready, workOrderId).toBe((await listRow(projectId)).documents_pending);
    }
    // The write-off and the office's fee settle it; the refund leaves ₹5,000 due.
    expect((await listRow(written.projectId)).documents_pending).toBe(true);
    expect((await listRow(refunded.projectId)).documents_pending).toBe(false);
    expect((await listRow(officeFee.projectId)).documents_pending).toBe(true);
  });

  it("what the brand form stores passes the database's checks", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Brand Twin ${RUN}` },
    });
    const parsed = parsePlantEquipment(
      { panel: "  Demo \t Panels   A ", inverter: "ü".repeat(80) },
      { known: { panel: [], inverter: [] }, required: true },
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.panel_brand).toBe("Demo Panels A");
    const { error } = await svc.from("projects").update(parsed.data).eq("id", projectId);
    expect(error).toBeNull();

    // One character more is refused by both, in the same place.
    expect(
      parsePlantEquipment(
        { panel: "ü".repeat(81), inverter: null },
        { known: { panel: [], inverter: [] } },
      ).ok,
    ).toBe(false);
    const over = await svc.from("projects").update({ panel_brand: "ü".repeat(81) }).eq("id", projectId);
    expect(over.error?.code).toBe("23514");
  });

  it("the ticket list's brand filter finds one brand in any case, % and _ taken literally", async () => {
    const brand = `Filter_100% Panels ${RUN}`;
    const wanted: string[] = [];
    for (const [i, spelling] of [brand, brand.toUpperCase(), brand.toLowerCase()].entries()) {
      const { projectId } = await fx.approvedProject({
        workOrder: { client_name: `Brand Filter ${i} ${RUN}` },
        project: { panel_brand: spelling },
      });
      wanted.push(await fx.ticket({ project_id: projectId }));
    }
    // What "_" and "%" would match as wildcards.
    const { projectId: lookalike } = await fx.approvedProject({
      workOrder: { client_name: `Brand Filter X ${RUN}` },
      project: { panel_brand: `FilterX100 big Panels ${RUN}` },
    });
    await fx.ticket({ project_id: lookalike });

    const pattern = brandFilterPattern(brand);
    expect(pattern).not.toBeNull();
    const admin = await signedInAs(USERS.admin);
    const rows = must(
      await admin.from("service_tickets_list").select("id").ilike("panel_brand", pattern!),
      "service_tickets_list",
    );
    expect(rows.map((r) => r.id).sort()).toEqual([...wanted].sort());
  });

  it("a brand typed on a plant is matched to one recorded on a plant still being installed", async () => {
    const recordedSpelling = `Installing Panels ${RUN}`;
    await fx.approvedProject({
      workOrder: { client_name: `Brand Installing ${RUN}` },
      project: { panel_brand: recordedSpelling },
    });
    const admin = await signedInAs(USERS.admin);
    const recorded = toRecordedBrands(must(await admin.rpc("equipment_brands"), "equipment_brands"));
    expect(canonicalBrand(recordedSpelling.toUpperCase(), brandSuggestions("panel", recorded))).toBe(
      recordedSpelling,
    );
  });

  it("the app's commissioning refusal is the database's, word for word", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Brand Words ${RUN}` },
    });
    const { error } = await svc
      .from("projects")
      .update({ is_completed: true, current_stage: "plant_commissioning" })
      .eq("id", projectId);
    expect(error?.message).toBe(COMMISSIONING_BRANDS_ERROR);
  });
});
