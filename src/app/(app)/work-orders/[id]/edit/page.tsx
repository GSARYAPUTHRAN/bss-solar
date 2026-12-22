import { notFound } from "next/navigation";
import { requireWorkOrderRole } from "@/lib/auth";
import { eager } from "@/lib/eager";
import { canEditContractTerms } from "@/lib/domain/payment";
import { canSetLoanHandler } from "@/lib/domain/loan-handler";
import { feasibilityDateLocked, siteSurveyLocked } from "@/lib/domain/work-order-feasibility";
import { systemTypeLocked } from "@/lib/domain/work-order-system-type";
import { workOrdersRepository } from "@/server/data";
import { updateWorkOrder } from "../../actions";
import { Page, PageHeader, Section } from "@/components/layout";
import { WorkOrderForm } from "@/components/work-order-form";

export const metadata = { title: "Edit Work Order" };

/**
 * Open to coordinators for their own orders (RLS returns nothing for anyone
 * else, so an unauthorised id 404s) as well as to the office. Once the office
 * has reviewed an order, a coordinator sees its total cost and advance
 * read-only, and its KSEB feasibility date too once one is set.
 */
export default async function EditWorkOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { id } = await params;
  const { error } = await searchParams;
  // Scoped by RLS, not by the guard: asked for beside the profile read.
  const order = eager(workOrdersRepository.byId(id));
  const profile = await requireWorkOrderRole();

  const canSetHandler = canSetLoanHandler(profile.role);
  const [wo, handlerNames] = await Promise.all([
    order,
    canSetHandler ? workOrdersRepository.loanHandlerNames() : Promise.resolve([]),
  ]);
  if (!wo) notFound();

  return (
    <Page size="narrow">
      <PageHeader
        title={`Edit — ${wo.client_name}`}
        description="Changes flow straight through to the linked project."
        backHref={`/work-orders/${wo.id}`}
      />

      <Section>
        <WorkOrderForm
          action={updateWorkOrder}
          workOrder={wo}
          contractTermsLocked={!canEditContractTerms(profile.role, wo.status)}
          feasibilityLocked={feasibilityDateLocked(profile.role, wo)}
          siteSurveyLocked={siteSurveyLocked(profile.role, wo)}
          systemTypeLocked={systemTypeLocked(profile.role, wo)}
          canSetLoanHandler={canSetHandler}
          loanHandlerNames={handlerNames}
          error={error}
          cancelHref={`/work-orders/${wo.id}`}
          submitLabel="Save Changes"
          loadingText="Saving…"
        />
      </Section>
    </Page>
  );
}
