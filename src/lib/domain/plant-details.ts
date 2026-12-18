import { fail, ok, type ActionResult } from "@/lib/result";

/**
 * A plant's equipment beyond its two brands, for any plant — a BSS project or
 * a service-only plant someone else installed: the kind of system, the panels'
 * model and count, the inverter's model, and its battery. Every part is
 * optional (older plants have none of it); the database checks the same
 * lengths and ranges, and keeps a plant recorded as having no battery free of
 * battery details.
 */
export interface PlantDetails {
  system_type: SystemType | null;
  /** The panel's model or wattage, as on its label ("540 Wp mono PERC"). */
  panel_model: string | null;
  panel_count: number | null;
  /** The inverter's model or capacity ("5 kW 1-phase"). */
  inverter_model: string | null;
  /** Null when not known. */
  has_battery: boolean | null;
  battery_brand: string | null;
  battery_model: string | null;
  /** Free text with its unit: "150Ah", "5 kWh". */
  battery_capacity: string | null;
  battery_count: number | null;
}

export const SYSTEM_TYPES = ["on_grid", "off_grid", "hybrid"] as const;
export type SystemType = (typeof SYSTEM_TYPES)[number];
export const SYSTEM_TYPE_LABELS: Record<SystemType, string> = {
  on_grid: "On-grid",
  off_grid: "Off-grid",
  hybrid: "Hybrid",
};

export const PLANT_DETAIL_LIMITS = {
  panel_model: 100,
  inverter_model: 100,
  battery_brand: 80,
  battery_model: 100,
  battery_capacity: 50,
  panel_count: 10000,
  battery_count: 1000,
} as const;

export const NO_PLANT_DETAILS: PlantDetails = {
  system_type: null,
  panel_model: null,
  panel_count: null,
  inverter_model: null,
  has_battery: null,
  battery_brand: null,
  battery_model: null,
  battery_capacity: null,
  battery_count: null,
};

export const PLANT_DETAIL_COLUMNS = Object.keys(NO_PLANT_DETAILS) as (keyof PlantDetails)[];

const LABELS = {
  panel_model: "The panel model",
  inverter_model: "The inverter model",
  battery_brand: "The battery brand",
  battery_model: "The battery model",
  battery_capacity: "The battery capacity",
  panel_count: "The number of panels",
  battery_count: "The number of batteries",
} as const;

/** One line of text, whitespace runs made one space; null when empty. */
function line(value: unknown): string | null {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

function whole(
  field: "panel_count" | "battery_count",
  value: unknown,
): ActionResult<number | null> {
  const text = line(value);
  if (text === null) return ok(null);
  const max = PLANT_DETAIL_LIMITS[field];
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > max) {
    return fail(`${LABELS[field]} must be a whole number from 1 to ${max.toLocaleString("en-IN")}.`);
  }
  return ok(Number(text));
}

/** A row's stored details (any extra columns ignored, missing ones null). */
export function plantDetailsOf(row: Partial<Record<keyof PlantDetails, unknown>> | null | undefined): PlantDetails {
  if (!row) return { ...NO_PLANT_DETAILS };
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
  const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const system = row.system_type;
  return {
    system_type: typeof system === "string" && (SYSTEM_TYPES as readonly string[]).includes(system)
      ? (system as SystemType)
      : null,
    panel_model: text(row.panel_model),
    panel_count: count(row.panel_count),
    inverter_model: text(row.inverter_model),
    has_battery: typeof row.has_battery === "boolean" ? row.has_battery : null,
    battery_brand: text(row.battery_brand),
    battery_model: text(row.battery_model),
    battery_capacity: text(row.battery_capacity),
    battery_count: count(row.battery_count),
  };
}

/**
 * The details as a form posts them (under the column names; `has_battery` is
 * "yes", "no" or empty for not known), checked as the database will. Battery
 * details count only when the plant has a battery.
 */
export function parsePlantDetails(get: (name: string) => unknown): ActionResult<PlantDetails> {
  const system = line(get("system_type"));
  if (system !== null && !(SYSTEM_TYPES as readonly string[]).includes(system)) {
    return fail("Choose on-grid, off-grid or hybrid.");
  }
  const battery = line(get("has_battery"));
  if (battery !== null && battery !== "yes" && battery !== "no") {
    return fail("Say whether the plant has a battery.");
  }
  const hasBattery = battery === null ? null : battery === "yes";

  const texts = {
    panel_model: line(get("panel_model")),
    inverter_model: line(get("inverter_model")),
    battery_brand: hasBattery ? line(get("battery_brand")) : null,
    battery_model: hasBattery ? line(get("battery_model")) : null,
    battery_capacity: hasBattery ? line(get("battery_capacity")) : null,
  };
  for (const [field, value] of Object.entries(texts) as [keyof typeof texts, string | null][]) {
    if (value !== null && [...value].length > PLANT_DETAIL_LIMITS[field]) {
      return fail(`${LABELS[field]} is too long — ${PLANT_DETAIL_LIMITS[field]} characters at most.`);
    }
  }
  const panels = whole("panel_count", get("panel_count"));
  if (!panels.ok) return panels;
  const batteries = hasBattery ? whole("battery_count", get("battery_count")) : ok(null);
  if (!batteries.ok) return batteries;

  return ok({
    system_type: system as SystemType | null,
    ...texts,
    panel_count: panels.data,
    has_battery: hasBattery,
    battery_count: batteries.data,
  });
}

const join = (parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

/** "Waaree · 540 Wp × 10" — what is known about the panels, or null. */
export function panelsLine(
  brand: string | null | undefined,
  details: Pick<PlantDetails, "panel_model" | "panel_count">,
): string | null {
  const text = join([brand, details.panel_model]);
  const count = details.panel_count ? `${details.panel_count} panel${details.panel_count === 1 ? "" : "s"}` : null;
  return join([text, count]) || null;
}

/** "Growatt · 5 kW 1-phase", or null. */
export function inverterLine(
  brand: string | null | undefined,
  details: Pick<PlantDetails, "inverter_model">,
): string | null {
  return join([brand, details.inverter_model]) || null;
}

/** "Exide · 150Ah · 4 batteries", "No battery", or null when not known. */
export function batteryLine(details: PlantDetails): string | null {
  if (details.has_battery === false) return "No battery";
  const parts = join([
    details.battery_brand,
    details.battery_model,
    details.battery_capacity,
    details.battery_count ? `${details.battery_count} batter${details.battery_count === 1 ? "y" : "ies"}` : null,
  ]);
  if (details.has_battery === true) return parts || "Yes";
  return parts || null;
}

export function systemTypeLabel(type: SystemType | null | undefined): string | null {
  return type ? SYSTEM_TYPE_LABELS[type] : null;
}
