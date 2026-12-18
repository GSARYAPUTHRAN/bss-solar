import { str } from "@/server/form";
import { isIsoDate } from "@/lib/domain/dates";
import {
  CONSUMER_NUMBER_SEPARATORS,
  normaliseConsumerNumber,
} from "@/lib/domain/duplicate-sales";
import { parsePlantEquipment, type EquipmentKind } from "@/lib/domain/equipment";
import { parsePlantDetails, type PlantDetails } from "@/lib/domain/plant-details";
import {
  INSTALLER_BSS,
  MAP_LINK_PROBLEM,
  PLANT_LIMITS,
  isInstallerChoice,
  isMapLink,
} from "@/lib/domain/service-plant";
import { digitsOnly } from "@/lib/search";
import { fail, ok, type ActionResult } from "@/lib/result";

/** A service-only plant as the forms submit it, ready to store. */
export interface ServicePlantInput extends PlantDetails {
  client_name: string;
  client_phone: string | null;
  address: string | null;
  location_url: string | null;
  consumer_number: string | null;
  kseb_section: string | null;
  plant_capacity: string | null;
  panel_brand: string | null;
  inverter_brand: string | null;
  installer: string | null;
  installed_on: string | null;
  notes: string | null;
}

export const PLANT_NAME_REQUIRED = "Enter the client's name.";
export const PLANT_UNREACHABLE =
  "Enter the consumer number or a phone number, so the plant is found when the client calls.";
export const PLANT_MAP_LINK = MAP_LINK_PROBLEM;
export const PLANT_INSTALLER_REQUIRED =
  "Enter who installed the plant, or choose Not known.";
export const PLANT_INSTALLED_ON_INVALID = "Enter the day the plant was installed as a date.";
export const PLANT_INSTALLED_ON_FUTURE = "The installation date cannot be in the future.";
export const PLANT_ONE_CONSUMER_NUMBER =
  "Enter one consumer number — a plant is one KSEB connection. Record a second connection as a plant of its own.";

const LABELS: Record<keyof typeof PLANT_LIMITS, string> = {
  client_name: "The client's name",
  client_phone: "The phone",
  address: "The address",
  location_url: "The map link",
  consumer_number: "The consumer number",
  kseb_section: "The KSEB section",
  plant_capacity: "The capacity",
  installer: "The installer's name",
  notes: "The notes",
};

/** Whitespace runs inside made one space (a name, a section), trimmed; null when empty. */
function line(value: FormDataEntryValue | null): string | null {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

function tooLong(field: keyof typeof PLANT_LIMITS, value: string | null): string | null {
  return value !== null && [...value].length > PLANT_LIMITS[field]
    ? `${LABELS[field]} ${field === "notes" ? "are" : "is"} too long — ${PLANT_LIMITS[field]} characters at most.`
    : null;
}

/**
 * The consumer number as typed, without separators at its ends (a pasted
 * "1145459024941," or ",1145459024941"); null when nothing is left.
 */
function consumerNumberOf(value: FormDataEntryValue | null): string | null {
  const ends = new RegExp(
    `^(?:\\s|${CONSUMER_NUMBER_SEPARATORS.source})+|(?:\\s|${CONSUMER_NUMBER_SEPARATORS.source})+$`,
    "g",
  );
  return line(String(value ?? "").replace(ends, ""));
}

/**
 * A service-only plant from its form (the ticket form's "Plant not installed
 * by BSS" fields, or the plant's own form), tidied and checked as the database
 * will: a client name, a consumer number or a phone, one consumer number at
 * most (no list: the database refuses one), an https map link, the lengths, a
 * known installer choice and an installation day not in the future. The
 * brands take the spelling already on record (`known`). A consumer number
 * that is only a placeholder ("NA", "0") is not stored.
 */
export function parseServicePlant(
  formData: FormData,
  options: { known: Record<EquipmentKind, readonly string[]>; today: string },
): ActionResult<ServicePlantInput> {
  const clientName = line(formData.get("client_name"));
  if (!clientName) return fail(PLANT_NAME_REQUIRED);

  const typedConsumer = consumerNumberOf(formData.get("consumer_number"));
  const consumerNumber = normaliseConsumerNumber(typedConsumer) ? typedConsumer : null;
  if (consumerNumber !== null && CONSUMER_NUMBER_SEPARATORS.test(consumerNumber)) {
    return fail(PLANT_ONE_CONSUMER_NUMBER);
  }
  const clientPhone = str(formData.get("client_phone"));

  const plant = {
    client_name: clientName,
    client_phone: clientPhone,
    address: str(formData.get("address")),
    location_url: str(formData.get("location_url")),
    consumer_number: consumerNumber,
    kseb_section: line(formData.get("kseb_section")),
    plant_capacity: line(formData.get("plant_capacity")),
    notes: str(formData.get("notes")),
  };

  for (const field of [
    "client_name",
    "client_phone",
    "address",
    "consumer_number",
    "kseb_section",
    "plant_capacity",
    "notes",
  ] as const) {
    const problem = tooLong(field, plant[field]);
    if (problem) return fail(problem);
  }
  if (consumerNumber === null && digitsOnly(clientPhone) === null) return fail(PLANT_UNREACHABLE);
  if (plant.location_url !== null && !isMapLink(plant.location_url)) return fail(PLANT_MAP_LINK);

  const choice = String(formData.get("installer_choice") ?? "unknown");
  let installer: string | null = null;
  if (choice === "bss") {
    installer = INSTALLER_BSS;
  } else if (choice === "other") {
    installer = line(formData.get("installer_name"));
    if (!installer) return fail(PLANT_INSTALLER_REQUIRED);
    const problem = tooLong("installer", installer);
    if (problem) return fail(problem);
  } else if (!isInstallerChoice(choice)) {
    return fail(PLANT_INSTALLER_REQUIRED);
  }

  const installedOn = str(formData.get("installed_on"));
  if (installedOn !== null) {
    if (!isIsoDate(installedOn)) return fail(PLANT_INSTALLED_ON_INVALID);
    if (installedOn > options.today) return fail(PLANT_INSTALLED_ON_FUTURE);
  }

  const brands = parsePlantEquipment(
    { panel: str(formData.get("panel_brand")), inverter: str(formData.get("inverter_brand")) },
    { known: options.known },
  );
  if (!brands.ok) return brands;

  const details = parsePlantDetails((name) => formData.get(name));
  if (!details.ok) return details;

  return ok({
    ...plant,
    ...details.data,
    panel_brand: brands.data.panel_brand,
    inverter_brand: brands.data.inverter_brand,
    installer,
    installed_on: installedOn,
  });
}
