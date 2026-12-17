import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The tickets repository against a fake supabase client that records each
 * call: a delete RLS refused, or of a ticket already gone, removes no row
 * without raising — it must say so rather than claim "Ticket deleted." — and
 * what the desk's, a coordinator's and an engineer's searches become.
 */

type Call = [string, ...unknown[]];

let recorded: Call[];
let result: { data: unknown; count?: number; error: { message: string } | null };

/** A thenable builder: every method is recorded and chains; awaiting resolves. */
function builder(first: Call) {
  recorded.push(first);
  const proxy: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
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
      delete: () => builder(["delete", table]),
      update: (values: unknown) => builder(["update", table, values]),
      select: (columns: string, options?: unknown) =>
        builder(["select", table, columns, options]),
    }),
    rpc: (fn: string, args?: unknown, options?: unknown) => builder(["rpc", fn, args, options]),
  })),
}));

import { SITE_OPTIONS_LIMIT, ticketsRepository, toSiteOption } from "./tickets.repository";
import type { PageParams } from "@/lib/pagination";

const PARAMS: PageParams = {
  page: 1,
  pageSize: 10,
  q: "",
  sort: null,
  dir: "desc",
  filters: {},
};

/** The `or()` filter of the rows query, split into its conditions, or null. */
function searchedWith(): string[] | null {
  const or = recorded.find(([name]) => name === "or");
  return or ? String(or[1]).split(",") : null;
}

beforeEach(() => {
  recorded = [];
  result = { data: [], error: null };
});

describe("ticketsRepository.remove", () => {
  it("deletes that ticket and reports the project it was on", async () => {
    result = { data: [{ id: "t1", project_id: "p1", service_plant_id: null }], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: "p1",
      servicePlantId: null,
      error: null,
    });
    expect(recorded).toEqual([
      ["delete", "service_tickets"],
      ["eq", "id", "t1"],
      ["select", "id, project_id, service_plant_id"],
    ]);
  });

  it("reports the service-only plant a plant's ticket was on", async () => {
    result = { data: [{ id: "t1", project_id: null, service_plant_id: "sp1" }], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      servicePlantId: "sp1",
      error: null,
    });
  });

  it("reports no site for a ticket that had none", async () => {
    result = { data: [{ id: "t1", project_id: null, service_plant_id: null }], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      servicePlantId: null,
      error: null,
    });
  });

  it("says so when no row went — already deleted, or not the caller's to delete", async () => {
    result = { data: [], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      servicePlantId: null,
      error: "That ticket was already deleted.",
    });
    result = { data: null, error: null };
    expect((await ticketsRepository.remove("t1")).error).toBe("That ticket was already deleted.");
  });

  it("passes the database's error on", async () => {
    result = { data: null, error: { message: "permission denied" } };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      servicePlantId: null,
      error: "permission denied",
    });
  });
});

const SITE_ROW = {
  kind: "service_plant",
  id: "sp1",
  client_name: "Babu Raj",
  client_phone: "9847098765",
  address: "Pattom",
  consumer_number: "11456 7890-1234",
  kseb_section: "Pattom",
  plant_capacity: "5kW",
  cancellation: null,
  is_completed: true,
  open_tickets: 1,
  open_ticket_no: "BSS-2606-1007",
};

describe("toSiteOption", () => {
  it("reads a row of the site view", () => {
    expect(toSiteOption(SITE_ROW)).toEqual(SITE_ROW);
  });

  it("drops a row it cannot use, and names one with no client", () => {
    expect(toSiteOption({ ...SITE_ROW, id: null })).toBeNull();
    expect(toSiteOption({ ...SITE_ROW, kind: "warehouse" })).toBeNull();
    expect(toSiteOption({ ...SITE_ROW, client_name: " " })?.client_name).toBe("Plant");
    expect(
      toSiteOption({ ...SITE_ROW, kind: "project", client_name: null })?.client_name,
    ).toBe("Project");
    expect(
      toSiteOption({ ...SITE_ROW, open_tickets: null, is_completed: null }),
    ).toMatchObject({ open_tickets: 0, is_completed: false });
  });
});

describe("ticketsRepository.siteOptions", () => {
  it("lists the caller's sites by client name, up to the most PostgREST answers", async () => {
    result = { data: [SITE_ROW, { ...SITE_ROW, id: null }], error: null };
    expect(await ticketsRepository.siteOptions()).toEqual({
      sites: [SITE_ROW],
      truncated: false,
    });
    expect(recorded[0]).toEqual([
      "select",
      "ticket_site_options",
      expect.stringContaining("consumer_number"),
      undefined,
    ]);
    expect(recorded.slice(1)).toEqual([
      ["order", "client_name", { ascending: true }],
      ["order", "id", { ascending: true }],
      ["limit", SITE_OPTIONS_LIMIT],
    ]);
  });

  it("says when the list was cut at the limit", async () => {
    result = {
      data: Array.from({ length: SITE_OPTIONS_LIMIT }, (_, i) => ({ ...SITE_ROW, id: `sp${i}` })),
      error: null,
    };
    const { sites, truncated } = await ticketsRepository.siteOptions();
    expect(sites).toHaveLength(SITE_OPTIONS_LIMIT);
    expect(truncated).toBe(true);
  });

  it("throws on a failed read rather than offer an empty list", async () => {
    result = { data: null, error: { message: "permission denied" } };
    await expect(ticketsRepository.siteOptions()).rejects.toThrow(
      "Could not load the clients and plants: permission denied",
    );
  });
});

