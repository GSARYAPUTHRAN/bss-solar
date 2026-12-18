import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { randomInt } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serviceClient, signedInAs, USERS, type SeedUser } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";

/**
 * Service-only plants through the app's own repositories against the real
 * database, as each viewer (the request's client swapped in for the cookie
 * one): the desk records, finds, edits and raises tickets for a plant; the
 * ticket form's site list is scoped by role; a consumer number clash comes
 * back in words; a ticket moves between sites; a plant with tickets keeps
 * them; only DELETE_ROLES delete one, and the delete is logged; the Services
 * report tells a plant's visit from a project's.
 *
 * tests/integration/service-plants.test.ts pins the tables, views and guards
 * themselves.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import {
  PLANT_ALREADY_DELETED,
  PLANT_DUPLICATE_CONSUMER,
  PLANT_HAS_TICKETS,
  PLANT_NOT_ALLOWED,
  servicePlantsRepository,
} from "@/server/data/service-plants.repository";
import { serviceReportRepository } from "@/server/data/service-report.repository";
import { ticketsRepository } from "@/server/data/tickets.repository";
import { normaliseConsumerNumber } from "@/lib/domain/duplicate-sales";
import { plantFromForm } from "@/server/service-plants";
import type { PageParams } from "@/lib/pagination";
import type { ServicePlantInput } from "@/server/forms/service-plant";

const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10)).join("");

/** This run's consumer numbers: a plant's, and a live sale's. */
const PLANT_KEY = `1159${digits(9)}`;
const PLANT_CONSUMER = `${PLANT_KEY.slice(0, 5)} ${PLANT_KEY.slice(5, 9)}-${PLANT_KEY.slice(9)}`;
const SALE_KEY = `1158${digits(9)}`;
const PLANT_MOBILE = `9${digits(9)}`;

/** Seeded project P1 — Anand Kumar (Rahul's sale). */
const ANAND_PROJECT = "20000000-0000-0000-0000-000000000001";

function input(over: Partial<ServicePlantInput> = {}): ServicePlantInput {
  return {
    ...NO_PLANT_DETAILS,
    client_name: `App Plant ${RUN}`,
    client_phone: `+91 ${PLANT_MOBILE}`,
    address: `House ${RUN}, Pattom`,
    location_url: null,
    consumer_number: PLANT_CONSUMER,
    kseb_section: "Pattom",
    plant_capacity: "5kW",
    panel_brand: null,
    inverter_brand: null,
    installer: "SunTech Installers",
    installed_on: null,
    notes: null,
    ...over,
  };
}

function params(q: string, over: Partial<PageParams> = {}): PageParams {
  return { page: 1, pageSize: 100, q, sort: null, dir: "desc", filters: {}, ...over };
}

async function as(user: SeedUser): Promise<void> {
  session.current = await signedInAs(user);
}

let plantId: string;
let saleProjectId: string;

beforeAll(async () => {
  ({ projectId: saleProjectId } = await fx.approvedProject({
    workOrder: { client_name: `App Sale ${RUN}`, consumer_number: SALE_KEY },
  }));
  await as(USERS.supervisor);
  const created = await servicePlantsRepository.create(input());
  expect(created.error).toBeNull();
  plantId = created.id!;
  fx.trackPlant(plantId);
});

afterAll(async () => {
  session.current = null;
  await fx.cleanup();
});

