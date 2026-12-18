"use client";

import { useId, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { FormField, FormGrid } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BrandFields, type BrandOptions } from "@/components/projects/brand-fields";
import { TOUCH_INPUT } from "@/components/work-orders/touch";
import { plantDetailsOf, type PlantDetails } from "@/lib/domain/plant-details";
import { PlantDetailFields } from "./plant-detail-fields";
import {
  INSTALLER_CHOICES,
  MAP_LINK_HINT,
  PLANT_LIMITS,
  consumerNumberClash,
  installerChoiceOf,
  sitesOnRecord,
  type InstallerChoice,
} from "@/lib/domain/service-plant";
import { cn } from "@/lib/utils";
import type { ServicePlant, SiteOption } from "@/lib/types";

/** What the fields start with: a plant being edited, or what the search said. */
export type PlantFieldDefaults = Partial<
  Pick<
    ServicePlant,
    | "client_name"
    | "client_phone"
    | "address"
    | "location_url"
    | "consumer_number"
    | "kseb_section"
    | "plant_capacity"
    | "panel_brand"
    | "inverter_brand"
    | "installer"
    | "installed_on"
    | "notes"
  > &
    PlantDetails
>;

/**
 * A service-only plant's details, as plain form inputs (uncontrolled, so what
 * was typed stays when the server refuses it): the client, how to reach and
 * find them, the plant, who installed it and notes for the next visit. Posted
 * under the plant's own column names, read by `parseServicePlant`.
 *
 * With `sites` (what is already on record), a consumer number a BSS project or
 * another plant has is flagged at once — the server refuses it too — and a
 * phone already on record is pointed out (one client may own several plants,
 * so that is only a warning). `onPickSite` (the ticket form) offers to pick
 * that site instead. `exceptId` is the plant being edited.
 */
