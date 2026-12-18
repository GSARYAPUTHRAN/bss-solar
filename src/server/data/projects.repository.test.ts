import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOARD_COLUMNS,
  DOCUMENTS_FILTERS,
  FEASIBILITY_FILTERS,
  PROJECT_PAYMENT_FILTERS,
  PROJECT_STATUS_FILTERS,
  matchesCoordinator,
  matchesDocumentsFilter,
  matchesFeasibilityFilter,
  matchesProjectPayment,
  matchesProjectStatus,
  matchesSaleIncentiveFilter,
  type IncentiveFilter,
} from "@/lib/domain/project-list";
import type { PageParams } from "@/lib/pagination";
import type { ProjectListRow } from "@/lib/types";

/**
 * The projects repository against a fake supabase client that records each
 * query. The list filters are checked against the row predicates the board and
 * client-mode tables use (lib/domain/project-list.ts): the same rows must come
 * out of both, or a count on one screen disagrees with the list on another.
 */

type Call = [string, ...unknown[]];
interface Recorded {
  table: string;
  calls: Call[];
}

type Response = {
  data: unknown;
  count?: number | null;
  error: { code?: string; message: string } | null;
};

let queries: Recorded[];
/** What every query answers — or, as a function, what this query answers. */
let response: Response | ((query: Recorded) => Response);

/** A thenable builder: every method is recorded and chains; awaiting resolves. */
function builder(recorded: Recorded) {
  const proxy: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (resolve: (r: Response) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(
              typeof response === "function" ? response(recorded) : response,
            ).then(resolve, reject);
        }
        return (...args: unknown[]) => {
          recorded.calls.push([String(prop), ...args]);
          return proxy;
        };
      },
    },
  );
  return proxy;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: (table: string) =>
      new Proxy(
        {},
        {
          get(_target, op) {
            return (...args: unknown[]) => {
              const recorded: Recorded = { table, calls: [[String(op), ...args]] };
              queries.push(recorded);
              return builder(recorded);
            };
          },
        },
      ),
    rpc: (fn: string, args?: unknown) => {
      const recorded: Recorded = { table: `rpc:${fn}`, calls: [["rpc", args]] };
      queries.push(recorded);
      return builder(recorded);
    },
  })),
}));

import { formatCurrency } from "@/lib/format";
import { PROJECT_SEARCH } from "@/lib/search";
import { projectsRepository } from "./projects.repository";

beforeEach(() => {
  queries = [];
  response = { data: [], count: 0, error: null };
});

function params(filters: Record<string, string> = {}, over: Partial<PageParams> = {}): PageParams {
  return { page: 1, pageSize: 10, q: "", sort: null, dir: "desc", filters, ...over };
}

const lastQuery = () => queries.at(-1)!;
/** The filters of the (last) rows query, i.e. everything but select/order/range. */
const filtersOf = (q: Recorded = lastQuery()) =>
  q.calls.filter(([name]) => !["select", "order", "range"].includes(name));
const callsNamed = (name: string, q: Recorded = lastQuery()) =>
  q.calls.filter(([n]) => n === name);

// --- A minimal PostgREST: just the operators the repository uses ------------

type Row = Record<string, unknown>;

function passes(row: Row, [op, col, ...args]: Call): boolean {
  const value = row[col as string];
  switch (op) {
    case "eq":
      return value === args[0];
    case "is":
      return value == null;
    case "not":
      return value != null; // .not(col, "is", null)
    case "gt":
      return value != null && (value as number) > (args[0] as number);
    case "gte":
      return value != null && (value as number) >= (args[0] as number);
    case "lt":
      return value != null && (value as number) < (args[0] as number);
    case "lte":
      return value != null && (value as number) <= (args[0] as number);
    case "contains":
      return (
        Array.isArray(value) &&
        (args[0] as unknown[]).every((wanted) => value.includes(wanted))
      );
    default:
      throw new Error(`the fake PostgREST does not know .${op}()`);
  }
}

function select(rows: Row[], q: Recorded): Row[] {
  return rows.filter((row) => filtersOf(q).every((call) => passes(row, call)));
}

// --- Rows as projects_list returns them -------------------------------------

const RAVI = "11111111-1111-4111-8111-111111111111";
const ABHIJITH = "22222222-2222-4222-8222-222222222222";
const MANOHAR = "33333333-3333-4333-8333-333333333333";

function listRow(id: string, over: Partial<ProjectListRow> = {}): ProjectListRow {
  const base = {
    id,
    is_completed: false,
    cancellation: null,
    cancelled_on: null,
    plan_type: "solar",
    balance_due: 0,
    feasibility_date: null,
    feasibility_days_left: null,
    coordinator_ids: [RAVI],
    incentive_count: 0,
    incentive_unpaid_count: 0,
    incentive_paid: 0,
    incentive_unpaid_coordinator_ids: [],
    incentive_paid_coordinator_ids: [],
    ...over,
  } as ProjectListRow;
  // The balance the view works out from the contract and the ledger: a row
  // given only a balance is a contract of that much with nothing paid.
  if (over.total_cost === undefined) base.total_cost = Math.max(base.balance_due ?? 0, 0);
  // The view's own rules: only a commissioned, live project can be payment-pending
  // — or have its documents pending (fully paid, not handed over on a day or
  // before the app tracked handovers).
  const live = base.is_completed && base.cancellation == null;
  return {
    ...base,
    payment_pending: live && base.balance_due! > 0,
    documents_pending:
      live &&
      base.balance_due! <= 0 &&
      !base.documents_handed_over_on &&
      !base.documents_handed_over_before_tracking,
  };
}

