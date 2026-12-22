import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseCsv } from "@/lib/csv";
import {
  CSV_HEADER,
  actorLabel,
  auditHref,
  auditQuery,
  changeParts,
  columnName,
  conflictChains,
  csvRow,
  csvText,
  describeChain,
  describeEntry,
  describeFilters,
  exportFileName,
  foldHashes,
  formatInstant,
  formatValue,
  isAllTime,
  isDrillDown,
  parseAuditFilters,
  relativeTime,
  searchWindow,
  tablesOfArea,
  utcIso,
  windowOf,
  type AuditEntry,
} from "./audit";

const ANU = "11111111-1111-4111-8111-111111111111";
const RAVI = "22222222-2222-4222-8222-222222222222";
const SALE = "33333333-3333-4333-8333-333333333333";

function entry(over: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: 1,
    at: "2026-12-22T08:30:05.123456+00:00",
    actorId: ANU,
    actorName: "Anu",
    actorRole: "admin",
    source: "app",
    tableName: "payments",
    recordId: "p-1",
    recordLabel: "Ravi Kumar",
    saleId: SALE,
    operation: "UPDATE",
    action: null,
    changed: { amount: { old: 25000, new: 52000 } },
    txid: 900,
    ip: "203.0.113.9",
    userAgent: "Mozilla/5.0",
    ...over,
  };
}

describe("the sentence an entry reads as", () => {
  it("names who changed which record, from what to what, in rupees", () => {
    expect(describeEntry(entry())).toBe("Anu changed Payment of Ravi Kumar: amount ₹25,000 → ₹52,000");
  });

  it("shows a few fields and counts the rest", () => {
    const e = entry({
      tableName: "work_orders",
      changed: {
        client_name: { old: "A", new: "B" },
        total_cost: { old: 100000, new: 120000 },
        status: { old: "pending", new: "approved" },
        plant_capacity: { old: "3kW", new: "5kW" },
      },
    });
    expect(describeEntry(e)).toBe(
      "Anu changed Sale of Ravi Kumar: client A → B; total cost ₹1,00,000 → ₹1,20,000; status pending → approved; and 1 more",
    );
  });

  it("describes an added or deleted row by its headline fields", () => {
    expect(
      describeEntry(entry({ operation: "INSERT", changed: { amount: 5000, method: "upi", notes: "x" } })),
    ).toBe("Anu added Payment of Ravi Kumar (amount ₹5,000, method upi)");
    expect(describeEntry(entry({ operation: "DELETE", changed: { amount: 5000 } }))).toBe(
      "Anu deleted Payment of Ravi Kumar (amount ₹5,000)",
    );
  });

  it("describes events and changes with no signed-in person", () => {
    expect(
      describeEntry(entry({ operation: "EVENT", action: "export.csv", tableName: "system", recordLabel: null })),
    ).toBe("Anu: Started a CSV download of the audit log");
    expect(actorLabel({ actorName: null, actorId: null, source: "sql" })).toBe("Database (no signed-in user)");
    expect(actorLabel({ actorName: null, actorId: null, source: "cron" })).toBe("Scheduled job");
    expect(actorLabel({ actorName: null, actorId: ANU, source: "app" })).toBe("Removed account");
  });

  it("words the decision on a coordinator's request", () => {
    const names = { u1: "Shyam" } as unknown as Parameters<typeof formatValue>[2];
    expect(formatValue("approval", "pending", names)).toBe("awaiting approval");
    expect(formatValue("approval", "approved", names)).toBe("approved");
    expect(columnName("approval_by")).toBe("decided by");
    expect(columnName("rejection_reason")).toBe("reason for rejecting");
  });

  it("names people by id, formats dates, booleans and empties", () => {
    const names = new Map([[RAVI, "Ravi"]]);
    expect(formatValue("assigned_to", RAVI, names)).toBe("Ravi");
    expect(formatValue("assigned_to", ANU, names)).toBe(ANU);
    expect(formatValue("paid_on", "2026-12-01")).toBe("01 Dec 2026");
    expect(formatValue("is_completed", true)).toBe("yes");
    expect(formatValue("phone", null)).toBe("empty");
    expect(formatValue("phone", "")).toBe("empty");
    expect(formatValue("roles", ["coordinator", "service_engineer"])).toBe("coordinator, service engineer");
    expect(formatValue("amount", 1234567.5)).toBe("₹12,34,567.5");
    expect(changeParts(entry({ changed: { assigned_to: { old: null, new: RAVI } } }), names)).toEqual([
      "assigned to empty → Ravi",
    ]);
  });

  it("shows instants in India time with seconds, and how long ago", () => {
    expect(formatInstant("2026-12-22T08:30:05.123456+00:00")).toMatch(/22 Dec 2026,? 14:00:05/);
    const now = Date.parse("2026-12-22T09:30:05Z");
    expect(relativeTime("2026-12-22T08:30:05Z", now)).toBe("1 h ago");
    expect(relativeTime("2026-12-22T09:30:00Z", now)).toBe("just now");
    expect(relativeTime("2026-12-20T09:30:05Z", now)).toBe("2 days ago");
    expect(utcIso("2026-12-22T08:30:05.123456+00:00")).toBe("2026-12-22T08:30:05.123Z");
  });
});

