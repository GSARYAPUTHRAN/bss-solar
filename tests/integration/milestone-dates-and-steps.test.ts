import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, it, expect, afterAll } from "vitest";
import { anonClient, istToday, rolledBack, serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import { addDays } from "@/lib/domain/dates";
import type { TablesUpdate } from "@/lib/supabase/database.types";

/**
 * Migrations 20261220120000 / 20261220120100:
 *  - every milestone carries the day it was done (completed_on) and who/when
 *    last changed it (updated_at / updated_by, stamped by the database);
 *  - the combined "KSEB Inspection & Bi-directional Meter" step is split into
 *    Meter Installation (a coordinator of the sale updates it through
 *    set_meter_installation) and KSEB Inspection;
 *  - the site survey and the KSEB clearance steps are gone: the survey is a
 *    date on the work order;
 *  - the data of the existing projects is migrated, safely, and the code
 *    deployed before the migration keeps working in the window between.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterAll(() => fx.cleanup());

const RAHUL = USERS.rahul.id;
const PRIYA = USERS.priya.id;

type Stage =
  | "kseb_portal_registration"
  | "material_dispatch"
  | "structure_fabrication"
  | "panel_installation"
  | "wcr_submitted"
  | "meter_installation"
  | "kseb_inspection_meter"
  | "plant_commissioning";

const EIGHT: Stage[] = [
  "kseb_portal_registration",
  "material_dispatch",
  "structure_fabrication",
  "panel_installation",
  "wcr_submitted",
  "meter_installation",
  "kseb_inspection_meter",
  "plant_commissioning",
];

/**
 * A live solar project of Rahul's (Priya a partner on it) standing at Meter
 * Installation: the five steps before it done, WCR on `wcrOn`.
 */
async function meterProject(
  opts: {
    wcrOn?: string;
    partners?: string[];
    project?: Record<string, unknown>;
    workOrder?: Record<string, unknown>;
  } = {},
) {
  const wcrOn = opts.wcrOn ?? addDays(await istToday(), -6);
  const sale = await fx.approvedProject({
    workOrder: { client_name: `Meter ${uniqueTag()} ${RUN}`, ...opts.workOrder },
    partners: opts.partners ?? [PRIYA],
    project: opts.project as never,
  });
  for (const [i, stage] of EIGHT.slice(0, 5).entries()) {
    const day = i === 4 ? wcrOn : addDays(wcrOn, -(5 - i));
    must(
      await svc
        .from("project_milestones")
        .update({ status: "completed", completed_at: `${day}T06:00:00Z` })
        .eq("project_id", sale.projectId)
        .eq("stage", stage)
        .select("id"),
      `complete ${stage}`,
    );
  }
  must(
    await svc
      .from("projects")
      .update({ current_stage: "meter_installation" })
      .eq("id", sale.projectId)
      .select("id"),
    "move to the meter",
  );
  return { ...sale, wcrOn };
}

async function milestone(projectId: string, stage: Stage) {
  return must(
    await svc
      .from("project_milestones")
      .select("id, status, completed_at, completed_on, updated_at, updated_by, notes, sort_order")
      .eq("project_id", projectId)
      .eq("stage", stage)
      .single(),
    `milestone ${stage}`,
  );
}

const stageOf = async (projectId: string) =>
  must(
    await svc.from("projects").select("current_stage, stage_entered_at").eq("id", projectId).single(),
    "project",
  );

describe("set_meter_installation: who may call it, and on what", () => {
  it("the coordinator of the sale marks the meter installed: the step, the day, the stamp and the stage", async () => {
    const { projectId, wcrOn } = await meterProject();
    const today = await istToday();
    const rahul = await signedInAs(USERS.rahul);
    const { data, error } = await rahul.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
      p_completed_on: today,
    });
    expect(error).toBeNull();
    expect(data).toEqual([
      expect.objectContaining({ previous_status: "pending", new_status: "completed", done_on: today }),
    ]);

    const meter = await milestone(projectId, "meter_installation");
    expect(meter).toMatchObject({ status: "completed", completed_on: today, updated_by: RAHUL });
    expect(meter.completed_at).not.toBeNull();
    expect(Date.now() - Date.parse(meter.updated_at!)).toBeLessThan(10 * 60_000);
    expect(wcrOn <= today).toBe(true);

    // The project moved on to KSEB inspection, and its clock restarted.
    const project = await stageOf(projectId);
    expect(project.current_stage).toBe("kseb_inspection_meter");
    expect(Date.now() - Date.parse(project.stage_entered_at)).toBeLessThan(10 * 60_000);
  });

  it("a partner on the sale may too; reopening puts the project back at the meter step", async () => {
    const { projectId } = await meterProject();
    const priya = await signedInAs(USERS.priya);
    const done = await priya.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
    });
    expect(done.error).toBeNull();
    // No day given: today (IST).
    expect((await milestone(projectId, "meter_installation")).completed_on).toBe(await istToday());

    const reopened = await priya.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "in_progress",
    });
    expect(reopened.error).toBeNull();
    expect(await milestone(projectId, "meter_installation")).toMatchObject({
      status: "in_progress",
      completed_on: null,
      completed_at: null,
      updated_by: PRIYA,
    });
    expect((await stageOf(projectId)).current_stage).toBe("meter_installation");
  });

  it("the office may too", async () => {
    const { projectId } = await meterProject();
    const admin = await signedInAs(USERS.admin);
    const { error } = await admin.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
    });
    expect(error).toBeNull();
    expect((await milestone(projectId, "meter_installation")).updated_by).toBe(USERS.admin.id);
  });

  it("refuses a coordinator who is not on the sale, an engineer and a supervisor, and changes nothing", async () => {
    const { projectId } = await meterProject();
    for (const user of [USERS.arun, USERS.sneha, USERS.anil, USERS.supervisor]) {
      const db = await signedInAs(user);
      const { data, error } = await db.rpc("set_meter_installation", {
        p_project: projectId,
        p_status: "completed",
      });
      expect(error?.code, user.email).toBe("42501");
      expect(data, user.email).toBeNull();
    }
    expect((await milestone(projectId, "meter_installation")).status).toBe("pending");
    expect((await stageOf(projectId)).current_stage).toBe("meter_installation");
  });

  it("refuses the anonymous caller", async () => {
    const { projectId } = await meterProject();
    const { error } = await anonClient().rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
    });
    expect(error).not.toBeNull();
    expect((await milestone(projectId, "meter_installation")).status).toBe("pending");
  });

  it("refuses a multi-role person while they work as an engineer, though they own the sale", async () => {
    const { projectId } = await meterProject({
      workOrder: { coordinator_id: USERS.faisal.id },
      partners: [],
    });
    const faisal = await signedInAs(USERS.faisal);
    try {
      expect((await faisal.rpc("switch_role", { p_role: "service_engineer" })).error).toBeNull();
      const { error } = await faisal.rpc("set_meter_installation", {
        p_project: projectId,
        p_status: "completed",
      });
      expect(error?.code).toBe("42501");
    } finally {
      await faisal.rpc("switch_role", { p_role: "coordinator" });
    }
    // Back as a coordinator, it is his sale.
    const { error } = await faisal.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
    });
    expect(error).toBeNull();
  });

  it("refuses a cancelled, a refunded and a commissioned project, and a custom plan", async () => {
    const today = await istToday();
    const cancelled = await meterProject({ project: { cancellation: "cancelled", cancelled_on: today } });
    const refunded = await meterProject({ project: { cancellation: "refunded", cancelled_on: today } });
    const commissioned = await meterProject({
      project: {
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: new Date().toISOString(),
      },
    });
    const rahul = await signedInAs(USERS.rahul);
    for (const [name, sale] of [
      ["cancelled", cancelled],
      ["refunded", refunded],
      ["commissioned", commissioned],
    ] as const) {
      const { error } = await rahul.rpc("set_meter_installation", {
        p_project: sale.projectId,
        p_status: "completed",
      });
      expect(error?.code, name).toBe("23514");
    }

    const custom = await fx.approvedProject({
      workOrder: {
        client_name: `Custom Meter ${RUN}`,
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
      },
    });
    const refusal = await rahul.rpc("set_meter_installation", {
      p_project: custom.projectId,
      p_status: "completed",
    });
    expect(refusal.error?.code).toBe("23514");
    expect(refusal.error?.message).toMatch(/custom plan/);
  });

  it("refuses a day in the future, a day before WCR, and a meter before WCR is done", async () => {
    const today = await istToday();
    const { projectId, wcrOn } = await meterProject({ wcrOn: addDays(today, -3) });
    const rahul = await signedInAs(USERS.rahul);

    const future = await rahul.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
      p_completed_on: addDays(today, 1),
    });
    expect(future.error?.code).toBe("23514");
    expect(future.error?.message).toMatch(/future/);

    const early = await rahul.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
      p_completed_on: addDays(wcrOn, -1),
    });
    expect(early.error?.code).toBe("23514");
    expect(early.error?.message).toMatch(/before WCR/);

    // The day of WCR itself is fine.
    const same = await rahul.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "completed",
      p_completed_on: wcrOn,
    });
    expect(same.error).toBeNull();

    // WCR not submitted yet.
    const fresh = await fx.approvedProject({ workOrder: { client_name: `No WCR ${RUN}` } });
    const noWcr = await (await signedInAs(USERS.admin)).rpc("set_meter_installation", {
      p_project: fresh.projectId,
      p_status: "completed",
    });
    expect(noWcr.error?.code).toBe("23514");
    expect(noWcr.error?.message).toMatch(/WCR has to be submitted/);
  });

  it("cannot be reopened once KSEB inspection is done", async () => {
    const { projectId } = await meterProject();
    const rahul = await signedInAs(USERS.rahul);
    must(
      await rahul.rpc("set_meter_installation", { p_project: projectId, p_status: "completed" }),
      "meter",
    );
    must(
      await svc
        .from("project_milestones")
        .update({ status: "completed" })
        .eq("project_id", projectId)
        .eq("stage", "kseb_inspection_meter")
        .select("id"),
      "inspection",
    );
    const { error } = await rahul.rpc("set_meter_installation", {
      p_project: projectId,
      p_status: "in_progress",
    });
    expect(error?.code).toBe("23514");
  });

  it("is the only write a coordinator has on milestones: no table write, and no other step moves", async () => {
    const { projectId } = await meterProject();
    const rahul = await signedInAs(USERS.rahul);
    const meter = await milestone(projectId, "meter_installation");
    const direct = await rahul
      .from("project_milestones")
      .update({ status: "completed" })
      .eq("id", meter.id)
      .select("id");
    expect(direct.data ?? []).toEqual([]);
    const other = await milestone(projectId, "wcr_submitted");
    const forged = await rahul
      .from("project_milestones")
      .update({ status: "pending" })
      .eq("id", other.id)
      .select("id");
    expect(forged.data ?? []).toEqual([]);
    expect((await milestone(projectId, "meter_installation")).status).toBe("pending");
    expect((await milestone(projectId, "wcr_submitted")).status).toBe("completed");
    // The RPC does not touch any other step.
    const before = await milestone(projectId, "kseb_inspection_meter");
    must(
      await rahul.rpc("set_meter_installation", { p_project: projectId, p_status: "completed" }),
      "meter",
    );
    expect(await milestone(projectId, "kseb_inspection_meter")).toEqual(before);
  });
});

