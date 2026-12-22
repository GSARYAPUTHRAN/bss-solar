import { createWorkOrder } from "../actions";
import { requireWorkOrderRole } from "@/lib/auth";
import { eager } from "@/lib/eager";
import { canSetLoanHandler } from "@/lib/domain/loan-handler";
import { profilesRepository, workOrdersRepository } from "@/server/data";
import { Page, PageHeader, Section } from "@/components/layout";
import { WorkOrderForm } from "@/components/work-order-form";

export const metadata = { title: "New Work Order" };

export default async function NewWorkOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  // Everyone who can share a sale: a coordinator picks partners from it, the
  // office picks who the sale is logged for. The database decides what the
  // directory holds, not the guard, so it is asked for beside the profile read.
  const team = eager(profilesRepository.coordinatorDirectory());
  const profile = await requireWorkOrderRole();
  // The office may name who handles a loan: the names in use are suggested.
  const canSetHandler = canSetLoanHandler(profile.role);
  const [directory, handlerNames] = await Promise.all([
    team,
    canSetHandler ? workOrdersRepository.loanHandlerNames() : Promise.resolve([]),
  ]);

  return (
    <Page size="narrow">
      <PageHeader
        title="New Work Order"
        description="Log new business captured in the field."
        backHref="/work-orders"
      />

      <Section>
        <WorkOrderForm
          action={createWorkOrder}
          error={error}
          team={{
            directory,
            viewer: { id: profile.id, full_name: profile.full_name, role: profile.role },
          }}
          canSetLoanHandler={canSetHandler}
          loanHandlerNames={handlerNames}
          cancelHref="/work-orders"
          submitLabel="Create Work Order"
          loadingText="Creating…"
        />
      </Section>
    </Page>
  );
}
