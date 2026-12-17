/**
 * Plant equipment: the panel and inverter brands recorded on a project (D4).
 * The office records both before a solar plant is commissioned; the ticket
 * list filters by them and the services report counts complaints per brand,
 * to spot bad brands.
 *
 * `equipment_brand_stats()` (SECURITY DEFINER; the office and supervisors)
 * returns the live commissioned plants per brand — the figures and filter
 * options here are built from it. `equipment_brands()` lists every brand on
 * record, whatever the plant's status: a typed brand is matched against those
 * (and the owner's lists), so one brand is stored in one spelling.
 */

import { fail, ok, type ActionResult } from "@/lib/result";

export type EquipmentKind = "panel" | "inverter";

export const EQUIPMENT_KINDS: readonly EquipmentKind[] = ["panel", "inverter"];

/** "Panel brand" / "Inverter brand": filter and column labels. */
export const EQUIPMENT_BRAND_LABELS: Record<EquipmentKind, string> = {
  panel: "Panel brand",
  inverter: "Inverter brand",
};

/** A brand recorded on some plant (`equipment_brands()`). */
export interface RecordedBrand {
  kind: EquipmentKind;
  brand: string;
}

/** Live commissioned plants (not cancelled or refunded) with one brand. */
export interface BrandStat extends RecordedBrand {
  plants: number;
}

/** What a plant with no brand on record is grouped under. */
export const UNRECORDED_BRAND_LABEL = "Not recorded";

/** The ticket list's filter value for "no brand on record" (`?panel_brand=not_recorded`). */
export const UNRECORDED_BRAND_FILTER = "not_recorded";

export function isEquipmentKind(value: unknown): value is EquipmentKind {
  return value === "panel" || value === "inverter";
}

/**
 * The function's rows, typed and cleaned: an unknown kind, a blank brand or a
 * count that is not a whole number ≥ 0 is dropped (bigint may arrive as a
 * string).
 */
export function toBrandStats(
  rows: readonly { kind: string; brand: string | null; plants: number | string | null }[],
): BrandStat[] {
  const stats: BrandStat[] = [];
  for (const row of rows) {
    const plants = Number(row.plants);
    const brand = row.brand?.trim();
    if (!isEquipmentKind(row.kind) || !brand || !Number.isInteger(plants) || plants < 0) {
      continue;
    }
    stats.push({ kind: row.kind, brand, plants });
  }
  return stats;
}

/** `equipment_brands()`'s rows, typed and cleaned: an unknown kind or a blank brand is dropped. */
export function toRecordedBrands(
  rows: readonly { kind: string; brand: string | null }[],
): RecordedBrand[] {
  const recorded: RecordedBrand[] = [];
  for (const row of rows) {
    const brand = row.brand?.trim();
    if (isEquipmentKind(row.kind) && brand) recorded.push({ kind: row.kind, brand });
  }
  return recorded;
}

/** The brands of one kind, most plants first, then by name. */
export function brandsOf(stats: readonly BrandStat[], kind: EquipmentKind): string[] {
  return stats
    .filter((s) => s.kind === kind)
    .sort((a, b) => b.plants - a.plants || a.brand.localeCompare(b.brand, "en-IN"))
    .map((s) => s.brand);
}

// ---------------------------------------------------------------------------
// Recording the brands on a project (the office's "Plant equipment" form and
// the commissioning dialog).
// ---------------------------------------------------------------------------

/**
 * The brands BSS installs, as the owner spells them. The owner is sending the
 * lists: put each brand here once (e.g. "Waaree", "Adani Solar"), and every
 * entry typed in another case or with stray spaces is stored in this spelling,
 * so the ticket filters and the complaints-by-brand report count it as one.
 * Until then the suggestions are the brands already recorded on plants.
 */
export const PANEL_BRANDS: readonly string[] = [];
/** See PANEL_BRANDS. */
export const INVERTER_BRANDS: readonly string[] = [];

/** The owner's list of each kind. */
export const KNOWN_BRANDS: Record<EquipmentKind, readonly string[]> = {
  panel: PANEL_BRANDS,
  inverter: INVERTER_BRANDS,
};

/** The longest brand the database stores (`projects_*_brand_valid`). */
export const BRAND_MAX_LENGTH = 80;

/**
 * The panel and inverter brands of one plant. A solar plant is commissioned
 * with both on record (`guard_project_commissioning`); a custom plan may carry
 * either or neither.
 */
export interface PlantEquipment {
  panel_brand: string | null;
  inverter_brand: string | null;
}

/** The database's own refusal, word for word, so both read the same. */
export const COMMISSIONING_BRANDS_ERROR =
  "Record the panel and inverter brands before commissioning";

