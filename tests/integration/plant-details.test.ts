import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { anonClient, serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * A plant's full details and the picked site's card (migration 20261221120100):
 *   - projects and service_plants carry system type, panel model and count,
 *     inverter model and battery — all optional, checked, and a plant with no
 *     battery holds no battery details;
 *   - service_tickets_list and engineer_tickets() carry them (the project's,
 *     else the plant's);
 *   - ticket_site_card() / ticket_site_tickets(): the desk reads any site, a
 *     coordinator their own projects only, an engineer and anon nothing.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

/** Seeded project P9 — Latha Krishnan, Sneha's client (nobody else's). */
const SNEHA_PROJECT = "20000000-0000-0000-0000-000000000009";

let rahulSale: { workOrderId: string; projectId: string };
let plantId = "";
let plantTicket = "";

beforeAll(async () => {
  rahulSale = await fx.approvedProject({
    workOrder: { client_name: `Details ${RUN}`, plant_capacity: "5kW" },
    project: {
      panel_brand: "Demo Panels A",
      system_type: "hybrid",
      panel_model: "540 Wp",
      panel_count: 10,
      has_battery: true,
      battery_brand: "Exide",
      battery_capacity: "150Ah",
      battery_count: 4,
    },
  });
  plantId = await fx.plant({
    client_name: `Details Plant ${RUN}`,
    system_type: "off_grid",
    inverter_model: "3 kW",
    has_battery: false,
    notes: "Gate behind the temple",
  });
  plantTicket = await fx.ticket({
    service_plant_id: plantId,
    assigned_to: USERS.anil.id,
    nature_of_complaint: `Details ${RUN}: battery low`,
  });
  await fx.ticket({
    project_id: rahulSale.projectId,
    nature_of_complaint: `Details ${RUN}: inverter tripping`,
  });
});

afterAll(async () => {
  await fx.cleanup();
});

describe("the details' checks", () => {
  it("refuses battery details on a plant recorded as having no battery", async () => {
    const result = await svc
      .from("service_plants")
      .update({ battery_brand: "Exide" })
      .eq("id", plantId)
      .select("id");
    expect(result.error).not.toBeNull();
    const project = await svc
      .from("projects")
      .update({ has_battery: false })
      .eq("id", rahulSale.projectId)
      .select("id");
    expect(project.error).not.toBeNull();
  });

  it("refuses an unknown system type, a zero count and an overlong model", async () => {
    for (const values of [
      { system_type: "grid" },
      { panel_count: 0 },
      { inverter_model: "x".repeat(101) },
      { panel_model: "  " },
    ]) {
      const result = await svc.from("service_plants").update(values as never).eq("id", plantId).select("id");
      expect(result.error).not.toBeNull();
    }
  });

  it("leaves older rows as they were: every detail is optional", async () => {
    const id = await fx.plant({ client_name: `Bare Plant ${RUN}` });
    const row = must(
      await svc.from("service_plants").select("system_type, has_battery, panel_count").eq("id", id).single(),
      "bare plant",
    );
    expect(row).toEqual({ system_type: null, has_battery: null, panel_count: null });
  });
});

describe("the ticket views carry the details", () => {
  it("service_tickets_list gives the desk the plant's details", async () => {
    const desk = await signedInAs(USERS.supervisor);
    const row = must(
      await desk
        .from("service_tickets_list")
        .select("system_type, inverter_model, has_battery")
        .eq("id", plantTicket)
        .single(),
      "list row",
    );
    expect(row).toEqual({ system_type: "off_grid", inverter_model: "3 kW", has_battery: false });
  });

  it("engineer_tickets() gives the engineer on the ticket the same", async () => {
    const anil = await signedInAs(USERS.anil);
    const row = must(
      await anil.rpc("engineer_tickets").eq("id", plantTicket).single(),
      "engineer row",
    );
    expect(row).toMatchObject({ system_type: "off_grid", inverter_model: "3 kW", has_battery: false });
  });
});

describe("ticket_site_card() and ticket_site_tickets()", () => {
  it("the office and the service desk read any site in full, with its tickets", async () => {
    for (const user of [USERS.admin, USERS.supervisor]) {
      const db = await signedInAs(user);
      const [project] = must(
        await db.rpc("ticket_site_card", { p_kind: "project", p_id: rahulSale.projectId }),
        "project card",
      );
      expect(project).toMatchObject({
        kind: "project",
        client_name: `Details ${RUN}`,
        system_type: "hybrid",
        panel_count: 10,
        battery_brand: "Exide",
        battery_count: 4,
        installer: "BSS",
      });
      const [plant] = must(
        await db.rpc("ticket_site_card", { p_kind: "service_plant", p_id: plantId }),
        "plant card",
      );
      expect(plant).toMatchObject({ kind: "service_plant", notes: "Gate behind the temple", has_battery: false });
      const tickets = must(
        await db.rpc("ticket_site_tickets", { p_kind: "project", p_id: rahulSale.projectId }),
        "project tickets",
      );
      expect(tickets.map((t) => t.nature_of_complaint)).toContain(`Details ${RUN}: inverter tripping`);
      expect(Object.keys(tickets[0])).not.toContain("total");
    }
  });

  it("a coordinator reads their own client's site only — not another's, nor a plant", async () => {
    const rahul = await signedInAs(USERS.rahul);
    expect(
      must(await rahul.rpc("ticket_site_card", { p_kind: "project", p_id: rahulSale.projectId }), "own"),
    ).toHaveLength(1);
    expect(
      must(await rahul.rpc("ticket_site_card", { p_kind: "project", p_id: SNEHA_PROJECT }), "other"),
    ).toEqual([]);
    expect(
      must(await rahul.rpc("ticket_site_tickets", { p_kind: "project", p_id: SNEHA_PROJECT }), "other's tickets"),
    ).toEqual([]);
    expect(
      must(await rahul.rpc("ticket_site_card", { p_kind: "service_plant", p_id: plantId }), "plant"),
    ).toEqual([]);
  });

  it("an engineer reads no site card this way (their ticket page has its own), anon nothing", async () => {
    const anil = await signedInAs(USERS.anil);
    expect(
      must(await anil.rpc("ticket_site_card", { p_kind: "service_plant", p_id: plantId }), "engineer"),
    ).toEqual([]);
    expect(
      must(await anil.rpc("ticket_site_tickets", { p_kind: "service_plant", p_id: plantId }), "engineer tickets"),
    ).toEqual([]);
    const anon = anonClient();
    expect((await anon.rpc("ticket_site_card", { p_kind: "project", p_id: rahulSale.projectId })).error).not.toBeNull();
    expect((await anon.rpc("ticket_site_tickets", { p_kind: "project", p_id: rahulSale.projectId })).error).not.toBeNull();
  });
});
