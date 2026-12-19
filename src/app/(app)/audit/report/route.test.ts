import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSuperAdmin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requireSuperAdmin }));
const logAuditEvent = vi.hoisted(() => vi.fn());
vi.mock("@/server/audit-events", () => ({ logAuditEvent, currentClient: vi.fn(async () => null) }));
const repo = vi.hoisted(() => ({ people: vi.fn(), page: vi.fn() }));
vi.mock("@/server/data/audit.repository", () => ({ auditRepository: repo }));

import { NextRequest } from "next/server";
import { GET } from "./route";

const ME = { id: "99999999-9999-4999-8999-999999999999", full_name: "Owner", role: "superadmin" };
const RECORD = "table=payments&record=p-1";

const get = (qs: string) => GET(new NextRequest(`http://localhost/audit/report?${qs}`));

beforeEach(() => {
  vi.clearAllMocks();
  requireSuperAdmin.mockResolvedValue(ME);
  logAuditEvent.mockResolvedValue(true);
  repo.people.mockResolvedValue([]);
  repo.page.mockResolvedValue({ rows: [], next: null });
});

describe("GET /audit/report", () => {
  it("is the Super Admin's alone", async () => {
    requireSuperAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(get(RECORD)).rejects.toThrow("NEXT_REDIRECT");
    expect(repo.page).not.toHaveBeenCalled();
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("prints one record's history with its fingerprint, and records that it was made", async () => {
    const res = await get(RECORD);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("Record: Payment p-1");
    expect(html).toContain("Owner (Super Admin)");
    const [filters, , size, hashed] = repo.page.mock.calls[0];
    expect(filters).toMatchObject({ table: "payments", record: "p-1" });
    expect([size, hashed]).toEqual([500, true]);
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ actorId: ME.id, action: "export.report" }));
  });

  it("is not made when it cannot be recorded", async () => {
    logAuditEvent.mockResolvedValue(false);
    const res = await get(RECORD);
    expect(res.status).toBe(503);
  });
});
