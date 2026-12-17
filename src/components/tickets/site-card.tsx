import { Home } from "lucide-react";
import { Field, FieldGrid, Section } from "@/components/layout";
import { AddressLink, PhoneLink } from "./contact-links";
import type { EngineerTicketRow } from "@/lib/types";

export type SiteDetails = Pick<
  EngineerTicketRow,
  | "client_name"
  | "client_phone"
  | "address"
  | "plant_capacity"
  | "consumer_number"
  | "kseb_section"
> & {
  /** The plant's brands, as the office recorded them (the list view has them). */
  panel_brand?: string | null;
  inverter_brand?: string | null;
};

/**
 * Everything an engineer needs to reach and identify the site: who to call,
 * where to go, the system and its brands, and the KSEB references to quote on
 * arrival. "System" is the capacity of a solar plant, or what a custom plan
 * sold.
 */
export function SiteCard({ site }: { site: SiteDetails }) {
  return (
    <Section title="Site" icon={Home}>
      <FieldGrid cols={2}>
        <Field label="Client" value={site.client_name} />
        <Field label="Phone" value={<PhoneLink phone={site.client_phone} />} />
        <Field
          label="Address"
          value={<AddressLink address={site.address} />}
          className="sm:col-span-2"
        />
        <Field label="System" value={site.plant_capacity} />
        <Field label="Panel brand" value={site.panel_brand} />
        <Field label="Inverter brand" value={site.inverter_brand} />
        <Field label="Consumer no." value={site.consumer_number} />
        <Field label="KSEB section" value={site.kseb_section} />
      </FieldGrid>
    </Section>
  );
}
