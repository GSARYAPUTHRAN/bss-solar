import { fail, ok, type ActionResult } from "@/lib/result";
import type { PlanType, UserRole, WorkOrderStatus } from "@/lib/types";
import { SYSTEM_TYPES, SYSTEM_TYPE_LABELS, type SystemType } from "./plant-details";
import { isOfficeRole } from "./role";

/**
 * The system type on the sale (2026-12-23): On-grid or Hybrid, chosen when a
 * solar work order is logged. A custom plan has none (the database clears one).
 *
 * The rules, and their database twins (migration 20261223120000):
 * - A NEW solar work order needs it (here; the form marks it required). An edit
 *   of an older sale may leave it blank.
 * - A coordinator may set it while the order is pending, and add a missing one
 *   later; once the office has reviewed the order, a recorded one is changed
 *   by the office only — the KSEB feasibility date's rule
 *   (`guard_work_order_update`).
 * - A new project takes the sale's (`t_proj_system_type_inherit`). A later edit
 *   of the sale's moves the project's only while the project still had the old
 *   value or none (`projectSystemTypeAfterSaleEdit`,
 *   `sync_work_order_system_type`): a different value the office set in the
 *   project's equipment dialog is the plant as built, and stays.
 */

/** What the work-order form offers for a solar plant. */
export const WORK_ORDER_SYSTEM_TYPES = ["on_grid", "hybrid"] as const satisfies readonly SystemType[];

export const SYSTEM_TYPE_REQUIRED_ERROR = "Choose whether the plant is On-grid or Hybrid.";
export const SYSTEM_TYPE_CHOICE_ERROR = "Choose On-grid or Hybrid.";
export const SYSTEM_TYPE_LOCKED_ERROR = "Ask the office to change the system type.";

export function isSystemType(value: unknown): value is SystemType {
  return typeof value === "string" && (SYSTEM_TYPES as readonly string[]).includes(value);
}

/**
 * The choices the form shows: On-grid and Hybrid, plus a stored type that is
 * neither (an Off-grid sale from the import), so editing it does not lose it.
 */
export function systemTypeChoices(stored: SystemType | null | undefined): SystemType[] {
  const choices: SystemType[] = [...WORK_ORDER_SYSTEM_TYPES];
  if (stored && !choices.includes(stored)) choices.push(stored);
  return choices;
}

export function systemTypeChoiceLabel(type: SystemType): string {
  return SYSTEM_TYPE_LABELS[type];
}

/**
 * Whether `role` may no longer change the order's system type: a coordinator,
 * once the order has left "pending" with one recorded (a missing one may still
 * be added). The office never is.
 */
export function systemTypeLocked(
  role: UserRole,
  workOrder: { status: WorkOrderStatus; system_type?: SystemType | null },
): boolean {
  return !isOfficeRole(role) && workOrder.status !== "pending" && Boolean(workOrder.system_type);
}

export interface SystemTypeParseOptions {
  /** A new solar order (or a custom plan switched to solar) must say. */
  required?: boolean;
  /** The stored type (an edit): kept when the form posts none. */
  previous?: SystemType | null;
  /** The submitter may not change the stored type (`systemTypeLocked`). */
  locked?: boolean;
}

/**
 * The posted `system_type` (a radio group: an unchosen one posts nothing). A
 * custom plan has none. Nothing posted keeps the stored type; a new solar
 * order must choose; a locked type may only be posted unchanged.
 */
export function parseSystemType(
  posted: FormDataEntryValue | null,
  plan: PlanType,
  { required = false, previous = null, locked = false }: SystemTypeParseOptions = {},
): ActionResult<SystemType | null> {
  const raw = typeof posted === "string" ? posted.trim() : "";
  const value = raw === "" ? previous : raw;
  if (locked) {
    const kept = plan === "custom" ? null : value;
    return kept === previous ? ok(previous) : fail(SYSTEM_TYPE_LOCKED_ERROR);
  }
  if (plan === "custom") return ok(null);
  if (value === null) return required ? fail(SYSTEM_TYPE_REQUIRED_ERROR) : ok(null);
  return isSystemType(value) ? ok(value) : fail(SYSTEM_TYPE_CHOICE_ERROR);
}

/**
 * The project's system type once the sale's changes from `before` to `after`
 * (the database's `sync_work_order_system_type`): it follows the sale while it
 * had the sale's old value or none; a different one — set by the office from
 * the plant as built — stays, and so does any when the sale's is cleared.
 */
export function projectSystemTypeAfterSaleEdit(
  project: SystemType | null,
  before: SystemType | null,
  after: SystemType | null,
): SystemType | null {
  if (after === null || after === before) return project;
  return project === null || project === before ? after : project;
}
