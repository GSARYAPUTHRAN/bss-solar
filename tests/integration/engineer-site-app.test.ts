import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serviceClient, signedInAs, USERS, type SeedUser } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * Everything the engineer needs (design D13), through the app's own
 * repositories against the real database, as each viewer: a ticket's site
 * (kind, installer, start date, map pin) for a BSS project and a service-only
 * plant; the site's earlier visits for the desk, the sale's coordinator and
 * the engineer on the ticket; a missing brand recorded from the ticket — never
 * over one on record, in the spelling on record; the sale's map pin saved,
 * kept, cleared and checked.
 *
 * tests/integration/search-views.test.ts and service-plants.test.ts pin the
 * views and functions themselves.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import { ticketsRepository } from "@/server/data/tickets.repository";
import { workOrdersRepository } from "@/server/data/work-orders.repository";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();
const PIN = `https://maps.app.goo.gl/${RUN.replace(/\W/g, "")}`;

async function as(user: SeedUser): Promise<void> {
  session.current = await signedInAs(user);
}

let workOrderId: string;
let projectId: string;
let plantId: string;
/** The project's tickets: an earlier one Vineeth closed, and Anil's open one. */
let earlierTicket: string;
let projectTicket: string;
let plantTicket: string;

beforeAll(async () => {
  ({ workOrderId, projectId } = await fx.approvedProject({
    workOrder: {
      client_name: `Site App ${RUN}`,
      client_phone: "+91 98470 55555",
      address: `House ${RUN}, Kowdiar`,
      location_url: PIN,
      consumer_number: "1156 777 001",
    },
    project: { panel_brand: "Demo Panels A" },
  }));
  earlierTicket = await fx.ticket({
    project_id: projectId,
    assigned_to: USERS.vineeth.id,
    status: "completed",
    service_date: "2026-06-12",
    nature_of_complaint: `Earlier ${RUN}`,
    defects_found: "Loose MC4 connector",
    action_taken: "Replaced the connector",
    sys_make: "Growatt",
    service_charge: 1500,
  });
  projectTicket = await fx.ticket({
    project_id: projectId,
    assigned_to: USERS.anil.id,
    nature_of_complaint: `Now ${RUN}`,
  });
  plantId = await fx.plant({
    client_name: `Site App Plant ${RUN}`,
    installer: "SunTech Installers",
    installed_on: "2023-05-01",
    inverter_brand: "Demo Inverters X",
  });
  plantTicket = await fx.ticket({
    service_plant_id: plantId,
    assigned_to: USERS.anil.id,
    nature_of_complaint: `Plant ${RUN}`,
  });
});

afterAll(async () => {
  session.current = null;
  await fx.cleanup();
});

describe("a ticket's site", () => {
  it("a BSS project's: installed by BSS, the sale's map pin, not yet commissioned", async () => {
    await as(USERS.supervisor);
    const ticket = await ticketsRepository.byId(projectTicket);
    expect(ticket?.site).toMatchObject({
      client_name: `Site App ${RUN}`,
      site_kind: "project",
      service_plant_id: null,
      installer: "BSS",
      plan_type: "solar",
      location_url: PIN,
      commissioned_on: null,
      panel_brand: "Demo Panels A",
      inverter_brand: null,
    });
  });

  it("a service-only plant's: its installer and when it was installed", async () => {
    await as(USERS.supervisor);
    const ticket = await ticketsRepository.byId(plantTicket);
    expect(ticket?.site).toMatchObject({
      site_kind: "service_plant",
      service_plant_id: plantId,
      installer: "SunTech Installers",
      commissioned_on: "2023-05-01",
      plan_type: null,
      location_url: null,
    });
  });

  it("the same for the engineer on it, from their worklist", async () => {
    await as(USERS.anil);
    const job = await ticketsRepository.engineerTicket(projectTicket);
    expect(job).toMatchObject({
      site_kind: "project",
      installer: "BSS",
      location_url: PIN,
      panel_brand: "Demo Panels A",
      consumer_number: "1156 777 001",
    });
    const plantJob = await ticketsRepository.engineerTicket(plantTicket);
    expect(plantJob).toMatchObject({ installer: "SunTech Installers", commissioned_on: "2023-05-01" });
  });
});

