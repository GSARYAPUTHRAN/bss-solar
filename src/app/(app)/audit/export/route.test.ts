import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSuperAdmin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ requireSuperAdmin }));
const logAuditEvent = vi.hoisted(() => vi.fn());
vi.mock("@/server/audit-events", () => ({
  logAuditEvent,
  currentClient: vi.fn(async () => ({ ip: "203.0.113.9", userAgent: "UA" })),
}));
const repo = vi.hoisted(() => ({ people: vi.fn(), chunks: vi.fn(), page: vi.fn() }));
vi.mock("@/server/data/audit.repository", () => ({ auditRepository: repo }));

import { NextRequest } from "next/server";
import { POST } from "./route";

const ME = { id: "99999999-9999-4999-8999-999999999999", full_name: "Owner", role: "superadmin" };

function post(fields: Record<string, string>, origin: string | null = "http://localhost") {
  const body = new URLSearchParams(fields);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", host: "localhost" };
  if (origin) headers.origin = origin;
  return POST(new NextRequest("http://localhost/audit/export", { method: "POST", body, headers }));
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSuperAdmin.mockResolvedValue(ME);
  logAuditEvent.mockResolvedValue(true);
  repo.people.mockResolvedValue([]);
  repo.chunks.mockReturnValue(
    (async function* () {
      return { count: 0, truncated: false };
    })(),
  );
});

describe("POST /audit/export", () => {
  it("is the Super Admin's alone: anyone else is sent away before anything is read", async () => {
    requireSuperAdmin.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(post({})).rejects.toThrow("NEXT_REDIRECT");
    expect(repo.people).not.toHaveBeenCalled();
    expect(repo.chunks).not.toHaveBeenCalled();
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("refuses a form posted from another site, or with no origin", async () => {
    for (const origin of ["https://evil.example", "http://localhost.evil.example", null]) {
      const res = await post({}, origin);
      expect(res.status, String(origin)).toBe(403);
    }
    expect(repo.chunks).not.toHaveBeenCalled();
  });

  it("streams the CSV of the posted filters, recording the export before and after", async () => {
    const res = await post({ area: "payment", before_at: "2026-12-22T00:00:00Z", before_id: "5", view: "conflicts" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="bss-audit-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ actorId: ME.id, action: "export.csv" }));
    const text = await res.text();
    expect(text).toContain("0 entries");
    // The listing's place does not travel into a download.
    const [filters] = repo.chunks.mock.calls[0];
    expect(filters).toMatchObject({ area: "payment", beforeAt: null, beforeId: null, conflicts: false });
    expect(logAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "export.csv.done",
        detail: expect.objectContaining({ entries: 0, complete: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      }),
    );
  });

  it("makes no file when the export cannot be recorded", async () => {
    logAuditEvent.mockResolvedValue(false);
    const res = await post({});
    expect(res.status).toBe(503);
    expect(repo.chunks).not.toHaveBeenCalled();
  });
});
