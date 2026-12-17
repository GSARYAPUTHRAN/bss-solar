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
      select: (columns: string, options?: unknown) =>
        builder(["select", table, columns, options]),
    }),
    rpc: (fn: string, args?: unknown, options?: unknown) => builder(["rpc", fn, args, options]),
  })),
}));

import { ticketsRepository } from "./tickets.repository";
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
    result = { data: [{ id: "t1", project_id: "p1" }], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({ projectId: "p1", error: null });
    expect(recorded).toEqual([
      ["delete", "service_tickets"],
      ["eq", "id", "t1"],
      ["select", "id, project_id"],
    ]);
  });

  it("reports no project for a ticket that had none", async () => {
    result = { data: [{ id: "t1", project_id: null }], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({ projectId: null, error: null });
  });

  it("says so when no row went — already deleted, or not the caller's to delete", async () => {
    result = { data: [], error: null };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      error: "That ticket was already deleted.",
    });
    result = { data: null, error: null };
    expect((await ticketsRepository.remove("t1")).error).toBe("That ticket was already deleted.");
  });

  it("passes the database's error on", async () => {
    result = { data: null, error: { message: "permission denied" } };
    expect(await ticketsRepository.remove("t1")).toEqual({
      projectId: null,
      error: "permission denied",
    });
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
