import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
const createAdminClient = vi.hoisted(() => vi.fn(() => ({ rpc })));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "UA" })),
}));

import { logAuditEvent } from "./audit-events";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("logAuditEvent", () => {
  it("writes through log_audit_event with the visitor of the current request", async () => {
    rpc.mockResolvedValue({ error: null });
    await expect(
      logAuditEvent({ actorId: "u-1", action: "team.member_deleted", table: "profiles", recordId: "x", label: "Anu" }),
    ).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("log_audit_event", {
      p_actor: "u-1",
      p_action: "team.member_deleted",
      p_table: "profiles",
      p_record_id: "x",
      p_label: "Anu",
      p_detail: undefined,
      p_source: "app",
      p_ip: "203.0.113.7",
      p_user_agent: "UA",
    });
  });

  it("names no one for the daily job", async () => {
    rpc.mockResolvedValue({ error: null });
    await logAuditEvent({ actorId: null, action: "cron.daily", source: "cron", client: null });
    expect(rpc).toHaveBeenCalledWith("log_audit_event", expect.objectContaining({ p_actor: null, p_ip: undefined }));
  });

  it("never throws: a failure is reported as false", async () => {
    rpc.mockResolvedValue({ error: { message: "nope" } });
    await expect(logAuditEvent({ actorId: "u", action: "auth.login" })).resolves.toBe(false);
    createAdminClient.mockImplementationOnce(() => {
      throw new Error("no service key");
    });
    await expect(logAuditEvent({ actorId: "u", action: "auth.login" })).resolves.toBe(false);
  });
});
