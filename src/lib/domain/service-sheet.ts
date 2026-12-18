/**
 * The service sheet and its site: what the desk's edit form starts the make
 * and capacity fields with, and what the printed sheet fills in from the site
 * (the BSS project or the service-only plant). Pure.
 *
 * The sheet's System make is the inverter and its SPV make the panels; both
 * are typed per visit. The site's brands are what the office (or the
 * engineer) recorded for the plant — the sheet starts from them and the
 * printout falls back to them, so a visit never prints blank makes for a
 * plant whose brands are known.
 */

import type { PlantDetails } from "./plant-details";
import { installedByBss, type TicketSiteFacts } from "./ticket-site";
import type { ServiceTicket } from "@/lib/types";

/** What the sheet reads of the site. */
export type SheetSite = Pick<
  TicketSiteFacts,
  "site_kind" | "installer" | "consumer_number" | "panel_brand" | "inverter_brand" | "plant_capacity"
> &
  Pick<Partial<TicketSiteFacts>, "plan_type"> &
  Partial<PlantDetails>;

type SheetMakes = Pick<ServiceTicket, "sys_make" | "spv_make" | "sys_capacity">;

function filled(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/**
 * The make and capacity fields as the edit form starts them: what the sheet
 * holds, or — where it holds nothing — the site's inverter brand (System
 * make), panel brand (SPV make) and capacity. A custom plan's "capacity" is
 * what it sold ("Inverter + panel"), not a rating, so it is never copied.
 * `prefilled` names the fields that came from the site.
 */
export function sheetPrefill(
  ticket: SheetMakes,
  site: SheetSite | null | undefined,
): SheetMakes & { prefilled: (keyof SheetMakes)[] } {
  const fromSite: SheetMakes = {
    sys_make: filled(site?.inverter_brand),
    spv_make: filled(site?.panel_brand),
    sys_capacity: site?.plan_type === "custom" ? null : filled(site?.plant_capacity),
  };
  const prefilled: (keyof SheetMakes)[] = [];
  const out = {} as SheetMakes;
  for (const field of ["sys_make", "spv_make", "sys_capacity"] as const) {
    const own = filled(ticket[field]);
    if (own === null && fromSite[field] !== null) prefilled.push(field);
    out[field] = own ?? fromSite[field];
  }
  return { ...out, prefilled };
}

/** The "Installed by" box ticked on the printed sheet; null ticks neither. */
export type InstalledByMark = "BSS" | "OTH" | null;

/** What the printed sheet fills in from the site. */
export interface SheetPrintFacts {
  /** "Customer ID": the KSEB consumer number. */
  customerId: string;
  /** "Supplied by": who installed it ("BSS" for a BSS project). */
  suppliedBy: string;
  installedBy: InstalledByMark;
  /** "FREE CHECK UP": BSS's free six-monthly check — never for a plant BSS did not install. */
  freeCheckUp: boolean;
  /** The System make (inverter) and SPV make (panels): the sheet's, else the site's brands. */
  sysMake: string;
  spvMake: string;
  /**
   * The other boxes the site's details fill where the sheet has nothing: the
   * inverter's model, the battery's make, model, capacity and count, and the
   * panels' model (Module Capacity) and count (Total Nos).
   */
  sysModel: string;
  batMake: string;
  batModel: string;
  batCapacity: string;
  batQty: string;
  spvModule: string;
  spvTotalNos: string;
}

/**
 * The printed sheet's site boxes:
 *   - Installed by: BSS for a BSS project (or a plant BSS installed before
 *     the app), OTH for a plant another installer put in, neither for a plant
 *     whose installer is not known. A ticket with no site (from before plants
 *     were recorded, or whose project was deleted) keeps the sheet's old BSS.
 *   - Customer ID = the consumer number; Supplied by = the installer.
 *   - FREE CHECK UP only for a BSS project's six-monthly check.
 *   - The makes fall back to the site's brands when the sheet has none.
 */
export function sheetPrintFacts(
  ticket: Pick<ServiceTicket, "ticket_type" | "sys_make" | "spv_make"> &
    Partial<
      Pick<
        ServiceTicket,
        "sys_model" | "bat_make" | "bat_model" | "bat_capacity_ah" | "bat_qty" | "spv_module_capacity" | "spv_total_nos"
      >
    >,
  site: SheetSite | null | undefined,
): SheetPrintFacts {
  const kind = site?.site_kind ?? null;
  let installedBy: InstalledByMark = "BSS";
  if (site && kind === "service_plant") {
    installedBy = installedByBss(site) ? "BSS" : filled(site.installer) ? "OTH" : null;
  }
  const suppliedBy =
    kind === "project" ? "BSS" : kind === "service_plant" ? (filled(site?.installer) ?? "") : "";
  return {
    customerId: filled(site?.consumer_number) ?? "",
    suppliedBy,
    installedBy,
    freeCheckUp: ticket.ticket_type === "routine_6m" && kind !== "service_plant",
    sysMake: filled(ticket.sys_make) ?? filled(site?.inverter_brand) ?? "",
    spvMake: filled(ticket.spv_make) ?? filled(site?.panel_brand) ?? "",
    sysModel: filled(ticket.sys_model) ?? filled(site?.inverter_model) ?? "",
    batMake: filled(ticket.bat_make) ?? battery(site?.battery_brand) ?? "",
    batModel: filled(ticket.bat_model) ?? battery(site?.battery_model) ?? "",
    batCapacity: filled(ticket.bat_capacity_ah) ?? battery(site?.battery_capacity) ?? "",
    batQty: filledNumber(ticket.bat_qty) ?? (site?.has_battery === false ? null : filledNumber(site?.battery_count)) ?? "",
    spvModule: filled(ticket.spv_module_capacity) ?? filled(site?.panel_model) ?? "",
    spvTotalNos: filledNumber(ticket.spv_total_nos) ?? filledNumber(site?.panel_count) ?? "",
  };

  /** A battery detail, unless the site is recorded as having no battery. */
  function battery(value: string | null | undefined): string | null {
    return site?.has_battery === false ? null : filled(value);
  }
}

function filledNumber(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return filled(String(value));
}
