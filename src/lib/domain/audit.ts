/**
 * The audit log (audit_log, written by database triggers; docs/AUDIT.md) as
 * the Super Admin reads it: friendly names for tables and columns, the
 * sentence a change reads as, the filters and their URL form, the chain of
 * conflicting edits, and the CSV of a listing. Pure — nothing here reads the
 * database — so all of it is unit-tested.
 */
import { spreadsheetText, toCsv } from "@/lib/csv";
import { SYSTEM_TYPE_LABELS, type SystemType } from "./plant-details";

/** One row of the listing (audit_search), as the page uses it. */
export interface AuditEntry {
  id: number;
  /** The instant, as the database wrote it (microseconds kept for the cursor). */
  at: string;
  actorId: string | null;
  actorName: string | null;
  actorRole: string | null;
  source: string;
  tableName: string;
  recordId: string | null;
  recordLabel: string | null;
  saleId: string | null;
  operation: "INSERT" | "UPDATE" | "DELETE" | "EVENT";
  action: string | null;
  /** UPDATE: {column: {old, new}}. INSERT / DELETE: the row. EVENT: details. */
  changed: Record<string, unknown> | null;
  txid: number;
  ip: string | null;
  userAgent: string | null;
  /** Only when the listing was asked for hashes (reports and exports). */
  rowHash?: string | null;
}

// ============ NAMES ============

/** The audited tables, in the words the owner uses. */
export const TABLE_NAMES: Record<string, string> = {
  work_orders: "Sale",
  work_order_coordinators: "Sale coordinator",
  projects: "Project",
  project_milestones: "Step",
  payments: "Payment",
  coordinator_incentives: "Incentive",
  coordinator_incentive_payments: "Incentive payment",
  service_tickets: "Ticket",
  service_plants: "Plant",
  collection_followups: "Follow-up",
  profiles: "Team member",
  system: "System",
};

/** The Area filter: a friendly name over one or more tables. */
export const AREAS = [
  { value: "sale", label: "Sale", tables: ["work_orders", "work_order_coordinators"] },
  { value: "project", label: "Project", tables: ["projects"] },
  { value: "step", label: "Step", tables: ["project_milestones"] },
  { value: "payment", label: "Payment", tables: ["payments"] },
  {
    value: "incentive",
    label: "Incentive",
    tables: ["coordinator_incentives", "coordinator_incentive_payments"],
  },
  { value: "ticket", label: "Ticket", tables: ["service_tickets"] },
  { value: "plant", label: "Plant", tables: ["service_plants"] },
  { value: "followup", label: "Follow-up", tables: ["collection_followups"] },
  { value: "team", label: "Team member", tables: ["profiles"] },
  { value: "system", label: "System events", tables: ["system"] },
] as const;

export const OPERATIONS = [
  { value: "INSERT", label: "Added" },
  { value: "UPDATE", label: "Changed" },
  { value: "DELETE", label: "Deleted" },
  { value: "EVENT", label: "Event" },
] as const;

export const SOURCES: Record<string, string> = {
  app: "the app",
  service: "the server",
  cron: "a scheduled job",
  sql: "direct database access",
  auth: "the sign-in service",
};

export function tableName(table: string): string {
  return TABLE_NAMES[table] ?? table.replaceAll("_", " ");
}