const ROWS: ProjectListRow[] = [
  listRow("active"),
  listRow("active-clock", {
    feasibility_date: "2026-09-25",
    feasibility_days_left: 3,
    coordinator_ids: [RAVI, ABHIJITH],
  }),
  listRow("active-far", { feasibility_date: "2026-10-05", feasibility_days_left: 25 }),
  // Past its deadline: KSEB never renews a feasibility.
  listRow("active-expired", {
    feasibility_date: "2026-08-01",
    feasibility_days_left: -40,
    feasibility_expired: true,
  }),
  listRow("done-paid", { is_completed: true }),
  listRow("done-unpaid", { is_completed: true, balance_due: 40000, coordinator_ids: [ABHIJITH] }),
  listRow("done-late", { is_completed: true, feasibility_date: "2026-01-01" }),
  listRow("done-handed-over", { is_completed: true, documents_handed_over_on: "2026-12-01" }),
  // Commissioned and paid up before the app tracked handovers.
  listRow("done-before-tracking", {
    is_completed: true,
    documents_handed_over_before_tracking: true,
  }),
  listRow("cancelled", { cancellation: "cancelled", cancelled_on: "2026-10-01", balance_due: 15000 }),
  listRow("refunded", {
    cancellation: "refunded",
    cancelled_on: "2026-10-01",
    feasibility_date: "2026-08-01",
    // The view leaves days-left null once a project is cancelled.
    feasibility_days_left: null,
    coordinator_ids: [RAVI, MANOHAR],
  }),
  listRow("refunded-after-commissioning", {
    is_completed: true,
    cancellation: "refunded",
    balance_due: 5000,
  }),
  // Paid more than the contract: nothing to collect, and never "outstanding".
  listRow("done-overpaid", {
    is_completed: true,
    total_cost: 100000,
    advance_amount: 20000,
    payments_total: 85000,
    balance_due: -5000,
    documents_handed_over_on: "2026-12-02",
  }),
  // In progress, part paid; a refund raised the balance again, a write-off lowered it.
  listRow("active-owing", {
    total_cost: 300000,
    advance_amount: 25000,
    payments_total: 50000,
    refunded_total: 10000,
    written_off_total: 5000,
    balance_due: 230000,
  }),
  // Written off to nothing.
  listRow("active-written-off", {
    total_cost: 100000,
    advance_amount: 20000,
    written_off_total: 80000,
    balance_due: 0,
  }),
  listRow("custom", { plan_type: "custom", is_completed: false }),
  listRow("custom-cancelled", { plan_type: "custom", cancellation: "cancelled" }),
  listRow("incentive-pending", {
    incentive_count: 2,
    incentive_unpaid_count: 2,
    incentive_unpaid_coordinator_ids: [RAVI, ABHIJITH],
    coordinator_ids: [RAVI, ABHIJITH],
  }),
  // Ravi is paid in full; Abhijith has had nothing.
  listRow("incentive-partly-paid", {
    incentive_count: 2,
    incentive_unpaid_count: 1,
    incentive_paid: 6000,
    incentive_unpaid_coordinator_ids: [ABHIJITH],
    incentive_paid_coordinator_ids: [RAVI],
    coordinator_ids: [RAVI, ABHIJITH],
  }),
  // One person, paid in two instalments of three: still owed the rest.
  listRow("incentive-instalments", {
    incentive_count: 1,
    incentive_unpaid_count: 1,
    incentive_paid: 4000,
    incentive_unpaid_coordinator_ids: [RAVI],
  }),
  listRow("incentive-paid", {
    incentive_count: 1,
    incentive_unpaid_count: 0,
    incentive_paid: 6000,
    incentive_paid_coordinator_ids: [RAVI],
  }),
];

const idsOf = (rows: Row[]) => rows.map((r) => r.id).sort();

async function filtered(filters: Record<string, string>): Promise<Row[]> {
  await projectsRepository.page(params(filters));
  return select(ROWS as unknown as Row[], lastQuery());
}

