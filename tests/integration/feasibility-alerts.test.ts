import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays } from "@/lib/domain/dates";
import { feasibilityEvents, type FeasibilityClock } from "@/lib/domain/notifications";
import { loadFeasibilityClocks } from "@/server/cron/feasibility";
import { istToday, localConfig, serviceClient, USERS } from "./helpers";
import { createFixtures, uniqueTag } from "./fixtures";

/**
 * The daily feasibility sweep's loader (src/server/cron/feasibility.ts)
 * against the real schema: it reads the sales whose 30-day feasibility clock
 * is running — live projects AND pending work orders with a date — with every
 * coordinator of the sale, in the sale's order. Nothing is delivered here; the
 * alerts are only computed, so no inbox is touched.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

const RAHUL = USERS.rahul.id;
const PRIYA = USERS.priya.id;

let today = "";
let clocks: FeasibilityClock[] = [];
const ids: Record<string, string> = {};

/** The loaded clock of one fixture sale, by its work order. */
const clockOf = (workOrderId: string) => clocks.find((c) => c.workOrderId === workOrderId);

beforeAll(async () => {
  const { url, serviceKey } = localConfig();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
  today = await istToday();
  const ago = (days: number) => addDays(today, -days);

  // A pending sale shared by Rahul and Priya, 3 days before its deadline.
  ids.pending = await fx.workOrder({
    client_name: `Alert Pending ${RUN}`,
    status: "pending",
    feasibility_date: ago(27),
  });
  await fx.team(ids.pending, [RAHUL, PRIYA]);

  ids.pendingNoDate = await fx.workOrder({
    client_name: `Alert Pending No Date ${RUN}`,
    status: "pending",
    feasibility_date: null,
  });
  ids.rejected = await fx.workOrder({
    client_name: `Alert Rejected ${RUN}`,
    status: "rejected",
    feasibility_date: ago(27),
  });

  // A live project, expired yesterday; Priya logged it, Rahul joined.
  const live = await fx.approvedProject({
    workOrder: {
      client_name: `Alert Live ${RUN}`,
      coordinator_id: PRIYA,
      feasibility_date: ago(31),
    },
    project: { feasibility_date: ago(31), current_stage: "material_dispatch" },
    partners: [RAHUL],
  });
  ids.live = live.workOrderId;
  ids.liveProject = live.projectId;

  const commissioned = await fx.approvedProject({
    workOrder: { client_name: `Alert Commissioned ${RUN}`, feasibility_date: ago(27) },
    project: {
      feasibility_date: ago(27),
      is_completed: true,
      current_stage: "plant_commissioning",
      completed_at: `${today}T04:00:00Z`,
    },
  });
  ids.commissioned = commissioned.workOrderId;

  const cancelled = await fx.approvedProject({
    workOrder: { client_name: `Alert Cancelled ${RUN}`, feasibility_date: ago(27) },
    project: { feasibility_date: ago(27), cancellation: "cancelled", cancelled_on: today },
  });
  ids.cancelled = cancelled.workOrderId;

  clocks = await loadFeasibilityClocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fx.cleanup();
});

describe("loadFeasibilityClocks", () => {
  it("reads a pending work order with a date — no project yet — with everyone on the sale", () => {
    expect(clockOf(ids.pending)).toEqual({
      workOrderId: ids.pending,
      projectId: null,
      coordinatorIds: [RAHUL, PRIYA],
      clientName: `Alert Pending ${RUN}`,
      feasibilityDate: addDays(today, -27),
      completedAt: null,
      isCompleted: false,
    });
  });

  it("reads a live project under its work order, its team in the sale's order", () => {
    expect(clockOf(ids.live)).toEqual({
      workOrderId: ids.live,
      projectId: ids.liveProject,
      coordinatorIds: [PRIYA, RAHUL],
      clientName: `Alert Live ${RUN}`,
      feasibilityDate: addDays(today, -31),
      completedAt: null,
      isCompleted: false,
      cancellation: null,
    });
  });

  it("leaves out every sale whose clock is not running", () => {
    for (const id of [ids.pendingNoDate, ids.rejected, ids.commissioned, ids.cancelled]) {
      expect(clockOf(id)).toBeUndefined();
    }
  });

  it("reads each sale once", () => {
    const mine = clocks.filter((c) => Object.values(ids).includes(c.workOrderId));
    expect(mine.map((c) => c.workOrderId).sort()).toEqual([ids.live, ids.pending].sort());
  });
});

describe("today's alerts for what was loaded", () => {
  it("warns the pending sale's team, urgently, linking to the work order", () => {
    const [event] = feasibilityEvents(clockOf(ids.pending)!, today);
    expect(event).toMatchObject({
      type: "feasibility.expiring",
      workOrderId: ids.pending,
      projectId: null,
      coordinatorIds: [RAHUL, PRIYA],
      daysLeft: 3,
      threshold: 3,
    });
  });

  it("tells the live project's team it expired yesterday", () => {
    expect(feasibilityEvents(clockOf(ids.live)!, today)).toEqual([
      expect.objectContaining({
        type: "feasibility.expired",
        workOrderId: ids.live,
        projectId: ids.liveProject,
        validUntil: addDays(today, -1),
      }),
    ]);
  });
});
