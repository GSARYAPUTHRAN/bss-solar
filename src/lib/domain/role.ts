import type { UserRole } from "@/lib/types";

/**
 * Single source of truth for the role hierarchy.
 *
 *   coordinator       field sales; sees only their own work orders/projects.
 *                     They also see the service tickets of their own clients
 *                     and may raise one (never edit it).
 *   service_engineer  field service; sees and works only the service tickets
 *                     assigned to them (never work orders, projects or money).
 *   supervisor        the service desk; the office's powers inside the ticket
 *                     module only (TICKET_MANAGER_ROLES): every ticket, raise,
 *                     assign, schedule, edit — never delete — and the services
 *                     report. No sales, projects, money or team.
 *   admin             office staff; sees and manages everything. For now an
 *                     admin may also delete (see DELETE_ROLES) — coordinators,
 *                     engineers and supervisors, never another admin or the
 *                     Super Admin.
 *   superadmin        exactly one account; everything an admin can, and the
 *                     only one who may delete an admin or change an admin's
 *                     role (see roleChangeAuthority in lib/domain/team.ts).
 *
 * `superadmin` is a strict superset of `admin`, so every admin-gated surface
 * must test with `isOfficeRole`, never `role === "admin"`. The DB mirrors this:
 * `is_admin()` is true for both, and `can_delete()` (the twin of DELETE_ROLES)
 * gates the DELETE policies.
 *
 * The SuperAdmin seat is the top of the hierarchy and is **immutable from the
 * app**: it is never offered in a role picker, and no signed-in user — including
 * the SuperAdmin — can grant or revoke it (a DB trigger enforces the same).
 * Provisioning is SQL-only; see supabase/production-bootstrap.sql.
 */
export const ROLE_LABELS: Record<UserRole, string> = {
  coordinator: "Coordinator",
  service_engineer: "Service Engineer",
  supervisor: "Supervisor",
  admin: "Admin",
  superadmin: "Super Admin",
};

/** Roles with org-wide visibility (admin *or* superadmin). */
export const OFFICE_ROLES: UserRole[] = ["admin", "superadmin"];

/** Roles that work the sales pipeline (/work-orders, /projects). */
export const WORK_ORDER_ROLES: UserRole[] = ["coordinator", ...OFFICE_ROLES];

/**
 * Roles that may open the service-ticket module: engineers see only theirs,
 * coordinators their clients' (read-only, plus raising a request), supervisors
 * and the office every ticket.
 */
export const TICKET_ROLES: UserRole[] = [
  "coordinator",
  "service_engineer",
  "supervisor",
  ...OFFICE_ROLES,
];

/**
 * Who runs the ticket module: see every ticket, raise one with an engineer and
 * a date, edit the service sheet, assign, schedule and change any status. The
 * office and supervisors. Deleting a ticket stays the office's. Database twin:
 * `can_manage_tickets()`.
 */
export const TICKET_MANAGER_ROLES: UserRole[] = [...OFFICE_ROLES, "supervisor"];

/** Who may raise a ticket: the managers, and a coordinator for their own client. */
export const TICKET_RAISER_ROLES: UserRole[] = [...TICKET_MANAGER_ROLES, "coordinator"];

/**
 * Who a ticket may be assigned to: someone who HOLDS one of these roles,
 * whichever they work in now — a service engineer, or a supervisor sent on the
 * job. Database twin: guard_service_ticket() (and guard_profile_role(), which
 * keeps one of them for someone with open tickets).
 */
export const TICKET_ASSIGNEE_ROLES: UserRole[] = ["service_engineer", "supervisor"];

/** May a ticket be assigned to someone holding `roles`? */
export function canHoldTickets(roles: readonly UserRole[] | null | undefined): boolean {
  return Array.isArray(roles) && roles.some((role) => TICKET_ASSIGNEE_ROLES.includes(role));
}

/**
 * Someone a ticket may be assigned to, as the pickers and filters list them.
 * `supervisor`: they hold the supervisor role and not the engineer's.
 */
export interface TicketAssignee {
  id: string;
  full_name: string;
  supervisor: boolean;
}

/**
 * How a picker names an assignee: "Name", or "Name (Supervisor)" for a
 * supervisor who is not also a service engineer — so the desk can tell.
 */
export function ticketAssigneeLabel(assignee: Pick<TicketAssignee, "full_name" | "supervisor">): string {
  return assignee.supervisor
    ? `${assignee.full_name} (${ROLE_LABELS.supervisor})`
    : assignee.full_name;
}

/** Roles that may own a work order (log business). Never an engineer. */
export const WORK_ORDER_OWNER_ROLES: UserRole[] = WORK_ORDER_ROLES;

/**
 * Who may delete records (sales, projects, ledger entries, incentives, team
 * members). This is the ONE switch in TypeScript; its database twin is
 * `can_delete()` (migration 20261125120000), which every DELETE policy asks.
 *
 * Admins hold it for now. To make deletes Super Admin–only again, drop "admin"
 * here AND change `can_delete()`'s list to ('superadmin') in a new migration —
 * every guard (`requireDeleter`), button and piece of copy follows this list.
 */