describe("projectsRepository.page — filters agree with the row predicates", () => {
  it.each(PROJECT_STATUS_FILTERS)("status=%s", async (status) => {
    expect(idsOf(await filtered({ status }))).toEqual(
      idsOf(ROWS.filter((r) => matchesProjectStatus(r, status)) as unknown as Row[]),
    );
  });

  it("status: active and commissioned exclude cancelled and refunded; closed is both", async () => {
    expect(idsOf(await filtered({ status: "active" }))).not.toContain("cancelled");
    expect(idsOf(await filtered({ status: "completed" }))).not.toContain(
      "refunded-after-commissioning",
    );
    expect(idsOf(await filtered({ status: "closed" }))).toEqual([
      "cancelled",
      "custom-cancelled",
      "refunded",
      "refunded-after-commissioning",
    ]);
    expect(idsOf(await filtered({ status: "payment_pending" }))).toEqual(["done-unpaid"]);
    expect(idsOf(await filtered({ status: "refunded" }))).toEqual([
      "refunded",
      "refunded-after-commissioning",
    ]);
  });

  it.each(PROJECT_PAYMENT_FILTERS)("payment=%s", async (payment) => {
    expect(idsOf(await filtered({ payment }))).toEqual(
      idsOf(ROWS.filter((r) => matchesProjectPayment(r, payment)) as unknown as Row[]),
    );
  });

  it("payment: outstanding is a live balance at any stage; cancelled, refunded and overpaid are not", async () => {
    expect(idsOf(await filtered({ payment: "pending" }))).toEqual(["active-owing", "done-unpaid"]);
    expect(filtersOf()).toEqual([
      ["gt", "balance_due", 0],
      ["is", "cancellation", null],
    ]);
    const settled = idsOf(await filtered({ payment: "settled" }));
    expect(settled).toContain("done-overpaid");
    expect(settled).toContain("active-written-off");
    expect(settled).not.toContain("done-unpaid");
    expect(filtersOf()).toEqual([["lte", "balance_due", 0]]);
  });

  it("payment combines with the status and the coordinator (the report's drill-downs)", async () => {
    expect(idsOf(await filtered({ payment: "pending", status: "active" }))).toEqual([
      "active-owing",
    ]);
    expect(idsOf(await filtered({ payment: "pending", coordinator: ABHIJITH }))).toEqual([
      "done-unpaid",
    ]);
    for (const status of PROJECT_STATUS_FILTERS) {
      for (const payment of PROJECT_PAYMENT_FILTERS) {
        expect(idsOf(await filtered({ payment, status }))).toEqual(
          idsOf(
            ROWS.filter(
              (r) => matchesProjectStatus(r, status) && matchesProjectPayment(r, payment),
            ) as unknown as Row[],
          ),
        );
      }
    }
  });

  it("ignores an unknown payment value instead of failing the page", async () => {
    await projectsRepository.page(params({ payment: "overdue" }));
    expect(filtersOf()).toEqual([]);
  });

  it.each(DOCUMENTS_FILTERS)("documents=%s", async (documents) => {
    expect(idsOf(await filtered({ documents }))).toEqual(
      idsOf(ROWS.filter((r) => matchesDocumentsFilter(r, documents)) as unknown as Row[]),
    );
  });

  it("documents: commissioned, live, fully paid and not handed over", async () => {
    // Not the one handed over on a day, nor the one before the app tracked handovers.
    expect(idsOf(await filtered({ documents: "pending" }))).toEqual(["done-late", "done-paid"]);
    expect(callsNamed("eq")).toContainEqual(["eq", "documents_pending", true]);
  });

  it("ignores an unknown documents value instead of failing the page", async () => {
    await projectsRepository.page(params({ documents: "all" }));
    expect(filtersOf()).toEqual([]);
  });

  it.each(FEASIBILITY_FILTERS)(
    "feasibility=%s",
    async (feasibility) => {
      expect(idsOf(await filtered({ feasibility }))).toEqual(
        idsOf(ROWS.filter((r) => matchesFeasibilityFilter(r, feasibility)) as unknown as Row[]),
      );
    },
  );

  it("feasibility: a cancelled project is never expiring or 'not set', a custom plan never 'not set'", async () => {
    const notSet = idsOf(await filtered({ feasibility: "not_set" }));
    expect(notSet).not.toContain("custom");
    expect(notSet).not.toContain("cancelled");
    expect(notSet).toContain("active");
    // Only a live project is expired: commissioning or a refund stops the clock.
    expect(idsOf(await filtered({ feasibility: "expired" }))).toEqual(["active-expired"]);
    expect(idsOf(await filtered({ feasibility: "expiring" }))).toEqual(["active-clock"]);
  });

  it("ignores the old 'extended' filter instead of failing the page", async () => {
    await projectsRepository.page(params({ feasibility: "extended" }));
    expect(filtersOf()).toEqual([]);
  });

  it("coordinator matches any member of the sale, not only the first", async () => {
    for (const id of [RAVI, ABHIJITH, MANOHAR]) {
      expect(idsOf(await filtered({ coordinator: id }))).toEqual(
        idsOf(ROWS.filter((r) => matchesCoordinator(r, id)) as unknown as Row[]),
      );
    }
    expect(idsOf(await filtered({ coordinator: MANOHAR }))).toEqual(["refunded"]);
    expect(callsNamed("contains")).toContainEqual(["contains", "coordinator_ids", [MANOHAR]]);
  });

  it("ignores a coordinator that is not a uuid instead of failing the whole page", async () => {
    await projectsRepository.page(params({ coordinator: "not-a-uuid" }));
    expect(filtersOf()).toEqual([]);
  });

  it("plan", async () => {
    expect(idsOf(await filtered({ plan: "custom" }))).toEqual(["custom", "custom-cancelled"]);
    expect(idsOf(await filtered({ plan: "solar" }))).not.toContain("custom");
    // Unknown values are ignored, not handed to Postgres as a bad enum.
    await projectsRepository.page(params({ plan: "hybrid" }));
    expect(filtersOf()).toEqual([]);
  });

  describe("incentive", () => {
    it.each([
      ["pending", undefined],
      ["paid", undefined],
      ["pending", RAVI],
      ["pending", ABHIJITH],
      ["paid", RAVI],
      ["paid", ABHIJITH],
      ["partly_paid", undefined],
      ["partly_paid", RAVI],
      ["partly_paid", ABHIJITH],
    ] as [IncentiveFilter, string | undefined][])(
      "incentive=%s coordinator=%s",
      async (incentive, coordinator) => {
        const rows = await filtered({ incentive, ...(coordinator ? { coordinator } : {}) });
        expect(idsOf(rows)).toEqual(
          idsOf(
            ROWS.filter(
              (r) =>
                matchesSaleIncentiveFilter(r, incentive, coordinator) &&
                (!coordinator || matchesCoordinator(r, coordinator)),
            ) as unknown as Row[],
          ),
        );
      },
    );

    it("a sale is 'pending' while anyone is unpaid and 'paid' only when everyone set is paid", async () => {
      expect(idsOf(await filtered({ incentive: "pending" }))).toEqual([
        "incentive-instalments",
        "incentive-partly-paid",
        "incentive-pending",
      ]);
      expect(idsOf(await filtered({ incentive: "paid" }))).toEqual(["incentive-paid"]);
    });

    it("'partly paid' is money paid with something still to pay — instalments count, not only people", async () => {
      expect(idsOf(await filtered({ incentive: "partly_paid" }))).toEqual([
        "incentive-instalments",
        "incentive-partly-paid",
      ]);
      expect(callsNamed("gt")).toEqual([
        ["gt", "incentive_unpaid_count", 0],
        ["gt", "incentive_paid", 0],
      ]);
    });

    it("narrowed to one person, it is about that person's own incentive", async () => {
      // Ravi is paid on the partly-paid sale, Abhijith is not.
      expect(idsOf(await filtered({ incentive: "paid", coordinator: RAVI }))).toEqual([
        "incentive-paid",
        "incentive-partly-paid",
      ]);
      expect(idsOf(await filtered({ incentive: "pending", coordinator: RAVI }))).toEqual([
        "incentive-instalments",
        "incentive-pending",
      ]);
    });

    it("narrowed to one person, 'partly paid' needs them to be owed while money has been paid", async () => {
      expect(idsOf(await filtered({ incentive: "partly_paid", coordinator: RAVI }))).toEqual([
        "incentive-instalments",
      ]);
      expect(idsOf(await filtered({ incentive: "partly_paid", coordinator: ABHIJITH }))).toEqual([
        "incentive-partly-paid",
      ]);
    });
  });
});

describe("projectsRepository.recent", () => {
  it("is the list's first page in its default order, read once and never counted", async () => {
    response = { data: [{ id: "p-1" }], error: null };
    expect(await projectsRepository.recent(8)).toEqual([{ id: "p-1" }]);
    expect(queries).toHaveLength(1);
    expect(lastQuery().table).toBe("projects_list");
    expect(lastQuery().calls).toEqual([
      ["select", "*"],
      ["order", "created_at", { ascending: false, nullsFirst: false }],
      ["order", "id", { ascending: true }],
      ["range", 0, 7],
    ]);
    // The same order page() uses when nothing is picked.
    await projectsRepository.page(params({}, { pageSize: 8 }));
    expect(lastQuery().calls.slice(1)).toEqual([
      ["order", "created_at", { ascending: false, nullsFirst: false }],
      ["order", "id", { ascending: true }],
      ["range", 0, 7],
    ]);
  });

  it("throws on a failed read instead of an empty table", async () => {
    response = { data: null, error: { message: "boom" } };
    await expect(projectsRepository.recent(5)).rejects.toThrow("Could not load projects: boom");
  });
});