describe("the milestone stamp (t_ms_stamp)", () => {
  it("derives the day from completed_at when a step is completed without one, in IST", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Stamp Derive ${RUN}` },
    });
    // 23:30 UTC on 9 Dec is already 10 Dec in Kerala.
    must(
      await svc
        .from("project_milestones")
        .update({ status: "completed", completed_at: "2026-12-09T23:30:00Z" })
        .eq("project_id", projectId)
        .eq("stage", "kseb_portal_registration")
        .select("id"),
      "complete",
    );
    expect((await milestone(projectId, "kseb_portal_registration")).completed_on).toBe("2026-12-10");
  });

  it("an older client's completion (status and completed_at only) is dated; reopening clears the day", async () => {
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Stamp Old ${RUN}` } });
    const admin = await signedInAs(USERS.admin);
    const done = await admin
      .from("project_milestones")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("project_id", projectId)
      .eq("stage", "kseb_portal_registration")
      .select("id");
    expect(done.error).toBeNull();
    expect((await milestone(projectId, "kseb_portal_registration")).completed_on).toBe(await istToday());

    must(
      await admin
        .from("project_milestones")
        .update({ status: "in_progress", completed_at: null })
        .eq("project_id", projectId)
        .eq("stage", "kseb_portal_registration")
        .select("id"),
      "reopen",
    );
    expect((await milestone(projectId, "kseb_portal_registration")).completed_on).toBeNull();
  });

  it("keeps the day the office gives; refuses one in the future; a day on an open step is dropped", async () => {
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Stamp Day ${RUN}` } });
    const admin = await signedInAs(USERS.admin);
    const set = (patch: TablesUpdate<"project_milestones">) =>
      admin
        .from("project_milestones")
        .update(patch)
        .eq("project_id", projectId)
        .eq("stage", "material_dispatch")
        .select("id");
    must(
      await set({
        status: "completed",
        completed_at: new Date().toISOString(),
        completed_on: "2026-12-01",
      }),
      "backdated",
    );
    expect((await milestone(projectId, "material_dispatch")).completed_on).toBe("2026-12-01");

    const future = await set({ completed_on: addDays(await istToday(), 1) });
    expect(future.error?.code).toBe("23514");
    expect((await milestone(projectId, "material_dispatch")).completed_on).toBe("2026-12-01");

    must(
      await set({ status: "in_progress", completed_at: null, completed_on: "2026-12-02" }),
      "open with a day",
    );
    expect((await milestone(projectId, "material_dispatch")).completed_on).toBeNull();
  });

  it("puts forged updated_by / updated_at back: it is always the signed-in user, now", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Stamp Forge ${RUN}` },
    });
    const admin = await signedInAs(USERS.admin);
    const forged = await admin
      .from("project_milestones")
      .update({ notes: "Forged", updated_by: PRIYA, updated_at: "2020-01-01T00:00:00Z" })
      .eq("project_id", projectId)
      .eq("stage", "structure_fabrication")
      .select("id");
    expect(forged.error).toBeNull();
    const row = await milestone(projectId, "structure_fabrication");
    expect(row.updated_by).toBe(USERS.admin.id);
    expect(Date.now() - Date.parse(row.updated_at!)).toBeLessThan(10 * 60_000);
  });

  it("a re-save of the same values does not restamp", async () => {
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Stamp Same ${RUN}` } });
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("project_milestones")
        .update({ notes: "First" })
        .eq("project_id", projectId)
        .eq("stage", "panel_installation")
        .select("id"),
      "first",
    );
    const first = await milestone(projectId, "panel_installation");
    await new Promise((r) => setTimeout(r, 30));
    const again = await (await signedInAs(USERS.superadmin))
      .from("project_milestones")
      .update({ notes: "First" })
      .eq("project_id", projectId)
      .eq("stage", "panel_installation")
      .select("id");
    expect(again.error).toBeNull();
    const second = await milestone(projectId, "panel_installation");
    expect(second.updated_by).toBe(first.updated_by);
    expect(second.updated_at).toBe(first.updated_at);
  });

  it("a server write (no signed-in user) is not attributed to anyone", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Stamp Server ${RUN}` },
    });
    must(
      await svc
        .from("project_milestones")
        .update({ notes: "Server" })
        .eq("project_id", projectId)
        .eq("stage", "wcr_submitted")
        .select("id"),
      "server write",
    );
    expect((await milestone(projectId, "wcr_submitted")).updated_by).toBeNull();
  });

  it("a day on a milestone needs it to be completed: the table refuses otherwise", async () => {
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Stamp Check ${RUN}` } });
    await rolledBack(async (db) => {
      // Even with the trigger out of the way.
      await db.query("alter table public.project_milestones disable trigger user");
      await expect(
        db.query(
          "update public.project_milestones set completed_on = '2026-01-01' where project_id = $1 and stage = 'material_dispatch'",
          [projectId],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });
  });
});

describe("the milestones of a new project", () => {
  it("are the eight steps, in order, sorted 1 to 8; a custom plan has one at 8", async () => {
    const solar = await fx.approvedProject({ workOrder: { client_name: `Seed Solar ${RUN}` } });
    const rows = must(
      await svc
        .from("project_milestones")
        .select("stage, sort_order, status")
        .eq("project_id", solar.projectId)
        .order("sort_order"),
      "milestones",
    );
    expect(rows.map((r) => r.stage)).toEqual(EIGHT);
    expect(rows.map((r) => r.sort_order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await stageOf(solar.projectId)).current_stage).toBe("kseb_portal_registration");

    const custom = await fx.approvedProject({
      workOrder: {
        client_name: `Seed Custom ${RUN}`,
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
      },
    });
    const one = must(
      await svc
        .from("project_milestones")
        .select("stage, sort_order")
        .eq("project_id", custom.projectId),
      "custom milestones",
    );
    expect(one).toEqual([{ stage: "plant_commissioning", sort_order: 8 }]);
  });
});

describe("importing with the new shape, and with the older one", () => {
  const row = (n: number, values: Record<string, unknown>) => ({
    row_no: n,
    client_name: `Dates Import ${n} ${RUN}`,
    plant_capacity: "5kW",
    plan_type: "solar",
    total_cost: 300000,
    advance_amount: 0,
    order_date: "2026-03-10",
    coordinator_ids: [RAHUL],
    consumer_number: `DAT-${RUN}-${n}`,
    current_stage: "kseb_portal_registration",
    is_completed: false,
    incentives: [],
    payments: [],
    ...values,
  });

  async function run(rows: Record<string, unknown>[]) {
    const results = must(
      await (await signedInAs(USERS.admin)).rpc("import_projects", {
        p_rows: rows as never,
        p_default_coordinator: PRIYA,
        p_skip_existing: true,
      }),
      "import_projects",
    );
    for (const r of results) if (r.work_order_id) fx.trackWorkOrder(r.work_order_id);
    return results;
  }

  const projectOfRow = async (workOrderId: string) =>
    must(
      await svc.from("projects").select("id, current_stage").eq("work_order_id", workOrderId).single(),
      "project",
    );

  it("stores the survey date, and maps the removed stages (an older sheet or build) to the first step", async () => {
    const results = await run([
      row(1, { site_survey_on: "2026-03-01" }),
      row(2, { current_stage: "site_feasibility_survey" }),
      row(3, { current_stage: "kseb_feasibility_clearance" }),
      row(4, { current_stage: "meter_installation" }),
    ]);
    expect(results.map((r) => [r.row_no, r.status])).toEqual([
      [1, "imported"],
      [2, "imported"],
      [3, "imported"],
      [4, "imported"],
    ]);
    const at = async (n: number) =>
      (await projectOfRow(results.find((r) => r.row_no === n)!.work_order_id!)).current_stage;
    expect(await at(1)).toBe("kseb_portal_registration");
    expect(await at(2)).toBe("kseb_portal_registration");
    expect(await at(3)).toBe("kseb_portal_registration");
    expect(await at(4)).toBe("meter_installation");
    const wo = must(
      await svc
        .from("work_orders")
        .select("site_survey_on")
        .eq("id", results[0].work_order_id!)
        .single(),
      "work order",
    );
    expect(wo.site_survey_on).toBe("2026-03-01");

    // A project at the meter: the five before it are done, the meter is under way.
    const meter = must(
      await svc
        .from("project_milestones")
        .select("stage, status")
        .eq("project_id", (await projectOfRow(results[3].work_order_id!)).id)
        .order("sort_order"),
      "milestones",
    );
    expect(meter.map((m) => m.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
      "completed",
      "in_progress",
      "pending",
      "pending",
    ]);
  });

  it("refuses a survey date on a custom plan, and one in the future, as that row only", async () => {
    const results = await run([
      row(5, {
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
        current_stage: "plant_commissioning",
        site_survey_on: "2026-03-01",
      }),
      row(6, { site_survey_on: addDays(await istToday(), 2) }),
      row(7, {}),
    ]);
    expect(results.map((r) => [r.row_no, r.status])).toEqual([
      [5, "failed"],
      [6, "failed"],
      [7, "imported"],
    ]);
  });
});

describe("the old code's window: what the deployed build can still do after the migration", () => {
  it("a project at the new Meter Installation stage is readable through the list view and the older detail query", async () => {
    const { projectId } = await meterProject();
    const list = must(
      await svc
        .from("projects_list")
        .select("id, current_stage, milestones_done, milestones_total")
        .eq("id", projectId)
        .single(),
      "projects_list",
    );
    expect(list).toMatchObject({
      current_stage: "meter_installation",
      milestones_total: 8,
      milestones_done: 5,
    });
    const detail = must(
      await svc
        .from("projects")
        .select(
          "id, current_stage, milestones:project_milestones(id, stage, status, completed_at, notes, sort_order)",
        )
        .eq("id", projectId)
        .single(),
      "the older detail query",
    );
    expect(detail.milestones).toHaveLength(8);
  });

  it("the older milestone update (status, notes, completed_at) works and is stamped", async () => {
    const { projectId } = await meterProject();
    const admin = await signedInAs(USERS.admin);
    const { error } = await admin
      .from("project_milestones")
      .update({ status: "completed", notes: null, completed_at: new Date().toISOString() })
      .eq("project_id", projectId)
      .eq("stage", "meter_installation");
    expect(error).toBeNull();
    const row = await milestone(projectId, "meter_installation");
    expect(row.completed_on).toBe(await istToday());
    expect(row.updated_by).toBe(USERS.admin.id);
  });

  it("a project inserted without a stage starts at the first step; one that names a stage keeps it", async () => {
    const a = await fx.approvedProject({ workOrder: { client_name: `Old Insert A ${RUN}` } });
    expect((await stageOf(a.projectId)).current_stage).toBe("kseb_portal_registration");
    const b = await fx.approvedProject({
      workOrder: { client_name: `Old Insert B ${RUN}` },
      project: { current_stage: "material_dispatch" },
    });
    expect((await stageOf(b.projectId)).current_stage).toBe("material_dispatch");
  });

  it("the removed enum values still exist (the older code may still name them)", async () => {
    const values = await rolledBack(async (db) =>
      (
        await db.query<{ v: string }>(
          "select unnest(enum_range(null::public.project_stage))::text as v",
        )
      ).rows.map((r) => r.v),
    );
    for (const v of [
      "site_feasibility_survey",
      "kseb_feasibility_clearance",
      "kseb_inspection_meter",
      "meter_installation",
    ]) {
      expect(values).toContain(v);
    }
  });
});

// ---------------------------------------------------------------------------
// The data migration, replayed over the shape the database had before it.
// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

function migrationBody(prefix: string): string {
  const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith(prefix))!;
  const sql = readFileSync(`${MIGRATIONS_DIR}${file}`, "utf8").replace(/\r\n/g, "\n");
  return sql.replace(/^(begin|commit);$/gm, "");
}

type OldStep = { stage: string; status: "pending" | "in_progress" | "completed"; at?: string | null };

/**
 * Rewrites a fixture project's milestones into the nine-step shape the
 * database had before the migration (survey, portal, clearance, material,
 * structure, panel, WCR, the combined inspection step, commissioning).
 */
async function toOldShape(db: pg.Client, projectId: string, steps: OldStep[]) {
  await db.query("alter table public.project_milestones disable trigger user");
  await db.query("delete from public.project_milestones where project_id = $1", [projectId]);
  for (const [i, s] of steps.entries()) {
    await db.query(
      `insert into public.project_milestones (project_id, stage, sort_order, status, completed_at)
       values ($1, $2::public.project_stage, $3, $4::public.milestone_status, $5)`,
      [projectId, s.stage, i + 1, s.status, s.at ?? null],
    );
  }
  await db.query("alter table public.project_milestones enable trigger user");
}

const OLD_STAGES = [
  "site_feasibility_survey",
  "kseb_portal_registration",
  "kseb_feasibility_clearance",
  "material_dispatch",
  "structure_fabrication",
  "panel_installation",
  "wcr_submitted",
  "kseb_inspection_meter",
  "plant_commissioning",
];

/** Old-shape steps: the first `done` completed (a day apart), the next one in progress. */
function oldSteps(done: number): OldStep[] {
  return OLD_STAGES.map((stage, i) => ({
    stage,
    status: i < done ? "completed" : i === done ? "in_progress" : "pending",
    at: i < done ? `2026-03-${String(i + 4).padStart(2, "0")}T00:00:00Z` : null,
  }));
}

describe("the data migration over existing projects", () => {
  async function snapshot(db: pg.Client, projectId: string) {
    const steps = (
      await db.query<{
        stage: string;
        status: string;
        sort_order: number;
        completed_on: string | null;
        completed_at: string | null;
      }>(
        `select stage::text, status::text, sort_order, completed_on::text, completed_at::text
           from public.project_milestones where project_id = $1 order by sort_order`,
        [projectId],
      )
    ).rows;
    const project = (
      await db.query<{ current_stage: string; stage_entered_at: string }>(
        "select current_stage::text, stage_entered_at::text from public.projects where id = $1",
        [projectId],
      )
    ).rows[0];
    return { steps, project };
  }

  it("a project at the clearance step: survey to the work order, steps renumbered, project moved on, its clock kept", async () => {
    const { projectId, workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Mig Clearance ${RUN}` },
    });
    await rolledBack(async (db) => {
      await toOldShape(db, projectId, oldSteps(2));
      await db.query("alter table public.projects disable trigger user");
      await db.query(
        "update public.projects set current_stage = 'kseb_feasibility_clearance', stage_entered_at = '2026-03-06T00:00:00Z' where id = $1",
        [projectId],
      );
      await db.query("alter table public.projects enable trigger user");
      await db.query("update public.work_orders set site_survey_on = null where id = $1", [workOrderId]);
      const logged = Number(
        (await db.query("select count(*)::int as n from public.deleted_records")).rows[0].n,
      );

      await db.query(migrationBody("20261220120100"));

      const after = await snapshot(db, projectId);
      expect(after.steps.map((s) => s.stage)).toEqual(EIGHT);
      expect(after.steps.map((s) => s.sort_order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      // The survey (done) and portal registration (done) are rows 1-2 of the old
      // shape; the clearance (in progress) is gone, so the project stands at the
      // first open step after them, which carries the in-progress flag.
      expect(after.steps[0].status).toBe("completed");
      expect(after.steps[1]).toMatchObject({ stage: "material_dispatch", status: "in_progress" });
      expect(after.project.current_stage).toBe("material_dispatch");
      // Its clock was not restarted by the move.
      expect(after.project.stage_entered_at).toBe("2026-03-06 00:00:00+00");
      // The day each completed step was done: the IST date of completed_at (portal: 5 Mar 00:00Z).
      expect(after.steps[0].completed_on).toBe("2026-03-05");
      // The survey day moved to the work order: the IST date of the survey's completed_at.
      const wo = (
        await db.query("select site_survey_on::text as d from public.work_orders where id = $1", [
          workOrderId,
        ])
      ).rows[0];
      expect(wo.d).toBe("2026-03-04");
      // Deleting the two removed rows left no trail in the deletion log.
      expect(
        Number((await db.query("select count(*)::int as n from public.deleted_records")).rows[0].n),
      ).toBe(logged);
    });
  });

  it("the combined step in progress: Meter Installation under way, inspection to come", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Mig Combined Open ${RUN}` },
    });
    await rolledBack(async (db) => {
      await toOldShape(db, projectId, oldSteps(7));
      await db.query("alter table public.projects disable trigger user");
      await db.query(
        "update public.projects set current_stage = 'kseb_inspection_meter', stage_entered_at = '2026-03-12T00:00:00Z' where id = $1",
        [projectId],
      );
      await db.query("alter table public.projects enable trigger user");
      await db.query(migrationBody("20261220120100"));
      const after = await snapshot(db, projectId);
      expect(after.steps.map((s) => [s.stage, s.status])).toEqual([
        ["kseb_portal_registration", "completed"],
        ["material_dispatch", "completed"],
        ["structure_fabrication", "completed"],
        ["panel_installation", "completed"],
        ["wcr_submitted", "completed"],
        ["meter_installation", "in_progress"],
        ["kseb_inspection_meter", "pending"],
        ["plant_commissioning", "pending"],
      ]);
      expect(after.project.current_stage).toBe("meter_installation");
      expect(after.project.stage_entered_at).toBe("2026-03-12 00:00:00+00");
    });
  });

  it("the combined step completed: both halves completed, the day copied", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Mig Combined Done ${RUN}` },
    });
    await rolledBack(async (db) => {
      await toOldShape(db, projectId, oldSteps(8));
      await db.query("alter table public.projects disable trigger user");
      await db.query("update public.projects set current_stage = 'plant_commissioning' where id = $1", [projectId]);
      await db.query("alter table public.projects enable trigger user");
      await db.query(migrationBody("20261220120100"));
      const after = await snapshot(db, projectId);
      const meter = after.steps.find((s) => s.stage === "meter_installation")!;
      const inspection = after.steps.find((s) => s.stage === "kseb_inspection_meter")!;
      expect(meter.status).toBe("completed");
      expect(inspection.status).toBe("completed");
      expect(meter.completed_at).toBe(inspection.completed_at);
      expect(meter.completed_on).toBe(inspection.completed_on);
      expect(after.project.current_stage).toBe("plant_commissioning");
    });
  });

  it("is safe to run twice: the second run changes nothing", async () => {
    const { projectId } = await fx.approvedProject({ workOrder: { client_name: `Mig Twice ${RUN}` } });
    await rolledBack(async (db) => {
      await toOldShape(db, projectId, oldSteps(7));
      await db.query(migrationBody("20261220120100"));
      // Someone then starts the inspection: a second run must not reset it.
      await db.query("alter table public.project_milestones disable trigger user");
      await db.query(
        "update public.project_milestones set status = 'in_progress' where project_id = $1 and stage = 'kseb_inspection_meter'",
        [projectId],
      );
      await db.query("alter table public.project_milestones enable trigger user");
      const once = await snapshot(db, projectId);
      await db.query(migrationBody("20261220120100"));
      expect(await snapshot(db, projectId)).toEqual(once);
    });
  });

  it("every project in the database ends consistent: 8 steps (or 1), none of the removed ones, every done step dated", async () => {
    await rolledBack(async (db) => {
      await db.query(migrationBody("20261220120100"));
      const bad = (
        await db.query(
          `select p.id
             from public.projects p
             join public.work_orders w on w.id = p.work_order_id
            where (select count(*) from public.project_milestones m where m.project_id = p.id)
                    <> case when w.plan_type = 'custom' then 1 else 8 end
               or exists (select 1 from public.project_milestones m
                           where m.project_id = p.id
                             and m.stage in ('site_feasibility_survey', 'kseb_feasibility_clearance'))`,
        )
      ).rows;
      expect(bad).toEqual([]);
      const undated = (
        await db.query(
          "select count(*)::int as n from public.project_milestones where status = 'completed' and completed_at is not null and completed_on is null",
        )
      ).rows[0].n;
      expect(undated).toBe(0);
    });
  });
});