describe("the desk records and finds a plant", () => {
  it("a supervisor's plant is listed and found by its consumer number however it is typed", async () => {
    await as(USERS.supervisor);
    for (const q of [PLANT_KEY, `${PLANT_KEY.slice(0, 4)}-${PLANT_KEY.slice(4)}`, PLANT_MOBILE]) {
      const { rows } = await servicePlantsRepository.page(params(q));
      expect(rows.map((r) => r.id)).toEqual([plantId]);
    }
    const plant = await servicePlantsRepository.byId(plantId);
    expect(plant).toMatchObject({
      client_name: `App Plant ${RUN}`,
      created_by: USERS.supervisor.id,
      tickets_total: 0,
      open_tickets: 0,
    });
  });

  it("the office edits it", async () => {
    await as(USERS.admin);
    expect(await servicePlantsRepository.update(plantId, input({ plant_capacity: "6kW" }))).toEqual({
      error: null,
    });
    expect((await servicePlantsRepository.byId(plantId))?.plant_capacity).toBe("6kW");
  });

  it("a coordinator sees no plant and cannot record one", async () => {
    await as(USERS.rahul);
    expect((await servicePlantsRepository.page(params(PLANT_KEY))).total).toBe(0);
    expect(await servicePlantsRepository.byId(plantId)).toBeNull();
    expect(
      await servicePlantsRepository.create(input({ consumer_number: null, client_name: `Nope ${RUN}` })),
    ).toEqual({ id: null, error: PLANT_NOT_ALLOWED });
  });

  it("refuses a second plant with the same consumer number, in words", async () => {
    await as(USERS.admin);
    expect(
      await servicePlantsRepository.create(
        input({ client_name: `Twin ${RUN}`, consumer_number: PLANT_KEY }),
      ),
    ).toEqual({ id: null, error: PLANT_DUPLICATE_CONSUMER });
  });

  it("refuses a live sale's consumer number with the guard's own words", async () => {
    await as(USERS.admin);
    const { id, error } = await servicePlantsRepository.create(
      input({ client_name: `Clash ${RUN}`, consumer_number: SALE_KEY }),
    );
    if (id) fx.trackPlant(id);
    expect(id).toBeNull();
    expect(error).toMatch(/belongs to a BSS project/i);
  });
});

describe("the ticket form's sites", () => {
  it("the desk's list has the plant, a coordinator's only their own projects", async () => {
    await as(USERS.supervisor);
    const desk = await ticketsRepository.siteOptions();
    expect(desk.sites.some((s) => s.kind === "service_plant" && s.id === plantId)).toBe(true);
    expect(desk.sites.some((s) => s.kind === "project" && s.id === ANAND_PROJECT)).toBe(true);

    await as(USERS.rahul);
    const own = await ticketsRepository.siteOptions();
    expect(own.sites.every((s) => s.kind === "project")).toBe(true);
    expect(own.sites.some((s) => s.id === ANAND_PROJECT)).toBe(true);
    expect(await ticketsRepository.siteOption({ kind: "service_plant", id: plantId })).toBeNull();
    expect(await ticketsRepository.siteOption({ kind: "project", id: ANAND_PROJECT })).toMatchObject({
      kind: "project",
      id: ANAND_PROJECT,
    });
  });

  it("another coordinator's client is not theirs to raise a ticket for", async () => {
    await as(USERS.priya);
    expect(await ticketsRepository.siteOption({ kind: "project", id: ANAND_PROJECT })).toBeNull();
  });

  it("finds the sites with a consumer number, for the plant form's check", async () => {
    await as(USERS.supervisor);
    const sale = await ticketsRepository.sitesWithConsumerKey(normaliseConsumerNumber(SALE_KEY)!);
    expect(sale.map((s) => [s.kind, s.id])).toEqual([["project", saleProjectId]]);
    const plant = await ticketsRepository.sitesWithConsumerKey(PLANT_KEY);
    expect(plant.map((s) => [s.kind, s.id])).toEqual([["service_plant", plantId]]);
  });
});

describe("a sale's imported consumer number field", () => {
  it("is searched number by number: trailing commas, or two connections in one field", async () => {
    const padded = `1157${digits(9)}`;
    const pair = [`1156${digits(9)}`, `1155${digits(9)}`];
    const { projectId: paddedProject } = await fx.approvedProject({
      workOrder: { client_name: `Padded ${RUN}`, consumer_number: `${padded},,,,,` },
    });
    const { projectId: pairProject } = await fx.approvedProject({
      workOrder: { client_name: `Pair ${RUN}`, consumer_number: pair.join(", ") },
    });
    await as(USERS.supervisor);
    expect((await ticketsRepository.sitesWithConsumerKey(padded)).map((s) => s.id)).toEqual([
      paddedProject,
    ]);
    for (const number of pair) {
      expect((await ticketsRepository.sitesWithConsumerKey(number)).map((s) => s.id)).toEqual([
        pairProject,
      ]);
    }
    // Part of a number is not the number.
    expect(await ticketsRepository.sitesWithConsumerKey(padded.slice(1))).toEqual([]);

    // So the plant form names the sale, before the database refuses it too.
    const form = new FormData();
    form.set("client_name", `Clash ${RUN}`);
    form.set("consumer_number", `${padded.slice(0, 4)} ${padded.slice(4)}`);
    form.set("installer_choice", "unknown");
    expect(await plantFromForm(form)).toEqual({
      ok: false,
      error: `This consumer number belongs to Padded ${RUN}, a BSS project — raise the ticket on that project instead.`,
    });
  });
});

