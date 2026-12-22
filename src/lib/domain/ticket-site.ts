/**
 * What the engineer needs to know about a ticket's site — the BSS project or
 * the service-only plant — to reach it and diagnose it: shared by the site
 * card on every ticket page, the worklist card's short line and the printed
 * service sheet. Pure.
 *
 * The site's facts come from `service_tickets_list` (the desk, a coordinator)
 * or `engineer_tickets()` (the engineer), which carry the same columns: a
 * plant's fill in where a project has none, `installer` is "BSS" for a BSS
 * project (and for a plant BSS installed before the app), and
 * `commissioned_on` is the day a project was commissioned or a plant
 * installed.
 */

import { mapsSearchHref } from "./contact-links";
import {
  EQUIPMENT_BRAND_LABELS,
  EQUIPMENT_KINDS,
  missingBrands,
  type EquipmentKind,
  type PlantEquipment,
} from "./equipment";
import { INSTALLER_BSS, isMapLink } from "./service-plant";
import { SYSTEM_TYPE_LABELS, type PlantDetails } from "./plant-details";
import type { PlanType, TicketApproval, TicketSiteKind, TicketStatus, TicketType } from "@/lib/types";

/**
 * A ticket's site as the card and the sheet read it. The plant's full details
 * (system type, models, counts, battery) are there when the reader has them.
 */
export interface TicketSiteFacts extends Partial<PlantDetails> {
  client_name: string | null;
  client_phone: string | null;
  address: string | null;
  location_url: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  /** The capacity, or what a custom plan sold. */
  plant_capacity: string | null;
  panel_brand: string | null;
  inverter_brand: string | null;
  /** Null for a ticket with no site (its project was deleted). */
  site_kind: TicketSiteKind | null;
  installer: string | null;
  commissioned_on: string | null;
  /**
   * Whether the site is commissioned (a plant always is): a commissioned
   * project's date may not be on record. Unknown when absent.
   */
  site_completed?: boolean | null;
  plan_type?: PlanType | null;
  /** A service-only plant's directions and notes, where the reader has them. */
  notes?: string | null;
}

/** A ticket the picked site already has, as the ticket form lists it. */
export interface PickedSiteTicket {
  id: string;
  ticket_no: string | null;
  ticket_type: TicketType;
  status: TicketStatus;
  created_at: string;
  scheduled_date: string | null;
  service_date: string | null;
  nature_of_complaint: string | null;
  approval?: TicketApproval;
}

/** A picked site's card and its latest tickets (see `siteCard`). */
export interface PickedSite {
  site: TicketSiteFacts;
  tickets: PickedSiteTicket[];
}

/** "BSS project" / "Service-only plant". */
export const SITE_KIND_NAMES: Record<TicketSiteKind, string> = {
  project: "BSS project",
  service_plant: "Service-only plant",
};

/** Whether BSS installed it: a BSS project, or a plant BSS installed before the app. */
export function installedByBss(
  site: Pick<TicketSiteFacts, "site_kind" | "installer">,
): boolean {
  if (site.site_kind === "project") return true;
  return site.site_kind === "service_plant" && site.installer?.trim() === INSTALLER_BSS;
}

/**
 * The card's badge: "Installed by BSS", "Installed by SunTech Installers", or
 * "Installer not known" for a plant nobody recorded the installer of. Null
 * for a ticket with no site.
 */
export function installedByLabel(
  site: Pick<TicketSiteFacts, "site_kind" | "installer">,
): string | null {
  if (!site.site_kind) return null;
  if (installedByBss(site)) return "Installed by BSS";
  const installer = site.installer?.trim();
  return installer ? `Installed by ${installer}` : "Installer not known";
}

/** What the site's start date is called: a project is commissioned, a plant installed. */
export function startedOnLabel(site: Pick<TicketSiteFacts, "site_kind">): string {
  return site.site_kind === "service_plant" ? "Installed on" : "Commissioned on";
}

/**
 * What the card says beside "Commissioned on" / "Installed on" when no date is
 * on record: a project not yet commissioned says so; one commissioned without
 * a date (an imported plant often is) must not read as not commissioned. Null
 * for a plant with no installation date, or a ticket with no site.
 */
export function undatedStartLabel(
  site: Pick<TicketSiteFacts, "site_kind" | "site_completed">,
): string | null {
  if (site.site_kind !== "project") return null;
  if (site.site_completed === false) return "Not commissioned yet";
  if (site.site_completed === true) return "Commissioned — date not recorded";
  return "Not recorded";
}

