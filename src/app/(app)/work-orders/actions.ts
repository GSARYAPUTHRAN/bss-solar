"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  requireAdmin,
  requireDeleter,
  requireWorkOrderRole,
} from "@/lib/auth";
import {
  loadContract,
  profilesRepository,
  projectsRepository,
  workOrdersRepository,
} from "@/server/data";
import { text } from "@/server/form";
import { readCoordinatorIds } from "@/server/forms/coordinators";
import { checkContractTerms } from "@/server/forms/payment";
import { parseWorkOrderForm } from "@/server/forms/work-order";
import { announceSettledContract } from "@/server/documents-ready";
import { notify } from "@/server/notifications";
import { todayISO } from "@/lib/format";
import { withFlash } from "@/lib/flash";
import { withClientUpdate } from "@/lib/domain/client-updates";
import {
  coordinatorChangeEvents,
  coordinatorsLabel,
  describeCoordinatorChange,
  planCoordinatorChange,
  planNewSaleTeam,
  teamAuthority,
} from "@/lib/domain/coordinators";
import type { NotificationEvent } from "@/lib/domain/notifications";
import { isUuid } from "@/lib/domain/notification-input";
import {
  STALE_SELECTION,
  groupsLeftEmpty,
  parseKeepGroups,
  parseSaleIds,
} from "@/lib/domain/duplicate-sales";
import { canEditContractTerms } from "@/lib/domain/payment";
import {
  LOAN_HANDLER_OFFICE_ONLY_ERROR,
  canSetLoanHandler,
  parseLoanHandler,
} from "@/lib/domain/loan-handler";
import { feasibilityDateRefusal } from "@/lib/domain/project-settings";
import { systemTypeLocked } from "@/lib/domain/work-order-system-type";
import { isOfficeRole } from "@/lib/domain/role";
import { fail, ok, refuse, type ActionResult, type FormRefusal } from "@/lib/result";
import {
  approvalBlockedMessage,
  approvalMessage,
  approvalMissing,
  feasibilityDateLocked,
  siteSurveyLocked,
} from "@/lib/domain/work-order-feasibility";

function withError(path: string, message: string): string {
  return `${path}?error=${encodeURIComponent(message)}`;
}

/** Every list/detail that renders a work order's figures. */
function revalidateWorkOrder(id: string, projectId?: string | null) {
  revalidatePath("/work-orders");
  revalidatePath(`/work-orders/${id}`);
  revalidatePath("/projects");
  if (projectId) revalidatePath(`/projects/${projectId}`);
  revalidatePath("/");
}

/**
 * The refusals of `set_work_order_coordinators` that are already worded for the
 * people who read them (who may add partners, the cap, the person who still has
 * an incentive …). Anything else — a dropped connection, a bug — is not shown
 * raw.
 */
const WORDED_FOR_PEOPLE = new Set(["42501", "22023", "23514", "P0002"]);
const COORDINATORS_NOT_SAVED = "Could not save the coordinators — please try again.";

