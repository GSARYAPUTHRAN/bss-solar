import { formatDate } from "@/lib/format";
import { classifyFeasibility, feasibilityDeadline, feasibilityStatus, type FeasibilityStatus } from "./kseb";
import { isOfficeRole } from "./role";
import type {
  PlanType,
  ProjectCancellation,
  ProjectStage,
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
 * The flash after the office approves a work order. A solar order approved with
 * its feasibility date starts at material dispatch: the database marks the
 * survey, KSEB registration and KSEB clearance done (dated the feasibility day),
 * and the office is told so — `stage` is where the new project actually is.
 */
export function approvalMessage(input: {
  planType: PlanType;
  feasibilityDate: string | null;
  stage: ProjectStage | null;
}): string {
  const base = "Work order approved — project created.";
  if (input.planType !== "solar" || !input.feasibilityDate || input.stage !== "material_dispatch") {
    return base;
  }
  return `${base} The survey, KSEB registration and feasibility steps are marked done (${formatDate(input.feasibilityDate)}); it starts at material dispatch.`;
}
