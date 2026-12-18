import { classifyFeasibility, feasibilityDeadline, feasibilityStatus, type FeasibilityStatus } from "./kseb";
import { isOfficeRole } from "./role";
import type {
  PlanType,
  ProjectCancellation,
  UserRole,
  WorkOrderListRow,
  WorkOrderStatus,
} from "@/lib/types";

/**
 * The KSEB feasibility date on a work order (2026-12-17). KSEB's rule: a
 * feasibility is valid 30 days from its date and is never renewed, so the
 * clock starts with the sale — before the office approves it. The date is
 * captured when a solar work order is logged, kept equal to its project's by
 * the database, and locked for coordinators once the office has reviewed the
 * order (the office may still correct it). A custom plan has no KSEB process
 * and so no date.
 */

/** Refused when a coordinator changes a date the office has reviewed. */
export const FEASIBILITY_LOCKED_ERROR = "Ask the office to correct the feasibility date.";

/** Refused when a new solar work order comes without its date. */
export const FEASIBILITY_REQUIRED_ERROR =
  "Enter the KSEB feasibility date — the 30 days KSEB allows count from it.";

/**
 * Whether `role` may no longer change the order's feasibility date: a
 * coordinator, once the order has left "pending" with a date set (a missing one
 * may still be added). The office never is. The database's twin is
 * `guard_work_order_update`.
 */
export function feasibilityDateLocked(
  role: UserRole,
  workOrder: { status: WorkOrderStatus; feasibility_date: string | null },
): boolean {
  return !isOfficeRole(role) && workOrder.status !== "pending" && Boolean(workOrder.feasibility_date);
}

/**
 * A work order's feasibility clock, the `work_orders_list` view's rule: it runs
 * while the order is pending, and while it is approved with a live project. A
 * rejected order, or one whose project is commissioned, cancelled or refunded,
 * has a deadline but no days left (closed).
 */
export function workOrderFeasibility(
  workOrder: {
    status: WorkOrderStatus;
    feasibility_date: string | null;
    project?: { is_completed: boolean; cancellation: ProjectCancellation | null } | null;
  },
  today: string,
): FeasibilityStatus {
  const { status, feasibility_date: date, project } = workOrder;
  const running =
    status === "pending" ||
    (status === "approved" && project != null && !project.is_completed && project.cancellation === null);
  return feasibilityStatus({ feasibilityDate: date, isCompleted: !running, today });
}

/**
 * A list row's clock, from the view's precomputed days left (null when it does
 * not run), so a badge never disagrees with the database's IST "today".
 */
export function workOrderListFeasibility(
  row: Pick<WorkOrderListRow, "feasibility_date" | "feasibility_days_left">,
): FeasibilityStatus {
  if (!row.feasibility_date) return { state: "not_set", validUntil: null, daysLeft: null };
  const daysLeft = row.feasibility_days_left;
  return {
    state: classifyFeasibility({ hasDate: true, closed: daysLeft === null, daysLeft }),
    validUntil: feasibilityDeadline(row.feasibility_date),
    daysLeft,
  };
}

/**
 * The flash after the office approves a work order. Approval completes no step:
 * the project starts at its first step (KSEB portal registration).
 */
export function approvalMessage(): string {
  return "Work order approved — project created.";
}

// ---------------------------------------------------------------------------
// The site survey (2026-12-20): a date on the work order, solar only
// ---------------------------------------------------------------------------

/** Refused when a coordinator changes the survey date after the office approved or rejected the order. */
export const SITE_SURVEY_LOCKED_ERROR = "Ask the office to correct the site survey date.";

/** Refused when the survey date is after today (IST). */
export const SITE_SURVEY_FUTURE_ERROR = "The site survey date cannot be in the future.";

/**
 * Whether `role` may no longer change the order's site survey date: a
 * coordinator, once the order has left "pending" (approved or rejected) — even
 * to add a missing one. The office never is. The database's twin is
 * `guard_work_order_update`.
 */
export function siteSurveyLocked(role: UserRole, workOrder: { status: WorkOrderStatus }): boolean {
  return !isOfficeRole(role) && workOrder.status !== "pending";
}

/** What a solar work order still needs before the office can approve it. */
export type ApprovalMissing = "site_survey" | "feasibility";

/**
 * What is missing for approval: a solar work order is approved only with its
 * site survey date AND its KSEB feasibility date (a custom plan needs neither).
 * The database refuses the approval otherwise (`guard_work_order_update`).
 */
export function approvalMissing(workOrder: {
  plan_type: PlanType;
  site_survey_on?: string | null;
  feasibility_date: string | null;
}): ApprovalMissing[] {
  if (workOrder.plan_type !== "solar") return [];
  const missing: ApprovalMissing[] = [];
  if (!workOrder.site_survey_on) missing.push("site_survey");
  if (!workOrder.feasibility_date) missing.push("feasibility");
  return missing;
}

const MISSING_LABEL: Record<ApprovalMissing, string> = {
  site_survey: "the site survey date",
  feasibility: "the KSEB feasibility date",
};

/** "the site survey date and the KSEB feasibility date" / one of them. */
export function missingLabel(missing: readonly ApprovalMissing[]): string {
  return missing.map((m) => MISSING_LABEL[m]).join(" and ");
}

/** Why the office cannot approve yet (the database says the same), or null. */
export function approvalBlockedMessage(missing: readonly ApprovalMissing[]): string | null {
  return missing.length === 0
    ? null
    : `Record ${missingLabel(missing)} before approving this work order.`;
}
