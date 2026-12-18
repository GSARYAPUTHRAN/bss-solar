"use server";

import { revalidatePath } from "next/cache";
import { parsePlantDetails } from "@/lib/domain/plant-details";
import { redirect } from "next/navigation";
import { requireAdmin, requireDeleter, requireWorkOrderRole } from "@/lib/auth";
import {
  equipmentRepository,
  projectsRepository,
  workOrdersRepository,
} from "@/server/data";
import { paymentsRepository } from "@/server/data/payments.repository";
import type {
  MilestoneSlice,
  IncentivePaymentInput,
  ProjectBrief,
  RecordedInstalment,
} from "@/server/data/projects.repository";
import { announceDocumentsReady, type DocumentsSale } from "@/server/documents-ready";
import { notify } from "@/server/notifications";
import {
  parseCancellation,
  parseRemarks,
  progressLockedReason,
} from "@/lib/domain/cancellation";
import {
  milestoneClientUpdate,
  withClientUpdate,
  type ClientUpdateKey,
} from "@/lib/domain/client-updates";
import {
  checkIncentiveAmount,
  derivedPaidOn,
  incentivePending,
  planIncentiveInstalment,
} from "@/lib/domain/incentives";
import {
  documentsHandoverRefusal,
  parseDocumentsHandover,
  type DocumentsFacts,
} from "@/lib/domain/documents-handover";
import {
  brandSuggestions,
  commissioningBrandsRefusal,
  parsePlantEquipment,
  type EquipmentKind,
  type RecordedBrand,
} from "@/lib/domain/equipment";
import { paymentSummary, withLedger } from "@/lib/domain/payment";
import { completionLabel } from "@/lib/domain/plan";
import { deriveProjectStage } from "@/lib/domain/project";
import {
  commissionsProject,
  completionStamp,
  isNewlyCompleted,
  progressEvents,
} from "@/lib/domain/project-progress";
import {
  CUSTOM_PLAN_FEASIBILITY_ERROR,
  feasibilityDateRefusal,
  hasUndatedCommissioning,
  incentiveChanged,
  parseFeasibilitySetting,
  parseIncentiveInstalment,
  parseIncentiveSetting,
  UNDATED_COMMISSIONING_FEASIBILITY_ERROR,
  unpaidIncentives,
} from "@/lib/domain/project-settings";
import {
  parseRequestId,
  REQUEST_ID_FIELD,
  REQUEST_ID_REUSED,
  alreadySavedAs,
} from "@/lib/domain/request-id";
import { isIsoDate } from "@/lib/domain/dates";
import { round2 } from "@/lib/domain/rounding";
import { MILESTONE_STATUS } from "@/lib/domain/status";
import { str, text } from "@/server/form";
import { withFlash } from "@/lib/flash";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { fail, ok, type ActionResult } from "@/lib/result";
import type {
  IncentivePayment,
  MilestoneStatus,
  Payment,
  Profile,
  SaleCoordinator,
} from "@/lib/types";

/**
 * Project lifecycle. Everything that changes a project is office-only (RLS says
 * the same independently; these guards make a refused write explainable).
 *
 * The milestone and settings forms redirect (inline `?error=` banner, flash
 * toast). The dialogs and per-person forms — cancel/refund, reinstate, one
 * coordinator's incentive and its instalments — return a result instead, so a
 * refusal stays inside the form with what was typed (the payments ledger works
 * the same way).
 */

/**
 * `null` before the first submit. `clientUpdate`: the WhatsApp update the page
 * offers next (`?wa=`), when the change is news for the customer.
 */
export type ProjectFormState = ActionResult<{
  message: string;
  clientUpdate?: ClientUpdateKey;
}> | null;

const PROJECT_GONE = "Project not found — it may have been deleted.";

/** Bounce back to `path` with an inline error banner. */
function failTo(path: string, message: string): never {
  redirect(`${path}?error=${encodeURIComponent(message)}`);
}

function projectPath(id: string): string {
  return `/projects/${id}`;
}

function revalidateProject(id: string) {
  revalidatePath(projectPath(id));
  revalidatePath("/projects");
  // Dashboard KPIs (commissioned, feasibility, incentives) read projects too.
  revalidatePath("/");
}

/** Cancelling or reinstating also changes the work order's page and list rows. */
function revalidateSale(project: Pick<ProjectBrief, "id" | "work_order_id">) {
  revalidateProject(project.id);
  revalidatePath("/work-orders");
  revalidatePath(`/work-orders/${project.work_order_id}`);
}

async function loadProject(id: string): Promise<ProjectBrief> {
  const project = id ? await projectsRepository.brief(id) : null;
  if (!project) failTo("/projects", "Project not found.");
  return project;
}

/** Everyone on the sale hears about it (the actor is dropped when delivering). */
function coordinatorIdsOf(project: ProjectBrief): string[] {
  return project.coordinators.map((c) => c.id);
}

