import { batteryLine, panelsLine, plantDetailsOf, systemTypeLabel } from "@/lib/domain/plant-details";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink, Pencil, Plus, SunMedium } from "lucide-react";
import { requireTicketManager } from "@/lib/auth";
import { servicePlantsRepository } from "@/server/data";
import { deleteServicePlant } from "../actions";
import { Field, FieldGrid, FormError, Page, PageHeader, Section } from "@/components/layout";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Button } from "@/components/ui/button";
import { PlantTicketsSection } from "@/components/service-plants/plant-tickets-section";
import { AddressLink, PhoneLink } from "@/components/tickets/contact-links";
import { canDeleteRole } from "@/lib/domain/role";
import {
  SERVICE_PLANTS_PATH,
  installerLabel,
  isMapLink,
  newTicketHref,
  servicePlantPath,
} from "@/lib/domain/service-plant";
import { formatDate, formatDateTime, nowEpochMs } from "@/lib/format";

export const metadata = { title: "Service-only plant" };

/**
 * A plant BSS services but did not install: who and where, what is in it, who
 * installed it, and every ticket with what each visit found and did. The
 * service desk (office and supervisors) raises tickets and edits it; deleting
 * one recorded by mistake is DELETE_ROLES', and only while it has no tickets.
 */
export default async function ServicePlantPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const profile = await requireTicketManager();
  const { id } = await params;
  const { error } = await searchParams;

  const [plant, tickets] = await Promise.all([
    servicePlantsRepository.byId(id),
    servicePlantsRepository.tickets(id),
  ]);
  if (!plant) notFound();

  // Only a link as the database allows it is offered to open.
  const mapLink = isMapLink(plant.location_url) ? plant.location_url : null;
  const details = plantDetailsOf(plant);

  return (
    <Page size="wide">
      <PageHeader
        title={plant.client_name}
        description={`Service-only plant${plant.plant_capacity ? ` · ${plant.plant_capacity}` : ""} — installed by ${installerLabel(plant.installer)}.`}
        backHref={SERVICE_PLANTS_PATH}
      >
        <Button variant="outline" className="h-10 md:h-8" asChild>
          <Link href={`${servicePlantPath(plant.id)}/edit`}>
            <Pencil className="mr-2 h-4 w-4" /> Edit plant
          </Link>
        </Button>
        <Button className="h-10 md:h-8" asChild>
          <Link href={newTicketHref({ kind: "service_plant", id: plant.id })}>
            <Plus className="mr-2 h-4 w-4" /> Raise a ticket
          </Link>
        </Button>
      </PageHeader>

      <FormError message={error} />

      <Section title="Client and plant" icon={SunMedium}>
        <FieldGrid cols={3}>
          <Field label="Client" value={plant.client_name} />
          <Field label="Phone" value={<PhoneLink phone={plant.client_phone} />} />
          <Field label="Consumer no." value={plant.consumer_number} />
          <Field label="Address" value={<AddressLink address={plant.address} />} />
          <Field
            label="Location"
            value={
              mapLink && (
                <a
                  href={mapLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline md:min-h-0"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden /> Open location
                </a>
              )
            }
          />
          <Field label="KSEB section" value={plant.kseb_section} />
          <Field label="Capacity" value={plant.plant_capacity} />
          <Field label="Panel brand" value={plant.panel_brand} />
          <Field label="Inverter brand" value={plant.inverter_brand} />
          <Field label="System type" value={systemTypeLabel(details.system_type)} />
          <Field label="Panels" value={panelsLine(null, details)} />
          <Field label="Inverter model" value={details.inverter_model} />
          <Field label="Battery" value={batteryLine(details)} />
          <Field label="Installed by" value={installerLabel(plant.installer)} />
          <Field label="Installed on" value={plant.installed_on && formatDate(plant.installed_on)} />
          <Field label="Recorded" value={formatDateTime(plant.created_at)} />
        </FieldGrid>
        {plant.notes && (
          <dl className="mt-4">
            <Field label="Notes and directions" value={<span className="whitespace-pre-line">{plant.notes}</span>} />
          </dl>
        )}
      </Section>

      <PlantTicketsSection
        plantId={plant.id}
        tickets={tickets}
        // The service desk sees the charges, as on its ticket list.
        showCharges
        now={nowEpochMs()}
      />

      {canDeleteRole(profile.role) && (
        <div className="flex flex-col items-end gap-1">
          {plant.tickets_total > 0 ? (
            <p className="max-w-md text-right text-sm text-muted-foreground">
              This plant has {plant.tickets_total === 1 ? "a service ticket" : `${plant.tickets_total} service tickets`},
              so it cannot be deleted. To remove a plant recorded twice, move its tickets to the
              other record first (Move to another site, on each ticket).
            </p>
          ) : (
            <ConfirmSubmit
              action={deleteServicePlant}
              fields={{ id: plant.id }}
              triggerLabel="Delete plant"
              triggerVariant="ghost"
              triggerClassName="h-10 text-destructive hover:text-destructive md:h-8"
              title="Delete this plant?"
              description="For a plant recorded by mistake. It is removed from the list and the deletion is logged. This cannot be undone."
              confirmLabel="Delete plant"
              loadingText="Deleting…"
            />
          )}
        </div>
      )}
    </Page>
  );
}