function coordinatorFailure({ error, code }: { error: string; code?: string }): string {
  if (!code || !WORDED_FOR_PEOPLE.has(code)) return COORDINATORS_NOT_SAVED;
  const message = error.trim();
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/**
 * Log a work order. A sale can be shared: the coordinator who logs it is always
 * first and may name partners; the office may log it for anyone (the first
 * person named is the one it is logged for).
 *
 * Two steps, not one (D20): the work order is inserted for its first
 * coordinator — the insert policy, the owner guard and the old build all keep
 * working on that — and the partners join through `set_work_order_coordinators`.
 * The team is checked against the directory first, so the second step failing is
 * rare; when it does, the work order exists and the person is told exactly what
 * to redo. Notifications are built from the team the database reports, never the
 * planned one — nobody is told they were added to a sale they are not on.
 *
 * A refusal is answered, not redirected to, so the form keeps what was typed
 * (`ResultForm`); so is `updateWorkOrder`'s.
 */
export async function createWorkOrder(formData: FormData): Promise<FormRefusal> {
  const profile = await requireWorkOrderRole();

  // A solar sale comes with its KSEB feasibility date (the 30 days start
  // there) and says whether it is On-grid or Hybrid. Only the office may name
  // who handles a loan.
  const parsed = parseWorkOrderForm(formData, todayISO(), {
    requireFeasibilityDate: true,
    requireSystemType: true,
    canSetLoanHandler: canSetLoanHandler(profile.role),
  });
  if (!parsed.ok) return refuse(parsed.error);

  const directory = await profilesRepository.coordinatorDirectory();
  const planned = planNewSaleTeam({
    actor: profile,
    requested: readCoordinatorIds(formData),
    directory,
  });
  if (!planned.ok) return refuse(planned.error);
  const [first, ...partners] = planned.data;

  const names = new Map(directory.map((member) => [member.id, member.full_name]));
  names.set(profile.id, profile.full_name);
  const nameOf = (id: string) => names.get(id) ?? "A coordinator";

  const { id, error } = await workOrdersRepository.create({
    ...parsed.data,
    coordinator_id: first,
  });
  if (error || !id) return refuse(error ?? "Work order was not created.");

  let added: string[] = [];
  let partnersFailed: string | null = null;
  if (partners.length > 0) {
    const shared = await workOrdersRepository.setCoordinators(id, planned.data);
    if (shared.error) partnersFailed = coordinatorFailure({ error: shared.error, code: shared.code });
    else added = shared.added;
  }
  const team = [first, ...added];

  const base = {
    actorId: profile.id,
    actorName: profile.full_name,
    workOrderId: id,
    clientName: parsed.data.client_name,
    capacity: parsed.data.plant_capacity,
  };
  const events: NotificationEvent[] = [];
  const others = team.filter((member) => member !== profile.id);
  if (isOfficeRole(profile.role) && others.length > 0) {
    // Logged for them: everyone on the sale hears it, the office actor does not.
    events.push({ ...base, type: "work_order.assigned", coordinatorIds: others });
  } else {
    events.push({
      ...base,
      type: "work_order.submitted",
      partnerNames: added.map(nameOf),
    });
    if (!isOfficeRole(profile.role)) {
      // The office already heard who the partners are (above); the partners are
      // told they were added. Nothing when the partners did not make it.
      events.push(
        ...coordinatorChangeEvents({
          actor: profile,
          workOrderId: id,
          projectId: null,
          clientName: parsed.data.client_name,
          capacity: parsed.data.plant_capacity,
          team: team.map((member) => ({ id: member, full_name: nameOf(member) })),
          added,
          removed: [],
          atCreate: true,
        }),
      );
    }
  }
  notify(...events);

  revalidatePath("/work-orders");
  revalidatePath("/");

  if (partnersFailed) {
    const missing = coordinatorsLabel(partners.map(nameOf));
    redirect(
      withError(
        `/work-orders/${id}`,
        `Work order created, but ${missing} could not be added: ${partnersFailed.replace(/[.\s]+$/, "")}. Add them under Coordinators.`,
      ),
    );
  }
  redirect(
    withFlash(
      "/work-orders",
      added.length > 0
        ? `Work order created and shared with ${coordinatorsLabel(added.map(nameOf))}.`
        : "Work order created.",
    ),
  );
}

/**
 * Edit the details of an existing work order. Open to the sale's coordinators as
 * well as the office: RLS scopes the row to its members, and a DB trigger keeps
 * `status`/`coordinator_id` admin-only, so a coordinator can never approve or
 * reassign through this path.
 *
 * The total cost and advance decide the balance due, so they obey the payments
 * rules: once the order has been reviewed only the office changes them (the
 * coordinator's form leaves them out, and the DB guards the same), and no edit
 * may overpay the contract against the ledger (`checkContractTerms`, the cap
 * every ledger write obeys). How and when the advance was paid is locked with
 * it; the stored details are written back unchanged, so a coordinator's edit of
 * an approved order never looks to the database like a change to them.
 *
 * The plan (solar or custom) is chosen while the order is pending; once a
 * project exists its milestones were seeded from it and it is fixed.
 *
 * The KSEB feasibility date (solar only) moves the project's clock with it (a
 * database trigger copies it). Once the office has reviewed the order, a
 * coordinator may add a missing date but not change one (the database refuses
 * it too); and the date obeys the project's own rules (`feasibilityDateRefusal`
 * — e.g. a cancelled project must say when it stopped), checked here so the
 * person gets a sentence rather than a constraint name.
 *
 * The system type (On-grid / Hybrid) follows the feasibility date's lock, and
 * the database moves the project's with it while the project still had the old
 * type or none (lib/domain/work-order-system-type.ts). Who handles a loan is
 * the office's to set; switching the sale off a loan clears it.
 *
 * A project reads its client, capacity, financials and KSEB details straight
 * from the work order (live joins, nothing denormalised), so an edit here is
 * immediately visible on the project — the project routes are revalidated so no
 * stale render survives the save.
 */
export async function updateWorkOrder(formData: FormData): Promise<FormRefusal> {
  const profile = await requireWorkOrderRole();
  const id = text(formData.get("id"));

  const contract = await loadContract(id, "Work order not found, or you cannot edit it.");
  if (!contract.ok) return refuse(contract.error);
  const { workOrder, ledger } = contract;

  const parsed = parseWorkOrderForm(formData, todayISO(), {
    lockedTerms: canEditContractTerms(profile.role, workOrder.status) ? null : workOrder,
    lockedPlan: workOrder.project ? workOrder.plan_type : null,
    previousCapacity: workOrder.plant_capacity,
    previousPlan: workOrder.plan_type,
    previousFeasibilityDate: workOrder.feasibility_date,
    feasibilityDateLocked: feasibilityDateLocked(profile.role, workOrder),
    previousSiteSurveyOn: workOrder.site_survey_on ?? null,
    siteSurveyLocked: siteSurveyLocked(profile.role, workOrder),
    // A custom plan switched to a solar plant is a new solar sale: it comes
    // with its date, as one logged that way does. (Still a custom plan, the
    // order carries none, so this asks nothing.)
    requireFeasibilityDate: workOrder.plan_type !== "solar",
    // The same for the system type: an older solar sale may stay without one.
    requireSystemType: workOrder.plan_type !== "solar",
    previousSystemType: workOrder.system_type ?? null,
    systemTypeLocked: systemTypeLocked(profile.role, workOrder),
    canSetLoanHandler: canSetLoanHandler(profile.role),
    previousLoanHandler: workOrder.loan_handled_by ?? null,
  });
  if (!parsed.ok) return refuse(parsed.error);

  const project = workOrder.project;
  if (project && parsed.data.feasibility_date !== workOrder.feasibility_date) {
    const refusal = feasibilityDateRefusal(
      {
        plan_type: parsed.data.plan_type,
        cancellation: project.cancellation,
        cancelled_on: project.cancelled_on ?? null,
        is_completed: project.is_completed,
        completed_at: project.completed_at ?? null,
      },
      parsed.data.feasibility_date,
    );
    if (refusal) return refuse(refusal);
  }

  const terms = checkContractTerms({ current: workOrder, terms: parsed.data, ledger });
  if (!terms.ok) return refuse(terms.error);

  const { error } = await workOrdersRepository.update(id, parsed.data);
  if (error) return refuse(error);

  // New terms can settle a commissioned plant (a lower total, a larger advance):
  // its invoices and certificates are then due.
  announceSettledContract(profile.id, contract, terms.data.balanceAfter);

  // The office approves on these details, so it hears about field edits — and
  // so do the sale's other coordinators.
  if (!isOfficeRole(profile.role)) {
    notify({
      type: "work_order.updated",
      actorId: profile.id,
      actorName: profile.full_name,
      coordinatorIds: workOrder.coordinators.map((member) => member.id),
      workOrderId: id,
      clientName: parsed.data.client_name,
    });
  }

  revalidateWorkOrder(id, workOrder.project?.id);
  redirect(withFlash(`/work-orders/${id}`, "Work order updated."));
}

/** What the loan-handler dialog gets back: its toast, or what to fix. */
export type LoanHandlerState = ActionResult<{ message: string }> | null;

/**
 * Name who in the office looks after a sale's loan, straight from the work
 * order's page (the edit form still can). The office's to set, on a loan sale
 * only — the database guards both; a blank name clears it.
 */
export async function setLoanHandler(
  _prev: LoanHandlerState,
  formData: FormData,
): Promise<LoanHandlerState> {
  const profile = await requireAdmin();
  if (!canSetLoanHandler(profile.role)) return fail(LOAN_HANDLER_OFFICE_ONLY_ERROR);

  const id = text(formData.get("id"));
  const wo = await workOrdersRepository.byId(id);
  if (!wo) return fail("Work order not found.");
  if (wo.financing_type !== "loan") return fail("Only a sale on a bank loan has a loan handler.");

  const name = parseLoanHandler(formData.get("loan_handled_by"));
  if (!name.ok) return name;

  const { error } = await workOrdersRepository.setLoanHandler(id, name.data);
  if (error) return fail(error);

  revalidateWorkOrder(id, wo.project?.id);
  return ok({
    message: name.data ? `Loan handled by ${name.data}.` : "Loan handler cleared.",
  });
}

/**
 * Change who shares a sale. The office may set any list (add, remove, reorder);
 * the coordinator who logged a still-pending order may only add partners.
 * `planCoordinatorChange` gives people the plain refusal before the round trip;
 * `set_work_order_coordinators` decides for real (and alone knows who still has
 * an incentive). People added and removed are told, never the person who made
 * the change.
 */
export async function setWorkOrderCoordinators(formData: FormData) {
  const profile = await requireWorkOrderRole();
  const id = text(formData.get("id"));
  const detail = `/work-orders/${id}`;

  const wo = await workOrdersRepository.byId(id);
  if (!wo) redirect(withError("/work-orders", "Work order not found."));

  const before = wo.coordinators.map((member) => member.id);
  if (teamAuthority(profile, { status: wo.status, coordinatorIds: before }) === "none") {
    redirect(withError(detail, "Only the office can change who shares this work order."));
  }

  const directory = await profilesRepository.coordinatorDirectory();
  const planned = planCoordinatorChange({
    viewer: profile,
    status: wo.status,
    before,
    requested: readCoordinatorIds(formData),
    directory,
  });
  if (!planned.ok) redirect(withError(detail, planned.error));
  const { after } = planned.data;

  if (after.length === before.length && after.every((member, i) => member === before[i])) {
    redirect(withFlash(detail, describeCoordinatorChange([], [])));
  }

  const result = await workOrdersRepository.setCoordinators(id, after);
  if (result.error) {
    redirect(withError(detail, coordinatorFailure({ error: result.error, code: result.code })));
  }

  const names = new Map<string, string>([
    ...directory.map((member): [string, string] => [member.id, member.full_name]),
    ...wo.coordinators.map((member): [string, string] => [member.id, member.full_name]),
  ]);
  const nameOf = (member: string) => names.get(member) ?? "A coordinator";
  const projectId = wo.project?.id ?? null;

  notify(
    ...coordinatorChangeEvents({
      actor: profile,
      workOrderId: id,
      projectId,
      clientName: wo.client_name,
      capacity: wo.plant_capacity,
      team: after.map((member) => ({ id: member, full_name: nameOf(member) })),
      added: result.added,
      removed: result.removed,
      atCreate: false,
    }),
  );

  revalidateWorkOrder(id, projectId);
  redirect(
    withFlash(
      detail,
      result.added.length + result.removed.length === 0
        ? "Coordinator order updated."
        : describeCoordinatorChange(result.added.map(nameOf), result.removed.map(nameOf)),
    ),
  );
}

export async function approveWorkOrder(formData: FormData) {
  const profile = await requireAdmin();
  const id = text(formData.get("id"));

  const wo = await workOrdersRepository.byId(id);
  if (!wo) redirect(withError(`/work-orders/${id}`, "Work order not found."));

  // A solar sale is approved with its site survey date and KSEB feasibility
  // date (the database refuses it otherwise, with the same words).
  const blocked = approvalBlockedMessage(approvalMissing(wo));
  if (blocked && wo.status !== "approved") redirect(withError(`/work-orders/${id}`, blocked));

  const statusRes = await workOrdersRepository.setStatus(id, "approved");
  if (statusRes.error) redirect(withError(`/work-orders/${id}`, statusRes.error));

  // Create the active project (a DB trigger seeds its milestones: the eight
  // solar steps, or one Handover step for a custom plan; none is completed).
  // Guard against duplicates if approve is pressed twice.
  if (!(await projectsRepository.existsForWorkOrder(id))) {
    const projRes = await projectsRepository.createForWorkOrder(
      wo.id,
      wo.coordinator_id,
    );
    if (projRes.error) redirect(withError(`/work-orders/${id}`, projRes.error));
  }

  const project = (await workOrdersRepository.byId(id))?.project ?? null;
  const projectId = project?.id ?? null;
  const approvedNow = wo.status !== "approved";
  // Announce the transition, not a repeated press on an approved order.
  if (approvedNow) {
    notify({
      type: "work_order.approved",
      actorId: profile.id,
      coordinatorIds: wo.coordinators.map((member) => member.id),
      workOrderId: wo.id,
      projectId,
      clientName: wo.client_name,
    });
  }

  revalidateWorkOrder(id, projectId);
  const back = withFlash(
    `/work-orders/${id}`,
    approvalMessage(),
  );
  // The work has started: offer to tell the customer on WhatsApp (the page
  // shows the message when it is still true — a live project, not completed).
  redirect(approvedNow && project ? withClientUpdate(back, "started") : back);
}

export async function rejectWorkOrder(formData: FormData) {
  const profile = await requireAdmin();
  const id = text(formData.get("id"));

  const wo = await workOrdersRepository.byId(id);
  if (!wo) redirect(withError(`/work-orders/${id}`, "Work order not found."));
  // An approved sale has a project: rejecting it would leave a "rejected" sale
  // with live work and money due (a page loaded before someone approved it).
  if (wo.status === "approved" || wo.project) {
    redirect(withError(`/work-orders/${id}`, "This work order is approved — it can no longer be rejected."));
  }

  // The repository checks the status again in the same write, so an approval
  // landing between the read and here still wins.
  const { error } = await workOrdersRepository.reject(id);
  if (error) redirect(withError(`/work-orders/${id}`, error));

  if (wo.status !== "rejected") {
    notify({
      type: "work_order.rejected",
      actorId: profile.id,
      coordinatorIds: wo.coordinators.map((member) => member.id),
      workOrderId: wo.id,
      clientName: wo.client_name,
    });
  }

  revalidateWorkOrder(id);
  redirect(withFlash(`/work-orders/${id}`, "Work order rejected."));
}

/** Everything that counts or lists sales, after one or more are deleted. */
function revalidateDeletedSales() {
  revalidatePath("/work-orders");
  revalidatePath("/work-orders/duplicates");
  revalidatePath("/projects");
  revalidatePath("/reports");
  revalidatePath("/");
}

/**
 * Destructive — deleters only (DELETE_ROLES: the Super Admin and, for now, the
 * Admin). Cascades to the project and its milestones, the ledger, and the
 * sale's coordinators with their incentives; service tickets stay but lose
 * their project. Posted with `back=projects` from the project page ("Delete
 * sale"), it lands on the projects list instead of the work orders.
 */
export async function deleteWorkOrder(formData: FormData) {
  await requireDeleter();
  const id = text(formData.get("id"));
  const fromProjects = text(formData.get("back")) === "projects";
  const projectId = text(formData.get("project_id"));

  const { error } = await workOrdersRepository.remove(id);
  if (error) {
    // From the project page, the refusal is shown back on that project.
    const failedOn =
      fromProjects && isUuid(projectId) ? `/projects/${projectId}` : `/work-orders/${id}`;
    redirect(withError(failedOn, error));
  }

  revalidateDeletedSales();
  revalidatePath(`/work-orders/${id}`);
  redirect(
    fromProjects
      ? withFlash("/projects", "Sale deleted.")
      : withFlash("/work-orders", "Work order deleted."),
  );
}

/** What a bulk delete answers: how many of the sales asked for went. */
export type DeleteWorkOrdersResult =
  | { ok: true; deleted: number; requested: number }
  | { ok: false; error: string };

/**
 * Delete several sales at once (the duplicate clean-up) — deleters only. All
 * of them go in one transaction or none do, each with everything a single
 * delete takes. Answers instead of redirecting, so the page can say what
 * happened: `deleted` can be below `requested` when some were already gone.
 * Deleting none at all is an error — they were all gone, or (the RPC runs as
 * the caller) the database does not let this role delete.
 *
 * `keep` is, for each group the page deletes from, the copies it means to
 * keep. If any group has none of them left — deleted in another tab or by
 * someone else since the page loaded — nothing is deleted: the stale selection
 * would otherwise remove the last copy of a sale without the page's warning.
 */
export async function deleteWorkOrders(
  ids: string[],
  keep: string[][] = [],
): Promise<DeleteWorkOrdersResult> {
  await requireDeleter();

  const parsed = parseSaleIds(ids);
  if (!parsed.ok) return parsed;
  const kept = parseKeepGroups(keep);
  if (!kept.ok) return kept;

  if (kept.data.length > 0) {
    const existing = await workOrdersRepository.existingIds(kept.data.flat());
    if (existing.error) {
      return {
        ok: false,
        error: `Nothing was deleted: the copies to keep could not be checked (${existing.error}).`,
      };
    }
    if (groupsLeftEmpty(kept.data, existing.ids, parsed.data).length > 0) {
      return { ok: false, error: STALE_SELECTION };
    }
  }

  const { deleted, error } = await workOrdersRepository.removeMany(parsed.data);
  if (error) return { ok: false, error: `Nothing was deleted: ${error}` };

  // Even when none went: a page whose sales were already gone must refresh.
  revalidateDeletedSales();
  if (deleted.length === 0) {
    return {
      ok: false,
      error: "Nothing was deleted — they may already be gone, or your role cannot delete them.",
    };
  }
  return { ok: true, deleted: deleted.length, requested: parsed.data.length };
}
