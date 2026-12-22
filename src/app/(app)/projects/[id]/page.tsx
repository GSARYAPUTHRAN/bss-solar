import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowDown, FastForward, PackageCheck, Pencil } from "lucide-react";
import { requireWorkOrderRole } from "@/lib/auth";
import { equipmentRepository, projectsRepository, ticketsRepository } from "@/server/data";
import { paymentsRepository } from "@/server/data/payments.repository";
import { advanceProject, deleteProject } from "../actions";
import { FormError, Page, PageHeader, Section } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SubmitButton } from "@/components/submit-button";
import { ConfirmSubmit } from "@/components/confirm-submit";
import {
  CancellationBadge,
  FeasibilityBadge,
  FinancingBadge,
  PlanBadge,
} from "@/components/status-badges";
import { ProjectPaymentsSection } from "@/components/payments/project-payments-section";
import { CoordinatorIncentivesSection } from "@/components/projects/coordinator-incentives-section";
import { DocumentsHandoverSection } from "@/components/projects/documents-handover-section";
import { KsebFeasibilitySection } from "@/components/projects/kseb-feasibility-section";
import { METER_STEP_ID, MilestoneTimeline } from "@/components/projects/milestone-timeline";
import { OwnIncentiveSection } from "@/components/projects/own-incentive-section";
import { CommissionDialog } from "@/components/projects/plant-equipment-dialogs";
import { PlantEquipmentSection } from "@/components/projects/plant-equipment-section";
import { plantDetailsOf } from "@/lib/domain/plant-details";
import { ProjectClientDetails } from "@/components/projects/project-client-details";
import { ProjectSettingsForm } from "@/components/projects/project-settings-form";
import {
  ClosedProjectBanner,
  ProjectStatusSection,
} from "@/components/projects/project-status-section";
import {
  ProjectSummaryCard,
  type SummaryIncentive,
} from "@/components/projects/project-summary-card";
import { ProjectTicketsSection } from "@/components/projects/project-tickets-section";
import { ClientUpdateCallout } from "@/components/whatsapp/whatsapp-buttons";
import { WhatsAppClientMenu } from "@/components/whatsapp/whatsapp-client-menu";
import { DeleteSaleButton } from "@/components/work-orders/delete-sale-button";
import {
  clientUpdate,
  clientUpdateLinks,
  clientUpdates,
  isClientUpdateKey,
  type ClientUpdateFacts,
} from "@/lib/domain/client-updates";
import { isSaleCoordinator } from "@/lib/domain/coordinators";
import { documentsHandover } from "@/lib/domain/documents-handover";
import {
  brandSuggestions,
  commissioningBrandsRefusal,
  type RecordedBrand,
} from "@/lib/domain/equipment";
import { feasibilityStatus } from "@/lib/domain/kseb";
import {
  ledgerTotals,
  paymentSummary,
  withLedger,
  type PaymentSource,
} from "@/lib/domain/payment";
import {
  reinstateClockImpact,
  saleIncentives,
  unpaidIncentives,
} from "@/lib/domain/project-settings";
import { stageLabel } from "@/lib/domain/plan";
import { COORDINATOR_STAGE, coordinatorStepDue } from "@/lib/domain/project-progress";
import { canDeleteRole, isOfficeRole } from "@/lib/domain/role";
import { daysInStage } from "@/lib/domain/stage-clock";
import { formatDate, nowEpochMs, todayISO } from "@/lib/format";