/** The sale, as a "documents ready" notice names it. */
function saleOf(project: ProjectBrief): DocumentsSale {
  return {
    projectId: project.id,
    coordinatorIds: coordinatorIdsOf(project),
    clientName: project.client_name,
    planType: project.plan_type,
  };
}

function isMilestoneStatus(value: string): value is MilestoneStatus {
  return Object.hasOwn(MILESTONE_STATUS, value);
}

const DONE_ON_PROBLEM = "Enter the day it was done as a real date — today or earlier.";

/**
 * The "Done on" day a form posts: blank (none posted) is null; anything else is
 * a real calendar day that is not in the future (IST). The database refuses a
 * future day too (`stamp_milestone_update`).
 */
function parseDoneOn(value: FormDataEntryValue | null): ActionResult<string | null> {
  const day = text(value);
  if (!day) return ok(null);
  if (!isIsoDate(day) || day > todayISO()) return fail(DONE_ON_PROBLEM);
  return ok(day);
}

/**
 * The day a step is recorded as done: none unless it is completed; the day
 * typed; else (nothing typed) the day it already carried, else today — a step
 * completed now was done today.
 */
function milestoneDoneOn(input: {
  status: MilestoneStatus;
  posted: string | null;
  previous: string | null;
  wasCompleted: boolean;
  today: string;
}): string | null {
  if (input.status !== "completed") return null;
  if (input.posted) return input.posted;
  return input.wasCompleted ? input.previous : input.today;
}

/**
 * Whether the sale is settled is read off the ledger: null when it cannot be
 * read (the caller decides what that means — a refusal, or no reminder).
 */
async function ledgerOf(project: ProjectBrief): Promise<Payment[] | null> {
  try {
    return await paymentsRepository.listForWorkOrder(project.work_order_id);
  } catch (error) {
    console.error("[projects] payment ledger unavailable:", error);
    return null;
  }
}

/** What decides the documents handover, with the project's state overridden. */
function documentsFacts(
  project: ProjectBrief,
  ledger: readonly Payment[],
  over: Partial<DocumentsFacts> = {},
): DocumentsFacts {
  const summary = paymentSummary(
    withLedger({ total_cost: project.total_cost, advance_amount: project.advance_amount }, ledger),
  );
  return {
    isCompleted: project.is_completed,
    cancellation: project.cancellation,
    balanceDue: summary.balanceDue,
    handedOverOn: project.documents_handed_over_on,
    handedOverBeforeTracking: project.documents_handed_over_before_tracking,
    ...over,
  };
}

/**
 * The brands a typed one is matched against: the owner's lists and every brand
 * already recorded on a plant, whatever its status (in progress, commissioned,
 * cancelled). Without those, the owner's lists alone.
 */
async function knownBrands(): Promise<Record<EquipmentKind, readonly string[]>> {
  const recorded = await equipmentRepository.brands().catch((error: unknown): RecordedBrand[] => {
    console.error("[projects] recorded brands unavailable:", error);
    return [];
  });
  return {
    panel: brandSuggestions("panel", recorded),
    inverter: brandSuggestions("inverter", recorded),
  };
}

/**
 * Put a plant's brands in the spelling already on record ("WAAREE" typed while
 * it was being installed becomes "Waaree" when that is how the brand is
 * recorded), so the ticket filters and the complaints report count one brand
 * once. Done as the plant is commissioned. A failure only leaves the spelling
 * as it was — it never stops the commissioning.
 */
async function respellBrands(project: ProjectBrief): Promise<void> {
  if (!project.panel_brand && !project.inverter_brand) return;
  const parsed = parsePlantEquipment(
    { panel: project.panel_brand, inverter: project.inverter_brand },
    { known: await knownBrands() },
  );
  if (!parsed.ok) return;
  const { panel_brand, inverter_brand } = parsed.data;
  if (panel_brand === project.panel_brand && inverter_brand === project.inverter_brand) return;
  const { error } = await projectsRepository.setEquipment(project.id, parsed.data);
  if (error) console.error("[projects] brand spelling not updated:", error);
}

/**
 * Before a milestone change that would commission the plant — worked out
 * before anything is written: a solar plant without its panel and inverter
 * brands is refused (the database refuses the same, with the same words), and
 * the brands on record are put in their usual spelling. Says why not, or null.
 */
async function prepareCommissioning(
  project: ProjectBrief,
  milestones: MilestoneSlice[],
  milestoneId: string,
  status: MilestoneStatus,
): Promise<string | null> {
  const commissions = commissionsProject({
    milestones,
    milestoneId,
    status,
    isCompleted: project.is_completed,
  });
  if (!commissions) return null;
  const refusal = commissioningBrandsRefusal(project.plan_type, project);
  if (refusal) return refusal;
  await respellBrands(project);
  return null;
}

/**
 * Everything that follows a milestone change: the project's stage and
 * completion are recomputed and the people concerned are notified. Runs after
 * the milestone is saved. Says whether the change commissioned the project.
 * `doneOn`: the day the step was done, for the notice.
 */
