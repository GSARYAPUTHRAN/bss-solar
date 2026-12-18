import Link from "next/link";
import { Plus } from "lucide-react";
import { requireTicketManager } from "@/lib/auth";
import { servicePlantsRepository } from "@/server/data";
import { PLANT_FILTER_KEYS } from "@/server/data/service-plants.repository";
import { parsePageParams } from "@/lib/pagination";
import { Page, PageHeader } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { ProjectsSectionNav } from "@/components/projects/projects-section-nav";
import { ServicePlantsTable } from "@/components/service-plants/service-plants-table";
import { isOfficeRole } from "@/lib/domain/role";
import {
  SERVICE_PLANTS_DESCRIPTION,
  SERVICE_PLANTS_PATH,
  SERVICE_PLANTS_TITLE,
} from "@/lib/domain/service-plant";

export const metadata = { title: SERVICE_PLANTS_TITLE };

/**
 * The plants BSS services but did not install — the service desk's (office
 * and supervisors; anyone else is sent home by the guard). The office reaches
 * it from a tab beside its BSS projects; supervisors from their own nav entry.
 */
export default async function ServicePlantsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const profile = await requireTicketManager();
  const sp = await searchParams;
  const params = parsePageParams(sp, {
    filterKeys: PLANT_FILTER_KEYS,
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  const page = await servicePlantsRepository.page(params);

  return (
    <Page>
      <PageHeader title={SERVICE_PLANTS_TITLE} description={SERVICE_PLANTS_DESCRIPTION}>
        <Button variant="outline" className="h-10 md:h-8" asChild>
          <Link href={`${SERVICE_PLANTS_PATH}/new`}>
            <Plus className="mr-2 h-4 w-4" /> Record a plant
          </Link>
        </Button>
        <Button className="h-10 md:h-8" asChild>
          <Link href="/tickets/new">
            <Plus className="mr-2 h-4 w-4" /> New Ticket
          </Link>
        </Button>
      </PageHeader>

      {isOfficeRole(profile.role) && <ProjectsSectionNav current="plants" />}

      <ServicePlantsTable
        plants={page.rows}
        server={{ total: page.total, page: page.page, pageSize: page.pageSize }}
      />
    </Page>
  );
}
