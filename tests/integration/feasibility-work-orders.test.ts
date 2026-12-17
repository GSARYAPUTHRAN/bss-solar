import { describe, it, expect, afterEach } from "vitest";
import { istToday, serviceClient, signedInAs, USERS, type Db } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import { addDays } from "@/lib/domain/dates";

/**
 * The KSEB feasibility date on the work order (migrations 20261217120100 /
 * 20261217120200). A feasibility is valid 30 days from its date and never
 * renewed:
 *   - the work order captures it with the sale (solar only) and the project's
 *     clock column follows it, both ways, by trigger;
 *   - a coordinator may add a missing one at any time, but only the office
 *     changes one once the sale is approved or rejected, and a date a
 *     coordinator gives is never in the future;
 *   - a sale approved with its feasibility starts at material dispatch, the
 *     three steps before it completed on the feasibility day;
 *   - the list views and the KPIs give the previous build's columns their
 *     no-renewal meanings, and add the expired flag.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterEach(() => fx.cleanup());

const RAHUL = USERS.rahul.id;

/** A pending solar sale of Rahul's (his membership is added by trigger). */
async function pendingSale(name: string, values: { feasibility_date?: string | null } = {}) {
  return fx.workOrder({
    client_name: `${name} ${RUN}`,
    coordinator_id: RAHUL,
    status: "pending",
    ...values,
  });
}

async function workOrderDate(id: string) {
  return must(
    await svc.from("work_orders").select("feasibility_date").eq("id", id).single(),
    "work order",
  ).feasibility_date;
}

async function projectOf(workOrderId: string) {
  return must(
    await svc
      .from("projects")
      .select("id, feasibility_date, current_stage, stage_entered_at")
      .eq("work_order_id", workOrderId)
      .single(),
    "project",
  );
}

async function approve(workOrderId: string) {
  must(
    await svc
      .from("work_orders")
      .update({ status: "approved" })
      .eq("id", workOrderId)
      .select("id"),
    "approve",
  );
  return projectOf(workOrderId);
}

describe("the work order's feasibility date", () => {
  it("is for solar plans only", async () => {
    const custom = await svc.from("work_orders").insert({
      coordinator_id: RAHUL,
      client_name: `Custom With Date ${RUN}`,
      plan_type: "custom",
      plant_capacity: "Inverter + panel",
      total_cost: 50000,
      status: "pending",
      feasibility_date: "2026-12-01",
    });
    expect(custom.error?.code).toBe("23514");
    expect(custom.error?.message).toMatch(/work_orders_feasibility_solar_only/);

    const solar = await pendingSale("Solar Turned Custom", { feasibility_date: "2026-12-01" });
    const turned = await svc.from("work_orders").update({ plan_type: "custom" }).eq("id", solar);
    expect(turned.error?.code).toBe("23514");
  });

  it("becomes the project's on approval", async () => {
    const id = await pendingSale("Inherit", { feasibility_date: "2026-12-05" });
    const project = await approve(id);
    expect(project.feasibility_date).toBe("2026-12-05");
  });

  it("follows the work order: set, changed, cleared", async () => {
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Follow WO ${RUN}` },
    });
    const date = async () =>
      must(
        await svc.from("projects").select("feasibility_date").eq("id", projectId).single(),
        "project",
      ).feasibility_date;

    for (const value of ["2026-12-01", "2026-12-03", null]) {
      must(
        await svc
          .from("work_orders")
          .update({ feasibility_date: value })
          .eq("id", workOrderId)
          .select("id"),
        "set on the work order",
      );
      expect(await date(), String(value)).toBe(value);
    }
  });

  it("follows the project: on insert and on every change", async () => {
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Follow Project ${RUN}` },
      project: { feasibility_date: "2026-11-20" },
    });
    expect(await workOrderDate(workOrderId)).toBe("2026-11-20");

    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({ feasibility_date: "2026-11-25" })
        .eq("id", projectId)
        .select("id"),
      "office correction",
    );
    expect(await workOrderDate(workOrderId)).toBe("2026-11-25");
  });

  it("is inherited by a project inserted without one, and never overrides one it brings", async () => {
    const withDate = await fx.workOrder({
      client_name: `Inherit Insert ${RUN}`,
      feasibility_date: "2026-12-02",
    });
    must(
      await svc
        .from("projects")
        .insert({ work_order_id: withDate, coordinator_id: RAHUL })
        .select("id"),
      "project without a date",
    );
    expect((await projectOf(withDate)).feasibility_date).toBe("2026-12-02");

    const brought = await fx.workOrder({
      client_name: `Brings Own ${RUN}`,
      feasibility_date: "2026-12-02",
    });
    must(
      await svc
        .from("projects")
        .insert({ work_order_id: brought, coordinator_id: RAHUL, feasibility_date: "2026-12-04" })
        .select("id"),
      "project with its own date",
    );
    expect((await projectOf(brought)).feasibility_date).toBe("2026-12-04");
    expect(await workOrderDate(brought)).toBe("2026-12-04");
  });
});

