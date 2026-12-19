import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
const logAuditEvent = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/server/audit-events", () => ({ logAuditEvent }));

import { runAuditUpkeep } from "./audit";

beforeEach(() => vi.clearAllMocks());

describe("the audit log's daily upkeep", () => {
  it("creates the months ahead and records the run, deleting nothing", async () => {
    rpc.mockResolvedValue({ data: { created: 1, skipped: [] }, error: null });
    await expect(runAuditUpkeep()).resolves.toEqual({ partitionsCreated: 1, partitionsSkipped: [] });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("audit_ensure_partitions", { p_months_ahead: 3 });
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: null, action: "cron.daily", source: "cron", detail: { partitions_created: 1 } }),
    );
  });

  it("reports the months it skipped, and why, in its result and its log entry", async () => {
    const skipped = [
      { month: "2027-03", reason: "busy" },
      { month: "2027-04", reason: "rows_in_default" },
    ];
    rpc.mockResolvedValue({ data: { created: 0, skipped }, error: null });
    await expect(runAuditUpkeep()).resolves.toEqual({ partitionsCreated: 0, partitionsSkipped: skipped });
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { partitions_created: 0, partitions_skipped: skipped } }),
    );
  });

  it("fails the job when the partitions cannot be made", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    await expect(runAuditUpkeep()).rejects.toThrow("permission denied");
    expect(logAuditEvent).not.toHaveBeenCalled();
  });
});