async function afterMilestoneChange(
  actor: Profile,
  project: ProjectBrief,
  milestone: MilestoneSlice,
  nextStatus: MilestoneStatus,
  doneOn: string | null = null,
): Promise<{ error: string | null; commissioned: boolean }> {
  const newlyCompleted = isNewlyCompleted(milestone.status, nextStatus);

  const derived = deriveProjectStage(await projectsRepository.milestones(project.id));
  let commissioned = false;
  if (derived) {
    const { error } = await projectsRepository.setProgress(project.id, {
      current_stage: derived.currentStage,
      is_completed: derived.isCompleted,
      completed_at: completionStamp({
        wasCompleted: project.is_completed,
        previous: project.completed_at,
        completed: derived.isCompleted,
        now: new Date().toISOString(),
      }),
    });
    if (error) return { error, commissioned: false };
    commissioned = derived.isCompleted && !project.is_completed;
  }

  notify(
    ...progressEvents({
      actorId: actor.id,
      project: {
        id: project.id,
        coordinatorIds: coordinatorIdsOf(project),
        clientName: project.client_name,
        planType: project.plan_type,
      },
      completedStage: newlyCompleted ? milestone.stage : null,
      commissioned,
      doneOn,
    }),
  );

  // Commissioned already fully paid: the invoices and certificates are due.
  if (commissioned) {
    const ledger = await ledgerOf(project);
    if (ledger) {
      announceDocumentsReady(
        actor.id,
        saleOf(project),
        documentsFacts(project, ledger),
        documentsFacts(project, ledger, { isCompleted: true }),
      );
    }
  }
  return { error: null, commissioned };
}

/**
 * Back to the project after a milestone change — offering the customer the
 * news on WhatsApp (`?wa=`) when a step was newly completed or the plant
 * commissioned.
 */
function afterMilestonePath(
  back: string,
  milestone: MilestoneSlice,
  nextStatus: MilestoneStatus,
  commissioned: boolean,
): string {
  const update = milestoneClientUpdate({
    stage: milestone.stage,
    newlyCompleted: isNewlyCompleted(milestone.status, nextStatus),
    commissioned,
  });
  return update ? withClientUpdate(back, update) : back;
}

export async function updateMilestone(formData: FormData) {
  const actor = await requireAdmin();

  const projectId = text(formData.get("project_id"));
  const milestoneId = text(formData.get("milestone_id"));
  const status = text(formData.get("status"));
  const notes = str(formData.get("notes"));
  const back = projectPath(projectId);

  if (!isMilestoneStatus(status)) failTo(back, "Choose a valid milestone status.");
  const doneOn = parseDoneOn(formData.get("completed_on"));
  if (!doneOn.ok) failTo(back, doneOn.error);

  const project = await loadProject(projectId);
  const locked = progressLockedReason(project);
  if (locked) failTo(back, locked);

  const milestones = await projectsRepository.milestones(project.id);
  const milestone = milestones.find((m) => m.id === milestoneId);
  if (!milestone) failTo(back, "That milestone does not belong to this project.");

  const refusal = await prepareCommissioning(project, milestones, milestone.id, status);
  if (refusal) failTo(back, refusal);

  const completedOn = milestoneDoneOn({
    status,
    posted: doneOn.data,
    previous: milestone.completed_on ?? null,
    wasCompleted: milestone.status === "completed",
    today: todayISO(),
  });
  const { error } = await projectsRepository.updateMilestone(milestone.id, {
    status,
    notes,
    completed_at: completionStamp({
      wasCompleted: milestone.status === "completed",
      previous: milestone.completed_at,
      completed: status === "completed",
      now: new Date().toISOString(),
    }),
    completed_on: completedOn,
  });
  if (error) failTo(back, error);

  const after = await afterMilestoneChange(actor, project, milestone, status, completedOn);
  revalidateProject(project.id);
  if (after.error) failTo(back, after.error);
  redirect(afterMilestonePath(back, milestone, status, after.commissioned));
}

/**
 * The Meter Installation step, from the project page: the office, or a
 * coordinator of the sale (their ONE milestone write — `set_meter_installation`
 * decides who may and what is refused, and the page's sentence is the
 * database's). Completing it asks the day it was installed (today by default,
 * never in the future). The sale's other coordinators and the office are told
 * the meter is in and KSEB inspection is next.
 */