describe("conflict chains", () => {
  // Minutes past 10:00 IST.
  const at = (minute: number) => new Date(Date.parse("2026-12-22T04:30:00Z") + minute * 60_000).toISOString();

  it("finds a field changed by two people, in time order, and marks a change back", () => {
    const rows = [
      entry({ id: 3, at: at(45), actorId: ANU, actorName: "Anu", changed: { amount: { old: 52000, new: 25000 } } }),
      entry({ id: 1, at: at(2), actorId: ANU, actorName: "Anu", changed: { amount: { old: 20000, new: 25000 } } }),
      entry({ id: 2, at: at(40), actorId: RAVI, actorName: "Ravi", changed: { amount: { old: 25000, new: 52000 } } }),
    ];
    const chains = conflictChains(rows);
    expect(chains).toHaveLength(1);
    expect(chains[0]).toMatchObject({ tableName: "payments", recordId: "p-1", column: "amount" });
    expect(chains[0].steps.map((s) => [s.actor, s.to, s.revert])).toEqual([
      ["Anu", 25000, false],
      ["Ravi", 52000, false],
      ["Anu", 25000, true],
    ]);
    const lines = describeChain(chains[0]);
    expect(lines[0]).toMatch(/^Anu changed it from ₹20,000 to ₹25,000 at 10:02$/);
    expect(lines[1]).toMatch(/^Ravi changed it to ₹52,000 at 10:40$/);
    expect(lines[2]).toMatch(/^Anu changed it back to ₹25,000 at 10:45$/);
  });

  it("ignores fields one person changed, other records, inserts and events", () => {
    const rows = [
      entry({ id: 1, at: at(1), changed: { amount: { old: 1, new: 2 } } }),
      entry({ id: 2, at: at(2), changed: { amount: { old: 2, new: 3 } } }),
      entry({ id: 3, at: at(3), actorId: RAVI, recordId: "p-2", changed: { amount: { old: 1, new: 2 } } }),
      entry({ id: 4, at: at(4), actorId: RAVI, operation: "INSERT", changed: { amount: 5 } }),
      entry({ id: 5, at: at(5), actorId: RAVI, operation: "EVENT", changed: { amount: 5 } }),
      entry({ id: 6, at: at(6), actorId: RAVI, changed: { method: { old: "upi", new: "cash" } } }),
    ];
    expect(conflictChains(rows)).toEqual([]);
  });

  it("tells sources apart when there is no person (the server and direct SQL)", () => {
    const rows = [
      entry({ id: 1, at: at(1), actorId: null, actorName: null, source: "service", changed: { amount: { old: 1, new: 2 } } }),
      entry({ id: 2, at: at(2), actorId: null, actorName: null, source: "sql", changed: { amount: { old: 2, new: 3 } } }),
    ];
    expect(conflictChains(rows)).toHaveLength(1);
  });
});

