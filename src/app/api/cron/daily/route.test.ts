import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/server/cron/feasibility", () => ({
  runFeasibilityAlerts: vi.fn(),
  loadFeasibilityClocks: vi.fn(),
  cronDeliverer: vi.fn(() => vi.fn()),
}));

vi.mock("@/server/cron/meter", () => ({
  runMeterReminders: vi.fn(),
  loadMeterWaiting: vi.fn(),
}));

vi.mock("@/server/cron/collections", () => ({
  runCollectionAlerts: vi.fn(),
  loadCollectionWatches: vi.fn(),
}));

vi.mock("@/server/cron/audit", () => ({
  runAuditUpkeep: vi.fn(),
}));

import { NextRequest } from "next/server";
import { GET } from "./route";
import { runFeasibilityAlerts } from "@/server/cron/feasibility";
import { runMeterReminders } from "@/server/cron/meter";
import { runCollectionAlerts } from "@/server/cron/collections";
import { runAuditUpkeep } from "@/server/cron/audit";

const run = vi.mocked(runFeasibilityAlerts);
const runMeter = vi.mocked(runMeterReminders);
const runCollections = vi.mocked(runCollectionAlerts);
const COLLECTIONS = { date: "2026-10-10", watched: 2, events: 1, delivered: 1, failed: 0, inserted: 2, pushed: 0 };
const METER = { date: "2026-10-10", waiting: 1, events: 1, delivered: 1, failed: 0, inserted: 2, pushed: 1 };
const SECRET = "cron-test-secret";

function call(authorization?: string) {
  const headers = authorization ? { authorization } : undefined;
  return GET(new NextRequest("http://localhost/api/cron/daily", { headers }));
}

const REPORT = {
  date: "2026-10-10",
  salesScanned: 3,
  events: 2,
  delivered: 2,
  failed: 0,
  inserted: 4,
  pushed: 2,
  failedPushes: 0,
  prunedSubscriptions: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runAuditUpkeep).mockResolvedValue({ partitionsCreated: 0, partitionsSkipped: [] });
  vi.stubEnv("CRON_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/cron/daily", () => {
  it("refuses everything when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects a missing or wrong bearer token", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the feasibility alerts and returns the report", async () => {
    run.mockResolvedValue(REPORT);
    runMeter.mockResolvedValue(METER);
    runCollections.mockResolvedValue(COLLECTIONS);
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      feasibility: REPORT,
      meter: METER,
      collections: COLLECTIONS,
      audit: { partitionsCreated: 0, partitionsSkipped: [] },
    });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }),
    );
  });

  it("returns 500 without leaking internals when the job fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    run.mockRejectedValue(new Error("SUPABASE_SERVICE_ROLE_KEY is required"));
    runMeter.mockResolvedValue(METER);
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("SERVICE_ROLE");
    error.mockRestore();
  });

  it("a failing feasibility job does not cost the meter reminders their run, and vice versa", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    run.mockRejectedValue(new Error("boom"));
    runMeter.mockResolvedValue(METER);
    expect((await call(`Bearer ${SECRET}`)).status).toBe(500);
    expect(runMeter).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    run.mockResolvedValue(REPORT);
    runMeter.mockRejectedValue(new Error("boom"));
    expect((await call(`Bearer ${SECRET}`)).status).toBe(500);
    expect(run).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