export async function setMeterInstallation(formData: FormData) {
  const actor = await requireWorkOrderRole();

  const projectId = text(formData.get("project_id"));
  const status = text(formData.get("status"));
  const back = projectPath(projectId);

  if (!isMilestoneStatus(status)) failTo(back, "Choose a valid meter installation status.");
  const doneOn = parseDoneOn(formData.get("completed_on"));
  if (!doneOn.ok) failTo(back, doneOn.error);

  const project = await loadProject(projectId);
  const locked = progressLockedReason(project);
  if (locked) failTo(back, locked);

  const { error, change } = await projectsRepository.setMeterInstallation(
    project.id,
    status,
    status === "completed" ? doneOn.data : null,
  );
  if (error || !change) failTo(back, error ?? "The meter installation was not saved.");

  const newlyCompleted = isNewlyCompleted(change.previousStatus, change.status);
  notify(
    ...progressEvents({
      actorId: actor.id,
      project: {
        id: project.id,
        coordinatorIds: coordinatorIdsOf(project),
        clientName: project.client_name,
        planType: project.plan_type,
      },
      completedStage: newlyCompleted ? "meter_installation" : null,
      commissioned: false,
      doneOn: change.doneOn,
    }),
  );
  revalidateProject(project.id);
  redirect(
    afterMilestonePath(
      back,
      { id: "", stage: "meter_installation", sort_order: 0, status: change.previousStatus, completed_at: null },
      change.status,
      false,
    ),
  );
}

/**
 * Advance a project by completing its first non-completed milestone. With every
 * step completed but the project not commissioned — a commissioning that
 * stopped after its last step was saved — it finishes that commissioning.
 */
export async function advanceProject(formData: FormData) {
  const actor = await requireAdmin();
  const project = await loadProject(text(formData.get("project_id")));
  const back = projectPath(project.id);

  const locked = progressLockedReason(project);
  if (locked) failTo(back, locked);

  const milestones = await projectsRepository.milestones(project.id);
  const next = milestones.find((m) => m.status !== "completed");
  if (!next) {
    const last = milestones[milestones.length - 1];
    if (project.is_completed || !last) redirect(back);
    const refusal = await prepareCommissioning(project, milestones, last.id, "completed");
    if (refusal) failTo(back, refusal);
    const after = await afterMilestoneChange(actor, project, last, "completed");
    revalidateProject(project.id);
    if (after.error) failTo(back, after.error);
    redirect(afterMilestonePath(back, last, "completed", after.commissioned));
  }

  const refusal = await prepareCommissioning(project, milestones, next.id, "completed");
  if (refusal) failTo(back, refusal);

  const { error } = await projectsRepository.updateMilestone(next.id, {
    status: "completed",
    completed_at: new Date().toISOString(),
  });
  if (error) failTo(back, error);

  const after = await afterMilestoneChange(actor, project, next, "completed");
  revalidateProject(project.id);
  if (after.error) failTo(back, after.error);
  redirect(afterMilestonePath(back, next, "completed", after.commissioned));
}

/**
 * Commission the plant (a custom plan: hand it over) from the dialog the
 * office's "Complete next milestone" opens when only the last step is left:
 * the panel and inverter brands are recorded and the step completed in one go.
 * A solar plant needs both brands (the database refuses it otherwise); a
 * custom plan may carry either or neither. Returns a result, so a refusal
 * stays in the dialog with what was typed.
 *
 * With every step already completed but the project not commissioned (a
 * commissioning that stopped after its last step was saved — the brands were
 * missing, or the second write failed), the brands are recorded and that
 * commissioning finished; the step is not written again.
 */
export async function commissionProject(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);
  const locked = progressLockedReason(project);
  if (locked) return fail(locked);
  const done = completionLabel(project.plan_type).toLowerCase();
  if (project.is_completed) return fail(`This project is already ${done}.`);

  const milestones = await projectsRepository.milestones(project.id);
  const open = milestones.filter((m) => m.status !== "completed");
  if (open.length > 1) {
    return fail("More than the last step is still open — refresh the page to see where the project is.");
  }
  const last = open[0] ?? milestones[milestones.length - 1];
  if (!last) return fail("This project has no steps to complete — refresh the page.");

  const parsed = parsePlantEquipment(
    { panel: str(formData.get("panel_brand")), inverter: str(formData.get("inverter_brand")) },
    { known: await knownBrands(), required: project.plan_type !== "custom" },
  );
  if (!parsed.ok) return parsed;
  const equipment = parsed.data;

  if (
    equipment.panel_brand !== project.panel_brand ||
    equipment.inverter_brand !== project.inverter_brand
  ) {
    const saved = await projectsRepository.setEquipment(project.id, equipment);
    if (saved.error) return fail(saved.error);
  }

  if (last.status !== "completed") {
    const { error } = await projectsRepository.updateMilestone(last.id, {
      status: "completed",
      completed_at: new Date().toISOString(),
    });
    if (error) {
      revalidateProject(project.id);
      return fail(`The brands were saved, but the last step was not completed: ${error}`);
    }
  }

  const after = await afterMilestoneChange(actor, { ...project, ...equipment }, last, "completed");
  revalidateProject(project.id);
  if (after.error) return fail(after.error);
  return ok({
    message: project.plan_type === "custom" ? "Handed over." : "Plant commissioned.",
    clientUpdate: "commissioned",
  });
}