const COLUMN_NAMES: Record<string, string> = {
  client_name: "client",
  client_phone: "phone",
  plant_capacity: "capacity",
  advance_amount: "advance",
  advance_method: "advance method",
  advance_paid_on: "advance paid on",
  advance_reference: "advance reference",
  total_cost: "total cost",
  order_date: "order date",
  consumer_number: "consumer number",
  kseb_section: "KSEB section",
  financing_type: "financing",
  loan_bank_name: "bank",
  loan_handled_by: "loan handled by",
  system_type: "system type",
  feasibility_date: "feasibility date",
  site_survey_on: "site survey on",
  location_url: "location link",
  current_stage: "stage",
  is_completed: "completed",
  completed_at: "completed at",
  completed_on: "done on",
  started_at: "started at",
  paid_on: "paid on",
  paid_by_office: "paid by office",
  work_order_id: "sale",
  coordinator_id: "coordinator",
  recorded_by: "recorded by",
  created_by: "created by",
  assigned_to: "assigned to",
  added_by: "added by",
  cancelled_by: "cancelled by",
  cancelled_on: "cancelled on",
  cancellation_remarks: "cancellation remarks",
  documents_handed_over_on: "documents handed over on",
  documents_handed_over_by: "documents handed over by",
  ticket_no: "ticket no.",
  ticket_type: "type",
  scheduled_date: "scheduled for",
  service_date: "service date",
  service_charge: "service charge",
  cost_of_spares: "spares",
  amc_charge: "AMC charge",
  full_name: "name",
  sort_order: "order",
  next_followup_on: "next follow-up",
  promised_on: "promised on",
  request_id: "request id",
  approval_by: "decided by",
  approval_at: "decided at",
  rejection_reason: "reason for rejecting",
};

export function columnName(column: string): string {
  return COLUMN_NAMES[column] ?? column.replaceAll("_", " ");
}

// ============ VALUES ============

/** Columns that hold rupees. */
const MONEY = new Set([
  "amount",
  "advance_amount",
  "total_cost",
  "total",
  "service_charge",
  "cost_of_spares",
  "amc_charge",
  "coordinator_incentive",
]);

/** Columns that hold a person's id (shown by name where known). */
const PERSON = new Set([
  "coordinator_id",
  "recorded_by",
  "created_by",
  "assigned_to",
  "added_by",
  "cancelled_by",
  "documents_handed_over_by",
  "updated_by",
  "approval_by",
]);

const IST = "Asia/Kolkata";

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const dayFormat = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: IST,
});

const instantFormat = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: IST,
});

const clockFormat = new Intl.DateTimeFormat("en-IN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: IST,
});

/** An instant in India time with seconds: "22 Dec 2026, 14:03:05". */
export function formatInstant(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : instantFormat.format(d);
}

/** The time of day in India: "14:03". */
export function formatClock(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : clockFormat.format(d);
}

/** "3 min ago", "2 days ago" (an exact time is always shown beside it). */
export function relativeTime(value: string, now: number): string {
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
  return `${Math.round(days / 30)} months ago`;
}

export type NameLookup = ReadonlyMap<string, string> | Record<string, string>;

function nameOf(lookup: NameLookup | undefined, id: string): string | undefined {
  if (!lookup) return undefined;
  return lookup instanceof Map ? lookup.get(id) : (lookup as Record<string, string>)[id];
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** One stored value, as a person reads it. */
export function formatValue(column: string, value: unknown, names?: NameLookup): string {
  if (value === null || value === undefined) return "empty";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") {
    return MONEY.has(column) ? inr.format(value) : String(value);
  }
  if (typeof value === "string") {
    if (PERSON.has(column)) return nameOf(names, value) ?? value;
    if (column === "system_type" && Object.hasOwn(SYSTEM_TYPE_LABELS, value)) {
      return SYSTEM_TYPE_LABELS[value as SystemType];
    }
    if (column === "approval" && value === "pending") return "awaiting approval";
    if (DATE_ONLY.test(value)) {
      const d = new Date(`${value}T00:00:00+05:30`);
      return Number.isNaN(d.getTime()) ? value : dayFormat.format(d);
    }
    if (TIMESTAMP.test(value)) return formatInstant(value);
    return value === "" ? "empty" : value.replaceAll("_", " ");
  }
  if (Array.isArray(value)) return value.length === 0 ? "empty" : value.map((v) => formatValue(column, v, names)).join(", ");
  return JSON.stringify(value);
}

// ============ SENTENCES ============