describe("filters", () => {
  it("reads the URL, dropping anything malformed", () => {
    const f = parseAuditFilters({
      range: "30d",
      actor: ANU,
      area: "payment",
      op: "UPDATE",
      q: "  Ravi  ",
      table: "payments",
      record: "p-1",
      sale: "not-a-uuid",
      before_at: "2026-12-22T08:30:05.123456+00:00",
      before_id: "77",
      view: "conflicts",
    });
    expect(f).toMatchObject({
      preset: "30d",
      actor: ANU,
      area: "payment",
      operation: "UPDATE",
      q: "Ravi",
      table: "payments",
      record: "p-1",
      sale: null,
      beforeAt: "2026-12-22T08:30:05.123456+00:00",
      beforeId: 77,
      conflicts: true,
    });
    expect(parseAuditFilters({ actor: "x';drop", area: "secrets", op: "TRUNCATE", table: "Bad Name", record: "1" })).toMatchObject({
      actor: null,
      area: null,
      operation: null,
      table: null,
      record: null,
      preset: "7d",
    });
    // A custom range needs a real start day.
    expect(parseAuditFilters({ range: "custom", from: "2026-02-30" }).preset).toBe("7d");
    expect(parseAuditFilters({ q: "x".repeat(500) }).q).toHaveLength(100);
  });

  it("turns presets and IST days into UTC windows", () => {
    const base = parseAuditFilters({});
    expect(windowOf({ ...base, preset: "today" }, "2026-12-22")).toEqual({
      from: "2026-12-21T18:30:00.000Z",
      to: null,
    });
    expect(windowOf({ ...base, preset: "7d" }, "2026-12-22").from).toBe("2026-12-15T18:30:00.000Z");
    expect(windowOf({ ...base, preset: "custom", from: "2026-12-01", to: "2026-12-31" }, "2026-12-22")).toEqual({
      from: "2026-11-30T18:30:00.000Z",
      to: "2026-12-31T18:30:00.000Z",
    });
  });

  it("round-trips through the URL, the cursor only when asked", () => {
    const f = parseAuditFilters({ range: "custom", from: "2026-12-01", to: "2026-12-05", actor: ANU, view: "conflicts" });
    const withCursor = { ...f, beforeAt: "2026-12-02T00:00:00Z", beforeId: 5 };
    expect(parseAuditFilters(Object.fromEntries(new URLSearchParams(auditQuery(withCursor))))).toEqual(f);
    expect(auditQuery(withCursor, true)).toContain("before_id=5");
    expect(auditHref({})).toBe("/audit");
    expect(isDrillDown({ ...f, sale: SALE })).toBe(true);
    expect(tablesOfArea("incentive")).toEqual(["coordinator_incentives", "coordinator_incentive_payments"]);
    expect(describeFilters(f, new Map([[ANU, "Anu"]]))).toEqual([
      "From 2026-12-01 to 2026-12-05 (IST)",
      "By Anu",
      "Only fields changed by more than one person",
    ]);
  });

  it("describes the window really searched: a drill-down with no range chosen is all time", () => {
    const today = "2026-12-22";
    const sale = parseAuditFilters({ sale: SALE });
    const record = parseAuditFilters({ table: "payments", record: "p-1" });
    for (const f of [sale, record]) {
      expect(f.preset).toBe("7d");
      expect(isAllTime(f)).toBe(true);
      expect(searchWindow(f, today)).toEqual({ from: null, to: null });
      expect(describeFilters(f)[0]).toBe("All time");
      expect(describeFilters(f).join(" ")).not.toContain("7 days");
      // Its conflicts view is bounded to 30 days (auditRepository.conflicts).
      expect(describeFilters({ ...f, conflicts: true })[0]).toBe("30 days");
    }
    // A range chosen on a drill-down is honoured, and said.
    const month = parseAuditFilters({ sale: SALE, range: "30d" });
    expect(isAllTime(month)).toBe(false);
    expect(searchWindow(month, today)).toEqual(windowOf(month, today));
    expect(describeFilters(month)[0]).toBe("30 days");
    // Without a drill-down the default really is the last 7 days.
    const plain = parseAuditFilters({});
    expect(searchWindow(plain, today)).toEqual(windowOf(plain, today));
    expect(describeFilters(plain)[0]).toBe("7 days");
  });
});

describe("the CSV", () => {
  it("has one cell per header, IST and UTC times, and is safe to open in Excel", () => {
    const row = csvRow(
      entry({
        recordLabel: "=HYPERLINK(\"http://x\")",
        actorName: "+Anu",
        changed: { client_name: { old: "@a", new: "-b" } },
      }),
    );
    expect(row).toHaveLength(CSV_HEADER.length);
    expect(row[1]).toBe("2026-12-22T08:30:05.123Z");
    expect(row[2]).toBe("'+Anu");
    expect(row[6]).toBe("'=HYPERLINK(\"http://x\")");
    expect(row.every((cell) => !/^[=+\-@\t\r]/.test(cell))).toBe(true);
    const parsed = parseCsv(csvText([[...CSV_HEADER], row]));
    expect("rows" in parsed && parsed.rows[1]).toEqual(row);
  });

  it("names the file by day only, and fingerprints rows in order", () => {
    expect(exportFileName("csv", "2026-12-22")).toBe("bss-audit-2026-12-22.csv");
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    expect(foldHashes(["a", "b"], sha)).toBe(sha("a\nb"));
    expect(foldHashes(["a", "b"], sha)).not.toBe(foldHashes(["b", "a"], sha));
  });
});
