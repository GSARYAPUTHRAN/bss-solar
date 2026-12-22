import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  KanbanSquare,
  Pencil,
  XCircle,
} from "lucide-react";
import { requireWorkOrderRole } from "@/lib/auth";
import { profilesRepository, workOrdersRepository } from "@/server/data";
import { paymentsRepository } from "@/server/data/payments.repository";
import { approveWorkOrder, rejectWorkOrder } from "../actions";
import { Page, PageHeader, Section, Field, FieldGrid, FormError } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { SubmitButton } from "@/components/submit-button";
import { Separator } from "@/components/ui/separator";
import { CoordinatorNames } from "@/components/coordinator-names";
import {
  CancellationBadge,
  FeasibilityBadge,
  FinancingBadge,
  PlanBadge,
  WorkOrderStatusBadge,
} from "@/components/status-badges";
import { AddressLink, LocationLink, PhoneLink } from "@/components/tickets/contact-links";
import { AdvanceLine } from "@/components/payments/advance-line";
import { ContractSummary } from "@/components/payments/contract-summary";
import { LedgerEntryDelete } from "@/components/payments/ledger-entry-delete";
import { PaymentLedger } from "@/components/payments/payment-ledger";
import { PAYMENTS_ANCHOR } from "@/components/payments/project-payments-section";
import { CancellationBanner } from "@/components/work-orders/cancellation-banner";
import { CoordinatorsDialog } from "@/components/work-orders/coordinators-dialog";
import { DeleteSaleButton } from "@/components/work-orders/delete-sale-button";
import { LoanHandlerDialog } from "@/components/work-orders/loan-handler-dialog";
import { KsebFeesEstimate } from "@/components/work-orders/kseb-fees-estimate";
import { ClientUpdateCallout, WhatsAppClientButton } from "@/components/whatsapp/whatsapp-buttons";
import { cn } from "@/lib/utils";
import { eager } from "@/lib/eager";
import { formatDate, todayISO } from "@/lib/format";
import { clientUpdateLinks, startedUpdate } from "@/lib/domain/client-updates";
import { isSaleCoordinator, teamAuthority } from "@/lib/domain/coordinators";
import { amount, ledgerTotals, withLedger } from "@/lib/domain/payment";
import { canDeleteRole, isOfficeRole } from "@/lib/domain/role";
import { canSetLoanHandler, loanHandlerLabel } from "@/lib/domain/loan-handler";
import { systemTypeLabel } from "@/lib/domain/plant-details";
import { linkedProjectNote } from "@/lib/domain/work-order-list";
import {
  approvalBlockedMessage,
  approvalMissing,
  missingLabel,
  workOrderFeasibility,
  type ApprovalMissing,
} from "@/lib/domain/work-order-feasibility";

export const metadata = { title: "Work Order" };

/** The edit form's field for each date an approval waits for. */
const DATE_FIELD: Record<ApprovalMissing, string> = {
  site_survey: "site_survey_on",
  feasibility: "feasibility_date",
};

