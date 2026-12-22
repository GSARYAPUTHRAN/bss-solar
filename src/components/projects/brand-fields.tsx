"use client";

import { useId } from "react";
import { FormField } from "@/components/layout";
import { Input } from "@/components/ui/input";
import {
  BRAND_MAX_LENGTH,
  EQUIPMENT_BRAND_LABELS,
  EQUIPMENT_KINDS,
  type EquipmentKind,
  type PlantEquipment,
} from "@/lib/domain/equipment";

/** What each brand field offers: the owner's list and the brands already on record. */
export type BrandOptions = Record<EquipmentKind, readonly string[]>;

const FIELD_NAME: Record<EquipmentKind, string> = {
  panel: "panel_brand",
  inverter: "inverter_brand",
};

const PLACEHOLDER: Record<EquipmentKind, string> = {
  panel: "e.g. the make on the panel label",
  inverter: "e.g. the make on the inverter",
};

/**
 * The two brand inputs, each with the known brands as suggestions (a typed
 * brand that matches one in another case is stored in its spelling). Used on a
 * project's equipment dialogs and on a service-only plant's form.
 */
export function BrandFields({
  equipment,
  suggestions,
  required,
  inputClassName = "h-11 md:h-10",
}: {
  equipment: PlantEquipment;
  suggestions: BrandOptions;
  required: boolean;
  inputClassName?: string;
}) {
  const id = useId();
  return (
    <>
      {EQUIPMENT_KINDS.map((kind) => {
        const inputId = `${id}-${kind}`;
        const listId = `${inputId}-suggestions`;
        return (
          <FormField
            key={kind}
            label={EQUIPMENT_BRAND_LABELS[kind]}
            htmlFor={inputId}
            required={required}
          >
            <Input
              id={inputId}
              name={FIELD_NAME[kind]}
              list={listId}
              defaultValue={(kind === "panel" ? equipment.panel_brand : equipment.inverter_brand) ?? ""}
              placeholder={PLACEHOLDER[kind]}
              maxLength={BRAND_MAX_LENGTH}
              autoComplete="off"
              required={required}
              className={inputClassName}
            />
            <datalist id={listId}>
              {suggestions[kind].map((brand) => (
                <option key={brand} value={brand} />
              ))}
            </datalist>
          </FormField>
        );
      })}
    </>
  );
}