describe("projectsRepository.page — search and order", () => {
  it("searches the combined coordinator names", async () => {
    await projectsRepository.page(params({}, { q: "Abhijith" }));
    expect(callsNamed("or")[0][1]).toContain("coordinator_name.ilike.%Abhijith%");
  });

  it("searches the client's phone and address too, beside the name and consumer number", async () => {
    await projectsRepository.page(params({}, { q: "Kowdiar" }));
    expect(String(callsNamed("or")[0][1]).split(",")).toEqual([
      "client_name.ilike.%Kowdiar%",
      "client_phone.ilike.%Kowdiar%",
      "address.ilike.%Kowdiar%",
      "coordinator_name.ilike.%Kowdiar%",
      "consumer_number.ilike.%Kowdiar%",
    ]);
  });

  it("finds a consumer number or a phone however it was typed, through the view's keys", async () => {
    await projectsRepository.page(params({}, { q: "11456 7890-1234" }));
    expect(callsNamed("or")[0][1]).toContain("consumer_digits.like.%1145678901234%");
    await projectsRepository.page(params({}, { q: "0 98470 11111" }));
    expect(callsNamed("or")[0][1]).toContain("client_phone_digits.like.%9847011111%");
  });

  it("searches across every status unless one is picked", async () => {
    await projectsRepository.page(params({}, { q: "Anand" }));
    expect(callsNamed("eq")).toEqual([]);
    expect(callsNamed("is")).toEqual([]);
  });

  it("sorts by the sale's incentive total, last when empty", async () => {
    await projectsRepository.page(params({}, { sort: "incentive_total", dir: "asc" }));
    expect(callsNamed("order")).toContainEqual([
      "order",
      "incentive_total",
      { ascending: true, nullsFirst: false },
    ]);
  });

  it("sorts by the days in the current stage, the closed projects (none) last", async () => {
    await projectsRepository.page(params({}, { sort: "days_in_stage", dir: "desc" }));
    expect(callsNamed("order")[0]).toEqual([
      "order",
      "days_in_stage",
      { ascending: false, nullsFirst: false },
    ]);
  });

  it.each(["coordinator_incentive", "incentive_paid_on", "nope; drop table"])(
    "does not sort by %s (not an offered column)",
    async (sort) => {
      await projectsRepository.page(params({}, { sort }));
      expect(callsNamed("order")[0][1]).toBe("created_at");
    },
  );

  it.each([
    ["the default sort", null, "desc"],
    ["client_name asc", "client_name", "asc"],
    ["feasibility_days_left desc", "feasibility_days_left", "desc"],
  ] as const)(
    "ends on the unique id whatever the sort (%s), so an import's tied rows page cleanly",
    async (_label, sort, dir) => {
      await projectsRepository.page(params({}, { sort, dir }));
      // An import creates every row in one transaction: created_at, the
      // coordinators and the stage all tie, and paging over ties skips and repeats rows.
      expect(callsNamed("order").at(-1)).toEqual(["order", "id", { ascending: true }]);
      // The sort, then the newest first, then id — except a created_at sort, which is the newest first already.
      expect(callsNamed("order")).toHaveLength(sort === null ? 2 : 3);
      if (sort !== null) {
        expect(callsNamed("order")[1]).toEqual(["order", "created_at", { ascending: false }]);
      }
    },
  );
});

describe("projectsRepository.board", () => {
  /** Every range asked for, in the order asked. */
  const ranges = () => queries.flatMap((q) => q.calls.filter(([name]) => name === "range"));

  it("is newest first and ends on the unique id, so the same rows make the cut", async () => {
    await projectsRepository.board({ limit: 25 });
    expect(lastQuery().table).toBe("projects_list");
    expect(callsNamed("order")).toEqual([
      ["order", "created_at", { ascending: false }],
      ["order", "id", { ascending: true }],
    ]);
    expect(callsNamed("range")).toEqual([["range", 0, 24]]);
  });

  it("reads only the board's columns: what the cards show, filter and search", async () => {
    await projectsRepository.board();
    expect(callsNamed("select")).toEqual([["select", BOARD_COLUMNS.join(", ")]]);
    // Every column the search looks in arrives, or a client could not be found.
    for (const column of [...PROJECT_SEARCH.text, PROJECT_SEARCH.consumer, PROJECT_SEARCH.phone]) {
      expect(BOARD_COLUMNS).toContain(column);
    }
    // What no card shows stays on the server.
    for (const column of [
      "cancellation_remarks",
      "incentive_unpaid_coordinator_ids",
      "incentive_paid_coordinator_ids",
      "documents_pending",
      "kseb_section",
      "work_order_id",
    ]) {
      expect(BOARD_COLUMNS).not.toContain(column);
    }
  });

  it("reads past PostgREST's 1000 rows a request, up to the board's limit", async () => {
    // Every page comes back full: the read goes on until the limit.
    pageOfIds();
    const { rows, truncated } = await projectsRepository.board({ limit: 2500 });
    expect(ranges()).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
      ["range", 2000, 2499],
    ]);
    expect(rows).toHaveLength(2500);
    expect(truncated).toBe(true);
  });

  it("asks for pages two at a time when told to, and says when the read did not stop short", async () => {
    pageOfIds(1500);
    const { rows, truncated } = await projectsRepository.board({ pagesAtOnce: 2 });
    expect(ranges()).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
    expect(rows).toHaveLength(1500);
    expect(truncated).toBe(false);
  });

  it("keeps a project once when it shows up on two pages", async () => {
    // A project added between the two pages' statements pushes the first
    // page's last row onto the second page too.
    response = (query) => {
      const [, from] = query.calls.find(([name]) => name === "range") as [string, number];
      return {
        data:
          from === 0
            ? Array.from({ length: 1000 }, (_, i) => ({ id: `p${i}` }))
            : [{ id: "p999" }, { id: "p1000" }],
        error: null,
      };
    };
    const { rows } = await projectsRepository.board({ pagesAtOnce: 2 });
    expect(rows).toHaveLength(1001);
    expect(new Set(rows.map((r) => r.id)).size).toBe(1001);
    expect(rows.at(-1)).toEqual({ id: "p1000" });
  });

  it("shows an empty board when the read fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    response = { data: null, error: { message: "boom" } };
    expect(await projectsRepository.board()).toEqual({ rows: [], truncated: false });
    expect(error).toHaveBeenCalled();
  });
});

/**
 * Answer each range with ids of its own (`total` rows in all), as PostgREST
 * pages a table — so a read that drops repeats keeps every one of them.
 */
function pageOfIds(total = Number.POSITIVE_INFINITY) {
  response = (query) => {
    const [, from, to] = query.calls.find(([name]) => name === "range") as [string, number, number];
    const end = Math.min(to + 1, total);
    return {
      data: Array.from({ length: Math.max(end - from, 0) }, (_, i) => ({ id: `p${from + i}` })),
      error: null,
    };
  };
}