/** A calendar date's parts, or null when it is not one ("YYYY-MM-DD…"). */
function dateParts(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * How long the plant has been running, from the day it was commissioned or
 * installed to `today` (both calendar dates): "under a month", "8 months",
 * "1 year", "3 years". Null with no date, or one after today — an engineer
 * judges a warranty by it.
 */
export function plantAge(on: string | null | undefined, today: string): string | null {
  if (!on) return null;
  const from = dateParts(on);
  const to = dateParts(today);
  if (!from || !to) return null;
  const months = (to[0] - from[0]) * 12 + (to[1] - from[1]) - (to[2] < from[2] ? 1 : 0);
  if (months < 0) return null;
  if (months < 1) return "under a month";
  if (months < 12) return months === 1 ? "1 month" : `${months} months`;
  const years = Math.floor(months / 12);
  return years === 1 ? "1 year" : `${years} years`;
}

/**
 * Where Maps opens the site: the pin the office or the field saved when there
 * is one (addresses here are often vague), else a search for the address.
 * `pinned` says which. Null when there is neither.
 */
export function siteMapLink(
  site: Pick<TicketSiteFacts, "address" | "location_url">,
): { href: string; pinned: boolean } | null {
  if (isMapLink(site.location_url)) return { href: site.location_url, pinned: true };
  const search = mapsSearchHref(site.address);
  return search ? { href: search, pinned: false } : null;
}

/** The brands not on record for the site — what "add them" asks for. None without a site. */
export function missingSiteBrands(
  site: Pick<TicketSiteFacts, "site_kind" | "panel_brand" | "inverter_brand">,
): EquipmentKind[] {
  if (!site.site_kind) return [];
  return missingBrands({ panel_brand: site.panel_brand, inverter_brand: site.inverter_brand });
}

/**
 * The prompt for the missing brands: "Brands not recorded — add them", or
 * "Inverter brand not recorded — add it" when only one is missing. Null when
 * both are on record.
 */
export function missingBrandsPrompt(missing: readonly EquipmentKind[]): string | null {
  if (missing.length === 0) return null;
  if (missing.length > 1) return "Brands not recorded — add them";
  return `${EQUIPMENT_BRAND_LABELS[missing[0]]} not recorded — add it`;
}

/** The brands form sent nothing to record. */
export const BRANDS_REQUIRED = "Type the panel brand, the inverter brand or both.";

/** Who may fill a missing brand from a ticket: the desk and the ticket's engineer. */
export const BRANDS_NOT_YOURS =
  "Only the service desk or the engineer on this ticket can record the plant's brands.";

/**
 * A brand that was typed but not stored, because the site already had another
 * on record (someone filled it first; a recorded brand is never overwritten):
 * the first such, with the brand kept. Null when every typed brand is the one
 * now on record, whatever its case.
 */
export function keptBrand(
  typed: { panel: string | null; inverter: string | null },
  stored: PlantEquipment | null,
): { kind: EquipmentKind; brand: string } | null {
  if (!stored) return null;
  for (const kind of EQUIPMENT_KINDS) {
    const mine = kind === "panel" ? typed.panel : typed.inverter;
    const theirs = kind === "panel" ? stored.panel_brand : stored.inverter_brand;
    if (mine && theirs && mine.toLocaleLowerCase("en-IN") !== theirs.toLocaleLowerCase("en-IN")) {
      return { kind, brand: theirs };
    }
  }
  return null;
}

/**
 * The short version for the worklist card, in the order an engineer packs for
 * a job: the system, the brands, the consumer number, and who installed it
 * when it was not BSS. ["5kW Hybrid", "Waaree / Growatt", "Battery 4 × Exide 150Ah",
 * "Cons. no. 1156…", "Installed by SunTech"]
 */
export function siteSummary(site: TicketSiteFacts): string[] {
  const parts: string[] = [];
  const capacity = site.plant_capacity?.trim();
  const system = site.system_type ? SYSTEM_TYPE_LABELS[site.system_type] : null;
  if (capacity || system) parts.push([capacity, system].filter(Boolean).join(" "));

  const panel = site.panel_brand?.trim();
  const inverter = site.inverter_brand?.trim();
  if (panel && inverter) parts.push(`${panel} / ${inverter}`);
  else if (panel) parts.push(`${panel} panels`);
  else if (inverter) parts.push(`${inverter} inverter`);
  else if (site.site_kind) parts.push("Brands not recorded");

  if (site.has_battery) {
    const count = site.battery_count && site.battery_count > 1 ? `${site.battery_count} × ` : "";
    const battery = [site.battery_brand, site.battery_capacity].filter(Boolean).join(" ");
    parts.push(battery ? `Battery ${count}${battery}` : "Battery");
  }

  const consumer = site.consumer_number?.trim();
  if (consumer) parts.push(`Cons. no. ${consumer}`);

  if (site.site_kind && !installedByBss(site)) {
    parts.push(installedByLabel(site)!);
  }
  return parts;
}
