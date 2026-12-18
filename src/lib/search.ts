import { sanitizeSearch } from "@/lib/pagination";
import type {
  EngineerTicketRow,
  ProjectListRow,
  TicketListRow,
  WorkOrderListRow,
} from "@/lib/types";

/**
 * One search for every list: a client rings with a consumer number or a phone,
 * typed any which way ("1156 30-4/012.5", "+91 98470 11111"), and the list
 * finds the plant.
 *
 * A search always matches the list's text columns as typed (client, phone,
 * consumer no., ticket no., address…). When it has at least
 * {@link MIN_SEARCH_DIGITS} digits it is a number search too: its digits are
 * looked for among every digit of the consumer number field
 * (`consumer_digits`) and of the phone field (`client_phone_digits`), so
 * spaces, dashes, a sheet's commas ("1,145,459,024,941"), a stray en dash and
 * a +91 or trunk 0 no longer get in the way.
 *
 * Each list has ONE spec (below): the repository builds its PostgREST `.or()`
 * from it ({@link searchFilter}), and a table filtering in the browser — the
 * dashboard's recent rows, the projects board — tests rows with it
 * ({@link matchesSearch}). The two match the same rows.
 */

/** The fewest digits that make a search a number search too. */
export const MIN_SEARCH_DIGITS = 4;

/**
 * The search keys every searchable view carries under these names
 * (migration 20261218120200): `digits_only(consumer_number)` and
 * `digits_only(client_phone)`. (The views' `consumer_key` is the number as
 * compared for equality — one plant per number — not what a search reads.)
 */
export const CONSUMER_DIGITS_COLUMN = "consumer_digits";
export const PHONE_DIGITS_COLUMN = "client_phone_digits";

/** Every digit of a field run together, or null — the twin of SQL `digits_only()`. */
export function digitsOnly(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits === "" ? null : digits;
}

/**
 * The digits of a typed phone number as they appear in a stored one: a
 * leading country code 91 or trunk 0 is dropped while more than ten digits are
 * left ("+91 98470 11111" → 9847011111, "0471 2439322" → 4712439322), so it
 * matches however the number was recorded.
 */
export function phoneNeedle(digits: string): string {
  let needle = digits;
  while (needle.length > 10) {
    if (needle.startsWith("91")) needle = needle.slice(2);
    else if (needle.startsWith("0")) needle = needle.slice(1);
    else break;
  }
  return needle;
}

/** What a number search looks for in the consumer number's digits and in the phone's. */
export interface SearchNumbers {
  consumer: string;
  phone: string;
}

/**
 * The digits a search looks for, or null when it has too few to be a number
 * search. The consumer number keeps every digit (a 13-digit KSEB number may
 * well start with 91 or 0); the phone drops a country code or trunk 0.
 */
export function searchNumbers(q: string): SearchNumbers | null {
  const digits = digitsOnly(sanitizeSearch(q));
  if (!digits || digits.length < MIN_SEARCH_DIGITS) return null;
  return { consumer: digits, phone: phoneNeedle(digits) };
}

type Column<Row> = keyof Row & string;

/** How one list is searched. */
export interface SearchSpec<Row> {
  /** Matched as typed, ignoring case (ilike / includes). */
  text: readonly Column<Row>[];
  /** The consumer-number column: a number search also matches its digits. */
  consumer?: Column<Row>;
  /** The phone column: a number search also matches its digits. */
  phone?: Column<Row>;
  /** The search box's placeholder: what the list can be searched by. */
  placeholder: string;
}

/** A spec, with its column names checked against the list's row. */
export function defineSearch<Row>(spec: SearchSpec<Row>): SearchSpec<Row> {
  return spec;
}

/**
 * The PostgREST `or()` filter for a search on a list view (or RPC) that
 * carries the search keys, or null when there is nothing to search for.
 */