describe("projectsRepository.byId", () => {
  const MEMBER_PARTNER = {
    coordinator_id: ABHIJITH,
    sort_order: 2,
    created_at: "2026-09-02T10:00:00Z",
    profile: { id: ABHIJITH, full_name: "Abhijith Nair" },
    // Newer PostgREST: the one-to-one embed arrives as an object…
    incentive: { amount: "3500.00", paid_on: null, payments: [] },
  };
  const MEMBER_FIRST = {
    coordinator_id: RAVI,
    sort_order: 1,
    created_at: "2026-09-01T10:00:00Z",
    profile: { id: RAVI, full_name: "Ravi Kumar" },
    // …older versions wrap it in an array.
    incentive: [
      {
        amount: 2000,
        paid_on: "2026-10-01",
        // Out of order, as nothing orders a nested embed: oldest first is ours.
        payments: [
          {
            id: "pay-2",
            amount: "1500.00",
            paid_on: "2026-10-01",
            note: "Cheque 004211",
            recorded_by: "admin-1",
            created_at: "2026-10-01T09:00:00Z",
            recorder: { full_name: "BSS Admin" },
          },
          {
            id: "pay-1",
            amount: 500,
            paid_on: "2026-09-20",
            note: null,
            recorded_by: null,
            created_at: "2026-09-20T09:00:00Z",
            // The recorder's profile is gone (ON DELETE SET NULL).
            recorder: null,
          },
        ],
      },
    ],
  };
  const DETAIL = {
    id: "p1",
    work_order_id: "wo1",
    current_stage: "material_dispatch",
    is_completed: false,
    cancellation: "refunded",
    cancelled_on: "2026-10-01",
    cancelled_by: "admin-1",
    cancellation_remarks: "Refunded in full",
    cancelled_by_profile: { full_name: "BSS Admin" },
    milestones: [],
    work_order: {
      id: "wo1",
      coordinator_id: RAVI,
      client_name: "Anand Kumar",
      plan_type: "solar",
      // Deliberately out of order: the database's order is sort_order.
      coordinators: [MEMBER_PARTNER, MEMBER_FIRST],
    },
  };

  it("reads each coordinator and the incentive the viewer may see, in the sale's order", async () => {
    response = { data: DETAIL, error: null };
    const project = await projectsRepository.byId("p1");

    expect(project?.coordinators).toEqual([
      {
        id: RAVI,
        full_name: "Ravi Kumar",
        sort_order: 1,
        incentive: {
          amount: 2000,
          paid_on: "2026-10-01",
          // Oldest first; amounts are numbers; the recorder is named when known.
          payments: [
            {
              id: "pay-1",
              amount: 500,
              paid_on: "2026-09-20",
              note: null,
              recorded_by: null,
              recorded_by_name: null,
            },
            {
              id: "pay-2",
              amount: 1500,
              paid_on: "2026-10-01",
              note: "Cheque 004211",
              recorded_by: "admin-1",
              recorded_by_name: "BSS Admin",
            },
          ],
          paid: 2000,
        },
      },
      {
        id: ABHIJITH,
        full_name: "Abhijith Nair",
        sort_order: 2,
        incentive: { amount: 3500, paid_on: null, payments: [], paid: 0 },
      },
    ]);
    expect(project?.cancelled_by_name).toBe("BSS Admin");
    // Nobody marked the documents handed over on this one.
    expect(project?.documents_handed_over_by_name).toBeNull();
    expect(project).not.toHaveProperty("documents_by_profile");
    // The work order is the order alone; the people live on the project.
    expect(project?.work_order).not.toHaveProperty("coordinators");
    expect(project?.work_order).toMatchObject({ client_name: "Anand Kumar", plan_type: "solar" });
  });

  it("a recorder embedded as a one-element array still names who recorded it", async () => {
    response = {
      data: {
        ...DETAIL,
        work_order: {
          ...DETAIL.work_order,
          coordinators: [
            {
              ...MEMBER_FIRST,
              incentive: {
                amount: 1000,
                paid_on: null,
                payments: [
                  {
                    id: "pay-1",
                    amount: "400.50",
                    paid_on: "2026-10-01",
                    note: null,
                    recorded_by: "admin-1",
                    created_at: "2026-10-01T09:00:00Z",
                    recorder: [{ full_name: "BSS Admin" }],
                  },
                ],
              },
            },
          ],
        },
      },
      error: null,
    };
    const project = await projectsRepository.byId("p1");
    expect(project?.coordinators[0].incentive?.payments[0]).toMatchObject({
      amount: 400.5,
      recorded_by_name: "BSS Admin",
    });
    // Σ instalments, to the paisa.
    expect(project?.coordinators[0].incentive?.paid).toBe(400.5);
  });

  it("a coordinator never sees a partner's incentive: RLS hides the row, and so do we", async () => {
    response = {
      data: {
        ...DETAIL,
        cancelled_by_profile: null,
        work_order: {
          ...DETAIL.work_order,
          coordinators: [
            MEMBER_FIRST,
            { ...MEMBER_PARTNER, incentive: null },
          ],
        },
      },
      error: null,
    };
    const project = await projectsRepository.byId("p1");
    const [own, partner] = project!.coordinators;
    // Their own instalments come with the row…
    expect(own.incentive).toMatchObject({ amount: 2000, paid: 2000 });
    expect(own.incentive?.payments).toHaveLength(2);
    // …and nothing of the partner's: no amount, no instalments.
    expect(partner.incentive).toBeNull();
    expect(JSON.stringify(partner)).not.toMatch(/3500|payments/);
    expect(project?.cancelled_by_name).toBeNull();
  });

  it("an unset incentive is an empty record, not a missing one", async () => {
    response = {
      data: {
        ...DETAIL,
        work_order: {
          ...DETAIL.work_order,
          coordinators: [
            { ...MEMBER_FIRST, incentive: { amount: null, paid_on: null, payments: [] } },
          ],
        },
      },
      error: null,
    };
    const project = await projectsRepository.byId("p1");
    expect(project?.coordinators[0].incentive).toEqual({
      amount: null,
      paid_on: null,
      payments: [],
      paid: 0,
    });
  });

  it("names who marked the documents handed over, as far as the viewer may read", async () => {
    response = {
      data: {
        ...DETAIL,
        documents_handed_over_on: "2026-12-10",
        documents_handed_over_by: "admin-1",
        documents_note: "Invoice and warranty cards",
        documents_by_profile: [{ full_name: "BSS Admin" }],
      },
      error: null,
    };
    expect(await projectsRepository.byId("p1")).toMatchObject({
      documents_handed_over_on: "2026-12-10",
      documents_handed_over_by_name: "BSS Admin",
      documents_note: "Invoice and warranty cards",
    });
  });

  it("is null for a project that is not there", async () => {
    response = { data: null, error: null };
    expect(await projectsRepository.byId("gone")).toBeNull();
  });

  it("selects the sale's coordinators and incentives, never the legacy single-incentive columns", async () => {
    response = { data: null, error: null };
    await projectsRepository.byId("p1");
    const columns = String(lastQuery().calls[0][1]);

    expect(columns).toContain(
      "coordinators:work_order_coordinators!work_order_coordinators_work_order_id_fkey(",
    );
    expect(columns).toContain("profiles!work_order_coordinators_coordinator_id_fkey(id, full_name)");
    // The instalments hang off the incentive by the composite key — always named — and
    // the recorder by its own; a bare embed would be ambiguous.
    expect(columns).toContain("incentive:coordinator_incentives(amount, paid_on,");
    expect(columns).toContain(
      "payments:coordinator_incentive_payments!coordinator_incentive_payments_incentive_fkey(",
    );
    expect(columns).toContain(
      "recorder:profiles!coordinator_incentive_payments_recorded_by_fkey(full_name)",
    );
    expect(columns).toContain("cancelled_by_profile:profiles!projects_cancelled_by_fkey(full_name)");
    expect(columns).toContain(
      "documents_by_profile:profiles!projects_documents_handed_over_by_fkey(full_name)",
    );
    // The stage clock, the plant's brands and the documents handover.
    for (const column of [
      "stage_entered_at",
      "panel_brand",
      "inverter_brand",
      "documents_handed_over_on",
      "documents_note",
      "documents_handed_over_before_tracking",
    ]) {
      expect(columns.split("work_order:")[0]).toContain(column);
    }
    // projects.coordinator_id / coordinator_incentive / incentive_paid_on are deprecated.
    expect(columns).not.toContain("projects_coordinator_id_fkey");
    expect(columns).not.toMatch(/\bcoordinator_incentive\b/);
    expect(columns).not.toContain("incentive_paid_on");
    // …nor the deprecated projects.coordinator_id copy (the work order's own is fine).
    expect(columns.split("work_order:")[0]).not.toContain("coordinator_id");
  });
});

