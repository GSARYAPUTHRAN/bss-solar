/**
 * Plant equipment: the panel and inverter brands recorded on a project (D4).
 * The office records both before a solar plant is commissioned; the ticket
 * list filters by them and the services report counts complaints per brand,
 * to spot bad brands.
 *
 * `equipment_brand_stats()` (SECURITY DEFINER; the office and supervisors)
 * returns the live commissioned plants per brand — the figures and filter
 * options here are built from it.
 */

export type EquipmentKind = "panel" | "inverter";

export const EQUIPMENT_KINDS: readonly EquipmentKind[] = ["panel", "inverter"];

/** "Panel brand" / "Inverter brand": filter and column labels. */
export const EQUIPMENT_BRAND_LABELS: Record<EquipmentKind, string> = {
  panel: "Panel brand",
  inverter: "Inverter brand",
};

/** Live commissioned plants (not cancelled or refunded) with one brand. */
export interface BrandStat {
  kind: EquipmentKind;
  brand: string;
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

/** The brands of one kind, most plants first, then by name. */
export function brandsOf(stats: readonly BrandStat[], kind: EquipmentKind): string[] {
  return stats
    .filter((s) => s.kind === kind)
    .sort((a, b) => b.plants - a.plants || a.brand.localeCompare(b.brand, "en-IN"))
    .map((s) => s.brand);
}