/**
 * The plant's panel and inverter brands — the office records and corrects them
 * any time (the ticket filters and the complaints-by-brand report read them).
 * A brand is stored in the spelling already on record when it matches one in
 * another case. A commissioned solar plant keeps a brand once recorded.
 */
export async function updateEquipment(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const parsed = parsePlantEquipment(
    { panel: str(formData.get("panel_brand")), inverter: str(formData.get("inverter_brand")) },
    {
      known: await knownBrands(),
      keep: project.is_completed && project.plan_type !== "custom" ? project : null,
    },
  );
  if (!parsed.ok) return parsed;
  // The rest of the plant (system type, models, counts, battery): optional, any time.
  const details = parsePlantDetails((name) => formData.get(name));
  if (!details.ok) return details;

  const { error } = await projectsRepository.setEquipment(project.id, parsed.data, details.data);
  if (error) return fail(error);

  revalidateProject(project.id);
  // Tickets show the brands; the services report counts them.
  revalidatePath("/tickets");
  revalidatePath("/reports/services");
  return ok({ message: "Plant equipment saved." });
}

/**
 * Record that every invoice and certificate was handed to the customer — once
 * the plant is commissioned (a custom plan handed over), live and fully paid.
 * The day is never in the future; who did it is stamped by the database.
 * Everyone on the sale and the office hear of it.
 */
export async function markDocumentsHandedOver(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const ledger = await ledgerOf(project);
  if (!ledger) return fail("Could not read the payment ledger — please try again.");
  const refusal = documentsHandoverRefusal(documentsFacts(project, ledger), project.plan_type);
  if (refusal) return fail(refusal);

  const parsed = parseDocumentsHandover(
    { date: str(formData.get("documents_handed_over_on")), note: str(formData.get("documents_note")) },
    todayISO(),
  );
  if (!parsed.ok) return parsed;

  const { error } = await projectsRepository.setDocumentsHandover(project.id, parsed.data);
  if (error) return fail(error);

  notify({
    type: "project.documents_handed_over",
    actorId: actor.id,
    actorName: actor.full_name,
    coordinatorIds: coordinatorIdsOf(project),
    projectId: project.id,
    clientName: project.client_name,
    handedOverOn: parsed.data.documents_handed_over_on,
  });

  revalidateProject(project.id);
  return ok({ message: "Documents marked handed over.", clientUpdate: "documents" });
}

/**
 * Take back a handover recorded by mistake: the day and the note are cleared —
 * or one taken as done before the app tracked handovers, where the documents
 * were not in fact handed over. Like any undo, nobody is told; if the plant is
 * commissioned and fully paid its documents are simply due again.
 */
export async function undoDocumentsHandover(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);
  if (!project.documents_handed_over_on && !project.documents_handed_over_before_tracking) {
    return fail("The documents are not marked handed over.");
  }

  const { error } = await projectsRepository.setDocumentsHandover(project.id, null);
  if (error) return fail(error);

  revalidateProject(project.id);
  return ok({ message: "Handover undone — the documents are due again." });
}

/**
 * The KSEB feasibility date, the one project fact the office keeps here (each
 * coordinator's incentive has its own forms — updateCoordinatorIncentive and
 * its instalments). A
 * custom plan has no KSEB process, so no date.
 */
export async function updateProjectSettings(formData: FormData) {
  await requireAdmin();
  const project = await loadProject(text(formData.get("project_id")));
  const back = projectPath(project.id);

  const parsed = parseFeasibilitySetting(str(formData.get("feasibility_date")), todayISO());
  if (!parsed.ok) failTo(back, parsed.error);
  const refusal = feasibilityDateRefusal(project, parsed.data);
  if (refusal) failTo(back, refusal);

  const { error } = await projectsRepository.setFeasibilityDate(project.id, parsed.data);
  if (error) failTo(back, error);

  revalidateProject(project.id);
  redirect(withFlash(back, "Project settings saved."));
}

/** The coordinator of the sale with this id, or why not. */
function personOf(
  project: ProjectBrief,
  coordinatorId: string,
): ActionResult<SaleCoordinator> {
  const person = project.coordinators.find((c) => c.id === coordinatorId);
  return person ? ok(person) : fail("That person is not a coordinator on this project.");
}

/**
 * One recorded instalment of the sale and whose incentive it is, or why not. The
 * form names the instalment alone; it is found among the sale's own, so one of
 * another project cannot be changed through this one.
 */
function instalmentOf(
  project: ProjectBrief,
  formData: FormData,
): ActionResult<{ person: SaleCoordinator; payment: IncentivePayment }> {
  const id = text(formData.get("payment_id"));
  for (const person of project.coordinators) {
    const payment = person.incentive?.payments.find((p) => p.id === id);
    if (payment) return ok({ person, payment });
  }
  return fail("That payment is not on this project — it may have been removed.");
}

function instalmentFields(formData: FormData) {
  return parseIncentiveInstalment({
    amount: str(formData.get("amount")),
    paidOn: str(formData.get("paid_on")),
    note: str(formData.get("note")),
  });
}

