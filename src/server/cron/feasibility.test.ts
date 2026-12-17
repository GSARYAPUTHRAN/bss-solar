import { beforeEach, describe, it, expect, vi } from "vitest";

// The loader's query chain, recorded: each call (select/eq/is/…) is kept and the
// chain resolves with whatever `pages` hands out next.
const db = vi.hoisted(() => ({
  calls: [] as [string, ...unknown[]][],
  pages: [] as { data: unknown; error: { message: string } | null }[],
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      db.calls.push(["from", table]);
      const chain: object = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "then") {
              return (resolve: (r: unknown) => unknown) =>
                resolve(db.pages.shift() ?? { data: [], error: null });
            }
            return (...args: unknown[]) => {
              db.calls.push([String(prop), ...args]);
              return chain;
            };
          },
        },
      );
      return chain;
    },
  }),
}));

import {
  loadFeasibilityClocks,
  runFeasibilityAlerts,
  withCachedOfficeIds,
  type FeasibilityClock,
} from "./feasibility";
import type { DeliveryReport } from "@/server/notifications/deliver";
import type { NotificationEvent } from "@/lib/domain/notifications";
import type { NotificationStore } from "@/server/notifications/store";

const TODAY = "2026-10-10";

function project(over: Partial<FeasibilityClock> = {}): FeasibilityClock {
  return {
    workOrderId: `wo-${over.projectId ?? "p1"}`,
    projectId: "p1",
    coordinatorIds: ["c1"],
    clientName: "Anand Kumar",
    feasibilityDate: TODAY,
    completedAt: null,
    isCompleted: false,
    ...over,
  };
}

function delivered(event: NotificationEvent, over: Partial<DeliveryReport> = {}): DeliveryReport {
  return {
    type: event.type,
    recipients: 2,
    inserted: 2,
    pushed: 1,
    failedPushes: 0,
    prunedSubscriptions: 0,
    ...over,
  };
}

describe("runFeasibilityAlerts", () => {
  it("delivers what each sale's clock warrants and totals the results", async () => {
    const deliver = vi.fn(async (e: NotificationEvent) => delivered(e));
    const report = await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [
        // Day 25 of 30: expiring, 5 days left.
        project({ projectId: "expiring", feasibilityDate: "2026-09-15" }),
        // Day 29 of 30: expiring, 1 day left.
        project({ projectId: "last-call", feasibilityDate: "2026-09-11" }),
        // Day 32: two days past its deadline — the one "expired" alert.
        project({ projectId: "expired", feasibilityDate: "2026-09-08" }),
        // Day 60: expired long ago — no flood of old news.
        project({ projectId: "long-gone", feasibilityDate: "2026-08-11" }),
        // A pending work order on day 22: 8 days left.
        project({ workOrderId: "wo-pending", projectId: null, feasibilityDate: "2026-09-18" }),
        // Started today: nothing to say.
        project({ projectId: "fresh" }),
      ],
      deliver,
    });

    const sent = deliver.mock.calls.map(([e]) =>
      e.type === "feasibility.expiring" || e.type === "feasibility.expired"
        ? `${e.type}:${e.workOrderId}:${e.projectId}`
        : e.type,
    );
    expect(sent.sort()).toEqual([
      "feasibility.expired:wo-expired:expired",
      "feasibility.expiring:wo-expiring:expiring",
      "feasibility.expiring:wo-last-call:last-call",
      "feasibility.expiring:wo-pending:null",
    ]);
    expect(report).toEqual({
      date: TODAY,
      salesScanned: 6,
      events: 4,
      delivered: 4,
      failed: 0,
      inserted: 8,
      pushed: 4,
      failedPushes: 0,
      prunedSubscriptions: 0,
    });
  });

  it("is a system event — no actor to exclude", async () => {
    const deliver = vi.fn(async (e: NotificationEvent) => delivered(e));
    await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [project({ feasibilityDate: "2026-09-15" })],
      deliver,
    });
    expect(deliver.mock.calls[0][0].actorId).toBeNull();
  });

  it("keeps going when one delivery throws", async () => {
    const deliver = vi.fn(async (e: NotificationEvent) => {
      if ("projectId" in e && e.projectId === "bad") throw new Error("db down");
      return delivered(e);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const report = await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [
        project({ projectId: "bad", feasibilityDate: "2026-09-15" }),
        project({ projectId: "good", feasibilityDate: "2026-09-15" }),
      ],
      deliver,
    });
    expect(report).toMatchObject({ events: 2, delivered: 1, failed: 1, inserted: 2 });
    error.mockRestore();
  });

  it("skips a project with a malformed date instead of aborting the run", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deliver = vi.fn(async (e: NotificationEvent) => delivered(e));
    const report = await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [
        project({ projectId: "broken", feasibilityDate: "15/09/2026" }),
        project({ projectId: "ok", feasibilityDate: "2026-09-15" }),
      ],
      deliver,
    });
    expect(report).toMatchObject({ salesScanned: 2, events: 1, delivered: 1 });
    error.mockRestore();
  });

  it("never runs more deliveries at once than the concurrency limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const deliver = vi.fn(async (e: NotificationEvent) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return delivered(e);
    });
    const report = await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () =>
        Array.from({ length: 9 }, (_, i) =>
          project({ projectId: `p${i}`, feasibilityDate: "2026-09-15" }),
        ),
      deliver,
      concurrency: 3,
    });
    expect(report.delivered).toBe(9);
    expect(peak).toBe(3);
  });

  it("handles a day with nothing to send", async () => {
    const deliver = vi.fn();
    const report = await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [],
      deliver,
    });
    expect(report).toMatchObject({ salesScanned: 0, events: 0, delivered: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("lets a failure to load projects fail the run", async () => {
    await expect(
      runFeasibilityAlerts({
        today: TODAY,
        loadSales: async () => {
          throw new Error("no service role");
        },
        deliver: vi.fn(),
      }),
    ).rejects.toThrow("no service role");
  });
});