const EVENT_NAMES: Record<string, string> = {
  "audit.enabled": "Audit logging started",
  "audit.month_dropped": "An old month of the log was removed",
  "export.csv": "Started a CSV download of the audit log",
  "export.csv.done": "Finished a CSV download of the audit log",
  "export.report": "Opened an evidence report",
  "team.member_created": "Created a team account",
  "team.member_deleted": "Deleted a team account",
  "team.credentials_changed": "Changed a team member's sign-in details",
  "auth.login": "Signed in",
  "import.finished": "Finished a bulk import",
  "cron.daily": "The daily job ran",
  "data.wiped": "Business data was wiped",
  "data.reset": "Business data and accounts were reset",
};

export function eventName(action: string | null): string {
  if (!action) return "Event";
  return EVENT_NAMES[action] ?? action.replaceAll(/[._]/g, " ");
}

/** Who made the change, for a heading: the person, or what stood in for one. */
export function actorLabel(entry: Pick<AuditEntry, "actorName" | "actorId" | "source">): string {
  if (entry.actorName) return entry.actorName;
  if (entry.actorId) return "Removed account";
  switch (entry.source) {
    case "sql":
      return "Database (no signed-in user)";
    case "cron":
      return "Scheduled job";
    case "auth":
      return "Sign-in service";
    case "service":
      return "Server (no signed-in user)";
    default:
      return "Unknown";
  }
}

function pair(value: unknown): { old: unknown; new: unknown } {
  if (value && typeof value === "object" && "new" in value) {
    const v = value as { old?: unknown; new?: unknown };
    return { old: v.old, new: v.new };
  }
  return { old: undefined, new: value };
}

/** The changed fields of an UPDATE, as "amount ₹25,000 → ₹52,000". */
export function changeParts(entry: AuditEntry, names?: NameLookup): string[] {
  const changed = entry.changed ?? {};
  return Object.entries(changed).map(([column, value]) => {
    const { old, new: now } = pair(value);
    return `${columnName(column)} ${formatValue(column, old, names)} → ${formatValue(column, now, names)}`;
  });
}

/** The few fields that say what an added or deleted row is. */
const HEADLINE_COLUMNS = ["amount", "purpose", "method", "stage", "status", "outcome", "role", "total_cost", "assigned_to"];

function rowParts(entry: AuditEntry, names?: NameLookup): string[] {
  const row = entry.changed ?? {};
  const keys = HEADLINE_COLUMNS.filter((k) => k in row);
  return keys.map((k) => `${columnName(k)} ${formatValue(k, row[k], names)}`);
}

/**
 * "Anu changed Payment of Ravi Kumar: amount ₹25,000 → ₹52,000". `maxFields`
 * keeps a phone line short; the full change is one tap away.
 */