/**
 * One coordinator's AGREED incentive on a sale: the amount (empty removes it).
 * What has been paid against it is recorded as instalments, and the amount can
 * never go below that. Private to that person and the office. The coordinator is
 * told whenever the amount changes — clearing it included ("Incentive removed").
 */
export async function updateCoordinatorIncentive(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const person = personOf(project, text(formData.get("coordinator_id")));
  if (!person.ok) return person;

  const parsed = parseIncentiveSetting({ amount: str(formData.get("amount")) });
  if (!parsed.ok) return parsed;

  // The database refuses the same, mid-race; this says it first, in rupees.
  const incentive = person.data.incentive;
  const floor = checkIncentiveAmount(parsed.data.amount, incentive?.paid ?? 0);
  if (!floor.ok) return floor;

  const { error } = await projectsRepository.setCoordinatorIncentive(
    project.work_order_id,
    person.data.id,
    parsed.data,
  );
  if (error) return fail(error);

  if (incentiveChanged(incentive ?? { amount: null }, parsed.data)) {
    notify({
      type: "incentive.updated",
      actorId: actor.id,
      coordinatorId: person.data.id,
      projectId: project.id,
      clientName: project.client_name,
      amount: parsed.data.amount,
      // The date the instalments now reach the amount (the database derives the same).
      paidOn: derivedPaidOn(parsed.data.amount, incentive?.payments ?? []),
    });
  }

  revalidateProject(project.id);
  return ok({ message: `Incentive saved for ${person.data.full_name}.` });
}

/** What the toast says once an instalment is in. */
function instalmentRecordedMessage(amount: number, payee: string, pendingAfter: number): string {
  return `${formatCurrency(amount)} recorded for ${payee} — ${
    pendingAfter > 0 ? `${formatCurrency(pendingAfter)} still to pay.` : "fully paid."
  }`;
}

/**
 * The answer to an instalment form sent again (a double tap, a retry after a
 * lost response): the instalment its first send recorded, as that send would
 * have reported it — no second notice. An id already used for another person
 * or sale is refused: that is not a repeat. Nor is the form sent again with a
 * different amount, date or note (corrected after a lost answer): it is refused,
 * naming what was saved, so the correction is never reported as saved.
 */
function instalmentAlreadyRecorded(
  recorded: RecordedInstalment,
  project: ProjectBrief,
  person: SaleCoordinator,
  sent: IncentivePaymentInput,
): ProjectFormState {
  if (
    recorded.work_order_id !== project.work_order_id ||
    recorded.coordinator_id !== person.id
  ) {
    return fail(REQUEST_ID_REUSED);
  }
  if (
    Math.round(recorded.amount * 100) !== Math.round(sent.amount * 100) ||
    recorded.paid_on !== sent.paid_on ||
    (recorded.note ?? null) !== (sent.note ?? null)
  ) {
    revalidateProject(project.id);
    return fail(
      alreadySavedAs(
        `an instalment of ${formatCurrency(recorded.amount)} to ${person.full_name}`,
        formatDate(recorded.paid_on),
      ),
    );
  }
  const incentive = person.incentive;
  // The project was read before the twin landed when the two sends raced.
  const counted = incentive?.payments.some((p) => p.id === recorded.id) ?? false;
  const paid = round2((incentive?.paid ?? 0) + (counted ? 0 : recorded.amount));
  revalidateProject(project.id);
  return ok({
    message: instalmentRecordedMessage(
      recorded.amount,
      person.full_name,
      incentivePending({ amount: incentive?.amount ?? null, paid }),
    ),
  });
}

/**
 * Record one instalment paid to a coordinator against their agreed incentive.
 * It needs the amount set first, is dated no later than today and — with the
 * others — cannot exceed the agreed amount (`planIncentiveInstalment`, the
 * database's own rules). Only that coordinator is told, never the person who
 * recorded it. Idempotent per submission: a form sent again with its request id
 * is answered with the instalment its first send recorded.
 */