describe("projectsRepository.brief", () => {
  it("carries the order date, plan and every coordinator for the actions", async () => {
    response = {
      data: {
        id: "p1",
        work_order_id: "wo1",
        is_completed: false,
        completed_at: null,
        feasibility_date: "2026-09-20",
        cancellation: null,
        cancelled_on: null,
        cancellation_remarks: null,
        panel_brand: "Demo Panels A",
        inverter_brand: null,
        documents_handed_over_on: null,
        documents_handed_over_before_tracking: true,
        work_order: {
          client_name: "Anand Kumar",
          plan_type: "custom",
          order_date: "2026-08-01",
          // numeric(12,2) arrives as text.
          total_cost: "195000.00",
          advance_amount: null,
          coordinators: [
            {
              coordinator_id: RAVI,
              sort_order: 1,
              created_at: "2026-09-01T10:00:00Z",
              profile: { id: RAVI, full_name: "Ravi Kumar" },
              incentive: {
                amount: 1000,
                paid_on: null,
                payments: [
                  {
                    id: "pay-1",
                    amount: "250.00",
                    paid_on: "2026-10-01",
                    note: null,
                    recorded_by: "admin-1",
                    created_at: "2026-10-01T09:00:00Z",
                  },
                ],
              },
            },
          ],
        },
      },
      error: null,
    };
    expect(await projectsRepository.brief("p1")).toEqual({
      id: "p1",
      work_order_id: "wo1",
      is_completed: false,
      completed_at: null,
      feasibility_date: "2026-09-20",
      cancellation: null,
      cancelled_on: null,
      cancellation_remarks: null,
      panel_brand: "Demo Panels A",
      inverter_brand: null,
      documents_handed_over_on: null,
      documents_handed_over_before_tracking: true,
      client_name: "Anand Kumar",
      plan_type: "custom",
      order_date: "2026-08-01",
      // The contract, for whether the sale is settled.
      total_cost: 195000,
      advance_amount: null,
      coordinators: [
        {
          id: RAVI,
          full_name: "Ravi Kumar",
          sort_order: 1,
          // The brief carries the instalments (the actions plan against them), not who recorded them.
          incentive: {
            amount: 1000,
            paid_on: null,
            payments: [
              {
                id: "pay-1",
                amount: 250,
                paid_on: "2026-10-01",
                note: null,
                recorded_by: "admin-1",
                recorded_by_name: null,
              },
            ],
            paid: 250,
          },
        },
      ],
    });
  });

  it("asks for the instalments but not their recorders", async () => {
    response = { data: null, error: null };
    await projectsRepository.brief("p1");
    const columns = String(lastQuery().calls[0][1]);
    // What decides the documents handover, before the work order.
    expect(columns.split("work_order:")[0]).toContain("documents_handed_over_before_tracking");
    expect(columns).toContain(
      "payments:coordinator_incentive_payments!coordinator_incentive_payments_incentive_fkey(",
    );
    expect(columns).not.toContain("recorder:");
  });

  it("is null when the work order cannot be read (nothing can be decided without it)", async () => {
    response = { data: { id: "p1", work_order: null }, error: null };
    expect(await projectsRepository.brief("p1")).toBeNull();
  });
});

