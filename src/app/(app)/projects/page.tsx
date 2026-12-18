import { Suspense } from "react";
import { requireWorkOrderRole } from "@/lib/auth";
import { profilesRepository, projectsRepository } from "@/server/data";
import { parsePageParams } from "@/lib/pagination";
import { Page, PageHeader } from "@/components/layout";
import { SectionError } from "@/components/layout/section-error";
import { Skeleton } from "@/components/ui/skeleton";
import { ProjectsBoard } from "@/components/projects-board";
import { ProjectsTable } from "@/components/projects-table";
import { ProjectsTabs } from "@/components/projects-tabs";
import { ProjectsSectionNav } from "@/components/projects/projects-section-nav";
import {
  CoordinatorIncentiveSummary,
  OfficeIncentiveSummary,
} from "@/components/projects/incentive-summary";
import { PROJECT_LIST_FILTER_KEYS } from "@/lib/domain/project-list";
import { isOfficeRole } from "@/lib/domain/role";
import type { Profile } from "@/lib/types";

export const metadata = { title: "Project Tracker" };

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const profile = await requireWorkOrderRole();
  const isOffice = isOfficeRole(profile.role);
  const sp = await searchParams;
  const view = (Array.isArray(sp.view) ? sp.view[0] : sp.view) === "list" ? "list" : "board";

  const params = parsePageParams(sp, {
    filterKeys: PROJECT_LIST_FILTER_KEYS,
    defaultSort: "created_at",
    defaultDir: "desc",
  });
  // A coordinator's totals are their own (RLS scopes the RPC regardless); the
  // office sees everyone's, or the coordinator the list is filtered to. (The
  // board filters in the browser, without asking the server again, so its
  // coordinator filter cannot rescope the totals: they stay everyone's there.)
  const incentiveScope = isOffice
    ? view === "list"
      ? (params.filters.coordinator ?? null)
      : null
    : profile.id;

  // The totals stream in on their own: the board or list does not wait for
  // them (nor they for it).
  const incentives = projectsRepository.incentiveSummary(incentiveScope);

  // Only the active tab's data is fetched: switching tabs is a navigation
  // (`?view=`), which renders the page again for the other one. The office's
  // board is every sale (two pages of rows, asked for together); a
  // coordinator's, their own sales, fits one.
  const coordinatorsRead = isOffice ? profilesRepository.coordinators() : Promise.resolve([]);
  const [board, listPage, coordinators] = await Promise.all([
    view === "board"
      ? projectsRepository.board({ pagesAtOnce: isOffice ? 2 : 1 })
      : Promise.resolve(null),
    view === "list" ? projectsRepository.page(params) : Promise.resolve(null),
    coordinatorsRead,
  ]);

  return (
    <Page>
      <PageHeader
        title="Project Tracker"
        description={`KSEB / ANERT installation pipeline${isOffice ? "" : " — sales you logged or share"}. Track milestones on the board, or browse every project in the list.`}
      />

      {/* The office also services plants BSS did not install. */}
      {isOffice && <ProjectsSectionNav current="projects" />}

      <SectionError what="The incentive totals">
        <Suspense fallback={<IncentiveSummarySkeleton />}>
          <IncentiveTotals
            reading={incentives}
            isOffice={isOffice}
            coordinatorId={incentiveScope}
            coordinatorName={coordinators.find((c) => c.id === incentiveScope)?.full_name}
          />
        </Suspense>
      </SectionError>

      <ProjectsTabs
        view={view}
        viewerId={profile.id}
        board={
          board && (
            <ProjectsBoard
              projects={board.rows}
              coordinators={coordinators}
              isAdmin={isOffice}
              viewerId={profile.id}
              truncated={board.truncated}
            />
          )
        }
        list={
          listPage && (
            <ProjectsTable
              projects={listPage.rows}
              coordinators={coordinators}
              isAdmin={isOffice}
              viewerId={profile.id}
              server={{
                total: listPage.total,
                page: listPage.page,
                pageSize: listPage.pageSize,
              }}
            />
          )
        }
      />
    </Page>
  );
}

async function IncentiveTotals({
  reading,
  isOffice,
  coordinatorId,
  coordinatorName,
}: {
  reading: ReturnType<typeof projectsRepository.incentiveSummary>;
  isOffice: boolean;
  coordinatorId: Profile["id"] | null;
  coordinatorName?: string;
}) {
  const incentives = await reading;
  // Null when the totals could not be read: they are left out, as before.
  if (!incentives) return null;
  return isOffice ? (
    <OfficeIncentiveSummary
      summary={incentives}
      coordinatorId={coordinatorId}
      coordinatorName={coordinatorName}
    />
  ) : (
    <CoordinatorIncentiveSummary summary={incentives} />
  );
}

/** The three totals in outline while they are added up. */
function IncentiveSummarySkeleton() {
  return (
    <div role="status" aria-busy="true" className="grid grid-cols-3 gap-2 sm:gap-3">
      <span className="sr-only">Loading the incentive totals…</span>
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} aria-hidden className="h-[74px] rounded-lg" />
      ))}
    </div>
  );
}