export async function recordIncentivePayment(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const requestId = parseRequestId(formData.get(REQUEST_ID_FIELD));
  if (!requestId.ok) return requestId;
  const [project, earlier] = await Promise.all([
    projectsRepository.brief(text(formData.get("project_id"))),
    requestId.data ? projectsRepository.incentivePaymentByRequestId(requestId.data) : null,
  ]);
  if (!project) return fail(PROJECT_GONE);

  const person = personOf(project, text(formData.get("coordinator_id")));
  if (!person.ok) return person;
  const input = instalmentFields(formData);
  if (!input.ok) return input;
  const instalment = {
    amount: input.data.amount,
    paid_on: input.data.paidOn,
    note: input.data.note,
  };
  // Sent before: answer with what the first send recorded, before the cap is
  // checked (the incentive now counts it as paid).
  if (earlier) return instalmentAlreadyRecorded(earlier, project, person.data, instalment);

  const incentive = person.data.incentive;
  const plan = planIncentiveInstalment({
    amount: incentive?.amount ?? null,
    paid: incentive?.paid ?? 0,
    instalment: input.data.amount,
    paidOn: input.data.paidOn,
    today: todayISO(),
  });
  if (!plan.ok) return plan;

  const { error } = await projectsRepository.recordIncentivePayment(
    project.work_order_id,
    person.data.id,
    instalment,
    requestId.data,
  );
  if (error) {
    // Two sends at once: the database kept the one that landed first (the
    // other is refused by the unique request id, or by the cap once the first
    // counts as paid).
    const twin = requestId.data
      ? await projectsRepository.incentivePaymentByRequestId(requestId.data)
      : null;
    return twin
      ? instalmentAlreadyRecorded(twin, project, person.data, instalment)
      : fail(error);
  }

  notify({
    type: "incentive.paid",
    actorId: actor.id,
    coordinatorId: person.data.id,
    projectId: project.id,
    clientName: project.client_name,
    amount: input.data.amount,
    pending: plan.data.pendingAfter,
  });

  revalidateProject(project.id);
  return ok({
    message: instalmentRecordedMessage(
      input.data.amount,
      person.data.full_name,
      plan.data.pendingAfter,
    ),
  });
}

/**
 * Correct a recorded instalment's amount, date or note. It is checked the way a
 * new one is, with the instalment's own old amount taken out of what counts as
 * paid. The coordinator is not told again: nothing new was paid.
 */
export async function updateIncentivePayment(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const found = instalmentOf(project, formData);
  if (!found.ok) return found;
  const { person, payment } = found.data;

  const input = instalmentFields(formData);
  if (!input.ok) return input;

  const plan = planIncentiveInstalment({
    amount: person.incentive?.amount ?? null,
    paid: person.incentive?.paid ?? 0,
    instalment: input.data.amount,
    replacing: payment.amount,
    paidOn: input.data.paidOn,
    today: todayISO(),
  });
  if (!plan.ok) return plan;

  const { error } = await projectsRepository.updateIncentivePayment(payment.id, {
    amount: input.data.amount,
    paid_on: input.data.paidOn,
    note: input.data.note,
  });
  if (error) return fail(error);

  revalidateProject(project.id);
  return ok({ message: `Payment corrected for ${person.full_name}.` });
}

/**
 * Remove a recorded instalment (a mistaken one): that much of the incentive is
 * owed again. The agreed amount is untouched.
 */
export async function deleteIncentivePayment(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const found = instalmentOf(project, formData);
  if (!found.ok) return found;
  const { person, payment } = found.data;

  const { error } = await projectsRepository.deleteIncentivePayment(payment.id);
  if (error) return fail(error);

  revalidateProject(project.id);
  return ok({
    message: `${formatCurrency(payment.amount)} payment removed for ${person.full_name}.`,
  });
}

/**
 * Delete one coordinator's incentive: the agreed amount and every instalment
 * paid against it, in one transaction (`delete_coordinator_incentive`) —
 * deleters only (DELETE_ROLES). The person stays on the sale with no incentive:
 * an incentive belongs to their place on the sale. Called with its arguments
 * (not a form), so both are checked as untrusted input.
 */
export async function deleteCoordinatorIncentive(
  projectId: string,
  coordinatorId: string,
): Promise<ActionResult<{ message: string }>> {
  await requireDeleter();

  const project =
    typeof projectId === "string" && projectId
      ? await projectsRepository.brief(projectId)
      : null;
  if (!project) return fail(PROJECT_GONE);

  const person = personOf(project, typeof coordinatorId === "string" ? coordinatorId : "");
  if (!person.ok) return person;

  const name = person.data.full_name;
  const incentive = person.data.incentive;
  if (!incentive || (incentive.amount === null && incentive.payments.length === 0)) {
    return fail(`${name} has no incentive on this sale to delete.`);
  }

  const { error } = await projectsRepository.deleteCoordinatorIncentive(
    project.work_order_id,
    person.data.id,
  );
  if (error) return fail(error);

  revalidateProject(project.id);
  return ok({ message: `Incentive deleted for ${name}.` });
}

/**
 * Mark a project cancelled or refunded, or correct that record (kind, date,
 * remarks). The ledger, milestones and incentives are left exactly as they are
 * — the office decides about money separately. Everyone on the sale hears when
 * the status itself changes.
 */
