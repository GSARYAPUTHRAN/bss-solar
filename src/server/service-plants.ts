import { equipmentRepository, ticketsRepository } from "@/server/data";
import { parseServicePlant, type ServicePlantInput } from "@/server/forms/service-plant";
import { normaliseConsumerNumber } from "@/lib/domain/duplicate-sales";
import {
  brandSuggestions,
  type EquipmentKind,
  type RecordedBrand,
} from "@/lib/domain/equipment";
import { consumerNumberClash } from "@/lib/domain/service-plant";
import { todayISO } from "@/lib/format";
import { fail, type ActionResult } from "@/lib/result";

/**
 * The brand spellings a typed brand is matched to: the owner's lists and every
 * brand on record, on projects and plants. A convenience: without them a brand
 * is stored as typed (tidied).
 */
export async function knownBrands(): Promise<Record<EquipmentKind, readonly string[]>> {
  const recorded = await equipmentRepository.brands().catch((error: unknown): RecordedBrand[] => {
    console.error("[service plants] recorded brands unavailable:", error);
    return [];
  });
  return {
    panel: brandSuggestions("panel", recorded),
    inverter: brandSuggestions("inverter", recorded),
  };
}

/**
 * A service-only plant from a form, checked as the database will check it —
 * and, before anything is written, against the sites already on record: a
 * consumer number of a live BSS project (raise the ticket on the project) or
 * of another plant (pick that one) is refused in words that name it. The
 * database refuses both as well; this says which site it is.
 *
 *   - `exceptId`: the plant being edited (its own number is no clash);
 *   - `keepKey`: its consumer number as stored, which it may keep even if a
 *     sale took that number since (the database allows the same).
 */
export async function plantFromForm(
  formData: FormData,
  options: { exceptId?: string | null; keepKey?: string | null } = {},
): Promise<ActionResult<ServicePlantInput>> {
  const parsed = parseServicePlant(formData, { known: await knownBrands(), today: todayISO() });
  if (!parsed.ok) return parsed;

  const key = normaliseConsumerNumber(parsed.data.consumer_number);
  if (key && key !== options.keepKey) {
    const onRecord = await ticketsRepository.sitesWithConsumerKey(key).catch((error: unknown) => {
      // The database still refuses a clash; only the friendlier words are lost.
      console.error("[service plants] consumer number check failed:", error);
      return [];
    });
    const clash = onRecord.find((site) =>
      site.kind === "project" ? site.cancellation === null : site.id !== options.exceptId,
    );
    if (clash) return fail(consumerNumberClash(clash)!);
  }
  return parsed;
}