describe("projectsRepository writes", () => {
  const written = () => queries.find((q) => q.calls[0][0] === "update")!;

  it("setCoordinatorIncentive updates that person's row — the amount alone, never the derived paid date", async () => {
    response = { data: [{ coordinator_id: ABHIJITH }], error: null };
    const res = await projectsRepository.setCoordinatorIncentive("wo1", ABHIJITH, {
      amount: 3500,
    });
    expect(res).toEqual({ error: null });
    expect(written().table).toBe("coordinator_incentives");
    expect(written().calls[0]).toEqual(["update", { amount: 3500 }]);
    expect(JSON.stringify(written().calls[0])).not.toContain("paid_on");
    expect(written().calls).toContainEqual(["eq", "work_order_id", "wo1"]);
    expect(written().calls).toContainEqual(["eq", "coordinator_id", ABHIJITH]);
  });

  it("setCoordinatorIncentive does not claim a write that matched no row", async () => {
    response = { data: [], error: null };
    const res = await projectsRepository.setCoordinatorIncentive("wo1", ABHIJITH, {
      amount: 1,
    });
    expect(res.error).toMatch(/not saved/);
  });

  it("setCoordinatorIncentive words the database's refusal to go below what is paid", async () => {
    response = {
      data: null,
      error: { message: "The incentive cannot be less than the 4500.00 already paid" },
    };
    const res = await projectsRepository.setCoordinatorIncentive("wo1", ABHIJITH, { amount: 100 });
    expect(res.error).toBe(
      `The incentive cannot be less than the ${formatCurrency(4500)} already paid.`,
    );
  });

  describe("instalments", () => {
    const PAYMENT = { amount: 2360, paid_on: "2026-10-01", note: "Cheque 004211" };
    const sent = (op: string) => queries.find((q) => q.calls[0][0] === op)!;

    it("recordIncentivePayment inserts the five writable columns — who recorded it is the database's", async () => {
      response = { data: [{ id: "pay-1" }], error: null };
      const res = await projectsRepository.recordIncentivePayment("wo1", ABHIJITH, PAYMENT, null);
      expect(res).toEqual({ error: null });
      expect(sent("insert").table).toBe("coordinator_incentive_payments");
      // Without a request id the insert is exactly what the previous build sent.
      expect(sent("insert").calls[0]).toEqual([
        "insert",
        { work_order_id: "wo1", coordinator_id: ABHIJITH, ...PAYMENT },
      ]);
      expect(JSON.stringify(sent("insert").calls[0])).not.toContain("recorded_by");
    });

    it("recordIncentivePayment stores the submission's request id with the instalment", async () => {
      response = { data: [{ id: "pay-1" }], error: null };
      const requestId = "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";
      await projectsRepository.recordIncentivePayment("wo1", ABHIJITH, PAYMENT, requestId);
      expect(sent("insert").calls[0]).toEqual([
        "insert",
        { work_order_id: "wo1", coordinator_id: ABHIJITH, ...PAYMENT, request_id: requestId },
      ]);
    });

    it("recordIncentivePayment says a second insert of the same submission was already recorded", async () => {
      response = {
        data: null,
        error: { message: "duplicate key value violates unique constraint", code: "23505" },
      };
      const res = await projectsRepository.recordIncentivePayment(
        "wo1",
        ABHIJITH,
        PAYMENT,
        "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f",
      );
      expect(res.error).toBe("This payment was already recorded — refresh the page to see it.");
    });

    it("incentivePaymentByRequestId finds the instalment a submission recorded, or nothing", async () => {
      response = {
        data: {
          id: "pay-1",
          work_order_id: "wo1",
          coordinator_id: ABHIJITH,
          amount: "2360.00",
          paid_on: "2026-10-01",
          note: null,
        },
        error: null,
      };
      expect(await projectsRepository.incentivePaymentByRequestId("req-1")).toEqual({
        id: "pay-1",
        work_order_id: "wo1",
        coordinator_id: ABHIJITH,
        amount: 2360,
        paid_on: "2026-10-01",
        note: null,
      });
      expect(sent("select").table).toBe("coordinator_incentive_payments");
      expect(sent("select").calls).toContainEqual(["eq", "request_id", "req-1"]);

      // A failed look-up is no instalment: the unique index still refuses a twin.
      response = { data: null, error: { message: "connection reset" } };
      expect(await projectsRepository.incentivePaymentByRequestId("req-1")).toBeNull();
    });

    it.each([
      ["Set the incentive amount first", "Set the incentive amount first."],
      [
        "Instalments exceed the incentive",
        "That would take the payments above the agreed incentive — it may have changed meanwhile; reload to see what has been paid.",
      ],
    ])("recordIncentivePayment words the database's refusal %j", async (message, worded) => {
      response = { data: null, error: { message } };
      const res = await projectsRepository.recordIncentivePayment("wo1", ABHIJITH, PAYMENT, null);
      expect(res).toEqual({ error: worded });
    });

    it("recordIncentivePayment explains a person who has left the sale (no incentive row to pay against)", async () => {
      response = {
        data: null,
        error: { message: "violates foreign key constraint", code: "23503" },
      } as unknown as Response;
      const res = await projectsRepository.recordIncentivePayment("wo1", ABHIJITH, PAYMENT, null);
      expect(res.error).toBe("That person no longer has an incentive on this sale.");
    });

    it("recordIncentivePayment does not claim a write nothing stored", async () => {
      response = { data: [], error: null };
      const res = await projectsRepository.recordIncentivePayment("wo1", ABHIJITH, PAYMENT, null);
      expect(res.error).toMatch(/not saved/);
    });

    it("updateIncentivePayment changes amount, date and note of that one instalment", async () => {
      response = { data: [{ id: "pay-1" }], error: null };
      const res = await projectsRepository.updateIncentivePayment("pay-1", PAYMENT);
      expect(res).toEqual({ error: null });
      expect(written().table).toBe("coordinator_incentive_payments");
      expect(written().calls[0]).toEqual(["update", PAYMENT]);
      expect(written().calls).toContainEqual(["eq", "id", "pay-1"]);
    });

    it("updateIncentivePayment reports an instalment RLS filtered out or that is gone", async () => {
      response = { data: [], error: null };
      const res = await projectsRepository.updateIncentivePayment("pay-1", PAYMENT);
      expect(res.error).toBe("That payment was not found, or you cannot change it.");
    });

    it("deleteIncentivePayment removes that one instalment", async () => {
      response = { data: [{ id: "pay-1" }], error: null };
      const res = await projectsRepository.deleteIncentivePayment("pay-1");
      expect(res).toEqual({ error: null });
      expect(sent("delete").table).toBe("coordinator_incentive_payments");
      expect(sent("delete").calls).toContainEqual(["eq", "id", "pay-1"]);
    });

    it("deleteIncentivePayment reports a delete that removed nothing", async () => {
      response = { data: [], error: null };
      const res = await projectsRepository.deleteIncentivePayment("pay-1");
      expect(res.error).toBe("That payment was not found, or you cannot remove it.");
    });
  });

  it("setCancellation writes the status, date and remarks — never who recorded it", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.setCancellation("p1", {
      cancellation: "refunded",
      cancelled_on: "2026-10-01",
      cancellation_remarks: "Refunded in full",
    });
    expect(written().table).toBe("projects");
    expect(written().calls[0]).toEqual([
      "update",
      { cancellation: "refunded", cancelled_on: "2026-10-01", cancellation_remarks: "Refunded in full" },
    ]);
  });

  it("setCancellation reports a write RLS filtered out", async () => {
    response = { data: [], error: null };
    const res = await projectsRepository.setCancellation("p1", {
      cancellation: "cancelled",
      cancelled_on: null,
      cancellation_remarks: null,
    });
    expect(res.error).toBe("Project not found, or you cannot edit it.");
  });

  it("reinstate is ONE update: status and date cleared, remarks kept, no feasibility change", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.reinstate("p1", { remarks: "Refunded in full" });
    expect(queries.filter((q) => q.calls[0][0] === "update")).toHaveLength(1);
    expect(written().calls[0]).toEqual([
      "update",
      { cancellation: null, cancelled_on: null, cancellation_remarks: "Refunded in full" },
    ]);
  });

  it("reinstate puts a new feasibility date in that same update", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.reinstate("p1", { remarks: null, feasibility_date: "2026-10-05" });
    expect(queries.filter((q) => q.calls[0][0] === "update")).toHaveLength(1);
    expect(written().calls[0]).toEqual([
      "update",
      {
        cancellation: null,
        cancelled_on: null,
        cancellation_remarks: null,
        feasibility_date: "2026-10-05",
      },
    ]);
  });

  it("setEquipment writes the two brands alone", async () => {
    response = { data: [{ id: "p1" }], error: null };
    expect(
      await projectsRepository.setEquipment("p1", {
        panel_brand: "Demo Panels A",
        inverter_brand: null,
      }),
    ).toEqual({ error: null });
    expect(written().calls).toEqual([
      ["update", { panel_brand: "Demo Panels A", inverter_brand: null }],
      ["eq", "id", "p1"],
      ["select", "id"],
    ]);
  });

  it("setEquipment passes the database's refusal on, and reports a write RLS filtered out", async () => {
    response = {
      data: null,
      error: { code: "23514", message: "Record the panel and inverter brands before commissioning" },
    };
    expect(
      await projectsRepository.setEquipment("p1", { panel_brand: null, inverter_brand: null }),
    ).toEqual({ error: "Record the panel and inverter brands before commissioning" });
    response = { data: [], error: null };
    expect(
      await projectsRepository.setEquipment("p1", { panel_brand: "A", inverter_brand: "B" }),
    ).toEqual({ error: "Project not found, or you cannot edit it." });
  });

  it("setDocumentsHandover writes the day and the note — never who did it", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.setDocumentsHandover("p1", {
      documents_handed_over_on: "2026-12-10",
      documents_note: "Invoice and warranty cards",
    });
    // A recorded day replaces "handed over before the app tracked handovers".
    expect(written().calls[0]).toEqual([
      "update",
      {
        documents_handed_over_on: "2026-12-10",
        documents_note: "Invoice and warranty cards",
        documents_handed_over_before_tracking: false,
      },
    ]);
    expect(JSON.stringify(written().calls)).not.toContain("documents_handed_over_by");
  });

  it("setDocumentsHandover(null) undoes it: the day and the note cleared, or the handover from before the app tracked them", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.setDocumentsHandover("p1", null);
    expect(written().calls[0]).toEqual([
      "update",
      {
        documents_handed_over_on: null,
        documents_note: null,
        documents_handed_over_before_tracking: false,
      },
    ]);
    response = { data: [], error: null };
    expect(await projectsRepository.setDocumentsHandover("p1", null)).toEqual({
      error: "Project not found, or you cannot edit it.",
    });
  });

  it("setFeasibilityDate writes the date alone", async () => {
    response = { data: [{ id: "p1" }], error: null };
    await projectsRepository.setFeasibilityDate("p1", null);
    expect(written().calls[0]).toEqual(["update", { feasibility_date: null }]);
  });
});