export function searchFilter<Row>(q: string, spec: SearchSpec<Row>): string | null {
  const needle = sanitizeSearch(q);
  if (!needle) return null;
  const like = `%${needle}%`;
  const parts = spec.text.map((column) => `${column}.ilike.${like}`);
  const numbers = searchNumbers(needle);
  if (numbers) {
    // Digits only: nothing in them needs escaping.
    if (spec.consumer) parts.push(`${CONSUMER_DIGITS_COLUMN}.like.%${numbers.consumer}%`);
    if (spec.phone) parts.push(`${PHONE_DIGITS_COLUMN}.like.%${numbers.phone}%`);
  }
  return parts.join(",");
}

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
}

/**
 * How ILIKE reads a needle: "_" is any one character (the other wildcards are
 * taken out by `sanitizeSearch`), so "A_B" finds "AxB" on the server — and here.
 */
function ilikeTest(needle: string): (text: string) => boolean {
  if (!needle.includes("_")) return (text) => text.includes(needle);
  const pattern = needle
    .split("_")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".");
  const re = new RegExp(pattern, "s");
  return (text) => re.test(text);
}

/**
 * Whether a row matches a search, as {@link searchFilter} does on the server:
 * the keys come from the row's own consumer number and phone, so a row needs
 * no key columns, and "_" is ILIKE's any-one-character there too.
 */
export function matchesSearch<Row>(row: Row, q: string, spec: SearchSpec<Row>): boolean {
  const needle = sanitizeSearch(q).toLowerCase();
  if (!needle) return true;
  const matches = ilikeTest(needle);
  const hit = spec.text.some((column) => matches((textOf(row[column]) ?? "").toLowerCase()));
  if (hit) return true;

  const numbers = searchNumbers(needle);
  if (!numbers) return false;
  if (spec.consumer) {
    const digits = digitsOnly(textOf(row[spec.consumer]));
    if (digits?.includes(numbers.consumer)) return true;
  }
  if (spec.phone) {
    const digits = digitsOnly(textOf(row[spec.phone]));
    if (digits?.includes(numbers.phone)) return true;
  }
  return false;
}

/** `base` (a path, perhaps with a query) with `?q=` set to the search. */
export function searchHref(base: string, q: string): string {
  const url = new URL(base, "http://bss.local");
  const term = q.trim();
  if (term) url.searchParams.set("q", term);
  else url.searchParams.delete("q");
  return `${url.pathname}${url.search}`;
}

// --- One spec per list ---------------------------------------------------------

/** Work orders (`work_orders_list`). */
export const WORK_ORDER_SEARCH = defineSearch<WorkOrderListRow>({
  text: ["client_name", "client_phone", "address", "coordinator_name", "consumer_number"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Search client, phone, consumer no.…",
});

/** What a project is searched by: the list's columns, and the board's (BOARD_COLUMNS). */
export type ProjectSearchFields = Pick<
  ProjectListRow,
  "client_name" | "client_phone" | "address" | "coordinator_name" | "consumer_number"
>;

/** Projects, the list and the board (`projects_list`); every coordinator's name. */
export const PROJECT_SEARCH = defineSearch<ProjectSearchFields>({
  text: ["client_name", "client_phone", "address", "coordinator_name", "consumer_number"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Search client, phone, consumer no.…",
});

/** The service desk's and a coordinator's tickets (`service_tickets_list`). */
export const TICKET_SEARCH = defineSearch<TicketListRow>({
  text: ["ticket_no", "client_name", "client_phone", "address", "consumer_number"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Search ticket no., client, phone, consumer no.…",
});

/** A service engineer's worklist (`engineer_tickets()`). */
export const ENGINEER_TICKET_SEARCH = defineSearch<EngineerTicketRow>({
  text: ["ticket_no", "client_name", "client_phone", "address", "consumer_number"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Ticket no., client, phone, consumer no.",
});

/** What a ticket's site — a BSS project or a service-only plant — is searched by. */
export interface SiteSearchFields {
  client_name: string | null;
  client_phone: string | null;
  address: string | null;
  consumer_number: string | null;
}

/**
 * Service-only plants (`service_plants_list`) and the sites a ticket can be
 * raised for (`ticket_site_options`): both carry the search keys.
 */
export const SITE_SEARCH = defineSearch<SiteSearchFields>({
  text: ["client_name", "client_phone", "address", "consumer_number"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Client, phone or consumer no.…",
});
