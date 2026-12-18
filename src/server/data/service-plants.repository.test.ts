import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The service-only plants repository against a fake supabase client that
 * records each call: what the list's search, filter and sort become, how a
 * write that reached no row or that the database refused is reported, and how
 * a plant's tickets are put together.
 */

type Call = [string, ...unknown[]];

let recorded: Call[];
/** Answers in order, one per awaited query; the last repeats. */
let results: { data: unknown; count?: number | null; error: { code?: string; message: string } | null }[];

function builder(first: Call) {
  recorded.push(first);
  const proxy: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          const result = results.length > 1 ? results.shift()! : results[0];
          return (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
        }
        return (...args: unknown[]) => {
          recorded.push([String(prop), ...args]);
          return proxy;
        };
      },
    },
  );
  return proxy;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) => ({
      select: (columns: string, options?: unknown) => builder(["select", table, columns, options]),
      insert: (values: unknown) => builder(["insert", table, values]),
      update: (values: unknown) => builder(["update", table, values]),
      delete: () => builder(["delete", table]),
    }),
  })),
}));

import {
  PLANT_ALREADY_DELETED,
  PLANT_DUPLICATE_CONSUMER,
  PLANT_HAS_TICKETS,
  PLANT_NOT_ALLOWED,
  PLANT_NOT_FOUND,
  plantWriteError,
  servicePlantsRepository,
} from "./service-plants.repository";
import type { PageParams } from "@/lib/pagination";
import type { ServicePlantInput } from "@/server/forms/service-plant";

const PARAMS: PageParams = { page: 1, pageSize: 25, q: "", sort: null, dir: "desc", filters: {} };

const INPUT: ServicePlantInput = {
  ...NO_PLANT_DETAILS,
  client_name: "Babu Raj",
  client_phone: "9847098765",
  address: null,
  location_url: null,
  consumer_number: "11456 7890-1234",
  kseb_section: null,
  plant_capacity: "5kW",
  panel_brand: null,
  inverter_brand: null,
  installer: "SunTech Installers",
  installed_on: null,
  notes: null,
};

function callsOf(name: string) {
  return recorded.filter(([call]) => call === name);
}

beforeEach(() => {
  recorded = [];
  results = [{ data: [], count: 0, error: null }];
});

describe("servicePlantsRepository.page", () => {
  it("reads the list view, newest first, unique id last", async () => {
    results = [{ data: [{ id: "sp1", client_name: "Babu Raj", tickets_total: null, open_tickets: 2 }], count: 1, error: null }];
    const page = await servicePlantsRepository.page(PARAMS);
    expect(recorded[0]).toEqual([
      "select",
      "service_plants_list",
      expect.stringContaining("open_ticket_no"),
      { count: "exact", head: false },
    ]);
    expect(callsOf("order")).toEqual([
      ["order", "created_at", { ascending: false, nullsFirst: false }],
      ["order", "id", { ascending: true }],
    ]);
    expect(callsOf("range")).toEqual([["range", 0, 24]]);
    // Counts arrive as null for a plant with no tickets: read as zero.
    expect(page.rows[0]).toMatchObject({ tickets_total: 0, open_tickets: 2 });
    expect(page.total).toBe(1);
  });

  it("searches name, phone, address and consumer number — a number however it was typed", async () => {
    await servicePlantsRepository.page({ ...PARAMS, q: "11456 7890-1234" });
    const or = String(callsOf("or")[0][1]).split(",");
    expect(or).toContain("consumer_digits.like.%1145678901234%");
    expect(or).toContain("client_name.ilike.%11456 7890-1234%");
  });

  it("filters to plants with an open ticket, or with none yet", async () => {
    await servicePlantsRepository.page({ ...PARAMS, filters: { tickets: "open" } });
    expect(callsOf("gt")).toEqual([["gt", "open_tickets", 0]]);
    recorded = [];
    await servicePlantsRepository.page({ ...PARAMS, filters: { tickets: "none" } });
    expect(callsOf("eq")).toEqual([["eq", "tickets_total", 0]]);
  });

  it("sorts by the columns it knows, and falls back to newest for any other", async () => {
    await servicePlantsRepository.page({ ...PARAMS, sort: "client_name", dir: "asc" });
    expect(callsOf("order")[0]).toEqual(["order", "client_name", { ascending: true, nullsFirst: false }]);
    recorded = [];
    await servicePlantsRepository.page({ ...PARAMS, sort: "notes" });
    expect(callsOf("order")[0][1]).toBe("created_at");
  });

  it("throws on a failed read", async () => {
    results = [{ data: null, count: null, error: { message: "permission denied" } }];
    await expect(servicePlantsRepository.page(PARAMS)).rejects.toThrow(/permission denied/);
  });
});

describe("servicePlantsRepository.byId", () => {
  it("reads one plant, or null when it is not the caller's to read", async () => {
    results = [{ data: { id: "sp1", client_name: "Babu Raj", tickets_total: 3, open_tickets: null }, error: null }];
    expect(await servicePlantsRepository.byId("sp1")).toMatchObject({
      id: "sp1",
      tickets_total: 3,
      open_tickets: 0,
    });
    expect(callsOf("eq")).toEqual([["eq", "id", "sp1"]]);
    results = [{ data: null, error: null }];
    expect(await servicePlantsRepository.byId("sp-gone")).toBeNull();
  });
});

