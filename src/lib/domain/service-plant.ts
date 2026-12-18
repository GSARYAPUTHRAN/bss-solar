import { SITE_SEARCH, digitsOnly, matchesSearch, phoneNeedle } from "@/lib/search";
import type { SiteOption } from "@/lib/types";
import { CANCELLATION } from "./cancellation";
import { consumerKeys, normaliseConsumerNumber } from "./duplicate-sales";

/**
 * Service-only plants: plants BSS services but did not install (or installed
 * before the app). They live in `service_plants`, never among the BSS
 * projects, so the sales pipeline, the incentives and the complaints-by-brand
 * rate are untouched by them. A plant is listed as soon as it is recorded, so
 * the next caller with the same consumer number or phone finds it.
 *
 * The office and supervisors (the service desk) record, edit and raise tickets
 * for them; deleting one is DELETE_ROLES' (and only while it has no tickets).
 * Pure: the pages, the forms and the actions share these.
 */

/**
 * What the plants are called everywhere in the app — the tab, the supervisors'
 * menu entry, the page title. Renaming them is this one line (and the README).
 */
export const SERVICE_PLANTS_TITLE = "Service-only plants";

/** One of them, in a sentence: "a service-only plant". */
export const SERVICE_PLANT_NOUN = "service-only plant";

/** What the list is, under its title. */
export const SERVICE_PLANTS_DESCRIPTION =
  "Plants BSS services but did not install. A plant is listed as soon as it is recorded, so the next call finds it.";

export const SERVICE_PLANTS_PATH = "/projects/service-plants";

export function servicePlantPath(id: string): string {
  return `${SERVICE_PLANTS_PATH}/${id}`;
}

/** Raise a ticket for a site, the site already picked. */
export function newTicketHref(site: { kind: SiteOption["kind"]; id: string }): string {
  const param = site.kind === "service_plant" ? "service_plant_id" : "project_id";
  return `/tickets/new?${param}=${encodeURIComponent(site.id)}`;
}

// ---------------------------------------------------------------------------
// Who installed it
// ---------------------------------------------------------------------------

/** The installer stored for a plant BSS installed before the app. */
export const INSTALLER_BSS = "BSS";

/** The form's choice: another installer (named), BSS before the app, or not known. */
export type InstallerChoice = "other" | "bss" | "unknown";

export const INSTALLER_CHOICES: readonly { value: InstallerChoice; label: string }[] = [
  { value: "other", label: "Another installer" },
  { value: "bss", label: "BSS, before the app" },
  { value: "unknown", label: "Not known" },
];

export function isInstallerChoice(value: unknown): value is InstallerChoice {
  return value === "other" || value === "bss" || value === "unknown";
}

/** The choice a stored installer was made with. */
export function installerChoiceOf(installer: string | null | undefined): InstallerChoice {
  const name = installer?.trim();
  if (!name) return "unknown";
  return name === INSTALLER_BSS ? "bss" : "other";
}

/** Who installed it, in words: "BSS, before the app", the installer's name, or "Not known". */
export function installerLabel(installer: string | null | undefined): string {
  const choice = installerChoiceOf(installer);
  if (choice === "bss") return "BSS, before the app";
  if (choice === "unknown") return "Not known";
  return installer!.trim();
}

// ---------------------------------------------------------------------------
// The fields
// ---------------------------------------------------------------------------

/** The longest each field may be (the table's CHECKs). */
export const PLANT_LIMITS = {
  client_name: 200,
  client_phone: 100,
  address: 1000,
  location_url: 2000,
  consumer_number: 50,
  kseb_section: 100,
  plant_capacity: 100,
  installer: 200,
  notes: 1000,
} as const;

/**
 * A Google Maps link as the database takes it: https, no spaces, at most 2000
 * characters (`service_plants_location_url_https`).
 */
export function isMapLink(value: string | null | undefined): value is string {
  if (!value) return false;
  return /^https:\/\/\S+$/.test(value) && value.length <= PLANT_LIMITS.location_url;
}

/** Why a typed map link is refused (a sale's or a plant's). */
export const MAP_LINK_PROBLEM =
  "Paste the Google Maps link as Maps shares it — it starts with https://.";

/** Where the map-link field says how to get one. */
export const MAP_LINK_HINT =
  "Optional. In Google Maps, drop a pin on the house, tap Share and paste the link.";

/**
 * Whether the digits look like one phone number rather than a consumer number:
 * ten digits once a country code 91 or a trunk 0 is dropped. KSEB consumer
 * numbers are 13 digits.
 */
function looksLikePhone(digits: string): boolean {
  return phoneNeedle(digits).length === 10;
}

/**
 * What a search typed in the site picker tells about a plant not on the list
 * yet, to start its form with: a name (it has letters), a phone (ten digits,
 * perhaps with +91 or a 0) or a consumer number (any other number).
 */
export function plantPrefill(q: string | null | undefined): {
  client_name?: string;
  client_phone?: string;
  consumer_number?: string;
} {
  const typed = (q ?? "").replace(/\s+/g, " ").trim();
  if (!typed) return {};
  if (/\p{L}/u.test(typed)) return { client_name: typed.slice(0, PLANT_LIMITS.client_name) };
  const digits = digitsOnly(typed);
  if (!digits) return {};
  if (looksLikePhone(digits)) return { client_phone: typed };
  return normaliseConsumerNumber(typed) ? { consumer_number: typed } : {};
}