describe("runFeasibilityAlerts — shared and cancelled sales", () => {
  it("alerts every coordinator of a shared sale, not only the first", async () => {
    const deliver = vi.fn(async (e: NotificationEvent) => delivered(e));
    await runFeasibilityAlerts({
      today: TODAY,
      loadSales: async () => [
        project({ coordinatorIds: ["c1", "c2", "c3"], feasibilityDate: "2026-09-15" }),
      ],
      deliver,
    });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][0]).toMatchObject({
      type: "feasibility.expiring",
      coordinatorIds: ["c1", "c2", "c3"],
    });
  });

  it.each(["cancelled", "refunded"] as const)(
    "says nothing about a %s project even when its date is about to lapse",
    async (cancellation) => {
      const deliver = vi.fn(async (e: NotificationEvent) => delivered(e));
      const report = await runFeasibilityAlerts({
        today: TODAY,
        loadSales: async () => [
          project({ feasibilityDate: "2026-09-15", cancellation }),
        ],
        deliver,
      });
      expect(deliver).not.toHaveBeenCalled();
      expect(report).toMatchObject({ salesScanned: 1, events: 0 });
    },
  );
});

describe("loadFeasibilityClocks", () => {
  const MEMBER = (coordinator_id: string, sort_order: number) => ({ coordinator_id, sort_order });
  const EMPTY = { data: [], error: null };

  const projectRow = (over: Record<string, unknown> = {}) => ({
    id: "p1",
    work_order_id: "wo-1",
    feasibility_date: "2026-09-15",
    completed_at: null,
    is_completed: false,
    cancellation: null,
    work_order: { client_name: "Anand Kumar", coordinators: [MEMBER("c1", 1)] },
    ...over,
  });
  const pendingRow = (over: Record<string, unknown> = {}) => ({
    id: "wo-2",
    client_name: "Meera Nair",
    feasibility_date: "2026-10-01",
    coordinators: [MEMBER("c2", 1)],
    ...over,
  });

  /** The calls made against one table, from its `from()` to the next one. */
  function callsOn(table: string) {
    const start = db.calls.findIndex(([name, arg]) => name === "from" && arg === table);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = db.calls.findIndex(([name], i) => i > start && name === "from");
    return db.calls.slice(start, next === -1 ? undefined : next);
  }

  beforeEach(() => {
    db.calls = [];
    db.pages = [];
  });

  it("hands each project every coordinator of its sale, in the sale's order", async () => {
    db.pages = [
      {
        data: [
          projectRow({
            work_order: {
              client_name: "Anand Kumar",
              // The embed's order is not the sale's order.
              coordinators: [MEMBER("c2", 2), MEMBER("c3", 3), MEMBER("c1", 1)],
            },
          }),
        ],
        error: null,
      },
      EMPTY,
    ];
    expect(await loadFeasibilityClocks()).toEqual([
      {
        workOrderId: "wo-1",
        projectId: "p1",
        coordinatorIds: ["c1", "c2", "c3"],
        clientName: "Anand Kumar",
        feasibilityDate: "2026-09-15",
        completedAt: null,
        isCompleted: false,
        cancellation: null,
      },
    ]);
  });

  it("adds the pending work orders with a date — the clock runs before approval", async () => {
    db.pages = [
      { data: [projectRow()], error: null },
      {
        data: [pendingRow({ coordinators: [MEMBER("c3", 2), MEMBER("c2", 1)] })],
        error: null,
      },
    ];
    expect(await loadFeasibilityClocks()).toEqual([
      expect.objectContaining({ workOrderId: "wo-1", projectId: "p1" }),
      {
        workOrderId: "wo-2",
        projectId: null,
        coordinatorIds: ["c2", "c3"],
        clientName: "Meera Nair",
        feasibilityDate: "2026-10-01",
        completedAt: null,
        isCompleted: false,
      },
    ]);
  });

  it("reads only live, uncommissioned projects with a clock — cancelled and refunded ones are out", async () => {
    await loadFeasibilityClocks();
    const projects = callsOn("projects");
    expect(projects).toContainEqual(["eq", "is_completed", false]);
    expect(projects).toContainEqual(["is", "cancellation", null]);
    expect(projects).toContainEqual(["not", "feasibility_date", "is", null]);

    const columns = String(projects.find(([name]) => name === "select")?.[1]);
    expect(columns).toContain("work_order_id");
    expect(columns).toContain(
      "coordinators:work_order_coordinators!work_order_coordinators_work_order_id_fkey(coordinator_id, sort_order)",
    );
    // The deprecated projects.coordinator_id copy is not what the alerts go to.
    expect(columns.split("work_order:")[0]).not.toContain("coordinator_id");
  });

  it("reads only pending work orders with a date — approved ones are their projects, rejected ones have no clock", async () => {
    await loadFeasibilityClocks();
    const orders = callsOn("work_orders");
    expect(orders).toContainEqual(["eq", "status", "pending"]);
    expect(orders).toContainEqual(["not", "feasibility_date", "is", null]);
    expect(String(orders.find(([name]) => name === "select")?.[1])).toContain(
      "coordinators:work_order_coordinators!work_order_coordinators_work_order_id_fkey(coordinator_id, sort_order)",
    );
  });

  it("copes with a project whose work order cannot be read", async () => {
    db.pages = [{ data: [projectRow({ work_order: null })], error: null }, EMPTY];
    expect(await loadFeasibilityClocks()).toMatchObject([
      { projectId: "p1", workOrderId: "wo-1", coordinatorIds: [], clientName: "A project" },
    ]);
  });

  it("pages through long lists", async () => {
    db.pages = [
      { data: Array.from({ length: 1000 }, (_, i) => projectRow({ id: `p${i}` })), error: null },
      { data: [projectRow({ id: "p1000" })], error: null },
      { data: Array.from({ length: 1000 }, (_, i) => pendingRow({ id: `w${i}` })), error: null },
      EMPTY,
    ];
    expect(await loadFeasibilityClocks()).toHaveLength(2001);
    expect(db.calls.filter(([name]) => name === "range")).toEqual([
      ["range", 0, 999],
      ["range", 1000, 1999],
      ["range", 0, 999],
      ["range", 1000, 1999],
    ]);
  });

  it("fails the run when a lookup fails (no alerts is not the same as no sales)", async () => {
    db.pages = [{ data: null, error: { message: "permission denied" } }];
    await expect(loadFeasibilityClocks()).rejects.toThrow(
      "feasibility project lookup failed: permission denied",
    );
    db.pages = [EMPTY, { data: null, error: { message: "permission denied" } }];
    await expect(loadFeasibilityClocks()).rejects.toThrow(
      "feasibility work order lookup failed: permission denied",
    );
  });
});

