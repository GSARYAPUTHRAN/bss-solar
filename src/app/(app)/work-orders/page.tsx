import Link from "next/link";
import { CopyX, Plus } from "lucide-react";
import { requireWorkOrderRole } from "@/lib/auth";
import { profilesRepository, workOrdersRepository } from "@/server/data";
import { eager } from "@/lib/eager";
import { parsePageParams } from "@/lib/pagination";
import { Page, PageHeader } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { WorkOrdersTable } from "@/components/work-orders-table";
import { canDeleteRole, isOfficeRole } from "@/lib/domain/role";

export const metadata = { title: "Work Orders" };

export default async function WorkOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = parsePageParams(await searchParams, {
    filterKeys: ["status", "coordinator", "payment", "financing", "plan", "handler"],
    defaultSort: "order_date",
    defaultDir: "desc",
  });
  // The rows are scoped by RLS, not by the guard, so they are asked for beside
  // the profile read instead of after it: one round trip less in a row.
  const rows = eager(workOrdersRepository.page(params));

  const profile = await requireWorkOrderRole();
  const isAdmin = isOfficeRole(profile.role);

  const [pageResult, coordinators, loanHandlers] = await Promise.all([
    rows,
    // The office filters by coordinator: anyone who can own or share a sale.
    isAdmin ? profilesRepository.coordinatorDirectory() : Promise.resolve([]),
    // …and by who handles the loan: the names in use.
    isAdmin ? workOrdersRepository.loanHandlerNames() : Promise.resolve([]),
  ]);

  return (
    <Page>
      <PageHeader
        title="Work Orders"
        description={
          isAdmin
            ? "All business logged across the team."
            : "Sales you logged or share."
        }
      >
        {/* The duplicate clean-up deletes, so it is for deleters only. */}
        {canDeleteRole(profile.role) && (
          <Button asChild variant="outline" className="h-10 md:h-8">
            <Link href="/work-orders/duplicates">
              <CopyX className="mr-2 h-4 w-4" /> Find duplicates
            </Link>
          </Button>
        )}
        <Button asChild className="h-10 md:h-8">
          <Link href="/work-orders/new">
            <Plus className="mr-2 h-4 w-4" /> New Work Order
          </Link>
        </Button>
      </PageHeader>

      <WorkOrdersTable
        workOrders={pageResult.rows}
        coordinators={coordinators}
        loanHandlers={loanHandlers}
        isAdmin={isAdmin}
        viewerId={profile.id}
        server={{
          total: pageResult.total,
          page: pageResult.page,
          pageSize: pageResult.pageSize,
        }}
      />
    </Page>
  );
}