describe("writing a plant", () => {
  it("records one and answers its id", async () => {
    results = [{ data: { id: "sp9" }, error: null }];
    expect(await servicePlantsRepository.create(INPUT)).toEqual({ id: "sp9", error: null });
    expect(recorded[0]).toEqual(["insert", "service_plants", INPUT]);
  });

  it("puts the database's refusal of a new plant in words", async () => {
    results = [
      {
        data: null,
        error: {
          code: "23505",
          message: 'duplicate key value violates unique constraint "uniq_service_plants_consumer_key"',
        },
      },
    ];
    expect(await servicePlantsRepository.create(INPUT)).toEqual({
      id: null,
      error: PLANT_DUPLICATE_CONSUMER,
    });
  });

  it("changes one, and says so when no row changed", async () => {
    results = [{ data: [{ id: "sp1" }], error: null }];
    expect(await servicePlantsRepository.update("sp1", INPUT)).toEqual({ error: null });
    expect(recorded).toEqual([
      ["update", "service_plants", INPUT],
      ["eq", "id", "sp1"],
      ["select", "id"],
    ]);
    results = [{ data: [], error: null }];
    expect(await servicePlantsRepository.update("sp1", INPUT)).toEqual({ error: PLANT_NOT_FOUND });
  });

  it("deletes one, and says so when it was already gone", async () => {
    results = [{ data: [{ id: "sp1" }], error: null }];
    expect(await servicePlantsRepository.remove("sp1")).toEqual({ error: null });
    expect(recorded[0]).toEqual(["delete", "service_plants"]);
    results = [{ data: [], error: null }];
    expect(await servicePlantsRepository.remove("sp1")).toEqual({ error: PLANT_ALREADY_DELETED });
  });

  it("will not delete a plant with tickets: its history stays", async () => {
    results = [{ data: null, error: { code: "23503", message: "violates foreign key constraint" } }];
    expect(await servicePlantsRepository.remove("sp1")).toEqual({ error: PLANT_HAS_TICKETS });
  });
});

describe("plantWriteError", () => {
  it("passes the guard's own plain message on", () => {
    const message = "This consumer number belongs to a BSS project: raise the ticket on that project";
    expect(plantWriteError({ code: "23505", message })).toBe(message);
  });

  it("puts each refusal in words", () => {
    expect(plantWriteError({ code: "42501", message: "new row violates row-level security" })).toBe(
      PLANT_NOT_ALLOWED,
    );
    expect(
      plantWriteError({ code: "23514", message: 'violates check constraint "service_plants_reachable"' }),
    ).toMatch(/consumer number or a phone number/);
    expect(
      plantWriteError({
        code: "23514",
        message: 'violates check constraint "service_plants_location_url_https"',
      }),
    ).toMatch(/starts with https/);
    expect(plantWriteError({ message: "connection reset" })).toBe("connection reset");
  });
});

describe("servicePlantsRepository.tickets", () => {
  it("lists the plant's tickets newest first, with what was reported, found and done", async () => {
    results = [
      {
        data: [
          {
            id: "t2",
            ticket_no: "BSS-2606-1011",
            ticket_type: "adhoc",
            status: "open",
            scheduled_date: null,
            service_date: null,
            total: null,
            created_at: "2026-06-12T04:30:00Z",
            closed_at: null,
            assignee_name: null,
          },
          {
            id: "t1",
            ticket_no: "BSS-2606-1006",
            ticket_type: "adhoc",
            status: "completed",
            scheduled_date: "2026-06-02",
            service_date: "2026-06-02",
            total: "1500.00",
            created_at: "2026-06-01T04:30:00Z",
            closed_at: "2026-06-02T10:00:00Z",
            assignee_name: "Anil",
          },
        ],
        error: null,
      },
      {
        data: [
          { id: "t1", nature_of_complaint: "No output", defects_found: "Tripped MCB", action_taken: "Reset" },
        ],
        error: null,
      },
    ];
    const list = await servicePlantsRepository.tickets("sp1");
    expect(list.map((t) => t.id)).toEqual(["t2", "t1"]);
    expect(list[1]).toMatchObject({
      total: 1500,
      assignee_name: "Anil",
      nature_of_complaint: "No output",
      defects_found: "Tripped MCB",
      action_taken: "Reset",
    });
    expect(list[0]).toMatchObject({ total: null, nature_of_complaint: null });
    expect(callsOf("eq")).toEqual([
      ["eq", "service_plant_id", "sp1"],
      ["eq", "service_plant_id", "sp1"],
    ]);
  });

  it("throws on a failed read rather than show a plant with no history", async () => {
    results = [{ data: null, error: { message: "boom" } }];
    await expect(servicePlantsRepository.tickets("sp1")).rejects.toThrow(
      "Could not load the plant's tickets: boom",
    );
  });
});