export function describeEntry(entry: AuditEntry, names?: NameLookup, maxFields = 3): string {
  const who = actorLabel(entry);
  if (entry.operation === "EVENT") {
    const detail = entry.recordLabel ? ` — ${entry.recordLabel}` : "";
    return `${who}: ${eventName(entry.action)}${detail}`;
  }
  const subject = `${tableName(entry.tableName)}${entry.recordLabel ? ` of ${entry.recordLabel}` : ""}`;
  if (entry.operation === "UPDATE") {
    const parts = changeParts(entry, names);
    const shown = parts.slice(0, maxFields).join("; ");
    const more = parts.length > maxFields ? `; and ${parts.length - maxFields} more` : "";
    return `${who} changed ${subject}: ${shown}${more}`;
  }
  const verb = entry.operation === "INSERT" ? "added" : "deleted";
  const parts = rowParts(entry, names).slice(0, maxFields);
  return `${who} ${verb} ${subject}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
}

// ============ CONFLICTS ============

export interface ChainStep {
  at: string;
  actor: string;
  actorId: string | null;
  from: unknown;
  to: unknown;
  /** The change put the value back to what it was before the previous change. */
  revert: boolean;
}

export interface ConflictChain {
  tableName: string;
  recordId: string;
  recordLabel: string | null;
  column: string;
  steps: ChainStep[];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Fields that more than one person changed: for each (record, column) with
 * edits by two or more different people, the edits in time order. Entries may
 * come in any order; only UPDATEs of the listing are considered.
 */
export function conflictChains(entries: readonly AuditEntry[]): ConflictChain[] {
  const groups = new Map<string, { head: AuditEntry; steps: ChainStep[] }>();
  const ordered = [...entries].sort((a, b) => {
    const d = new Date(a.at).getTime() - new Date(b.at).getTime();
    return d !== 0 ? d : a.id - b.id;
  });
  for (const e of ordered) {
    if (e.operation !== "UPDATE" || !e.changed || !e.recordId) continue;
    for (const [column, value] of Object.entries(e.changed)) {
      const { old, new: now } = pair(value);
      const key = `${e.tableName}\u0000${e.recordId}\u0000${column}`;
      let group = groups.get(key);
      if (!group) {
        group = { head: e, steps: [] };
        groups.set(key, group);
      }
      const prev = group.steps.at(-1);
      group.steps.push({
        at: e.at,
        actor: actorLabel(e),
        actorId: e.actorId ?? (e.actorName ? `name:${e.actorName}` : `src:${e.source}`),
        from: old,
        to: now,
        revert: prev !== undefined && sameValue(now, prev.from),
      });
    }
  }
  const chains: ConflictChain[] = [];
  for (const [key, group] of groups) {
    if (new Set(group.steps.map((s) => s.actorId)).size < 2) continue;
    const [table, recordId, column] = key.split("\u0000");
    chains.push({
      tableName: table,
      recordId,
      recordLabel: group.head.recordLabel,
      column,
      steps: group.steps,
    });
  }
  // The longest, most contested chains first.
  return chains.sort((a, b) => b.steps.length - a.steps.length);
}

/** One chain as sentences: "Anu set ₹25,000 at 10:02 → Ravi changed it to ₹52,000 at 10:40 → …". */
export function describeChain(chain: ConflictChain, names?: NameLookup): string[] {
  return chain.steps.map((step, i) => {
    const time = formatClock(step.at);
    const to = formatValue(chain.column, step.to, names);
    if (i === 0) {
      return `${step.actor} changed it from ${formatValue(chain.column, step.from, names)} to ${to} at ${time}`;
    }
    return step.revert
      ? `${step.actor} changed it back to ${to} at ${time}`
      : `${step.actor} changed it to ${to} at ${time}`;
  });
}

// ============ FILTERS ============

export const PRESETS = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
] as const;

export type Preset = (typeof PRESETS)[number]["value"];

export const PAGE_SIZE = 50;
/** Most rows one CSV holds; the file says so when it was cut here. */
export const EXPORT_LIMIT = 50_000;
/** Most rows an evidence report prints. */
export const REPORT_LIMIT = 500;

export interface AuditFilters {
  preset: Preset;
  /** IST calendar dates (YYYY-MM-DD), for the custom range. */
  from: string | null;
  to: string | null;
  actor: string | null;
  /** Only changes with no signed-in person behind them. */
  system: boolean;
  area: string | null;
  operation: string | null;
  q: string | null;
  /** One record's history: its table and id. */
  table: string | null;
  record: string | null;
  /** A sale and everything that belongs to it. */
  sale: string | null;
  /** Show only fields changed by more than one person in the window. */
  conflicts: boolean;
  /** The keyset cursor: the last row of the previous page. */
  beforeAt: string | null;
  beforeId: number | null;
}

type Params = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/;
const RECORD_ID = /^[0-9a-zA-Z:_-]{1,100}$/;
const TABLE = /^[a-z_]{1,64}$/;

function one(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v && v.trim() ? v.trim() : null;
}

export function isRealDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

/** Read the page's URL parameters; anything unreadable falls back to the default. */
export function parseAuditFilters(sp: Params): AuditFilters {
  const preset = (PRESETS.find((p) => p.value === one(sp.range))?.value ?? "7d") as Preset;
  const from = one(sp.from);
  const to = one(sp.to);
  const area = AREAS.find((a) => a.value === one(sp.area))?.value ?? null;
  const operation = OPERATIONS.find((o) => o.value === one(sp.op))?.value ?? null;
  const actor = one(sp.actor);
  const sale = one(sp.sale);
  const table = one(sp.table);
  const record = one(sp.record);
  const beforeAt = one(sp.before_at);
  const beforeId = Number(one(sp.before_id));
  const q = one(sp.q);
  const hasRecord = table !== null && TABLE.test(table) && record !== null && RECORD_ID.test(record);
  return {
    preset: preset === "custom" && !(from && isRealDay(from)) ? "7d" : preset,
    from: from && isRealDay(from) ? from : null,
    to: to && isRealDay(to) ? to : null,
    actor: actor && UUID.test(actor) ? actor : null,
    system: one(sp.system) === "1",
    area,
    operation,
    q: q ? q.slice(0, 100) : null,
    table: hasRecord ? table : null,
    record: hasRecord ? record : null,
    sale: sale && UUID.test(sale) ? sale : null,
    conflicts: one(sp.view) === "conflicts",
    beforeAt: beforeAt && CURSOR_AT.test(beforeAt) ? beforeAt : null,
    beforeId: Number.isInteger(beforeId) && beforeId > 0 ? beforeId : null,
  };
}

/** An IST calendar day's first instant, as UTC. */
export function istDayStart(day: string): string {
  return new Date(`${day}T00:00:00+05:30`).toISOString();
}

/** The IST day `n` days after `day`. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The window a filter set means, as UTC instants: `from` inclusive, `to`
 * exclusive (the end of the last chosen IST day). A drill-down on one record,
 * sale or person that names no range looks at all time.
 */
export function windowOf(f: AuditFilters, todayIst: string): { from: string | null; to: string | null } {
  if (f.preset === "custom") {
    return {
      from: f.from ? istDayStart(f.from) : null,
      to: f.to ? istDayStart(addDays(f.to, 1)) : null,
    };
  }
  const days = f.preset === "today" ? 0 : f.preset === "7d" ? 6 : 29;
  return { from: istDayStart(addDays(todayIst, -days)), to: null };
}

/** Does the filter set follow one record or sale (so the window is all time)? */
export function isDrillDown(f: AuditFilters): boolean {
  return f.record !== null || f.sale !== null;
}

/**
 * Following one record or sale with the default range (no range chosen)
 * searches all time: the listing, the CSV and the report then have no window.
 */
export function isAllTime(f: AuditFilters): boolean {
  return isDrillDown(f) && f.preset === "7d";
}

/** The window the listing, the CSV and the report really search. */
export function searchWindow(f: AuditFilters, todayIst: string): { from: string | null; to: string | null } {
  return isAllTime(f) ? { from: null, to: null } : windowOf(f, todayIst);
}

/** Filters as URL parameters (the cursor excluded unless asked). */
export function auditQuery(f: Partial<AuditFilters>, withCursor = false): string {
  const p = new URLSearchParams();
  if (f.preset && f.preset !== "7d") p.set("range", f.preset);
  if (f.preset === "custom") {
    if (f.from) p.set("from", f.from);
    if (f.to) p.set("to", f.to);
  }
  if (f.actor) p.set("actor", f.actor);
  if (f.system) p.set("system", "1");
  if (f.area) p.set("area", f.area);
  if (f.operation) p.set("op", f.operation);
  if (f.q) p.set("q", f.q);
  if (f.table && f.record) {
    p.set("table", f.table);
    p.set("record", f.record);
  }
  if (f.sale) p.set("sale", f.sale);
  if (f.conflicts) p.set("view", "conflicts");
  if (withCursor && f.beforeAt && f.beforeId) {
    p.set("before_at", f.beforeAt);
    p.set("before_id", String(f.beforeId));
  }
  return p.toString();
}

export function auditHref(f: Partial<AuditFilters>, withCursor = false): string {
  const qs = auditQuery(f, withCursor);
  return qs ? `/audit?${qs}` : "/audit";
}

/** The tables an Area stands for. */
export function tablesOfArea(area: string | null): string[] | null {
  if (!area) return null;
  const found = AREAS.find((a) => a.value === area);
  return found ? [...found.tables] : null;
}

/**
 * A readable line of the active filters, for the page, the report header and
 * the export's audit event. The window is the one really searched: a
 * drill-down with no range chosen is all time (its conflicts view, 30 days).
 */
export function describeFilters(f: AuditFilters, names?: NameLookup): string[] {
  const out: string[] = [];
  if (f.preset === "custom") out.push(`From ${f.from ?? "the start"} to ${f.to ?? "today"} (IST)`);
  else if (isAllTime(f)) out.push(f.conflicts ? "30 days" : "All time");
  else out.push(PRESETS.find((p) => p.value === f.preset)?.label ?? f.preset);
  if (f.actor) out.push(`By ${nameOf(names, f.actor) ?? f.actor}`);
  if (f.system) out.push("No signed-in person");
  if (f.area) out.push(`Area: ${AREAS.find((a) => a.value === f.area)?.label ?? f.area}`);
  if (f.operation) out.push(`Kind: ${OPERATIONS.find((o) => o.value === f.operation)?.label ?? f.operation}`);
  if (f.q) out.push(`Text: ${f.q}`);
  if (f.table && f.record) out.push(`Record: ${tableName(f.table)} ${f.record}`);
  if (f.sale) out.push(`Sale: ${f.sale}`);
  if (f.conflicts) out.push("Only fields changed by more than one person");
  return out;
}

// ============ CSV ============

export const CSV_HEADER = [
  "Time (IST)",
  "Time (UTC)",
  "Who",
  "Role",
  "Through",
  "Area",
  "Record",
  "Record id",
  "Kind",
  "What changed",
  "Details (JSON)",
  "Transaction",
  "IP address",
  "Browser",
  "Log entry",
] as const;

/** UTC instant as ISO-8601 to the second (the database keeps microseconds). */
export function utcIso(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}

/** One row of the report CSV. Free text is made safe for a spreadsheet. */
export function csvRow(entry: AuditEntry, names?: NameLookup): string[] {
  return [
    formatInstant(entry.at),
    utcIso(entry.at),
    spreadsheetText(actorLabel(entry)),
    entry.actorRole ?? "",
    SOURCES[entry.source] ?? entry.source,
    tableName(entry.tableName),
    spreadsheetText(entry.recordLabel ?? ""),
    spreadsheetText(entry.recordId ?? ""),
    OPERATIONS.find((o) => o.value === entry.operation)?.label ?? entry.operation,
    spreadsheetText(describeEntry(entry, names, 50)),
    spreadsheetText(entry.changed ? JSON.stringify(entry.changed) : ""),
    String(entry.txid),
    spreadsheetText(entry.ip ?? ""),
    spreadsheetText(entry.userAgent ?? ""),
    String(entry.id),
  ];
}

/** The CSV text of a header or rows, ending in a newline (chunks concatenate). */
export function csvText(rows: readonly (readonly string[])[]): string {
  return `${toCsv(rows)}\n`;
}

/** File name for a download: no names or free text, only the day and kind. */
export function exportFileName(kind: "csv" | "report", todayIst: string): string {
  return `bss-audit-${todayIst}.${kind === "csv" ? "csv" : "html"}`;
}

/** The row hash a listing was fingerprinted with, folded over the listing order. */
export function foldHashes(rowHashes: readonly string[], sha256Hex: (text: string) => string): string {
  return sha256Hex(rowHashes.join("\n"));
}
