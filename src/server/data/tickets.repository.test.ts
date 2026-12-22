import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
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

import {
  SITE_OPTIONS_LIMIT,
  ticketsRepository,
  toSiteOption,
  withSite,
} from "./tickets.repository";
import { SITE_SEARCH } from "@/lib/search";
import type { ServiceTicket } from "@/lib/types";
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
  open_tickets: 1,
  open_ticket_no: "BSS-2606-1007",
  pending_ticket_id: null,
  pending_ticket_no: null,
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
    expect(toSiteOption({ ...SITE_ROW, open_tickets: null })).toMatchObject({ open_tickets: 0 });
  });
});

describe("ticketsRepository.siteOptions", () => {
  it("lists every site the caller may raise a ticket for, by client name, a page at a time", async () => {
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
      ["range", 0, 999],
    ]);
  });

  it("reads on past PostgREST's 1000 rows a request: the client last by name is listed too", async () => {
    // ~1,150 projects in production: the second page holds the clients last by name.
    const pages = [
      Array.from({ length: 1000 }, (_, i) => ({ ...SITE_ROW, id: `sp${i}` })),
      Array.from({ length: 150 }, (_, i) => ({ ...SITE_ROW, id: `sp${1000 + i}`, client_name: "Vijayan" })),
    ];
    let call = 0;
    result = {
      get data() {
        return pages[call++] ?? [];
      },
      error: null,
    } as unknown as typeof result;
    const { sites, truncated } = await ticketsRepository.siteOptions();
    expect(sites).toHaveLength(1150);
    expect(sites.at(-1)?.client_name).toBe("Vijayan");
    expect(truncated).toBe(false);
    expect(recorded.filter(([name]) => name === "range")).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
  });

  it("says when the list stopped at the most a phone is given", async () => {
    // Every page full, each of sites of its own.
    let page = 0;
    result = {
      get data() {
        const from = 1000 * page++;
        return Array.from({ length: 1000 }, (_, i) => ({ ...SITE_ROW, id: `sp${from + i}` }));
      },
      error: null,
    } as unknown as typeof result;
    const { sites, truncated } = await ticketsRepository.siteOptions();
    expect(sites).toHaveLength(SITE_OPTIONS_LIMIT);
    expect(truncated).toBe(true);
    expect(recorded.filter(([name]) => name === "range")).toHaveLength(SITE_OPTIONS_LIMIT / 1000);
  });

  it("reads only what the picker shows, searches and posts", async () => {
    result = { data: [], error: null };
    await ticketsRepository.siteOptions();
    const columns = String(recorded[0][2]).split(", ");
    expect(columns).toEqual([
      "kind",
      "id",
      "client_name",
      "client_phone",
      "address",
      "consumer_number",
      "kseb_section",
      "plant_capacity",
      "cancellation",
      "open_tickets",
      "open_ticket_no",
      "pending_ticket_id",
      "pending_ticket_no",
    ]);
    for (const column of [...SITE_SEARCH.text, SITE_SEARCH.consumer, SITE_SEARCH.phone]) {
      expect(columns).toContain(column);
    }
  });

  it("asks for the desk's two pages together when told to", async () => {
    const pages = [
      Array.from({ length: 1000 }, (_, i) => ({ ...SITE_ROW, id: `sp${i}` })),
      Array.from({ length: 150 }, (_, i) => ({ ...SITE_ROW, id: `sp${1000 + i}` })),
    ];
    let call = 0;
    result = {
      get data() {
        return pages[call++] ?? [];
      },
      error: null,
    } as unknown as typeof result;
    const { sites } = await ticketsRepository.siteOptions({ pagesAtOnce: 2 });
    expect(sites).toHaveLength(1150);
    // Both ranges, asked for together.
    expect(recorded.filter(([name]) => name === "range")).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
  });

  it("lists a site once when it shows up on two pages", async () => {
    const pages = [
      Array.from({ length: 1000 }, (_, i) => ({ ...SITE_ROW, id: `sp${i}` })),
      // A site added between the pages' statements pushed sp999 onto page two.
      [
        { ...SITE_ROW, id: "sp999" },
        { ...SITE_ROW, id: "sp1000" },
      ],
    ];
    let call = 0;
    result = {
      get data() {
        return pages[call++] ?? [];
      },
      error: null,
    } as unknown as typeof result;
    const { sites } = await ticketsRepository.siteOptions({ pagesAtOnce: 2 });
    expect(sites.map((site) => site.id)).toEqual(
      Array.from({ length: 1001 }, (_, i) => `sp${i}`),
    );
  });

  it("keeps a project and a plant that share an id string", async () => {
    result = {
      data: [
        { ...SITE_ROW, kind: "project", id: "same" },
        { ...SITE_ROW, kind: "service_plant", id: "same" },
      ],
      error: null,
    };
    expect((await ticketsRepository.siteOptions()).sites).toHaveLength(2);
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
    expect(recorded[1]).toEqual(["like", "consumer_key", "%1145678901234%"]);
  });

  it("finds a sale whose field holds the number among others, or trails a sheet's commas", async () => {
    const sale = (consumer_number: string, id: string) => ({
      ...SITE_ROW,
      kind: "project",
      id,
      consumer_number,
    });
    result = {
      data: [
        sale("1145459024941,,,,,", "p1"),
        sale("1145459024940, 1145459024941", "p2"),
        // The key inside a longer number is not that number.
        sale("91145459024941", "p3"),
        sale("1145459024941-2", "p4"),
      ],
      error: null,
    };
    const found = await ticketsRepository.sitesWithConsumerKey("1145459024941");
    expect(found.map((site) => site.id)).toEqual(["p1", "p2"]);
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
    expect(searchedWith()).toContain("consumer_digits.like.%1145678901234%");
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

describe("ticketsRepository.page — nobody on it", () => {
  const ask = async (filters: Record<string, string>) => {
    recorded = [];
    await ticketsRepository.page({ ...PARAMS, filters });
    return recorded.filter(([name]) => name === "eq" || name === "is" || name === "in");
  };

  it("lists approved work still open that has no engineer", async () => {
    expect(await ask({ engineer: "unassigned" })).toEqual([
      ["eq", "approval", "approved"],
      ["is", "assigned_to", null],
      ["in", "status", ["open", "scheduled", "in_progress"]],
    ]);
  });

  it("follows a status when one is asked for", async () => {
    expect(await ask({ engineer: "unassigned", status: "cancelled" })).toEqual([
      ["eq", "approval", "approved"],
      ["eq", "status", "cancelled"],
      ["is", "assigned_to", null],
    ]);
  });
});

describe("ticketsRepository.assign", () => {
  it("writes the engineer and the date of that ticket, nothing else", async () => {
    result = { data: [{ id: "t1" }], error: null };
    expect(
      await ticketsRepository.assign("t1", { assignedTo: "eng-1", scheduledDate: null }),
    ).toEqual({ error: null });
    expect(recorded).toEqual([
      ["update", "service_tickets", { assigned_to: "eng-1", scheduled_date: null }],
      ["eq", "id", "t1"],
      ["select", "id"],
    ]);
  });

  it("says so when no row changed", async () => {
    result = { data: [], error: null };
    const { error } = await ticketsRepository.assign("t1", { assignedTo: "eng-1", scheduledDate: null });
    expect(error).toBeTruthy();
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
      "consumer_digits.like.%11563040125%",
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

describe("ticketsRepository — the ticket's site, for the site card", () => {
  const SITE = {
    project_id: null,
    assigned_to: "eng-1",
    client_name: "Babu Raj",
    client_phone: "98470 98765",
    address: "Pattom",
    plant_capacity: "5kW",
    consumer_number: "11456 7890-1234",
    kseb_section: "Pattom",
    panel_brand: null,
    inverter_brand: "Demo Inverters X",
    assignee_name: "Anil Kumar",
    created_by_name: "Shyam",
    service_plant_id: "sp1",
    site_kind: "service_plant" as const,
    plan_type: null,
    installer: "SunTech Installers",
    commissioned_on: "2023-05-01",
    location_url: "https://maps.app.goo.gl/x1",
    site_completed: true,
    ...NO_PLANT_DETAILS,
    has_battery: true,
    battery_capacity: "5 kWh",
  };

  it("byId reads the site's kind, installer, start date and map pin from the list view", async () => {
    result = { data: { id: "t1", project_id: null, assigned_to: "eng-1" }, error: null };
    await ticketsRepository.byId("t1");
    const select = recorded.find(([name, table]) => name === "select" && table === "service_tickets_list");
    const columns = String(select?.[2]).split(", ");
    expect(columns).toEqual(
      expect.arrayContaining([
        "service_plant_id",
        "site_kind",
        "plan_type",
        "installer",
        "commissioned_on",
        "location_url",
        "site_completed",
        "panel_brand",
        "inverter_brand",
        "system_type",
        "panel_count",
        "has_battery",
        "battery_capacity",
      ]),
    );
  });

  it("withSite carries them onto the ticket's site", () => {
    const ticket = withSite(
      { id: "t1", project_id: null, assigned_to: "eng-1" } as ServiceTicket,
      SITE,
    );
    expect(ticket.site).toMatchObject({
      site_kind: "service_plant",
      service_plant_id: "sp1",
      installer: "SunTech Installers",
      commissioned_on: "2023-05-01",
      location_url: "https://maps.app.goo.gl/x1",
      plan_type: null,
      site_completed: true,
      has_battery: true,
      battery_capacity: "5 kWh",
    });
    // A plant's ticket has no project to read a work order from.
    expect(ticket.project).toBeNull();
  });

  it("withSite reads an unknown site kind as none", () => {
    const ticket = withSite({ id: "t1", project_id: null, assigned_to: null } as ServiceTicket, {
      ...SITE,
      site_kind: "elsewhere" as never,
    });
    expect(ticket.site?.site_kind).toBeNull();
  });

  it("siteHistory asks for the ticket's site's other visits", async () => {
    result = {
      data: [
        {
          id: "t0",
          ticket_no: "BSS-2606-1010",
          ticket_type: "routine_6m",
          status: "completed",
          created_at: "2026-06-10T04:30:00Z",
          scheduled_date: null,
          service_date: "2026-06-12",
          closed_at: null,
          nature_of_complaint: null,
          defects_found: "Dust",
          action_taken: null,
          engineer_name: null,
          sys_make: null,
          sys_model: null,
          sys_serial_no: null,
          spv_make: "Waaree",
        },
      ],
      error: null,
    };
    const visits = await ticketsRepository.siteHistory("t1");
    expect(recorded[0]).toEqual(["rpc", "ticket_site_history", { p_ticket_id: "t1" }, undefined]);
    expect(visits).toEqual([expect.objectContaining({ id: "t0", defects_found: "Dust", spv_make: "Waaree" })]);
  });

  it("siteHistory throws when the visits cannot be read", async () => {
    result = { data: null, error: { message: "permission denied" } };
    await expect(ticketsRepository.siteHistory("t1")).rejects.toThrow(
      "Could not load the earlier visits: permission denied",
    );
  });

  it("fillSiteEquipment sends only the brands typed, and returns the site's", async () => {
    result = { data: [{ panel_brand: "Waaree", inverter_brand: null }], error: null };
    expect(
      await ticketsRepository.fillSiteEquipment("t1", { panel: "Waaree", inverter: null }),
    ).toEqual({ brands: { panel_brand: "Waaree", inverter_brand: null }, error: null });
    expect(recorded[0]).toEqual([
      "rpc",
      "fill_site_equipment",
      { p_ticket_id: "t1", p_panel: "Waaree" },
      undefined,
    ]);
  });

  it("fillSiteEquipment passes the database's refusal on", async () => {
    result = { data: null, error: { message: "This ticket is not linked to a plant" } };
    expect(
      await ticketsRepository.fillSiteEquipment("t1", { panel: null, inverter: "Growatt" }),
    ).toEqual({ brands: null, error: "This ticket is not linked to a plant" });
  });
});