export const DELETE_ROLES: UserRole[] = ["admin", "superadmin"];

export function canDeleteRole(role: UserRole): boolean {
  return DELETE_ROLES.includes(role);
}

/**
 * Who may delete, for copy: "Admin or Super Admin" today, "Super Admin" once
 * admins lose it. Use it instead of naming a role in a sentence about deletes.
 */
export function deleteRolesLabel(roles: readonly UserRole[] = DELETE_ROLES): string {
  const labels = roles.map((role) => ROLE_LABELS[role]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

export function isOfficeRole(role: UserRole): boolean {
  return OFFICE_ROLES.includes(role);
}

export function isSuperAdminRole(role: UserRole): boolean {
  return role === "superadmin";
}

export function isServiceEngineerRole(role: UserRole): boolean {
  return role === "service_engineer";
}

export function isSupervisorRole(role: UserRole): boolean {
  return role === "supervisor";
}

export function isCoordinatorRole(role: UserRole): boolean {
  return role === "coordinator";
}

/** The office or a supervisor (TICKET_MANAGER_ROLES). */
export function canManageTickets(role: UserRole): boolean {
  return TICKET_MANAGER_ROLES.includes(role);
}

export function canUseWorkOrders(role: UserRole): boolean {
  return WORK_ORDER_ROLES.includes(role);
}

/**
 * The roles a role picker may offer. `superadmin` is deliberately absent — the
 * seat cannot be assigned or removed through the app at all.
 */
export const ASSIGNABLE_ROLES: UserRole[] = [
  "coordinator",
  "service_engineer",
  "supervisor",
  "admin",
];

export function roleOptions(): { value: UserRole; label: string }[] {
  return ASSIGNABLE_ROLES.map((value) => ({
    value,
    label: ROLE_LABELS[value],
  }));
}

export function isAssignableRole(role: UserRole): boolean {
  return ASSIGNABLE_ROLES.includes(role);
}

// ---------------------------------------------------------------------------
// Held roles
// ---------------------------------------------------------------------------
// A person HOLDS one or more roles (`profile.roles`) and works in one of them
// at a time (`profile.role`, the role every guard above is given). Coordinator,
// supervisor and service engineer combine; an office role is held alone. Ask
// the active role what the signed-in person may do now; ask the held roles
// about anyone else — may they own a sale, hold a ticket, be deleted (the
// database's checks on the person a thing is about read `profiles.roles` too).
//
// A missing or empty set holds nothing: every helper below then answers "no",
// so a query that forgot to select `roles` can never pass a check.

/** Rank order: the highest first. Database twin: canonical_roles() / ranked_role(). */
export const ROLE_RANK: readonly UserRole[] = [
  "superadmin",
  "admin",
  "coordinator",
  "supervisor",
  "service_engineer",
];

type HeldRoles = readonly UserRole[] | null | undefined;

/** Does the person hold `role` (whether or not they are working in it)? */
export function holdsRole(roles: HeldRoles, role: UserRole): boolean {
  return Array.isArray(roles) && roles.includes(role);
}

/** Does the person hold at least one of `of`? */
export function holdsAnyRole(roles: HeldRoles, of: readonly UserRole[]): boolean {
  return Array.isArray(roles) && roles.some((role) => of.includes(role));
}

/** Is every role the person holds one of `of`? False for a missing or empty set. */
export function holdsOnlyRoles(roles: HeldRoles, of: readonly UserRole[]): boolean {
  return Array.isArray(roles) && roles.length > 0 && roles.every((role) => of.includes(role));
}

/** Does the person hold an office role (admin or Super Admin)? */
export function holdsOfficeRole(roles: HeldRoles): boolean {
  return holdsAnyRole(roles, OFFICE_ROLES);
}

/** The roles once each, in rank order (unknown values dropped). */
export function canonicalRoles(roles: HeldRoles): UserRole[] {
  if (!Array.isArray(roles)) return [];
  return ROLE_RANK.filter((role) => roles.includes(role));
}

/**
 * The highest-ranked role held, or null for none: the role a person is shown
 * as in a directory, and the one they work in when the office takes away the
 * one they were using (the database picks the same).
 */
export function rankedRole(roles: HeldRoles): UserRole | null {
  return canonicalRoles(roles)[0] ?? null;
}

/**
 * The roles held, for a sentence or a badge title, in rank order:
 * "Coordinator", "Coordinator and Service Engineer",
 * "Coordinator, Supervisor and Service Engineer". Empty for none.
 */
export function heldRolesLabel(roles: HeldRoles): string {
  const labels = canonicalRoles(roles).map((role) => ROLE_LABELS[role]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/** Type guard for values arriving from a form/URL. */
export function isUserRole(value: string): value is UserRole {
  return (
    value === "admin" ||
    value === "coordinator" ||
    value === "superadmin" ||
    value === "service_engineer" ||
    value === "supervisor"
  );
}