describe("the site's earlier visits", () => {
  for (const [who, user] of [
    ["the desk", USERS.supervisor],
    ["the sale's coordinator", USERS.rahul],
    ["the engineer on the ticket", USERS.anil],
  ] as const) {
    it(`reach ${who}: what was found and done, by whom — no charges`, async () => {
      await as(user);
      const visits = await ticketsRepository.siteHistory(projectTicket);
      expect(visits.map((v) => v.id)).toEqual([earlierTicket]);
      expect(visits[0]).toMatchObject({
        status: "completed",
        service_date: "2026-06-12",
        defects_found: "Loose MC4 connector",
        action_taken: "Replaced the connector",
        engineer_name: expect.any(String),
        sys_make: "Growatt",
      });
      expect(visits[0]).not.toHaveProperty("service_charge");
    });
  }

  it("are none for a plant's first ticket", async () => {
    await as(USERS.anil);
    expect(await ticketsRepository.siteHistory(plantTicket)).toEqual([]);
  });

  it("are none to an engineer the ticket is not assigned to — even one who made a visit", async () => {
    await as(USERS.vineeth);
    expect(await ticketsRepository.siteHistory(projectTicket)).toEqual([]);
  });
});

describe("a missing brand, recorded from the ticket", () => {
  it("fills only what is missing, in the spelling on record", async () => {
    await as(USERS.anil);
    expect(
      await ticketsRepository.fillSiteEquipment(plantTicket, {
        panel: "  demo panels a ",
        inverter: "Another Inverter",
      }),
    ).toEqual({
      brands: { panel_brand: "Demo Panels A", inverter_brand: "Demo Inverters X" },
      error: null,
    });
    const plant = must(
      await svc.from("service_plants").select("panel_brand, inverter_brand").eq("id", plantId).single(),
      "plant",
    );
    expect(plant).toEqual({ panel_brand: "Demo Panels A", inverter_brand: "Demo Inverters X" });
  });

  it("is refused to a coordinator, in the database's words", async () => {
    await as(USERS.rahul);
    const { brands, error } = await ticketsRepository.fillSiteEquipment(projectTicket, {
      panel: null,
      inverter: "Growatt",
    });
    expect(brands).toBeNull();
    expect(error).toMatch(/record the plant.s brands/i);
    const project = must(
      await svc.from("projects").select("inverter_brand").eq("id", projectId).single(),
      "project",
    );
    expect(project.inverter_brand).toBeNull();
  });
});

describe("the sale's map pin", () => {
  async function stored(): Promise<string | null> {
    return must(
      await svc.from("work_orders").select("location_url").eq("id", workOrderId).single(),
      "work order",
    ).location_url;
  }

  async function patch(location: { location_url?: string | null }) {
    const wo = await workOrdersRepository.byId(workOrderId);
    expect(wo).not.toBeNull();
    return workOrdersRepository.update(workOrderId, {
      client_name: wo!.client_name,
      client_phone: wo!.client_phone,
      address: wo!.address,
      plan_type: wo!.plan_type,
      plant_capacity: wo!.plant_capacity,
      advance_amount: wo!.advance_amount ?? 0,
      advance_method: wo!.advance_method,
      advance_paid_on: wo!.advance_paid_on,
      advance_reference: wo!.advance_reference,
      total_cost: wo!.total_cost,
      order_date: wo!.order_date,
      consumer_number: wo!.consumer_number,
      notes: wo!.notes,
      kseb_section: wo!.kseb_section,
      financing_type: wo!.financing_type,
      loan_bank_name: wo!.loan_bank_name,
      feasibility_date: wo!.feasibility_date,
      ...location,
    });
  }

  it("is read with the sale", async () => {
    await as(USERS.admin);
    expect((await workOrdersRepository.byId(workOrderId))?.location_url).toBe(PIN);
  });

  it("is kept by an edit from a form without the field, changed and cleared by one with it", async () => {
    await as(USERS.admin);
    expect(await patch({})).toEqual({ error: null });
    expect(await stored()).toBe(PIN);

    const moved = `${PIN}x`;
    expect(await patch({ location_url: moved })).toEqual({ error: null });
    expect(await stored()).toBe(moved);

    expect(await patch({ location_url: null })).toEqual({ error: null });
    expect(await stored()).toBeNull();
  });

  it("is refused by the database unless it is an https link", async () => {
    await as(USERS.admin);
    const { error } = await patch({ location_url: "javascript:alert(1)" });
    expect(error).toMatch(/location_url/);
    expect(await stored()).toBeNull();
  });
});