export default async function ProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; wa?: string | string[] }>;
}) {
  const profile = await requireWorkOrderRole();
  const { id } = await params;
  const { error, wa } = await searchParams;
  const isOffice = isOfficeRole(profile.role);
  // Deleters (DELETE_ROLES): the project, the whole sale, ledger entries, incentives.
  const canDelete = canDeleteRole(profile.role);

  // The brand suggestions are the office's (it records them): every brand on
  // record, so the one already in use is picked. A convenience the page opens
  // without, so it never fails; it needs nothing from the project, so it is
  // read beside it.
  const brandsRead: Promise<RecordedBrand[]> = isOffice
    ? equipmentRepository.brands().catch((failure: unknown): RecordedBrand[] => {
        console.error("[project] recorded brands unavailable:", failure);
        return [];
      })
    : Promise.resolve([]);

  // RLS returns nothing to a coordinator who is not on the sale.
  const project = await projectsRepository.byId(id);
  if (!project) notFound();

  // Everyone on the sale shares it: the office, or one of its coordinators.
  const isMember = isSaleCoordinator(project, profile.id);
  const canSeeTickets = isOffice || isMember;

  const [ledger, tickets, recordedBrands] = await Promise.all([
    paymentsRepository.listForWorkOrder(project.work_order_id),
    canSeeTickets ? ticketsRepository.listByProject(project.id) : Promise.resolve([]),
    brandsRead,
  ]);

  const today = todayISO();
  const wo = project.work_order;
  const plan = wo?.plan_type ?? "solar";
  const custom = plan === "custom";
  const cancelled = project.cancellation !== null;
  const milestones = [...project.milestones].sort((a, b) => a.sort_order - b.sort_order);
  const done = milestones.filter((m) => m.status === "completed").length;

  // Read live off the work order and the ledger — nothing is denormalised, so
  // edits elsewhere show here on the next render.
  const totals = ledgerTotals(ledger);
  // Net of refunds and write-offs, like the ledger section and the lists.
  const paymentSource: PaymentSource = withLedger(
    { total_cost: wo?.total_cost, advance_amount: wo?.advance_amount },
    ledger,
  );
  const payment = paymentSummary(paymentSource);
  const feasibility = feasibilityStatus({
    feasibilityDate: project.feasibility_date,
    completedAt: project.completed_at,
    isCompleted: project.is_completed,
    cancelledOn: project.cancelled_on,
    isCancelled: cancelled,
    today,
  });

  const canEditWorkOrder = isOffice || isMember;
  const meterEditable = isMember && !isOffice && !cancelled && !project.is_completed && !custom;

  const stageDays = daysInStage({
    stageEnteredAt: project.stage_entered_at,
    isCompleted: project.is_completed,
    cancelled,
    today,
  });
  const equipment = { panel_brand: project.panel_brand, inverter_brand: project.inverter_brand };
  const brandsMissing = commissioningBrandsRefusal(plan, equipment) !== null;
  const brandOptions = {
    panel: brandSuggestions("panel", recordedBrands),
    inverter: brandSuggestions("inverter", recordedBrands),
  };
  // Only the last step left: completing it commissions the plant, so a solar
  // plant's "Complete Next Milestone" asks for the brands first. So it does
  // with every step done but the plant not commissioned (a commissioning that
  // stopped after its last step was saved): the dialog finishes it.
  const openSteps = milestones.filter((m) => m.status !== "completed");
  const commissioningStep = openSteps.length === 0 ? milestones.at(-1) : openSteps[0];
  const commissionsNext =
    !custom && !project.is_completed && openSteps.length <= 1 && commissioningStep !== undefined;
  const handover = documentsHandover({
    isCompleted: project.is_completed,
    cancellation: project.cancellation,
    balanceDue: payment.balanceDue,
    handedOverOn: project.documents_handed_over_on,
    handedOverBeforeTracking: project.documents_handed_over_before_tracking,
  });

  // The incentive the viewer may see: the whole sale's to the office, their own
  // to a coordinator (the repository only loads what RLS allows anyway).
  const sale = saleIncentives(project.coordinators);
  const own = project.coordinators.find((c) => c.id === profile.id)?.incentive ?? null;
  const incentive: SummaryIncentive | undefined = isOffice
    ? {
        view: "sale",
        total: sale.count > 0 ? sale.total : null,
        paid: sale.paid,
        count: sale.count,
        unpaidCount: sale.unpaidCount,
      }
    : isMember
      ? { view: "own", amount: own?.amount ?? null, paid: own?.paid ?? 0 }
      : undefined;

  // WhatsApp updates for the customer (free click-to-chat): the office and the
  // sale's coordinators. The menu offers what fits the project now; after the
  // office records news (`?wa=`), a callout offers that message.
  const updateFacts: ClientUpdateFacts = {
    clientName: wo?.client_name ?? "",
    plan,
    capacity: wo?.plant_capacity ?? null,
    startedAt: project.started_at,
    isCompleted: project.is_completed,
    completedAt: project.completed_at,
    cancellation: project.cancellation,
    documentsHandedOverOn: project.documents_handed_over_on,
    milestones,
  };
  const canMessageClient = isOffice || isMember;
  const whatsapp = clientUpdateLinks(
    wo?.client_phone,
    canMessageClient ? clientUpdates(updateFacts) : [],
  );
  const nudge =
    canMessageClient && isClientUpdateKey(wa) ? clientUpdate(updateFacts, wa) : null;
  const nudgeLink = nudge ? clientUpdateLinks(wo?.client_phone, [nudge]).links[0] : undefined;

  const clockImpact =
    cancelled && !custom
      ? reinstateClockImpact({
          feasibilityDate: project.feasibility_date,
          completedAt: project.completed_at,
          isCompleted: project.is_completed,
          today,
        })
      : null;

  return (
    <Page size="wide">
      <PageHeader
        title={wo?.client_name ?? "Project"}
        description={`${wo?.plant_capacity ?? ""} · Started ${formatDate(project.started_at)}`}
        backHref="/projects"
        // Back to the board or list this was opened from, filters and all.
        backToLastView={{ viewerId: profile.id }}
      >
        <FinancingBadge financing={wo?.financing_type} bank={wo?.loan_bank_name} />
        <PlanBadge plan={plan} />
        <CancellationBadge cancellation={project.cancellation} />
        {/* A custom plan has no feasibility clock to be "not set". */}
        {!custom && <FeasibilityBadge status={feasibility} />}
        <WhatsAppClientMenu links={whatsapp.links} unavailable={whatsapp.unavailable} />
        {canEditWorkOrder && (
          <Button variant="outline" asChild>
            <Link href={`/work-orders/${project.work_order_id}/edit`}>
              <Pencil className="mr-2 h-4 w-4" /> Edit Details
            </Link>
          </Button>
        )}
      </PageHeader>

      <FormError message={error} />

      {nudgeLink && (
        <ClientUpdateCallout
          clientName={wo?.client_name ?? "the client"}
          link={nudgeLink}
          dismissHref={`/projects/${project.id}`}
        />
      )}

      {!isOffice && <ClosedProjectBanner project={project} />}

      {/* The one step that is the coordinator's: not left to be found far below. */}
      {meterEditable && coordinatorStepDue(milestones) && (
        <div
          data-testid="meter-step-due"
          className="flex flex-col gap-2 rounded-md bg-primary/5 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            <span className="font-medium">Your step now: {stageLabel(COORDINATOR_STAGE, plan)}.</span>{" "}
            Update it once the meter is in.
          </p>
          <Button asChild>
            <a href={`#${METER_STEP_ID}`}>
              <ArrowDown data-icon="inline-start" /> Update this step
            </a>
          </Button>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <ProjectSummaryCard
          className="md:col-span-1"
          project={project}
          payment={payment}
          paymentSource={paymentSource}
          progress={{ done, total: milestones.length }}
          incentive={incentive}
          changeCoordinatorsHref={
            isOffice ? `/work-orders/${project.work_order_id}#coordinators` : undefined
          }
        >
          {isOffice && !project.is_completed && !cancelled && commissionsNext && commissioningStep && (
            <div className="pt-2">
              <CommissionDialog
                projectId={project.id}
                stepLabel={stageLabel(commissioningStep.stage, plan)}
                stepDone={openSteps.length === 0}
                equipment={equipment}
                suggestions={brandOptions}
              />
            </div>
          )}
          {isOffice && !project.is_completed && !cancelled && !commissionsNext && (
            <form action={advanceProject} className="pt-2">
              <input type="hidden" name="project_id" value={project.id} />
              <SubmitButton variant="outline" className="w-full" loadingText="Updating…">
                {custom ? (
                  <>
                    <PackageCheck className="mr-2 h-4 w-4" /> Mark handed over
                  </>
                ) : (
                  <>
                    <FastForward className="mr-2 h-4 w-4" /> Complete Next Milestone
                  </>
                )}
              </SubmitButton>
            </form>
          )}
          {canDelete && (
            <>
              <Separator />
              <div className="grid gap-1">
                <ConfirmSubmit
                  action={deleteProject}
                  fields={{ project_id: project.id }}
                  triggerLabel="Delete project"
                  triggerVariant="ghost"
                  triggerClassName="w-full text-destructive hover:text-destructive"
                  title="Delete this project?"
                  description="This permanently removes the project and its milestones. Its work order is returned to pending so it can be approved again; service tickets are kept. Coordinator incentives stay with the sale and reappear if it is approved again. This cannot be undone."
                  confirmLabel="Delete project"
                  loadingText="Deleting…"
                />
                {/* The whole sale: the work order and everything on it, this project included. */}
                <DeleteSaleButton
                  back="projects"
                  projectId={project.id}
                  triggerClassName="w-full text-destructive hover:text-destructive"
                  sale={{
                    id: project.work_order_id,
                    clientName: wo?.client_name ?? "",
                    hasProject: true,
                    ledgerEntries: ledger.length,
                  }}
                />
              </div>
            </>
          )}
        </ProjectSummaryCard>

        <Section
          title={custom ? "Handover" : "KSEB / ANERT Milestones"}
          className="md:col-span-2"
          contentClassName="space-y-4"
        >
          {isOffice && cancelled && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              Reinstate the project to change its milestones.
            </p>
          )}
          <MilestoneTimeline
            projectId={project.id}
            milestones={milestones}
            plan={plan}
            canEdit={isOffice && !cancelled}
            // A coordinator of the sale updates the meter step of a live solar plant.
            meterEditable={meterEditable}
            today={today}
            stageDays={stageDays}
            brandsMissing={brandsMissing && !project.is_completed}
          />
        </Section>
      </div>

      {(isOffice || isMember) && (
        <div className="grid gap-4 md:grid-cols-2">
          <PlantEquipmentSection
            projectId={project.id}
            equipment={equipment}
            details={plantDetailsOf(project)}
            plan={plan}
            isCompleted={project.is_completed}
            canEdit={isOffice}
            suggestions={isOffice ? brandOptions : undefined}
          />
          <DocumentsHandoverSection
            projectId={project.id}
            handover={handover}
            plan={plan}
            handedOverByName={project.documents_handed_over_by_name}
            note={project.documents_note}
            canEdit={isOffice}
            today={today}
          />
        </div>
      )}

      {isOffice && (
        <div className="grid gap-4 md:grid-cols-2">
          <ProjectStatusSection
            project={project}
            today={today}
            money={{ received: payment.received, balanceDue: payment.balanceDue }}
            unpaid={unpaidIncentives(project.coordinators)}
            clockImpact={clockImpact}
          />
          <CoordinatorIncentivesSection
            projectId={project.id}
            coordinators={project.coordinators}
            today={today}
            canDelete={canDelete}
          />
        </div>
      )}

      {/* A coordinator reads their own incentive and its payments; only the office edits. */}
      {!isOffice && isMember && <OwnIncentiveSection incentive={own} />}

      <div className="grid gap-4 md:grid-cols-3">
        <KsebFeasibilitySection
          className={isOffice && !custom ? "md:col-span-2" : "md:col-span-3"}
          feasibility={feasibility}
          feasibilityDate={project.feasibility_date}
          capacityKw={wo?.plant_capacity_kw ?? null}
          capacityLabel={wo?.plant_capacity ?? null}
          ksebCollected={totals.ksebFees}
          plan={plan}
          cancellation={project.cancellation}
          isCompleted={project.is_completed}
        />
        {isOffice && !custom && (
          <ProjectSettingsForm
            className="md:col-span-1"
            projectId={project.id}
            feasibilityDate={project.feasibility_date}
            today={today}
          />
        )}
      </div>

      <ProjectPaymentsSection
        workOrderId={project.work_order_id}
        projectId={project.id}
        totalCost={wo?.total_cost ?? null}
        advanceAmount={wo?.advance_amount ?? null}
        isCompleted={project.is_completed}
        cancellation={project.cancellation}
        viewer={{ canRecord: isOffice, canEdit: isOffice, canDelete }}
      />

      <ProjectClientDetails workOrder={wo} />

      {canSeeTickets && (
        <ProjectTicketsSection
          projectId={project.id}
          tickets={tickets}
          viewer={isOffice ? "office" : "coordinator"}
          now={nowEpochMs()}
        />
      )}
    </Page>
  );
}
