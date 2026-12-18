import { Home } from "lucide-react";
import { Field, FieldGrid, Section } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { EQUIPMENT_BRAND_LABELS, UNRECORDED_BRAND_LABEL, type EquipmentKind } from "@/lib/domain/equipment";
import {
  SITE_KIND_NAMES,
  installedByBss,
  installedByLabel,
  missingSiteBrands,
  plantAge,
  startedOnLabel,
  undatedStartLabel,
  type TicketSiteFacts,
} from "@/lib/domain/ticket-site";
import { batteryLine, plantDetailsOf, systemTypeLabel } from "@/lib/domain/plant-details";
import { formatDate } from "@/lib/format";
import { PhoneLink, SiteAddressLink, WhatsAppChatLink } from "./contact-links";
import { SiteBrandsForm } from "./site-brands-form";

export type SiteDetails = TicketSiteFacts;

/** The missing-brands form, for a viewer who may fill them (the desk, the ticket's engineer). */
export interface SiteBrandsRecorder {
  ticketId: string;
  suggestions: Record<EquipmentKind, readonly string[]>;
}

function brandValue(brand: string | null) {
  return brand?.trim() ? (
    brand
  ) : (
    <span className="font-normal text-muted-foreground">{UNRECORDED_BRAND_LABEL}</span>
  );
}

/**
 * Everything an engineer needs to reach the site and diagnose it, on every
 * ticket page — a BSS project's or a service-only plant's alike: who to call
 * (or WhatsApp), where to go (the saved map pin first, else the address), the
 * KSEB references to quote on arrival, the system and its brands, how old it
 * is and who installed it. "System" is the capacity of a solar plant, or what
 * a custom plan sold.
 *
 * `recordBrands`: a brand not on record can be added from here ("Brands not
 * recorded — add them"); without it a missing brand just reads "Not recorded".
 * `today` (IST) dates the plant's age.
 */
export function SiteCard({
  site,
  today,
  recordBrands = null,
  className,
}: {
  site: SiteDetails;
  today: string;
  recordBrands?: SiteBrandsRecorder | null;
  className?: string;
}) {
  const installed = installedByLabel(site);
  const details = plantDetailsOf(site);
  const panels = [
    details.panel_model,
    details.panel_count ? `${details.panel_count} panel${details.panel_count === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const battery = batteryLine(details);
  const missing = missingSiteBrands(site);
  const age = plantAge(site.commissioned_on, today);
  const started = site.commissioned_on
    ? `${formatDate(site.commissioned_on)}${age ? ` · ${age}` : ""}`
    : undatedStartLabel(site);

  return (
    <Section title="Site" icon={Home} className={className} contentClassName="space-y-4">
      {site.site_kind && (
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">{SITE_KIND_NAMES[site.site_kind]}</Badge>
          {installed && (
            <Badge
              variant={installedByBss(site) ? "secondary" : "outline"}
              className={installedByBss(site) ? undefined : "border-amber-300 text-amber-900 dark:text-amber-200"}
            >
              {installed}
            </Badge>
          )}
        </div>
      )}
      <FieldGrid cols={2}>
        <Field label="Client" value={site.client_name} />
        <Field
          label="Phone"
          value={
            site.client_phone ? (
              <span className="flex flex-wrap items-center gap-x-4">
                <PhoneLink phone={site.client_phone} />
                <WhatsAppChatLink phone={site.client_phone} />
              </span>
            ) : null
          }
        />
        <Field
          label="Address"
          value={<SiteAddressLink address={site.address} locationUrl={site.location_url} />}
          className="sm:col-span-2"
        />
        <Field label="Consumer no." value={site.consumer_number} />
        <Field label="KSEB section" value={site.kseb_section} />
        <Field label="System" value={site.plant_capacity} />
        <Field label={startedOnLabel(site)} value={started} />
        <Field label={EQUIPMENT_BRAND_LABELS.panel} value={brandValue(site.panel_brand)} />
        <Field label={EQUIPMENT_BRAND_LABELS.inverter} value={brandValue(site.inverter_brand)} />
        {details.system_type && <Field label="System type" value={systemTypeLabel(details.system_type)} />}
        {panels && <Field label="Panels" value={panels} />}
        {details.inverter_model && <Field label="Inverter model" value={details.inverter_model} />}
        {battery && <Field label="Battery" value={battery} />}
        {site.notes?.trim() && (
          <Field
            label="Notes and directions"
            value={<span className="whitespace-pre-line">{site.notes}</span>}
            className="sm:col-span-2"
          />
        )}
      </FieldGrid>
      {recordBrands && missing.length > 0 && (
        <SiteBrandsForm
          ticketId={recordBrands.ticketId}
          missing={missing}
          suggestions={recordBrands.suggestions}
        />
      )}
    </Section>
  );
}
