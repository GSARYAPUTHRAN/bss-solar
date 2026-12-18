import { notFound } from "next/navigation";
import { requireTicketManager } from "@/lib/auth";
import { servicePlantsRepository, ticketsRepository } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
import { Page, PageHeader, Section } from "@/components/layout";
import { ServicePlantForm } from "@/components/service-plants/service-plant-form";
import { servicePlantPath } from "@/lib/domain/service-plant";
import { todayISO } from "@/lib/format";

export const metadata = { title: "Edit plant" };

/** Change a service-only plant's details — the service desk. */
export default async function EditServicePlantPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireTicketManager();
  const { id } = await params;
  const [plant, { sites }, suggestions] = await Promise.all([
    servicePlantsRepository.byId(id),
    ticketsRepository.siteOptions({ pagesAtOnce: 2 }),
    knownBrands(),
  ]);
  if (!plant) notFound();

  return (
    <Page size="tight">
      <PageHeader
        title={`Edit plant — ${plant.client_name}`}
        description="Its tickets show the details as they are now."
        backHref={servicePlantPath(plant.id)}
      />
      <Section>
        <ServicePlantForm plant={plant} suggestions={suggestions} sites={sites} today={todayISO()} />
      </Section>
    </Page>
  );
}
