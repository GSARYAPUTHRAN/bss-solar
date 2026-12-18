import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { loadMeterWaiting, runMeterReminders } from "./meter";
import type { MeterWait, NotificationEvent } from "@/lib/domain/notifications";
import type { DeliveryReport } from "@/server/notifications/deliver";

const TODAY = "2026-12-24";

const wait = (over: Partial<MeterWait> = {}): MeterWait => ({
  projectId: "p1",
  coordinatorIds: ["c1", "c2"],
  clientName: "Anand Kumar",
  // 10 Dec IST: 14 days before TODAY.
  stageEnteredAt: "2026-12-10T02:30:00Z",
  ...over,
});

const report = (e: NotificationEvent): DeliveryReport => ({
  type: e.type,
  recipients: 3,
  inserted: 3,
  pushed: 2,
  failedPushes: 0,
  prunedSubscriptions: 0,
});

describe("runMeterReminders", () => {
  it("reminds the projects that have waited a whole number of weeks, and totals the results", async () => {
    const deliver = vi.fn(async (e: NotificationEvent) => report(e));
    const result = await runMeterReminders({
      today: TODAY,
      loadWaiting: async () => [
        wait({ projectId: "two-weeks" }),
        wait({ projectId: "three-days", stageEnteredAt: "2026-12-21T05:00:00Z" }),
        wait({ projectId: "nine-days", stageEnteredAt: "2026-12-15T05:00:00Z" }),
        wait({ projectId: "one-week", stageEnteredAt: "2026-12-17T05:00:00Z" }),
      ],
      deliver,
    });
    expect(result).toEqual({
      date: TODAY,
      waiting: 4,
      events: 2,
      delivered: 2,
      failed: 0,
      inserted: 6,
      pushed: 4,
    });
    const sent = deliver.mock.calls.map(([e]) => e);
    expect(sent.map((e) => (e as { projectId: string }).projectId).sort()).toEqual(["one-week", "two-weeks"]);
    expect(sent.every((e) => e.type === "project.meter_reminder")).toBe(true);
  });

  it("a failed delivery does not stop the others", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deliver = vi
      .fn<(e: NotificationEvent) => Promise<DeliveryReport>>()
      .mockRejectedValueOnce(new Error("db down"))
      .mockImplementation(async (e) => report(e));
    const result = await runMeterReminders({
      today: TODAY,
      loadWaiting: async () => [wait({ projectId: "a" }), wait({ projectId: "b" })],
      deliver,
      concurrency: 1,
    });
    expect(result).toMatchObject({ events: 2, delivered: 1, failed: 1 });
    error.mockRestore();
  });

  it("does nothing when no project waits", async () => {
    const deliver = vi.fn();
    const result = await runMeterReminders({ today: TODAY, loadWaiting: async () => [], deliver });
    expect(result).toMatchObject({ waiting: 0, events: 0, delivered: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe("loadMeterWaiting", () => {
  beforeEach(() => {
    db.calls = [];
    db.pages = [];
  });

  it("reads live projects at Meter Installation only, with every coordinator in the sale's order", async () => {
    db.pages = [
      {
        data: [
          {
            id: "p1",
            stage_entered_at: "2026-12-10T02:30:00Z",
            work_order: {
              client_name: "Anand Kumar",
              coordinators: [
                { coordinator_id: "c2", sort_order: 2 },
                { coordinator_id: "c1", sort_order: 1 },
              ],
            },
          },
        ],
        error: null,
      },
    ];
    const rows = await loadMeterWaiting();
    expect(rows).toEqual([
      { projectId: "p1", coordinatorIds: ["c1", "c2"], clientName: "Anand Kumar", stageEnteredAt: "2026-12-10T02:30:00Z" },
    ]);
    expect(db.calls).toContainEqual(["from", "projects"]);
    expect(db.calls).toContainEqual(["eq", "current_stage", "meter_installation"]);
    expect(db.calls).toContainEqual(["eq", "is_completed", false]);
    expect(db.calls).toContainEqual(["is", "cancellation", null]);
  });

  it("fails the run when a page fails", async () => {
    db.pages = [{ data: null, error: { message: "boom" } }];
    await expect(loadMeterWaiting()).rejects.toThrow("meter project lookup failed: boom");
  });
});
