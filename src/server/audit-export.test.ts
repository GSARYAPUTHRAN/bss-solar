import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/lib/domain/audit";
import { parseAuditFilters } from "@/lib/domain/audit";

const chunks = vi.hoisted(() => vi.fn());
vi.mock("@/server/data/audit.repository", () => ({ auditRepository: { chunks } }));

import { csvExport, listingHash } from "./audit-export";

function entry(id: number): AuditEntry {
  return {
    id,
    at: "2026-12-22T08:30:05.123456+00:00",
    actorId: null,
    actorName: "Anu",
    actorRole: "admin",
    source: "app",
    tableName: "payments",
    recordId: `p-${id}`,
    recordLabel: "Ravi",
    saleId: null,
    operation: "UPDATE",
    action: null,
    changed: { amount: { old: 1, new: 2 } },
    txid: 9,
    ip: null,
    userAgent: null,
    rowHash: `h${id}`,
  };
}

/** An async generator over the given chunks, returning `result`. */
function generator(parts: AuditEntry[][], result: { count: number; truncated: boolean }) {
  return (async function* () {
    for (const part of parts) yield part;
    return result;
  })();
}

async function read(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  // Keep the byte-order mark: it is part of what is checked.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out += decoder.decode(value, { stream: true });
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

beforeEach(() => vi.clearAllMocks());

describe("the audit CSV download", () => {
  it("streams a BOM, the header, every chunk, and a summary with the listing's SHA-256", async () => {
    chunks.mockReturnValue(generator([[entry(3), entry(2)], [entry(1)]], { count: 3, truncated: false }));
    const done = vi.fn();
    const out = csvExport(parseAuditFilters({}), "2026-12-22", new Map(), done);
    expect(out.fileName).toBe("bss-audit-2026-12-22.csv");
    const text = await read(out.body);

    expect(text.startsWith("﻿Time (IST),Time (UTC),Who")).toBe(true);
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(1 + 3 + 1);
    expect(lines.at(-1)).toContain("3 entries");
    expect(lines.at(-1)).toContain("complete");
    const expected = sha("h3\nh2\nh1");
    expect(lines.at(-1)).toContain(`SHA-256 ${expected}`);
    // The same figure as the evidence report computes for the same rows.
    expect(listingHash(["h3", "h2", "h1"])).toBe(expected);
    expect(done).toHaveBeenCalledOnce();
    expect(done).toHaveBeenCalledWith({ count: 3, truncated: false, sha256: expected, complete: true });
  });

  it("says when the file was cut at the limit", async () => {
    chunks.mockReturnValue(generator([[entry(2), entry(1)]], { count: 2, truncated: true }));
    const done = vi.fn();
    const text = await read(csvExport(parseAuditFilters({}), "2026-12-22", new Map(), done, 2).body);
    expect(text).toMatch(/CUT at 2 entries - narrow the date range/);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ truncated: true, complete: true }));
  });

  it("records an export that failed half-way as incomplete", async () => {
    chunks.mockReturnValue(
      (async function* () {
        yield [entry(1)];
        throw new Error("boom");
      })(),
    );
    const done = vi.fn();
    await expect(read(csvExport(parseAuditFilters({}), "2026-12-22", new Map(), done).body)).rejects.toThrow("boom");
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ count: 1, complete: false }));
  });
});