describe("projectsRepository deletes", () => {
  it("remove deletes that project and checks a row went", async () => {
    response = { data: [{ id: "p1" }], error: null };
    expect(await projectsRepository.remove("p1")).toEqual({ error: null });
    const [q] = queries;
    expect(q.table).toBe("projects");
    expect(q.calls).toEqual([["delete"], ["eq", "id", "p1"], ["select", "id"]]);
  });

  it("remove says so when nothing was removed — gone already, or not the caller's to delete", async () => {
    response = { data: [], error: null };
    expect(await projectsRepository.remove("p1")).toEqual({
      error: "Nothing was deleted — it may already be gone, or your role cannot delete it.",
    });
  });

  it("remove passes the database's error on", async () => {
    response = { data: null, error: { message: "permission denied" } };
    expect(await projectsRepository.remove("p1")).toEqual({ error: "permission denied" });
  });

  it("deleteCoordinatorIncentive is one call to delete_coordinator_incentive", async () => {
    response = { data: null, error: null };
    expect(await projectsRepository.deleteCoordinatorIncentive("wo1", ABHIJITH)).toEqual({
      error: null,
    });
    expect(queries).toEqual([
      {
        table: "rpc:delete_coordinator_incentive",
        calls: [["rpc", { p_work_order_id: "wo1", p_coordinator_id: ABHIJITH }]],
      },
    ]);
  });

  it.each([
    ["P0002", "That incentive was not found", "That incentive was not found — the person may no longer be on this sale."],
    ["42501", "Only the office can delete an incentive", "Only Admin or Super Admin can delete an incentive."],
    ["08006", "connection failure", "connection failure"],
    [undefined, "fetch failed", "fetch failed"],
  ])("deleteCoordinatorIncentive words the database's %s refusal", async (code, message, shown) => {
    response = { data: null, error: { code, message } };
    expect(await projectsRepository.deleteCoordinatorIncentive("wo1", ABHIJITH)).toEqual({
      error: shown,
    });
  });
});

describe("projectsRepository.incentiveSummary", () => {
  it("reads agreed, paid and pending as numbers (the RPC returns numerics as strings)", async () => {
    response = {
      data: { projects: "3", pending_projects: 2, total: "90000.00", paid: "50000.50", pending: "39999.50" },
      error: null,
    };
    expect(await projectsRepository.incentiveSummary()).toEqual({
      projects: 3,
      pendingProjects: 2,
      total: 90000,
      paid: 50000.5,
      pending: 39999.5,
    });
    expect(lastQuery().table).toBe("rpc:incentive_summary");
    // No scope: the caller's own (a coordinator) or everyone's (the office).
    expect(lastQuery().calls[0]).toEqual(["rpc", {}]);
  });

  it("narrows the office to one coordinator", async () => {
    response = { data: null, error: null };
    await projectsRepository.incentiveSummary(ABHIJITH);
    expect(lastQuery().calls[0]).toEqual(["rpc", { p_coordinator: ABHIJITH }]);
  });

  it("is zero for nobody with an incentive, and null — hidden — when it cannot be read", async () => {
    response = { data: null, error: null };
    expect(await projectsRepository.incentiveSummary()).toEqual({
      projects: 0,
      pendingProjects: 0,
      total: 0,
      paid: 0,
      pending: 0,
    });
    response = { data: null, error: { message: "boom" } };
    expect(await projectsRepository.incentiveSummary()).toBeNull();
  });
});
