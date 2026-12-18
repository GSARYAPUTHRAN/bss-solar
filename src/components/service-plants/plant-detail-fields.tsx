"use client";

import { useId, useState } from "react";
import { FormField, FormGrid } from "@/components/layout";
import { Input } from "@/components/ui/input";
import {
  NO_PLANT_DETAILS,
  PLANT_DETAIL_LIMITS,
  SYSTEM_TYPES,
  SYSTEM_TYPE_LABELS,
  type PlantDetails,
} from "@/lib/domain/plant-details";
import { cn } from "@/lib/utils";

const INPUT = "h-11 text-base md:h-8 md:text-sm";
const CHOICE =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm md:min-h-8";

type Battery = "yes" | "no" | "";

/**
 * A plant's equipment beyond the brands (system type, panel model and count,
 * inverter model, battery), as plain inputs under the column names — read by
 * `parsePlantDetails`. Everything is optional; the battery's details appear
 * once "Battery: yes" is chosen. Used by a service-only plant's form (and the
 * ticket form's new plant) and by a BSS project's equipment dialog.
 */
export function PlantDetailFields({ defaults = NO_PLANT_DETAILS }: { defaults?: PlantDetails }) {
  const id = useId();
  const field = (name: string) => `${id}-${name}`;
  const [system, setSystem] = useState<string>(defaults.system_type ?? "");
  const [battery, setBattery] = useState<Battery>(
    defaults.has_battery === null ? "" : defaults.has_battery ? "yes" : "no",
  );

  return (
    <div className="space-y-4" data-testid="plant-detail-fields">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm leading-none font-medium">System type</legend>
        <div className="flex flex-wrap gap-2">
          {[...SYSTEM_TYPES.map((t) => ({ value: t, label: SYSTEM_TYPE_LABELS[t] })), { value: "", label: "Not sure" }].map(
            (choice) => (
              <label key={choice.value || "unknown"} className={cn(CHOICE, system === choice.value && "border-primary bg-primary/5")}>
                <input
                  type="radio"
                  name="system_type"
                  value={choice.value}
                  checked={system === choice.value}
                  onChange={() => setSystem(choice.value)}
                  className="size-4 accent-primary"
                />
                {choice.label}
              </label>
            ),
          )}
        </div>
      </fieldset>

      <FormGrid>
        <FormField label="Panel model / wattage" htmlFor={field("panel_model")} hint="As on the panel's label, e.g. 540 Wp.">
          <Input
            id={field("panel_model")}
            name="panel_model"
            defaultValue={defaults.panel_model ?? ""}
            maxLength={PLANT_DETAIL_LIMITS.panel_model}
            autoComplete="off"
            className={INPUT}
          />
        </FormField>
        <FormField label="Number of panels" htmlFor={field("panel_count")}>
          <Input
            id={field("panel_count")}
            name="panel_count"
            inputMode="numeric"
            pattern="[0-9]*"
            defaultValue={defaults.panel_count ?? ""}
            maxLength={5}
            autoComplete="off"
            className={INPUT}
          />
        </FormField>
        <FormField label="Inverter model / rating" htmlFor={field("inverter_model")} hint="e.g. 5 kW single-phase.">
          <Input
            id={field("inverter_model")}
            name="inverter_model"
            defaultValue={defaults.inverter_model ?? ""}
            maxLength={PLANT_DETAIL_LIMITS.inverter_model}
            autoComplete="off"
            className={INPUT}
          />
        </FormField>
      </FormGrid>

      <fieldset className="min-w-0 space-y-3">
        <legend className="mb-2 text-sm leading-none font-medium">Battery</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
              { value: "", label: "Not sure" },
            ] as const
          ).map((choice) => (
            <label key={choice.value || "unknown"} className={cn(CHOICE, battery === choice.value && "border-primary bg-primary/5")}>
              <input
                type="radio"
                name="has_battery"
                value={choice.value}
                checked={battery === choice.value}
                onChange={() => setBattery(choice.value)}
                className="size-4 accent-primary"
              />
              {choice.label}
            </label>
          ))}
        </div>
        {battery === "yes" && (
          <FormGrid>
            <FormField label="Battery brand" htmlFor={field("battery_brand")}>
              <Input
                id={field("battery_brand")}
                name="battery_brand"
                defaultValue={defaults.battery_brand ?? ""}
                maxLength={PLANT_DETAIL_LIMITS.battery_brand}
                autoComplete="off"
                className={INPUT}
              />
            </FormField>
            <FormField label="Battery model" htmlFor={field("battery_model")}>
              <Input
                id={field("battery_model")}
                name="battery_model"
                defaultValue={defaults.battery_model ?? ""}
                maxLength={PLANT_DETAIL_LIMITS.battery_model}
                autoComplete="off"
                className={INPUT}
              />
            </FormField>
            <FormField label="Battery size (kWh or Ah)" htmlFor={field("battery_capacity")} hint="With its unit, e.g. 150Ah or 5 kWh.">
              <Input
                id={field("battery_capacity")}
                name="battery_capacity"
                defaultValue={defaults.battery_capacity ?? ""}
                maxLength={PLANT_DETAIL_LIMITS.battery_capacity}
                autoComplete="off"
                className={INPUT}
              />
            </FormField>
            <FormField label="Number of batteries" htmlFor={field("battery_count")}>
              <Input
                id={field("battery_count")}
                name="battery_count"
                inputMode="numeric"
                pattern="[0-9]*"
                defaultValue={defaults.battery_count ?? ""}
                maxLength={4}
                autoComplete="off"
                className={INPUT}
              />
            </FormField>
          </FormGrid>
        )}
      </fieldset>
    </div>
  );
}