describe("withCachedOfficeIds", () => {
  function store(
    officeIds: NotificationStore["officeIds"],
    supervisorIds: NotificationStore["supervisorIds"] = vi.fn(async () => []),
  ): NotificationStore {
    return {
      officeIds,
      supervisorIds,
      insert: vi.fn(async () => []),
      subscriptionsFor: vi.fn(async () => []),
      removeSubscriptions: vi.fn(async () => {}),
    };
  }

  it("looks the supervisors up once per run too, apart from the office", async () => {
    const office = vi.fn(async () => ["a1"]);
    const supervisors = vi.fn(async () => ["sup-1"]);
    const cached = withCachedOfficeIds(store(office, supervisors));
    expect(await cached.supervisorIds()).toEqual(["sup-1"]);
    expect(await cached.supervisorIds()).toEqual(["sup-1"]);
    expect(await cached.officeIds()).toEqual(["a1"]);
    expect(supervisors).toHaveBeenCalledTimes(1);
    expect(office).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed supervisor lookup", async () => {
    const supervisors = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValue(["sup-1"]);
    const cached = withCachedOfficeIds(store(async () => [], supervisors));
    await expect(cached.supervisorIds()).rejects.toThrow("blip");
    expect(await cached.supervisorIds()).toEqual(["sup-1"]);
  });

  it("looks the office up once per run", async () => {
    const lookup = vi.fn(async () => ["a1", "s1"]);
    const cached = withCachedOfficeIds(store(lookup));
    expect(await cached.officeIds()).toEqual(["a1", "s1"]);
    expect(await cached.officeIds()).toEqual(["a1", "s1"]);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failed lookup", async () => {
    const lookup = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValue(["a1"]);
    const cached = withCachedOfficeIds(store(lookup));
    await expect(cached.officeIds()).rejects.toThrow("blip");
    expect(await cached.officeIds()).toEqual(["a1"]);
  });

  it("passes every other store call straight through", async () => {
    const base = store(async () => []);
    const cached = withCachedOfficeIds(base);
    await cached.insert([]);
    expect(base.insert).toHaveBeenCalled();
  });
});