describe("ticketsRepository.siteOption", () => {
  it("looks one site up by its kind and id", async () => {
    result = { data: SITE_ROW, error: null };
    expect(await ticketsRepository.siteOption({ kind: "service_plant", id: "sp1" })).toEqual(
      SITE_ROW,
    );
    expect(recorded.slice(1)).toEqual([
      ["eq", "kind", "service_plant"],
      ["eq", "id", "sp1"],
      ["maybeSingle"],
    ]);
  });

  it("is null for a site the caller may not raise a ticket for, or one that is gone", async () => {
    result = { data: null, error: null };
    expect(await ticketsRepository.siteOption({ kind: "project", id: "p-other" })).toBeNull();
  });
});

describe("ticketsRepository.sitesWithConsumerKey", () => {
  it("finds the sites with a consumer number as compared", async () => {
    result = { data: [SITE_ROW], error: null };
    expect(await ticketsRepository.sitesWithConsumerKey("1145678901234")).toEqual([SITE_ROW]);
    expect(recorded[1]).toEqual(["eq", "consumer_key", "1145678901234"]);
  });

  it("throws on a failed read", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(ticketsRepository.sitesWithConsumerKey("1")).rejects.toThrow(
      "Could not check the consumer number: boom",
    );
  });
});

describe("ticketsRepository.moveToSite", () => {
  it("puts the ticket on the plant, off its project", async () => {
    result = { data: [{ id: "t1" }], error: null };
    expect(
      await ticketsRepository.moveToSite("t1", { kind: "service_plant", id: "sp1" }),
    ).toEqual({ error: null });
    expect(recorded).toEqual([
      ["update", "service_tickets", { project_id: null, service_plant_id: "sp1" }],
      ["eq", "id", "t1"],
      ["select", "id"],
    ]);
  });

  it("puts it on a project, off its plant", async () => {
    result = { data: [{ id: "t1" }], error: null };
    await ticketsRepository.moveToSite("t1", { kind: "project", id: "p1" });
    expect(recorded[0]).toEqual([
      "update",
      "service_tickets",
      { project_id: "p1", service_plant_id: null },
    ]);
  });

  it("says so when no row changed, and passes a refusal on", async () => {
    result = { data: [], error: null };
    expect(
      (await ticketsRepository.moveToSite("t1", { kind: "project", id: "p1" })).error,
    ).toBe("This ticket no longer exists, or you no longer have access to it.");
    result = { data: null, error: { message: "permission denied" } };
    expect(
      (await ticketsRepository.moveToSite("t1", { kind: "project", id: "p1" })).error,
    ).toBe("permission denied");
  });
});

describe("ticketsRepository.page — search", () => {
  beforeEach(() => {
    result = { data: [], count: 0, error: null };
  });

  it("searches the ticket no., client, phone, address and consumer number as typed", async () => {
    await ticketsRepository.page({ ...PARAMS, q: "Anand" });
    expect(recorded[0]).toEqual([
      "select",
      "service_tickets_list",
      "*",
      { count: "exact", head: false },
    ]);
    expect(searchedWith()).toEqual([
      "ticket_no.ilike.%Anand%",
      "client_name.ilike.%Anand%",
      "client_phone.ilike.%Anand%",
      "address.ilike.%Anand%",
      "consumer_number.ilike.%Anand%",
    ]);
  });

  it("finds a caller by a consumer number or phone typed any which way", async () => {
    await ticketsRepository.page({ ...PARAMS, q: "11456 7890-1234" });
    expect(searchedWith()).toContain("consumer_key.like.%1145678901234%");
    recorded = [];
    await ticketsRepository.page({ ...PARAMS, q: "+91 98470 11111" });
    expect(searchedWith()).toContain("client_phone_digits.like.%9847011111%");
  });

  it("searches a coordinator's list the same way, without the charges", async () => {
    await ticketsRepository.page({ ...PARAMS, q: "98470 11111" }, { withCharges: false });
    const [, , columns] = recorded[0];
    expect(columns).not.toContain("total");
    expect(searchedWith()).toContain("client_phone_digits.like.%9847011111%");
  });

  it("searches nothing for an empty or unsafe-only search", async () => {
    await ticketsRepository.page({ ...PARAMS, q: " ( ) " });
    expect(searchedWith()).toBeNull();
  });
});

describe("ticketsRepository.pageForEngineer — search", () => {
  beforeEach(() => {
    result = { data: [], count: 0, error: null };
  });

  it("searches the engineer's own tickets the same way, through engineer_tickets()", async () => {
    await ticketsRepository.pageForEngineer({ ...PARAMS, q: "1156 30-4/012.5" }, ["open"]);
    expect(recorded[0]).toEqual([
      "rpc",
      "engineer_tickets",
      {},
      { count: "exact", head: false },
    ]);
    expect(searchedWith()).toEqual([
      "ticket_no.ilike.%1156 30-4/012.5%",
      "client_name.ilike.%1156 30-4/012.5%",
      "client_phone.ilike.%1156 30-4/012.5%",
      "address.ilike.%1156 30-4/012.5%",
      "consumer_number.ilike.%1156 30-4/012.5%",
      "consumer_key.like.%11563040125%",
      "client_phone_digits.like.%11563040125%",
    ]);
    // The scope still applies.
    expect(recorded).toContainEqual(["in", "status", ["open"]]);
  });

  it("searches nothing without a search", async () => {
    await ticketsRepository.pageForEngineer(PARAMS);
    expect(searchedWith()).toBeNull();
  });
});