/** Trimmed, with every run of whitespace inside made one space. */
export function tidyBrand(raw: string | null | undefined): string {
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

function brandKey(brand: string): string {
  return tidyBrand(brand).toLocaleLowerCase("en-IN");
}

/**
 * The brand as it should be stored: tidied, and in the spelling of a brand it
 * matches case-insensitively in `known` (the owner's list and the brands
 * already recorded) — "waaree " is stored as "Waaree" when that is on record.
 * Null when nothing was typed. Length is checked separately
 * (`parsePlantEquipment`).
 */
export function canonicalBrand(
  raw: string | null | undefined,
  known: readonly string[],
): string | null {
  const brand = tidyBrand(raw);
  if (brand === "") return null;
  const key = brandKey(brand);
  const match = known.find((k) => tidyBrand(k) !== "" && brandKey(k) === key);
  return match ? tidyBrand(match) : brand;
}

/** Written with capitals and small letters (0), in capitals (1), in small letters (2). */
function caseRank(brand: string): number {
  const hasUpper = brand !== brand.toLocaleLowerCase("en-IN");
  const hasLower = brand !== brand.toLocaleUpperCase("en-IN");
  if (hasUpper && hasLower) return 0;
  return hasUpper ? 1 : 2;
}

/**
 * The brands of one kind recorded on plants, by name. One brand recorded in
 * several cases comes in one fixed order — "Waaree" before "WAAREE" before
 * "waaree" — so the first of them is the spelling every other is matched to,
 * whichever plant asks.
 */
export function recordedBrandsOf(
  recorded: readonly RecordedBrand[],
  kind: EquipmentKind,
): string[] {
  return recorded
    .filter((r) => r.kind === kind)
    .map((r) => tidyBrand(r.brand))
    .filter((brand) => brand !== "")
    .sort(
      (a, b) =>
        a.localeCompare(b, "en-IN", { sensitivity: "base" }) ||
        caseRank(a) - caseRank(b) ||
        a.localeCompare(b, "en-IN"),
    );
}

/**
 * What the brand field offers, and what a typed brand is matched against: the
 * owner's list first, then every brand already recorded on a plant (by name),
 * each once whatever its case.
 */
export function brandSuggestions(
  kind: EquipmentKind,
  recorded: readonly RecordedBrand[],
  known: readonly string[] = KNOWN_BRANDS[kind],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const brand of [...known, ...recordedBrandsOf(recorded, kind)]) {
    const tidy = tidyBrand(brand);
    const key = brandKey(tidy);
    if (tidy === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(tidy);
  }
  return out;
}

/** The kinds with no brand on record. */
export function missingBrands(equipment: PlantEquipment): EquipmentKind[] {
  return EQUIPMENT_KINDS.filter((kind) => !brandOf(equipment, kind));
}

function brandOf(equipment: PlantEquipment, kind: EquipmentKind): string | null {
  return kind === "panel" ? equipment.panel_brand : equipment.inverter_brand;
}

/**
 * Why a change that would commission this project must wait, or null: a solar
 * plant needs both brands on record first (a custom plan never does). The
 * database refuses the same with the same words; this says it before anything
 * is written.
 */
export function commissioningBrandsRefusal(
  plan: string | null | undefined,
  equipment: PlantEquipment,
): string | null {
  if (plan === "custom") return null;
  return missingBrands(equipment).length > 0 ? COMMISSIONING_BRANDS_ERROR : null;
}

/**
 * The ticket list's brand filter as a case-insensitive LIKE pattern matching
 * the brand exactly — "%", "_" and a backslash taken literally — so a brand recorded
 * as "Waaree" on one plant and "WAAREE" on another is one option with all its
 * tickets. Null for a brand with "*" in it, which PostgREST would read as a
 * wildcard: that one is matched exactly as spelt.
 */
export function brandFilterPattern(brand: string): string | null {
  if (brand.includes("*")) return null;
  return brand.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** "panel brand" / "inverter brand", for messages. */
function noun(kind: EquipmentKind): string {
  return EQUIPMENT_BRAND_LABELS[kind].toLowerCase();
}

/**
 * The brands the office typed, ready to store: tidied, matched to a known
 * spelling, at most 80 characters each.
 *   - `required`: both must be given (commissioning a solar plant);
 *   - `keep`: a commissioned solar plant keeps a brand once it is on record —
 *     it can be corrected, not cleared (a legacy plant with none may stay
 *     blank).
 */
export function parsePlantEquipment(
  input: { panel: string | null | undefined; inverter: string | null | undefined },
  options: {
    known: Record<EquipmentKind, readonly string[]>;
    required?: boolean;
    keep?: PlantEquipment | null;
  },
): ActionResult<PlantEquipment> {
  const typed: Record<EquipmentKind, string | null> = {
    panel: canonicalBrand(input.panel, options.known.panel),
    inverter: canonicalBrand(input.inverter, options.known.inverter),
  };

  for (const kind of EQUIPMENT_KINDS) {
    const brand = typed[kind];
    if (brand !== null && [...brand].length > BRAND_MAX_LENGTH) {
      return fail(
        `${EQUIPMENT_BRAND_LABELS[kind]} is too long — ${BRAND_MAX_LENGTH} characters at most.`,
      );
    }
  }

  if (options.required) {
    const missing = EQUIPMENT_KINDS.filter((kind) => typed[kind] === null);
    if (missing.length === 2) return fail("Enter the panel and inverter brands.");
    if (missing.length === 1) return fail(`Enter the ${noun(missing[0])}.`);
  }

  if (options.keep) {
    for (const kind of EQUIPMENT_KINDS) {
      if (typed[kind] === null && brandOf(options.keep, kind)) {
        return fail(
          `A commissioned plant keeps its ${noun(kind)} on record — correct it instead of clearing it.`,
        );
      }
    }
  }

  return ok({ panel_brand: typed.panel, inverter_brand: typed.inverter });
}
