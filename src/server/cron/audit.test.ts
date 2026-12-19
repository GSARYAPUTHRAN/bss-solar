import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));
const logAuditEvent = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/server/audit-events", () => ({ logAuditEvent }));

import { runAuditUpkeep } from "./audit";

beforeEach(() => vi.clearAllMocks());

describe("the audit log's daily upkeep", () => {
  it("creates the months ahead and records the run, deleting nothing", async () => {
    rpc.mockResolvedValue({ data: 1, error: null });
    await expect(runAuditUpkeep()).resolves.toEqual({ partitionsCreated: 1 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("audit_ensure_partitions", { p_months_ahead: 3 });
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: null, action: "cron.daily", source: "cron", detail: { partitions_created: 1 } }),
    );
  });

  it("fails the job when the partitions cannot be made", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    await expect(runAuditUpkeep()).rejects.toThrow("permission denied");
    expect(logAuditEvent).not.toHaveBeenCalled();
  });
});
