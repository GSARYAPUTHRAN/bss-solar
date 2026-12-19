import { describe, expect, it } from "vitest";
import { escapeHtml, renderEvidenceReport } from "./audit-report";
import type { AuditEntry } from "./audit";

const ENTRY: AuditEntry = {
  id: 42,
  at: "2026-12-22T08:30:05.123456+00:00",
  actorId: "11111111-1111-4111-8111-111111111111",
  actorName: "<script>alert(1)</script>",
  actorRole: "admin",
  source: "app",
  tableName: "payments",
  recordId: "p-1",
  recordLabel: "Ravi \"Kumar\" & Sons",
  saleId: null,
  operation: "UPDATE",
  action: null,
  changed: { amount: { old: 25000, new: 52000 } },
  txid: 900,
  ip: "203.0.113.9",
  userAgent: "<img src=x onerror=alert(1)>",
};

describe("the evidence report", () => {
  it("escapes every value it prints", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
    const html = renderEvidenceReport({
      generatedAt: "2026-12-22T09:00:00.000Z",
      generatedBy: "Owner (Super Admin)",
      scope: ["Record: Payment p-1"],
      entries: [ENTRY],
      truncated: false,
      sha256: "ab".repeat(32),
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Ravi &quot;Kumar&quot; &amp; Sons");
  });

  it("states when, by whom, the scope, the count, the fingerprint and the limits", () => {
    const html = renderEvidenceReport({
      generatedAt: "2026-12-22T09:00:00.000Z",
      generatedBy: "Owner (Super Admin)",
      scope: ["7 days", "By Anu"],
      entries: [ENTRY, { ...ENTRY, id: 43 }],
      truncated: true,
      sha256: "cd".repeat(32),
    });
    expect(html).toContain("Owner (Super Admin)");
    expect(html).toContain("7 days<br>By Anu");
    expect(html).toMatch(/<th>Entries<\/th><td>2 \(the newest; more matched/);
    expect(html).toContain("cd".repeat(32));
    expect(html).toContain("₹25,000 → ₹52,000");
    expect(html).toContain("It does not show who was physically using the account.");
    expect(html).toContain("entry #43");
  });

  it("says so when nothing matched", () => {
    const html = renderEvidenceReport({
      generatedAt: "2026-12-22T09:00:00.000Z",
      generatedBy: "Owner",
      scope: [],
      entries: [],
      truncated: false,
      sha256: "0".repeat(64),
    });
    expect(html).toContain("No entries match.");
  });
});