describe("a coordinator and the feasibility date", () => {
  async function rahulSets(client: Db, id: string, value: string | null) {
    return client.from("work_orders").update({ feasibility_date: value }).eq("id", id).select("id");
  }

  it("sets, changes and clears it freely while the sale is pending", async () => {
    const id = await pendingSale("Pending Edits");
    const rahul = await signedInAs(USERS.rahul);
    for (const value of ["2026-12-01", "2026-12-02", null]) {
      const { data, error } = await rahulSets(rahul, id, value);
      expect(error, String(value)).toBeNull();
      expect(data).toEqual([{ id }]);
      expect(await workOrderDate(id)).toBe(value);
    }
  });

  it("adds a missing one after approval — and the project's clock starts", async () => {
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Add Late ${RUN}` },
    });
    const rahul = await signedInAs(USERS.rahul);
    const { error } = await rahulSets(rahul, workOrderId, "2026-12-10");
    expect(error).toBeNull();
    expect(
      must(
        await svc.from("projects").select("feasibility_date").eq("id", projectId).single(),
        "project",
      ).feasibility_date,
    ).toBe("2026-12-10");
  });

  it("never gives one in the future — new or changed — while a date already there is left alone", async () => {
    const MESSAGE = "The KSEB feasibility date cannot be in the future";
    const today = await istToday();
    const tomorrow = addDays(today, 1);
    const rahul = await signedInAs(USERS.rahul);

    // Logging a sale with it.
    const log = (name: string, date: string) =>
      rahul
        .from("work_orders")
        .insert({
          coordinator_id: RAHUL,
          client_name: `${name} ${RUN}`,
          plant_capacity: "5kW",
          total_cost: 300000,
          status: "pending",
          feasibility_date: date,
        })
        .select("id")
        .single();
    const future = await log("Future Log", tomorrow);
    if (future.data) fx.trackWorkOrder(future.data.id);
    expect(future.error?.code).toBe("23514");
    expect(future.error?.message).toBe(MESSAGE);
    const logged = must(await log("Today Log", today), "logged today");
    fx.trackWorkOrder(logged.id);
    expect(await workOrderDate(logged.id)).toBe(today);

    // Setting it on a pending sale, and adding a missing one after approval.
    const pending = await pendingSale("Future Pending");
    const late = await fx.approvedProject({ workOrder: { client_name: `Future Late ${RUN}` } });
    for (const id of [pending, late.workOrderId]) {
      const { error } = await rahulSets(rahul, id, tomorrow);
      expect(error?.code, id).toBe("23514");
      expect(error?.message).toBe(MESSAGE);
      expect(await workOrderDate(id)).toBeNull();
    }
    expect(
      must(
        await svc.from("projects").select("feasibility_date").eq("id", late.projectId).single(),
        "project",
      ).feasibility_date,
    ).toBeNull();
    must(await rahulSets(rahul, pending, today), "today is fine");

    // A date the office put there is not the coordinator's to answer for: other
    // edits go through; changing it to another future day does not.
    const officeDated = await pendingSale("Office Dated", { feasibility_date: tomorrow });
    must(
      await rahul
        .from("work_orders")
        .update({ address: "Edited, date untouched" })
        .eq("id", officeDated)
        .select("id"),
      "other edit",
    );
    const moved = await rahulSets(rahul, officeDated, addDays(today, 2));
    expect(moved.error?.code).toBe("23514");
    expect(await workOrderDate(officeDated)).toBe(tomorrow);
  });

  it("cannot change or clear one once the sale is approved or rejected — the office can", async () => {
    const approved = await fx.approvedProject({
      workOrder: { client_name: `Locked ${RUN}`, feasibility_date: "2026-12-01" },
    });
    const rejected = await fx.workOrder({
      client_name: `Locked Rejected ${RUN}`,
      status: "rejected",
      feasibility_date: "2026-12-01",
    });
    const rahul = await signedInAs(USERS.rahul);
    for (const id of [approved.workOrderId, rejected]) {
      for (const value of ["2026-12-02", null]) {
        const { error } = await rahulSets(rahul, id, value);
        expect(error?.code, `${id} → ${value}`).toBe("42501");
        expect(error?.message).toBe(
          "Only the office can change the KSEB feasibility date of an approved or rejected work order",
        );
      }
      expect(await workOrderDate(id)).toBe("2026-12-01");
    }

    // Other details of the sale stay the coordinator's.
    const address = await rahul
      .from("work_orders")
      .update({ address: "Edited, date untouched" })
      .eq("id", approved.workOrderId)
      .select("id");
    expect(address.error).toBeNull();

    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("work_orders")
        .update({ feasibility_date: "2026-12-03" })
        .eq("id", approved.workOrderId)
        .select("id"),
      "office change",
    );
    expect((await projectOf(approved.workOrderId)).feasibility_date).toBe("2026-12-03");
  });
});

describe("approving a sale that has its feasibility", () => {
  const EARLY = ["site_feasibility_survey", "kseb_portal_registration", "kseb_feasibility_clearance"];

  async function milestones(projectId: string) {
    return must(
      await svc
        .from("project_milestones")
        .select("stage, status, completed_at")
        .eq("project_id", projectId)
        .order("sort_order"),
      "milestones",
    );
  }

  it("completes the three steps before it, on the feasibility day, and starts at material dispatch", async () => {
    const id = await pendingSale("Auto Complete", { feasibility_date: "2026-12-05" });
    const project = await approve(id);
    expect(project.current_stage).toBe("material_dispatch");
    expect(Date.now() - Date.parse(project.stage_entered_at)).toBeLessThan(10 * 60_000);

    const rows = await milestones(project.id);
    expect(rows).toHaveLength(9);
    for (const row of rows) {
      if (EARLY.includes(row.stage)) {
        expect(row.status, row.stage).toBe("completed");
        // 00:00 in Kerala on the feasibility day.
        expect(Date.parse(row.completed_at!), row.stage).toBe(
          Date.parse("2026-12-05T00:00:00+05:30"),
        );
      } else {
        expect(row.status, row.stage).toBe("pending");
        expect(row.completed_at, row.stage).toBeNull();
      }
    }
  });

  it("changes nothing for a sale approved without one, or for a custom plan", async () => {
    const plain = await approve(await pendingSale("No Date"));
    expect(plain.current_stage).toBe("site_feasibility_survey");
    expect((await milestones(plain.id)).every((m) => m.status === "pending")).toBe(true);

    const custom = await fx.workOrder({
      client_name: `Custom Approve ${RUN}`,
      plan_type: "custom",
      plant_capacity: "Inverter + panel",
      status: "pending",
    });
    const project = await approve(custom);
    expect(project.current_stage).toBe("plant_commissioning");
    expect(project.feasibility_date).toBeNull();
    expect((await milestones(project.id)).every((m) => m.status === "pending")).toBe(true);
  });

  it("does it once: re-approving leaves the project alone", async () => {
    const id = await pendingSale("Approve Twice", { feasibility_date: "2026-12-05" });
    const first = await approve(id);
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({ current_stage: "structure_fabrication" })
        .eq("id", first.id)
        .select("id"),
      "move on",
    );
    must(await svc.from("work_orders").update({ status: "pending" }).eq("id", id).select("id"), "unapprove");
    const again = await approve(id);
    expect(again.id).toBe(first.id);
    expect(again.current_stage).toBe("structure_fabrication");
  });
});

describe("work_orders_list", () => {
  async function row(id: string) {
    return must(
      await svc
        .from("work_orders_list")
        .select("feasibility_date, feasibility_days_left")
        .eq("id", id)
        .single(),
      "work_orders_list",
    );
  }

  it("counts the days left for a pending sale and a live project only", async () => {
    const today = await istToday();
    const pending = await pendingSale("List Pending", { feasibility_date: addDays(today, -6) });
    expect(await row(pending)).toEqual({
      feasibility_date: addDays(today, -6),
      feasibility_days_left: 24,
    });

    const live = await fx.approvedProject({
      workOrder: { client_name: `List Live ${RUN}` },
      project: { feasibility_date: addDays(today, -35) },
    });
    // Expired five days ago: negative.
    expect((await row(live.workOrderId)).feasibility_days_left).toBe(-5);

    const commissioned = await fx.approvedProject({
      workOrder: { client_name: `List Done ${RUN}` },
      project: {
        feasibility_date: addDays(today, -10),
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: new Date().toISOString(),
      },
    });
    const cancelled = await fx.approvedProject({
      workOrder: { client_name: `List Cancelled ${RUN}` },
      project: {
        feasibility_date: addDays(today, -10),
        cancellation: "cancelled",
        cancelled_on: today,
      },
    });
    const rejected = await fx.workOrder({
      client_name: `List Rejected ${RUN}`,
      status: "rejected",
      feasibility_date: addDays(today, -10),
    });
    for (const id of [commissioned.workOrderId, cancelled.workOrderId, rejected]) {
      expect(await row(id)).toEqual({
        feasibility_date: addDays(today, -10),
        feasibility_days_left: null,
      });
    }
    expect(await row(await pendingSale("List None"))).toEqual({
      feasibility_date: null,
      feasibility_days_left: null,
    });
  });
});

describe("projects_list and the KPIs", () => {
  async function listRow(projectId: string) {
    return must(
      await svc
        .from("projects_list")
        .select(
          "feasibility_periods, feasibility_renewals, feasibility_valid_until, feasibility_days_left, feasibility_extension_cost, feasibility_expired",
        )
        .eq("id", projectId)
        .single(),
      "projects_list",
    );
  }

  async function metrics() {
    const row = must(
      await (await signedInAs(USERS.admin)).rpc("dashboard_metrics").single(),
      "dashboard_metrics",
    );
    return {
      expiring: Number(row.feasibility_expiring),
      expired: Number(row.feasibility_expired),
      cost: Number(row.feasibility_extension_cost),
    };
  }

  it("give the old columns their no-renewal meanings, and flag an expired one", async () => {
    const today = await istToday();
    const cases: [number, number, boolean][] = [
      // days since the date, days left, expired
      [0, 30, false],
      [30, 0, false],
      [31, -1, true],
      [100, -70, true],
    ];
    for (const [since, left, expired] of cases) {
      const date = addDays(today, -since);
      const { projectId } = await fx.approvedProject({
        workOrder: { client_name: `No Renewal ${since} ${RUN}` },
        project: { feasibility_date: date },
      });
      const row = await listRow(projectId);
      expect(row, `${since} days`).toEqual({
        feasibility_periods: 1,
        feasibility_renewals: 0,
        feasibility_valid_until: addDays(date, 30),
        feasibility_days_left: left,
        feasibility_extension_cost: 0,
        feasibility_expired: expired,
      });
    }

    const commissioned = await fx.approvedProject({
      workOrder: { client_name: `No Renewal Done ${RUN}` },
      project: {
        feasibility_date: addDays(today, -100),
        is_completed: true,
        current_stage: "plant_commissioning",
        completed_at: new Date().toISOString(),
      },
    });
    expect(await listRow(commissioned.projectId)).toMatchObject({
      feasibility_days_left: null,
      feasibility_expired: false,
    });
  });

  it("count the last ten days as expiring and a passed deadline as expired, and no cost", async () => {
    const warning = must(await svc.rpc("feasibility_warning_days"), "warning days");
    expect(warning).toBe(10);

    const today = await istToday();
    const before = await metrics();
    for (const left of [11, 10, 0, -1]) {
      await fx.approvedProject({
        workOrder: { client_name: `Window ${left} ${RUN}` },
        project: { feasibility_date: addDays(today, left - 30) },
      });
    }
    const after = await metrics();
    expect(after.expiring - before.expiring).toBe(2); // 10 and 0 days left
    expect(after.expired - before.expired).toBe(1); // a day past
    expect(after.cost).toBe(0);
  });
});