export async function setProjectCancellation(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);

  const parsed = parseCancellation(
    {
      cancellation: str(formData.get("cancellation")),
      cancelledOn: str(formData.get("cancelled_on")),
      remarks: str(formData.get("cancellation_remarks")),
    },
    {
      today: todayISO(),
      orderDate: project.order_date,
      hasFeasibilityDate: project.feasibility_date !== null,
      previous: {
        cancellation: project.cancellation,
        cancelled_on: project.cancelled_on,
      },
    },
  );
  if (!parsed.ok) return parsed;

  const { error } = await projectsRepository.setCancellation(project.id, parsed.data);
  if (error) return fail(error);

  const statusChanged = project.cancellation !== parsed.data.cancellation;
  if (statusChanged) {
    notify({
      type: "project.cancelled",
      actorId: actor.id,
      coordinatorIds: coordinatorIdsOf(project),
      projectId: project.id,
      clientName: project.client_name,
      cancellation: parsed.data.cancellation,
      remarks: parsed.data.cancellation_remarks,
    });
  }

  revalidateSale(project);
  if (!statusChanged) return ok({ message: "Cancellation details saved." });

  // Incentives are not touched; say so while the office is looking at them.
  const unpaid = unpaidIncentives(project.coordinators);
  return ok({
    message: `Project marked ${parsed.data.cancellation}.${
      unpaid.count > 0
        ? ` ${formatCurrency(unpaid.total)} of coordinator incentives is still to pay — lower or clear it if it is no longer due.`
        : ""
    }`,
  });
}

/**
 * Bring a cancelled or refunded project back into the pipeline at its current
 * stage. The remarks stay (editable) as the history note. A feasibility is
 * valid 30 days and never renewed, so a project reopened on its old date may
 * come back already expired: the office may enter the fresh date KSEB issued in
 * the same step (one update — the project never runs on the old date in
 * between). A custom plan has no such date, nor does a project commissioned on
 * a day that was never recorded.
 */
export async function reinstateProject(
  _prev: ProjectFormState,
  formData: FormData,
): Promise<ProjectFormState> {
  const actor = await requireAdmin();

  const project = await projectsRepository.brief(text(formData.get("project_id")));
  if (!project) return fail(PROJECT_GONE);
  const previous = project.cancellation;
  if (!previous) return fail("This project is not cancelled.");

  const remarks = parseRemarks(str(formData.get("cancellation_remarks")));
  if (!remarks.ok) return remarks;

  let feasibilityDate: string | undefined;
  const typed = str(formData.get("feasibility_date"));
  if (typed !== null) {
    if (project.plan_type === "custom") return fail(CUSTOM_PLAN_FEASIBILITY_ERROR);
    const date = parseFeasibilitySetting(typed, todayISO());
    if (!date.ok) return date;
    // Reopening clears the cancellation, so a commissioning date that was never
    // recorded would leave the new clock running to today.
    if (date.data !== null && hasUndatedCommissioning(project)) {
      return fail(UNDATED_COMMISSIONING_FEASIBILITY_ERROR);
    }
    if (date.data !== null && date.data < project.order_date) {
      return fail(
        `The new feasibility date cannot be before the order date (${project.order_date}).`,
      );
    }
    feasibilityDate = date.data ?? undefined;
  }

  const { error } = await projectsRepository.reinstate(project.id, {
    remarks: remarks.data,
    ...(feasibilityDate ? { feasibility_date: feasibilityDate } : {}),
  });
  if (error) return fail(error);

  notify({
    type: "project.reinstated",
    actorId: actor.id,
    coordinatorIds: coordinatorIdsOf(project),
    projectId: project.id,
    clientName: project.client_name,
    previous,
  });

  // A commissioned plant that was settled while it was cancelled: back in the
  // pipeline, its invoices and certificates are due.
  if (project.is_completed) {
    const ledger = await ledgerOf(project);
    if (ledger) {
      announceDocumentsReady(
        actor.id,
        saleOf(project),
        documentsFacts(project, ledger),
        documentsFacts(project, ledger, { cancellation: null }),
      );
    }
  }

  revalidateSale(project);
  return ok({
    message: `Project reinstated — it is back in the active pipeline.${
      feasibilityDate ? ` New feasibility date ${formatDate(feasibilityDate)}.` : ""
    }`,
  });
}

/**
 * Destructive — deleters only (DELETE_ROLES: the Super Admin and, for now, the
 * Admin). Removes the project and its milestones; service tickets keep their
 * history with a null project.
 *
 * The backing work order is returned to `pending` so the schema invariant
 * "approved work order ⇒ has a project" holds. Re-approving it rebuilds a fresh
 * project with its milestones.
 */
export async function deleteProject(formData: FormData) {
  await requireDeleter();
  const project = await loadProject(text(formData.get("project_id")));

  const { error } = await projectsRepository.remove(project.id);
  if (error) failTo(projectPath(project.id), error);

  const reverted = await workOrdersRepository.setStatus(
    project.work_order_id,
    "pending",
  );
  if (reverted.error) {
    failTo(
      `/work-orders/${project.work_order_id}`,
      `Project deleted, but the work order could not be returned to pending: ${reverted.error}`,
    );
  }

  revalidatePath("/projects");
  revalidatePath("/work-orders");
  revalidatePath(`/work-orders/${project.work_order_id}`);
  revalidatePath("/");
  redirect(
    withFlash("/projects", "Project deleted — its work order is pending again."),
  );
}
