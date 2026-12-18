import { requireTicketManager } from "@/lib/auth";
import { ticketsRepository } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
import { Page, PageHeader, Section } from "@/components/layout";
import { ServicePlantForm } from "@/components/service-plants/service-plant-form";
import { SERVICE_PLANTS_PATH, plantPrefill } from "@/lib/domain/service-plant";
import { todayISO } from "@/lib/format";

export const metadata = { title: "Record a plant" };

/**
 * Record a plant BSS services but did not install, before any ticket (one can
 * also be recorded while raising its ticket). `?q=` (a search that found
 * nothing) fills in what it can: a name, a phone or a consumer number.
 */
export default async function NewServicePlantPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await requireTicketManager();
  const { q } = await searchParams;
  const [{ sites }, suggestions] = await Promise.all([
    ticketsRepository.siteOptions({ pagesAtOnce: 2 }),
    knownBrands(),
  ]);

  return (
    <Page size="tight">
      <PageHeader
        title="Record a plant"
        description="A plant BSS did not install, whose client asks BSS for service. Record it once and every call finds it."
        backHref={SERVICE_PLANTS_PATH}
      />
      <Section>
        <ServicePlantForm
          defaults={plantPrefill(q)}
          suggestions={suggestions}
          sites={sites}
          today={todayISO()}
        />
      </Section>
    </Page>
  );
}