export default async function WorkOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; wa?: string | string[] }>;
}) {
  const { id } = await params;
  const { error, wa } = await searchParams;
  // Both reads are scoped by RLS, not by the guard, so they start beside the
  // profile read instead of after it: one round trip less in a row.
  const sale = eager(
    Promise.all([workOrdersRepository.byId(id), paymentsRepository.listForWorkOrder(id)]),
  );
  const profile = await requireWorkOrderRole();

  const isAdmin = isOfficeRole(profile.role);
  // RLS returns nothing for someone else's order, so both reads 404 together.
  // The office may always change the team, so its directory is read beside
  // them rather than after.
  const [[wo, payments], officeDirectory] = await Promise.all([
    sale,
    isAdmin ? profilesRepository.coordinatorDirectory() : Promise.resolve(null),
  ]);
  if (!wo) notFound();

  const project = wo.project;
  const cancellation = project?.cancellation ?? null;
  const canDelete = canDeleteRole(profile.role);
  // Everyone on the sale may edit it; RLS returns nothing for anyone else, so
  // reaching this page at all means the order is theirs (or they are the office).
  const canEdit = isAdmin || isSaleCoordinator(wo, profile.id);
  // Who may change the team: the office anything; the coordinator who logged a
  // pending order, add partners; nobody else. The directory is only needed then.
  const authority = teamAuthority(profile, {
    status: wo.status,
    coordinatorIds: wo.coordinators.map((member) => member.id),
  });
  const directory =
    authority === "none"
      ? []
      : (officeDirectory ?? (await profilesRepository.coordinatorDirectory()));
  const setsHandler = wo.financing_type === "loan" && canSetLoanHandler(profile.role);
  const handlerNames = setsHandler ? await workOrdersRepository.loanHandlerNames() : [];
  const totals = ledgerTotals(payments);
  const paymentSource = withLedger(wo, payments);
  const projectNote = project ? linkedProjectNote(project, wo.plan_type) : null;
  // The clock runs from the sale: before approval too, until commissioning.
  const feasibility = workOrderFeasibility(wo, todayISO());
  // A solar sale is approved with its site survey and KSEB feasibility dates.
  const missing = approvalMissing(wo);
  const blocked = approvalBlockedMessage(missing);
  // Approved, its project under way: tell the customer the work has started
  // (free WhatsApp click-to-chat) — offered after approving (`?wa=started`) too.
  const started =
    wo.status === "approved" && project
      ? startedUpdate({
          clientName: wo.client_name,
          plan: wo.plan_type,
          capacity: wo.plant_capacity,
          startedAt: null,
          isCompleted: project.is_completed,
          completedAt: project.completed_at ?? null,
          cancellation: project.cancellation,
          documentsHandedOverOn: project.documents_handed_over_on ?? null,
          milestones: [],
        })
      : null;
  const startedWhatsApp = clientUpdateLinks(wo.client_phone, started ? [started] : []);
  const nudgeLink = wa === "started" ? startedWhatsApp.links[0] : undefined;
  // Who in the office looks after the loan (the office sets it here or under Edit).
  const handledBy = loanHandlerLabel(wo);

  return (
    <Page size="narrow">
      <PageHeader
        title={wo.client_name}
        description="Work order details"
        backHref="/work-orders"
      >
        {canEdit && (
          <Button variant="outline" asChild>
            <Link href={`/work-orders/${wo.id}/edit`}>
              <Pencil className="mr-2 h-4 w-4" /> Edit
            </Link>
          </Button>
        )}
      </PageHeader>

      <FormError message={error} />

      {nudgeLink && (
        <ClientUpdateCallout
          clientName={wo.client_name}
          link={nudgeLink}
          dismissHref={`/work-orders/${wo.id}`}
        />
      )}

      {/* The decision, or what it waits for, before the details. */}
      {(isAdmin ? wo.status !== "approved" : wo.status === "pending" && blocked !== null) && (
        <div className="space-y-3">
          {blocked && (
            <p
              id="approve-blocked"
              data-testid="approve-blocked"
              className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
            >
              {isAdmin ? (
                <>
                  {blocked} Add {missing.length === 1 ? "it" : "them"} under{" "}
                  <Link href={`/work-orders/${wo.id}/edit`} className="font-medium underline">
                    Edit
                  </Link>{" "}
                  (the sale&apos;s coordinators can too).
                </>
              ) : (
                <>
                  The office can approve this once {missingLabel(missing)}{" "}
                  {missing.length === 1 ? "is" : "are"} recorded.{" "}
                  <Link
                    href={`/work-orders/${wo.id}/edit#${DATE_FIELD[missing[0]]}`}
                    className="inline-flex min-h-11 items-center font-medium underline md:min-h-0"
                  >
                    Add {missing.length === 1 ? "the date" : "the dates"}
                  </Link>
                </>
              )}
            </p>
          )}
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2">
              <form action={approveWorkOrder} className="flex-1 sm:flex-none">
                <input type="hidden" name="id" value={wo.id} />
                <SubmitButton
                  className="w-full"
                  loadingText="Approving…"
                  disabled={blocked !== null}
                  aria-describedby={blocked ? "approve-blocked" : undefined}
                >
                  <CheckCircle2 className="mr-2 h-4 w-4" /> Approve & Create Project
                </SubmitButton>
              </form>
              {wo.status === "pending" && (
                <ConfirmSubmit
                  action={rejectWorkOrder}
                  fields={{ id: wo.id }}
                  triggerLabel={
                    <>
                      <XCircle className="mr-2 h-4 w-4" /> Reject
                    </>
                  }
                  triggerVariant="outline"
                  title="Reject this work order?"
                  description={`${wo.client_name}'s work order is marked rejected and its coordinators are told. It can still be approved later.`}
                  confirmLabel="Reject"
                  loadingText="Rejecting…"
                />
              )}
            </div>
          )}
        </div>
      )}

      <Section
        title="Order Information"
        actions={
          <div className="flex flex-wrap justify-end gap-1.5">
            <FinancingBadge financing={wo.financing_type} bank={wo.loan_bank_name} />
            <WorkOrderStatusBadge status={wo.status} />
            <CancellationBadge cancellation={cancellation} />
          </div>
        }
        contentClassName="space-y-6"
      >
        {project && cancellation && (
          <CancellationBanner
            cancellation={cancellation}
            cancelledOn={project.cancelled_on}
            remarks={project.cancellation_remarks}
            manageHref={isAdmin ? `/projects/${project.id}` : undefined}
          />
        )}

        <FieldGrid>
          <Field label="Client name" value={wo.client_name} />
          <Field label="Client phone" value={<PhoneLink phone={wo.client_phone} />} />
          <Field
            label="Address"
            value={<AddressLink address={wo.address} />}
            className="sm:col-span-2"
          />
          <Field
            label="Location"
            value={<LocationLink locationUrl={wo.location_url} />}
            className="sm:col-span-2"
          />
          <div id="coordinators" className="scroll-mt-20 sm:col-span-2">
            <Field
              label="Coordinators"
              value={
                <div className="flex flex-wrap items-center gap-2">
                  <CoordinatorNames
                    names={wo.coordinators.map((member) => member.full_name)}
                    variant="chips"
                  />
                  {authority !== "none" && (
                    <CoordinatorsDialog
                      workOrderId={wo.id}
                      mode={authority === "office" ? "office" : "add"}
                      coordinators={wo.coordinators}
                      directory={directory}
                      viewer={{
                        id: profile.id,
                        full_name: profile.full_name,
                        role: profile.role,
                      }}
                    />
                  )}
                </div>
              }
            />
          </div>
          {wo.plan_type === "custom" ? (
            <Field
              label="Plan"
              value={
                <span className="flex flex-wrap items-center gap-2">
                  <PlanBadge plan={wo.plan_type} />
                  <span>{wo.plant_capacity}</span>
                </span>
              }
            />
          ) : (
            <Field label="Plant capacity" value={wo.plant_capacity} />
          )}
          <Field label="Order date" value={formatDate(wo.order_date)} />
          <Field label="KSEB consumer number" value={wo.consumer_number} />
          <Field label="KSEB section" value={wo.kseb_section} />
          {wo.plan_type === "solar" && (
            <Field
              label="Site survey date"
              value={wo.site_survey_on ? formatDate(wo.site_survey_on) : "Not recorded yet"}
            />
          )}
          {wo.plan_type === "solar" && (
            <Field
              label="KSEB feasibility date"
              className="sm:col-span-2"
              value={
                wo.feasibility_date ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{formatDate(wo.feasibility_date)}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      deadline {formatDate(feasibility.validUntil)}
                    </span>
                    {feasibility.daysLeft !== null && <FeasibilityBadge status={feasibility} />}
                  </span>
                ) : (
                  "Not recorded yet"
                )
              }
            />
          )}
          <Field
            label="Financing"
            value={
              wo.financing_type === "loan"
                ? `Bank loan · ${wo.loan_bank_name ?? "bank not yet recorded"}`
                : "Self-financed"
            }
          />
          {handledBy !== null && (
            <Field
              label="Loan handled by"
              value={
                setsHandler ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{handledBy}</span>
                    <LoanHandlerDialog
                      workOrderId={wo.id}
                      handler={wo.loan_handled_by ?? null}
                      names={handlerNames}
                    />
                  </span>
                ) : (
                  handledBy
                )
              }
            />
          )}
          {wo.plan_type === "solar" && (
            <Field
              label="System type"
              value={systemTypeLabel(wo.system_type) ?? "Not recorded yet"}
            />
          )}
        </FieldGrid>

        {wo.notes && (
          <>
            <Separator />
            <Field label="Notes" value={wo.notes} />
          </>
        )}

        <Separator />

        <KsebFeesEstimate kw={wo.plant_capacity_kw} plan={wo.plan_type} />

        <Separator />

        <div className="space-y-4">
          <h3 className="text-sm font-semibold">Payments</h3>
          <ContractSummary
            source={paymentSource}
            isCompleted={project?.is_completed}
            cancellation={cancellation}
            ksebFeesCollected={totals.ksebFees}
            ksebFeesByOffice={totals.ksebFeesByOffice}
          />
          <AdvanceLine amount={amount(wo.advance_amount)} details={wo} />
          {payments.length > 0 ? (
            <PaymentLedger
              payments={payments}
              compact
              // With a project, entries are corrected and deleted on its page (the
              // link below); until then, a deleter can delete one here.
              renderActions={
                canDelete && !project
                  ? (p) => <LedgerEntryDelete payment={p} workOrderId={wo.id} />
                  : undefined
              }
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              No instalments recorded after the advance yet.
            </p>
          )}
          {project && (
            <Link
              href={`/projects/${project.id}#${PAYMENTS_ANCHOR}`}
              className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              {isAdmin ? "Record or correct payments on the project" : "Open the payments ledger"}
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>

        {project && projectNote && (
          <>
            <Separator />
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-md px-4 py-3",
                projectNote.tone === "closed"
                  ? "bg-muted"
                  : "bg-emerald-50 dark:bg-emerald-500/10",
              )}
            >
              <p
                className={cn(
                  "text-sm",
                  projectNote.tone === "closed"
                    ? "text-muted-foreground"
                    : "text-emerald-800 dark:text-emerald-300",
                )}
              >
                {projectNote.text}
              </p>
              <div className="flex flex-wrap items-start gap-2">
                <WhatsAppClientButton
                  link={startedWhatsApp.links[0] ?? null}
                  unavailable={startedWhatsApp.unavailable}
                  reasonId="whatsapp-started-reason"
                  size="sm"
                />
                <Button size="sm" variant="outline" asChild>
                  <Link href={`/projects/${project.id}`}>
                    <KanbanSquare className="mr-2 h-4 w-4" /> View Project
                  </Link>
                </Button>
              </div>
            </div>
          </>
        )}

        {canDelete && (
          <>
            <Separator />
            <div className="flex justify-end">
              <DeleteSaleButton
                sale={{
                  id: wo.id,
                  clientName: wo.client_name,
                  hasProject: Boolean(project),
                  ledgerEntries: payments.length,
                }}
              />
            </div>
          </>
        )}
      </Section>
    </Page>
  );
}
