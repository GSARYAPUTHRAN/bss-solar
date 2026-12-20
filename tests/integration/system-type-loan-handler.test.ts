import { describe, it, expect, afterEach } from "vitest";
import { istToday, serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * The system type on the sale and who handles the loan (migration
 * 20261223120000):
 *   - work_orders.system_type (on_grid | off_grid | hybrid, solar only); a new
 *     project takes it, and an edit of the sale's moves the project's only while
 *     the project still had the old value or none;
 *   - work_orders.loan_handled_by (a trimmed name, 1..100, loan sales only),
 *     set or changed by the office only;
 *   - both "only on" rules clear rather than refuse, so the previous build's
 *     writes (which name neither column) still save.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterEach(() => fx.cleanup());

const RAHUL = USERS.rahul.id;
const PRIYA = USERS.priya.id;

async function saleOf(id: string) {
  return must(
    await svc
      .from("work_orders")
      .select("plan_type, financing_type, system_type, loan_handled_by, client_name")
      .eq("id", id)
      .single(),
    "work order",
  );
}

async function projectType(workOrderId: string) {
  return must(
    await svc.from("projects").select("system_type").eq("work_order_id", workOrderId).single(),
    "project",
  ).system_type;
}

describe("the work order's system type", () => {
  it("takes on_grid, off_grid or hybrid only", async () => {
    const bad = await svc.from("work_orders").insert({
      coordinator_id: RAHUL,
      client_name: `Bad Type ${RUN}`,
      plant_capacity: "3kW",
      total_cost: 100000,
      status: "pending",
      system_type: "grid",
    });
    expect(bad.error?.code).toBe("23514");
    expect(bad.error?.message).toMatch(/work_orders_system_type_valid/);
  });

  it("is a solar plant's only: a custom plan's is cleared, not refused", async () => {
    const custom = await fx.workOrder({
      client_name: `Custom Typed ${RUN}`,
      plan_type: "custom",
      plant_capacity: "Inverter + panel",
      status: "pending",
      system_type: "hybrid",
    });
    expect((await saleOf(custom)).system_type).toBeNull();

    // The previous build switches a pending solar sale to a custom plan
    // without naming the column: it still saves, and the type goes.
    const solar = await fx.workOrder({
      client_name: `Solar Turned Custom ${RUN}`,
      status: "pending",
      system_type: "on_grid",
    });
    const rahul = await signedInAs(USERS.rahul);
    must(
      await rahul
        .from("work_orders")
        .update({ plan_type: "custom", plant_capacity: "1 panel" })
        .eq("id", solar)
        .select("id"),
      "switch to custom",
    );
    expect(await saleOf(solar)).toMatchObject({ plan_type: "custom", system_type: null });
  });

  it("becomes the project's when the office approves the sale", async () => {
    const today = await istToday();
    const id = await fx.workOrder({
      client_name: `Approve Hybrid ${RUN}`,
      status: "pending",
      system_type: "hybrid",
      site_survey_on: today,
      feasibility_date: today,
    });
    const admin = await signedInAs(USERS.admin);
    must(
      await admin.from("work_orders").update({ status: "approved" }).eq("id", id).select("id"),
      "approve",
    );
    expect(await projectType(id)).toBe("hybrid");
  });

  it("does not replace a type the new project brings itself", async () => {
    const { workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Own Type ${RUN}`, system_type: "on_grid" },
      project: { system_type: "off_grid" },
    });
    expect(await projectType(workOrderId)).toBe("off_grid");
  });

  it("moves the project's while it had the old type or none, never one the office set differently", async () => {
    const { workOrderId, projectId } = await fx.approvedProject({
      workOrder: { client_name: `Sync Type ${RUN}` },
    });
    const admin = await signedInAs(USERS.admin);
    const setSale = async (value: string | null) =>
      must(
        await admin.from("work_orders").update({ system_type: value }).eq("id", workOrderId).select("id"),
        "set on the sale",
      );

    expect(await projectType(workOrderId)).toBeNull();
    await setSale("on_grid"); // the project had none
    expect(await projectType(workOrderId)).toBe("on_grid");
    await setSale("hybrid"); // the project had the sale's old type
    expect(await projectType(workOrderId)).toBe("hybrid");

    // The office records the plant as built in the equipment dialog.
    must(
      await admin.from("projects").update({ system_type: "off_grid" }).eq("id", projectId).select("id"),
      "set on the project",
    );
    await setSale("on_grid");
    expect(await projectType(workOrderId)).toBe("off_grid");
    // …and the project never writes back to the sale.
    expect((await saleOf(workOrderId)).system_type).toBe("on_grid");

    // Clearing the sale's leaves the project's alone.
    must(
      await admin.from("projects").update({ system_type: "on_grid" }).eq("id", projectId).select("id"),
      "back to the sale's",
    );
    await setSale(null);
    expect(await projectType(workOrderId)).toBe("on_grid");
  });

  it("a coordinator sets it while pending, adds a missing one later, but never changes one the office reviewed", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const set = (id: string, value: string) =>
      rahul.from("work_orders").update({ system_type: value }).eq("id", id).select("id");

    const pending = await fx.workOrder({ client_name: `Pending Type ${RUN}`, status: "pending" });
    expect((await set(pending, "on_grid")).error).toBeNull();
    expect((await set(pending, "hybrid")).error).toBeNull();
    expect((await saleOf(pending)).system_type).toBe("hybrid");

    const missing = await fx.approvedProject({ workOrder: { client_name: `Missing Type ${RUN}` } });
    expect((await set(missing.workOrderId, "hybrid")).error).toBeNull();
    expect(await projectType(missing.workOrderId)).toBe("hybrid");

    const refused = await set(missing.workOrderId, "on_grid");
    expect(refused.error?.code).toBe("42501");
    expect(refused.error?.message).toMatch(/Only the office can change the system type/);

    const admin = await signedInAs(USERS.admin);
    const office = await admin
      .from("work_orders")
      .update({ system_type: "on_grid" })
      .eq("id", missing.workOrderId)
      .select("id");
    expect(office.error).toBeNull();
  });
});

describe("who handles the loan", () => {
  async function loanSale(name: string, values: Record<string, unknown> = {}) {
    return fx.workOrder({
      client_name: `${name} ${RUN}`,
      status: "pending",
      financing_type: "loan",
      loan_bank_name: "State Bank of India",
      ...values,
    });
  }

  it("is a trimmed name of 1 to 100 characters", async () => {
    for (const name of [" Anu", "Anu ", "", "A".repeat(101)]) {
      const res = await svc.from("work_orders").insert({
        coordinator_id: RAHUL,
        client_name: `Bad Handler ${RUN}`,
        plant_capacity: "3kW",
        total_cost: 100000,
        status: "pending",
        financing_type: "loan",
        loan_handled_by: name,
      });
      expect(res.error?.code, JSON.stringify(name)).toBe("23514");
      expect(res.error?.message).toMatch(/work_orders_loan_handled_by_valid/);
    }
  });

  it("is the office's to set and change — the admin and the Super Admin", async () => {
    const id = await loanSale("Office Sets");
    for (const [user, name] of [
      [USERS.admin, "Anu Thomas"],
      [USERS.superadmin, "Ravi"],
      [USERS.admin, null],
    ] as const) {
      const db = await signedInAs(user);
      const res = await db.from("work_orders").update({ loan_handled_by: name }).eq("id", id).select("id");
      expect(res.error, String(name)).toBeNull();
      expect((await saleOf(id)).loan_handled_by).toBe(name);
    }
  });

  it("a coordinator can neither set nor change nor clear it, on their own sale", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const unset = await loanSale("Coordinator Sets");
    const set = await rahul
      .from("work_orders")
      .update({ loan_handled_by: "Rahul" })
      .eq("id", unset)
      .select("id");
    expect(set.error?.code).toBe("42501");
    expect(set.error?.message).toMatch(/Only the office can choose who handles the loan/);

    const named = await loanSale("Coordinator Clears", { loan_handled_by: "Anu" });
    for (const value of ["Rahul", null]) {
      const res = await rahul
        .from("work_orders")
        .update({ loan_handled_by: value })
        .eq("id", named)
        .select("id");
      expect(res.error?.code, String(value)).toBe("42501");
    }
    expect((await saleOf(named)).loan_handled_by).toBe("Anu");

    const logged = await rahul.from("work_orders").insert({
      coordinator_id: RAHUL,
      client_name: `Coordinator Logs Handler ${RUN}`,
      plant_capacity: "3kW",
      total_cost: 100000,
      status: "pending",
      financing_type: "loan",
      loan_handled_by: "Rahul",
    });
    expect(logged.error?.code).toBe("42501");
  });

  it("is a loan's only: a self-financed sale's is cleared, not refused", async () => {
    const self = await fx.workOrder({
      client_name: `Self Handler ${RUN}`,
      status: "pending",
      financing_type: "self",
      loan_handled_by: "Anu",
    });
    expect((await saleOf(self)).loan_handled_by).toBeNull();
  });

  it("the list shows it, filters by it, and offers the names in use", async () => {
    const anu = await loanSale("List Anu", { loan_handled_by: `Anu ${RUN}` });
    const none = await loanSale("List None");
    const admin = await signedInAs(USERS.admin);

    const byName = must(
      await admin.from("work_orders_list").select("id, loan_handled_by, system_type").eq("loan_handled_by", `Anu ${RUN}`),
      "filter by name",
    );
    expect(byName.map((r) => r.id)).toEqual([anu]);

    const unassigned = must(
      await admin
        .from("work_orders_list")
        .select("id")
        .eq("financing_type", "loan")
        .is("loan_handled_by", null)
        .ilike("client_name", `%${RUN}`),
      "not assigned",
    );
    expect(unassigned.map((r) => r.id)).toEqual([none]);

    const names = must(await admin.rpc("loan_handler_names"), "names");
    expect(names).toContain(`Anu ${RUN}`);
    expect([...names].sort()).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
  });

  it("a coordinator sees the name on their own sales, read-only", async () => {
    const own = await loanSale("Seen By Rahul", { loan_handled_by: `Seen ${RUN}` });
    await loanSale("Not Rahul's", { coordinator_id: PRIYA, loan_handled_by: `Hidden ${RUN}` });
    const rahul = await signedInAs(USERS.rahul);
    const row = must(
      await rahul.from("work_orders_list").select("loan_handled_by").eq("id", own).single(),
      "own sale",
    );
    expect(row.loan_handled_by).toBe(`Seen ${RUN}`);
    const names = must(await rahul.rpc("loan_handler_names"), "names");
    expect(names).toContain(`Seen ${RUN}`);
    expect(names).not.toContain(`Hidden ${RUN}`);
  });
});

describe("the previous build's writes", () => {
  it("still save: a coordinator logs a sale and edits it without the new columns", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const created = must(
      await rahul
        .from("work_orders")
        .insert({
          coordinator_id: RAHUL,
          client_name: `Old Build ${RUN}`,
          plant_capacity: "3kW",
          total_cost: 150000,
          status: "pending",
          financing_type: "loan",
          loan_bank_name: "Canara Bank",
        })
        .select("id")
        .single(),
      "old-build insert",
    );
    fx.trackWorkOrder(created.id);

    // The office names a handler and a type with the new build…
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("work_orders")
        .update({ loan_handled_by: "Anu", system_type: "hybrid" })
        .eq("id", created.id)
        .select("id"),
      "office sets",
    );

    // …the old build's edit (every column it knows, none of the new) keeps them.
    must(
      await rahul
        .from("work_orders")
        .update({
          client_name: `Old Build Edited ${RUN}`,
          plan_type: "solar",
          plant_capacity: "3kW",
          financing_type: "loan",
          loan_bank_name: "Canara Bank",
          notes: "edited",
        })
        .eq("id", created.id)
        .select("id"),
      "old-build edit",
    );
    expect(await saleOf(created.id)).toMatchObject({
      loan_handled_by: "Anu",
      system_type: "hybrid",
      client_name: `Old Build Edited ${RUN}`,
    });

    // …and its switch to self-financed saves, clearing the handler.
    must(
      await rahul
        .from("work_orders")
        .update({ financing_type: "self", loan_bank_name: null })
        .eq("id", created.id)
        .select("id"),
      "old-build switch to self",
    );
    expect(await saleOf(created.id)).toMatchObject({ financing_type: "self", loan_handled_by: null });
  });
});

describe("the import", () => {
  const row = (n: number, values: Record<string, unknown>) => ({
    row_no: n,
    client_name: `Type Import ${n} ${RUN}`,
    plant_capacity: "5kW",
    plan_type: "solar",
    total_cost: 300000,
    advance_amount: 0,
    order_date: "2026-03-10",
    coordinator_ids: [RAHUL],
    consumer_number: `TYP-${RUN}-${n}`,
    current_stage: "kseb_portal_registration",
    is_completed: false,
    incentives: [],
    payments: [],
    ...values,
  });

  it("stores the type on the sale and its project, and refuses one on a custom plan", async () => {
    const results = must(
      await (await signedInAs(USERS.admin)).rpc("import_projects", {
        p_rows: [
          row(1, { system_type: "hybrid" }),
          row(2, {}),
          row(3, {
            plan_type: "custom",
            plant_capacity: "1 panel",
            current_stage: "plant_commissioning",
            system_type: "on_grid",
          }),
        ] as never,
        p_default_coordinator: PRIYA,
        p_skip_existing: true,
      }),
      "import_projects",
    );
    for (const r of results) if (r.work_order_id) fx.trackWorkOrder(r.work_order_id);

    const [typed, plain, custom] = results;
    expect(typed.status).toBe("imported");
    expect((await saleOf(typed.work_order_id!)).system_type).toBe("hybrid");
    expect(await projectType(typed.work_order_id!)).toBe("hybrid");
    expect(plain.status).toBe("imported");
    expect((await saleOf(plain.work_order_id!)).system_type).toBeNull();
    expect(custom).toMatchObject({ status: "failed", message: "A custom plan has no system type" });
  });
});