describe("a plant's tickets", () => {
  let ticketId: string;

  beforeAll(async () => {
    await as(USERS.supervisor);
    const { id, error } = await ticketsRepository.create({
      project_id: null,
      service_plant_id: plantId,
      ticket_type: "adhoc",
      status: "open",
      assigned_to: USERS.anil.id,
      scheduled_date: null,
      nature_of_complaint: `No output ${RUN}`,
      created_by: USERS.supervisor.id,
    });
    expect(error).toBeNull();
    ticketId = id!;
    fx.trackTicket(ticketId);
  });

  it("are the plant's history, with what was reported", async () => {
    await as(USERS.supervisor);
    const history = await servicePlantsRepository.tickets(plantId);
    expect(history.map((t) => t.id)).toEqual([ticketId]);
    expect(history[0]).toMatchObject({
      nature_of_complaint: `No output ${RUN}`,
      status: "open",
      assignee_name: expect.any(String),
    });
    expect(await servicePlantsRepository.byId(plantId)).toMatchObject({
      tickets_total: 1,
      open_tickets: 1,
    });
    const summary = await ticketsRepository.summary(ticketId);
    expect(summary).toMatchObject({ service_plant_id: plantId, project_id: null });
  });

  it("the Services report reads it as a service-only plant's, with its consumer number", async () => {
    await as(USERS.admin);
    const fact = (await serviceReportRepository.tickets()).find((t) => t.id === ticketId);
    expect(fact).toMatchObject({
      siteKind: "service_plant",
      projectId: null,
      consumerNumber: PLANT_CONSUMER,
      clientName: `App Plant ${RUN}`,
    });
  });

  it("keep the plant from being deleted", async () => {
    await as(USERS.admin);
    expect(await servicePlantsRepository.remove(plantId)).toEqual({ error: PLANT_HAS_TICKETS });
  });

  it("move to another site and back, the desk only", async () => {
    await as(USERS.rahul);
    expect((await ticketsRepository.moveToSite(ticketId, { kind: "project", id: ANAND_PROJECT })).error).not.toBeNull();

    await as(USERS.supervisor);
    expect(
      await ticketsRepository.moveToSite(ticketId, { kind: "project", id: saleProjectId }),
    ).toEqual({ error: null });
    expect(await ticketsRepository.summary(ticketId)).toMatchObject({
      project_id: saleProjectId,
      service_plant_id: null,
    });
    expect(
      await ticketsRepository.moveToSite(ticketId, { kind: "service_plant", id: plantId }),
    ).toEqual({ error: null });
    expect(await ticketsRepository.summary(ticketId)).toMatchObject({
      project_id: null,
      service_plant_id: plantId,
    });
  });
});

describe("deleting a plant", () => {
  it("is DELETE_ROLES': a supervisor's delete removes nothing; the office's is logged", async () => {
    await as(USERS.admin);
    const { id } = await servicePlantsRepository.create(
      input({ client_name: `Mistake ${RUN}`, consumer_number: null, client_phone: `9${digits(9)}` }),
    );
    fx.trackPlant(id!);

    await as(USERS.supervisor);
    expect(await servicePlantsRepository.remove(id!)).toEqual({ error: PLANT_ALREADY_DELETED });
    expect(await servicePlantsRepository.byId(id!)).not.toBeNull();

    await as(USERS.admin);
    expect(await servicePlantsRepository.remove(id!)).toEqual({ error: null });
    expect(await servicePlantsRepository.byId(id!)).toBeNull();
    const logged = must(
      await svc
        .from("deleted_records")
        .select("table_name, snapshot")
        .eq("record_id", id!),
      "deletion log",
    );
    expect(logged).toEqual([
      expect.objectContaining({
        table_name: "service_plants",
        snapshot: expect.objectContaining({ client_name: `Mistake ${RUN}` }),
      }),
    ]);
  });
});