// ---------------------------------------------------------------------------
// A site in the ticket form's picker
// ---------------------------------------------------------------------------

/**
 * A site as the picker names it: "Anand Kumar — 3kW", a closed sale saying so
 * ("Sanu Raj — 5kW (Refunded)"), a plant with no capacity by its name alone.
 */
export function siteLabel(
  site: Pick<SiteOption, "client_name" | "plant_capacity" | "cancellation">,
): string {
  const capacity = site.plant_capacity?.trim();
  const closed = site.cancellation ? ` (${CANCELLATION[site.cancellation].label})` : "";
  return `${site.client_name}${capacity ? ` — ${capacity}` : ""}${closed}`;
}

/**
 * What else tells the site apart, for its second line: a plant says it is a
 * service-only plant, then the consumer number, the phone and the KSEB section
 * when known.
 */
export function siteDetails(
  site: Pick<SiteOption, "kind" | "consumer_number" | "client_phone" | "kseb_section">,
): string[] {
  const parts: string[] = [];
  if (site.kind === "service_plant") parts.push("Service-only plant");
  if (site.consumer_number?.trim()) parts.push(`Cons. no. ${site.consumer_number.trim()}`);
  if (site.client_phone?.trim()) parts.push(site.client_phone.trim());
  if (site.kseb_section?.trim()) parts.push(site.kseb_section.trim());
  return parts;
}

/** The sites matching a search, in the list's order (by client name). */
export function sitesMatching(sites: readonly SiteOption[], q: string): SiteOption[] {
  return sites.filter((site) => matchesSearch(site, q, SITE_SEARCH));
}

/**
 * The one site a search names, to start the ticket form with it picked
 * ("Raise a ticket for '<q>'" from the ticket list); null when none or several
 * match.
 */
export function siteForQuery(
  sites: readonly SiteOption[],
  q: string | null | undefined,
): SiteOption | null {
  if (!q?.trim()) return null;
  const matches = sitesMatching(sites, q);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * "1 open ticket (BSS-2606-1007)", "2 open tickets (newest BSS-2606-1011)", or
 * null — so a second call about the same fault is not raised twice.
 */
export function openTicketsLabel(
  site: Pick<SiteOption, "open_tickets" | "open_ticket_no">,
): string | null {
  const count = site.open_tickets;
  if (!count || count < 1) return null;
  const no = site.open_ticket_no;
  if (count === 1) return no ? `1 open ticket (${no})` : "1 open ticket";
  return no ? `${count} open tickets (newest ${no})` : `${count} open tickets`;
}

/**
 * The sites already on record with this consumer number (as compared — spaces
 * and dashes do not matter) or with a phone number in common, for the plant
 * form to warn before a second record of one customer is made.
 *
 *   - `consumer`: the live BSS project (not cancelled or refunded) or another
 *     plant with the number — the database refuses both, so the form says so;
 *   - `phone`: sites sharing a phone number (ten digits or more, matched
 *     anywhere in their phone field) — only a warning: one person may own
 *     several plants.
 *
 * `except` is the plant being edited.
 */
export function sitesOnRecord(
  sites: readonly SiteOption[],
  typed: { consumer?: string | null; phone?: string | null },
  except?: string | null,
): { consumer: SiteOption | null; phone: SiteOption[] } {
  const others = sites.filter((s) => !(s.kind === "service_plant" && s.id === except));

  const key = normaliseConsumerNumber(typed.consumer);
  const consumer = key
    ? (others.find(
        (s) =>
          holdsConsumerKey(s.consumer_number, key) &&
          (s.kind === "service_plant" || s.cancellation === null),
      ) ?? null)
    : null;

  const needles = phoneNumbersIn(typed.phone);
  const phone =
    needles.length === 0
      ? []
      : others.filter((s) => {
          const digits = digitsOnly(s.client_phone);
          return digits !== null && needles.some((needle) => digits.includes(needle));
        });

  return { consumer, phone };
}

/**
 * Whether a site's consumer number field names this number (as compared): any
 * of its numbers — an imported sale's field may hold two, or trail a sheet's
 * commas ("1145459024941,,,,,"). What the database's guard_service_plant()
 * compares too.
 */
export function holdsConsumerKey(field: string | null | undefined, key: string): boolean {
  return consumerKeys(field).includes(key);
}

/** The numbers in a phone field worth matching on: each piece's digits, at least ten long once a 91/0 is dropped. */
function phoneNumbersIn(phone: string | null | undefined): string[] {
  if (!phone) return [];
  return phone
    .split(/[,/;&|\r\n]|\bor\b/i)
    .map((piece) => digitsOnly(piece))
    .filter((digits): digits is string => digits !== null)
    .map((digits) => phoneNeedle(digits))
    .filter((needle) => needle.length >= 10);
}

/**
 * Why a plant cannot have this consumer number: a live BSS project or another
 * plant already does (the database refuses both). Null when it can.
 */
export function consumerNumberClash(site: SiteOption | null): string | null {
  if (!site) return null;
  if (site.kind === "project") {
    return `This consumer number belongs to ${site.client_name}, a BSS project — raise the ticket on that project instead.`;
  }
  return `${site.client_name} is already recorded with this consumer number — pick that plant instead.`;
}