export function PlantFields({
  defaults = {},
  suggestions,
  sites = [],
  exceptId = null,
  onPickSite,
  today,
}: {
  defaults?: PlantFieldDefaults;
  suggestions: BrandOptions;
  sites?: readonly SiteOption[];
  exceptId?: string | null;
  onPickSite?: (site: SiteOption) => void;
  /** The latest installation day (IST), for the date picker. */
  today: string;
}) {
  const id = useId();
  const field = (name: string) => `${id}-${name}`;
  const [consumer, setConsumer] = useState(defaults.consumer_number ?? "");
  const [phone, setPhone] = useState(defaults.client_phone ?? "");
  const [installer, setInstaller] = useState<InstallerChoice>(
    installerChoiceOf(defaults.installer),
  );

  const onRecord = sitesOnRecord(sites, { consumer, phone }, exceptId);
  const clash = consumerNumberClash(onRecord.consumer);
  const samePhone = onRecord.phone.filter((site) => site !== onRecord.consumer).slice(0, 3);

  return (
    <div className="space-y-5">
      <FormGrid>
        <FormField label="Client name" htmlFor={field("client_name")} required>
          <Input
            id={field("client_name")}
            name="client_name"
            defaultValue={defaults.client_name ?? ""}
            maxLength={PLANT_LIMITS.client_name}
            autoComplete="off"
            required
            className={TOUCH_INPUT}
          />
        </FormField>
        <FormField
          label="Phone"
          htmlFor={field("client_phone")}
          hint="A consumer number or a phone is needed."
        >
          <Input
            id={field("client_phone")}
            name="client_phone"
            type="tel"
            defaultValue={defaults.client_phone ?? ""}
            maxLength={PLANT_LIMITS.client_phone}
            autoComplete="off"
            onChange={(event) => setPhone(event.target.value)}
            className={TOUCH_INPUT}
          />
        </FormField>
        <FormField label="KSEB consumer number" htmlFor={field("consumer_number")}>
          <Input
            id={field("consumer_number")}
            name="consumer_number"
            inputMode="numeric"
            defaultValue={defaults.consumer_number ?? ""}
            maxLength={PLANT_LIMITS.consumer_number}
            autoComplete="off"
            aria-invalid={clash ? true : undefined}
            onChange={(event) => setConsumer(event.target.value)}
            className={TOUCH_INPUT}
          />
        </FormField>
        <FormField label="KSEB section" htmlFor={field("kseb_section")}>
          <Input
            id={field("kseb_section")}
            name="kseb_section"
            defaultValue={defaults.kseb_section ?? ""}
            maxLength={PLANT_LIMITS.kseb_section}
            className={TOUCH_INPUT}
          />
        </FormField>
      </FormGrid>

      {clash && onRecord.consumer && (
        <OnRecordNote tone="error" text={clash} site={onRecord.consumer} onPickSite={onPickSite} />
      )}
      {samePhone.map((site) => (
        <OnRecordNote
          key={`${site.kind}:${site.id}`}
          tone="warning"
          text={`${site.client_name} has this phone number too. One client can own several plants — record this one only if it is a different plant.`}
          site={site}
          onPickSite={onPickSite}
        />
      ))}

      <FormField label="Address" htmlFor={field("address")}>
        <Textarea
          id={field("address")}
          name="address"
          rows={2}
          defaultValue={defaults.address ?? ""}
          maxLength={PLANT_LIMITS.address}
        />
      </FormField>

      <FormGrid>
        <FormField
          label="Google Maps link"
          htmlFor={field("location_url")}
          hint={MAP_LINK_HINT}
        >
          <Input
            id={field("location_url")}
            name="location_url"
            type="url"
            inputMode="url"
            pattern="https://\S+"
            placeholder="https://maps.app.goo.gl/…"
            defaultValue={defaults.location_url ?? ""}
            maxLength={PLANT_LIMITS.location_url}
            autoComplete="off"
            className={TOUCH_INPUT}
          />
        </FormField>
        <FormField label="Capacity" htmlFor={field("plant_capacity")} hint="For example 5kW, or 3kW + battery.">
          <Input
            id={field("plant_capacity")}
            name="plant_capacity"
            defaultValue={defaults.plant_capacity ?? ""}
            maxLength={PLANT_LIMITS.plant_capacity}
            className={TOUCH_INPUT}
          />
        </FormField>
        <BrandFields
          equipment={{
            panel_brand: defaults.panel_brand ?? null,
            inverter_brand: defaults.inverter_brand ?? null,
          }}
          suggestions={suggestions}
          required={false}
          inputClassName={TOUCH_INPUT}
        />
      </FormGrid>

      <PlantDetailFields defaults={plantDetailsOf(defaults)} />

      <FormGrid>
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm leading-none font-medium">Installed by</legend>
          <div className="flex flex-wrap gap-2">
            {INSTALLER_CHOICES.map((choice) => (
              <label
                key={choice.value}
                className={cn(
                  "flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm md:min-h-8",
                  installer === choice.value && "border-primary bg-primary/5",
                )}
              >
                <input
                  type="radio"
                  name="installer_choice"
                  value={choice.value}
                  checked={installer === choice.value}
                  onChange={() => setInstaller(choice.value)}
                  className="size-4 accent-primary"
                />
                {choice.label}
              </label>
            ))}
          </div>
          {installer === "other" && (
            <Input
              name="installer_name"
              aria-label="Installer's name"
              placeholder="Who installed it"
              defaultValue={installerChoiceOf(defaults.installer) === "other" ? (defaults.installer ?? "") : ""}
              maxLength={PLANT_LIMITS.installer}
              required
              className={TOUCH_INPUT}
            />
          )}
        </fieldset>
        <FormField label="Installed on" htmlFor={field("installed_on")} hint="Optional — the day it started working, if known.">
          <Input
            id={field("installed_on")}
            name="installed_on"
            type="date"
            max={today}
            defaultValue={defaults.installed_on ?? ""}
            className={TOUCH_INPUT}
          />
        </FormField>
      </FormGrid>

      <FormField
        label="Notes or directions"
        htmlFor={field("notes")}
        hint="Landmarks, batteries, anything the engineer should know before going."
      >
        <Textarea
          id={field("notes")}
          name="notes"
          rows={3}
          defaultValue={defaults.notes ?? ""}
          maxLength={PLANT_LIMITS.notes}
        />
      </FormField>
    </div>
  );
}

/** A site already on record with what was typed, and (in the ticket form) a way to pick it. */
function OnRecordNote({
  tone,
  text,
  site,
  onPickSite,
}: {
  tone: "error" | "warning";
  text: string;
  site: SiteOption;
  onPickSite?: (site: SiteOption) => void;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-start gap-2 rounded-md px-3 py-2 text-sm",
        tone === "error"
          ? "bg-destructive/10 text-destructive"
          : "bg-amber-50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200",
      )}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{text}</span>
      {onPickSite && (
        <Button
          type="button"
          variant="outline"
          className="h-10 md:h-7"
          onClick={() => onPickSite(site)}
        >
          Pick {site.client_name}
        </Button>
      )}
    </div>
  );
}
