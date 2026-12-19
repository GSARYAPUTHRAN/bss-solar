import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSuperAdmin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requireSuperAdmin }));
const logAuditEvent = vi.hoisted(() => vi.fn());
vi.mock("@/server/audit-events", () => ({ logAuditEvent, currentClient: vi.fn(async () => null) }));
const repo = vi.hoisted(() => ({ people: vi.fn(), page: vi.fn() }));
vi.mock("@/server/data/audit.repository", () => ({ auditRepository: repo }));

import { NextRequest } from "next/server";
import { POST } from "./route";

const ME = { id: "99999999-9999-4999-8999-999999999999", full_name: "Owner", role: "superadmin" };
const RECORD = { table: "payments", record: "p-1" };

function post(fields: Record<string, string>, origin: string | null = "http://localhost") {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", host: "localhost" };
  if (origin) headers.origin = origin;
  return POST(
    new NextRequest("http://localhost/audit/report", { method: "POST", body: new URLSearchParams(fields), headers }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSuperAdmin.mockResolvedValue(ME);
  logAuditEvent.mockResolvedValue(true);
  repo.people.mockResolvedValue([]);
  repo.page.mockResolvedValue({ rows: [], next: null });
});

describe("POST /audit/report", () => {
  it("is the Super Admin's alone", async () => {
    requireSuperAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(post(RECORD)).rejects.toThrow("NEXT_REDIRECT");
    expect(repo.page).not.toHaveBeenCalled();
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("prints one record's history with its fingerprint, and records that it was made", async () => {
    const res = await post(RECORD);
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

  it("refuses a form posted from another site, or with no origin", async () => {
    for (const origin of ["https://evil.example", null]) {
      const res = await post(RECORD, origin);
      expect(res.status, String(origin)).toBe(403);
    }
    expect(repo.page).not.toHaveBeenCalled();
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("takes the search text from the posted body, and no longer answers a link", async () => {
    const res = await post({ q: "Ravi 98470", before_at: "2026-12-22T00:00:00Z", before_id: "5", view: "conflicts" });
    expect(res.status).toBe(200);
    const [filters] = repo.page.mock.calls[0];
    expect(filters).toMatchObject({ q: "Ravi 98470", beforeAt: null, beforeId: null, conflicts: false });
    const route = await import("./route");
    expect("GET" in route).toBe(false);
  });

  it("is not made when it cannot be recorded", async () => {
    logAuditEvent.mockResolvedValue(false);
    const res = await post(RECORD);
    expect(res.status).toBe(503);
  });
});
