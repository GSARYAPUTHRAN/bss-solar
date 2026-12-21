import { MIN_PASSWORD_LENGTH } from "@/lib/constants";
import { fail, ok, type ActionResult } from "@/lib/result";
import type { Profile, UserRole } from "@/lib/types";
import type { DirectoryAccount } from "./coordinator-match";
import {
  WORK_ORDER_OWNER_ROLES,
  canDeleteRole,
  canHoldTickets,
  canonicalRoles,
  deleteRolesLabel,
  holdsAnyRole,
  holdsOfficeRole,
  holdsOnlyRoles,
  isOfficeRole,
  isSuperAdminRole,
  isUserRole,
} from "./role";

/**
 * Rules for changing who someone is on the team. Each returns the message to
 * show when the change must be refused, or `null` when it may go ahead. They
 * exist so a change of roles or a deletion can never strand work:
 *   - a sale is shared by its coordinators (`work_order_coordinators`, which
 *     references the member `on delete restrict`) and may only be owned or
 *     shared by someone who holds a coordinator or office role — so a member
 *     of a shared sale counts as owning work exactly like the coordinator who
 *     logged it;
 *   - service tickets reference their assignee `on delete set null` and may
 *     only be held by someone who holds the service engineer or the
 *     supervisor role — so without these checks deleting them, or taking both
 *     roles away, would silently orphan their open tickets.
 *
 * A member HOLDS one or more roles (`roles`) and works in one of them (`role`).
 * The viewer — the signed-in admin — is judged by the role they work in, like
 * every guard; the member a change is about is judged by every role they hold,
 * so working in a field role never lowers anyone's protection.
 */

/** Business that is still attached to a team member. */
export interface OwnedWork {
  /** Work orders they logged or share (membership, not just `coordinator_id`). */
  workOrders: number;
  /** Projects of the sales they share. */
  projects: number;
  /** Tickets assigned to them that are still open, scheduled or in progress. */
  activeTickets: number;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function salesWork(owned: OwnedWork): string | null {
  const parts = [
    owned.workOrders > 0 && count(owned.workOrders, "work order"),
    owned.projects > 0 && count(owned.projects, "project"),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" and ") : null;
}

function openTickets(owned: OwnedWork): string {
  return count(owned.activeTickets, "open service ticket");
}

/** Why `name` cannot be deleted yet, or `null`. */
export function deletionBlocker(name: string, owned: OwnedWork): string | null {
  const sales = salesWork(owned);
  if (sales) {
    return `${name} still owns or shares ${sales}. Take them off those sales (Change coordinators on each work order) or delete that business first.`;
  }
  if (owned.activeTickets > 0) {
    return `${name} still has ${openTickets(owned)}. Reassign them to another engineer or supervisor first.`;
  }
  return null;
}

/** Do two sets hold the same roles (in any order)? */
export function sameRoles(a: readonly UserRole[], b: readonly UserRole[]): boolean {
  const x = canonicalRoles(a);
  const y = canonicalRoles(b);
  return x.length === y.length && x.every((role, i) => role === y[i]);
}

/**
 * Why `name`'s roles cannot change from the set `from` to the set `to`, or
 * `null`. The caller has already ruled out self-changes and the immutable
 * Super Admin seat. The database's guard (`guard_profile_role`) applies the
 * same rules to the roles held; moving between held roles is never refused.
 *
 *   - the last administrator stays one;
 *   - someone who owns or shares a sale keeps a role that can own one
 *     (coordinator or admin) — adding Service Engineer or Supervisor to a
 *     coordinator with sales is fine;
 *   - someone with open tickets keeps a role that may hold them: Service
 *     Engineer or Supervisor (either may go while the other stays).
 */
export function roleChangeBlocker(change: {
  name: string;
  from: readonly UserRole[];
  to: readonly UserRole[];
  /** Accounts holding office rights (admin + Super Admin), including `name`. */
  adminCount: number;
  owned: OwnedWork;
}): string | null {
  const { name, from, to, adminCount, owned } = change;
  if (sameRoles(from, to)) return null;

  if (holdsOfficeRole(from) && !holdsOfficeRole(to) && adminCount <= 1) {
    return "At least one administrator is required.";
  }

  const sales = salesWork(owned);
  if (sales && !holdsAnyRole(to, WORK_ORDER_OWNER_ROLES)) {
    return `${name} owns or shares ${sales}. Only coordinators and admins can own sales work — keep Coordinator, or take them off those sales first.`;
  }

  if (canHoldTickets(from) && !canHoldTickets(to) && owned.activeTickets > 0) {
    return `${name} still has ${openTickets(owned)}. Only service engineers and supervisors can hold tickets — keep Service Engineer or Supervisor, or reassign them first.`;
  }

  return null;
}

/**
 * The field roles: the only ones a member may hold together (any of them, in
 * any combination). Admin is held on its own, and the Super Admin seat is never
 * given from the app. A member whose roles are all field roles is also the only
 * kind an admin may delete, re-role, or change the login of.
 */
export const FIELD_ROLES: readonly UserRole[] = ["coordinator", "service_engineer", "supervisor"];

/**
 * A roles checkbox ticked (`on`) or unticked, as the Team page's checkbox group
 * applies it: ticking Admin leaves Admin alone, ticking a field role unticks
 * Admin, and the Super Admin seat is never ticked here. Rank order out.
 */
export function toggleHeldRole(
  roles: readonly UserRole[],
  role: UserRole,
  on: boolean,
): UserRole[] {
  if (role === "superadmin") return canonicalRoles(roles);
  if (!on) return canonicalRoles(roles.filter((held) => held !== role));
  if (role === "admin") return ["admin"];
  return canonicalRoles([...roles.filter((held) => FIELD_ROLES.includes(held)), role]);
}

/** What the office is told when Admin is ticked with another role. */
export const ADMIN_HELD_ALONE =
  "Admin is held on its own — untick the other roles, or untick Admin.";

/**
 * The roles a form or a client posted, checked and put in rank order — or why
 * they cannot be given. Server actions take anything, so every value is
 * checked: at least one role, each a real role, never the Super Admin seat,
 * and Admin only on its own.
 */
export function parseHeldRoles(posted: unknown): ActionResult<UserRole[]> {
  if (!Array.isArray(posted)) return fail("Invalid role.");
  const values = posted.filter((value): value is string => typeof value === "string");
  if (values.length !== posted.length) return fail("Invalid role.");
  if (values.length === 0) return fail("Choose at least one role.");
  if (!values.every(isUserRole)) return fail("Invalid role.");

  const roles = canonicalRoles(values);
  if (roles.includes("superadmin")) return fail(SUPERADMIN_IMMUTABLE);
  if (roles.includes("admin") && roles.length > 1) return fail(ADMIN_HELD_ALONE);
  return ok(roles);
}

/** Whether a viewer may change a member's role, and if not, what to tell them. */
export type RoleChangeAuthority = { allowed: true } | { allowed: false; reason: string };

/**
 * What anyone is told about the Super Admin seat: it cannot be granted, revoked
 * or reassigned from the app (see lib/domain/role.ts).
 */
export const SUPERADMIN_IMMUTABLE =
  "The Super Admin role cannot be changed here. It is set directly on the database.";

/** What an admin is told about another admin's role, which is not theirs to change. */
export const ADMIN_ROLE_RESERVED = "Only the Super Admin can change an admin's role.";

/** What anyone is told about their own roles (they switch between them instead). */
export const OWN_ROLES_RESERVED = "You cannot change your own roles.";

/**
 * A member whose roles did not come back with them (a query that forgot to
 * select them): nothing is offered — never guess they are a field member.
 */
export const ROLES_UNREAD = "This member's roles could not be read. Reload the page and try again.";

/** The member's roles held, in rank order — or null when they are missing or empty. */
function heldBy(member: Member): UserRole[] | null {
  const roles = canonicalRoles(member.roles);
  return roles.length > 0 ? roles : null;
}

/**
 * Whether `viewer` may change `target`'s roles at all. The Team table offers
 * the roles editor only where this allows it and `updateUserRoles` asks it
 * again, so the rule lives here once:
 *
 *   nobody       their own roles (they switch between them from the header),
 *                or the Super Admin's (the seat is immutable);
 *   Super Admin  anyone else's — admins included;
 *   Admin        the field members' only (everyone whose roles are all field
 *                roles). Not another admin's: an admin made a coordinator
 *                could then be deleted, or have their login changed, by the
 *                admin who did it;
 *   anyone else  nobody's.
 *
 * What the roles may become, and whether that would strand work, is a
 * separate question (`roleChangeBlocker`), answered on the server with the
 * counts.
 */
export function roleChangeAuthority(viewer: Viewer, target: Member): RoleChangeAuthority {
  if (!isOfficeRole(viewer.role)) {
    return { allowed: false, reason: "Only office staff can change roles." };
  }
  if (target.id === viewer.id) {
    return { allowed: false, reason: OWN_ROLES_RESERVED };
  }
  const held = heldBy(target);
  if (!held) return { allowed: false, reason: ROLES_UNREAD };
  if (held.includes("superadmin")) return { allowed: false, reason: SUPERADMIN_IMMUTABLE };
  if (!holdsOnlyRoles(held, FIELD_ROLES) && !isSuperAdminRole(viewer.role)) {
    return { allowed: false, reason: ADMIN_ROLE_RESERVED };
  }
  return { allowed: true };
}

// --- Editing a member ----------------------------------------------------------

/**
 * Who may change what about a member from the Team page's Edit dialog, and what
 * a submitted edit comes to. The dialog hides what the viewer may not change and
 * `updateTeamMember` enforces the same rule on the server — both ask
 * `teamEditAuthority`, so the matrix lives in exactly one place.
 *
 * The role is deliberately not here: it has its own editor, and the Super Admin
 * seat is immutable from the app (see lib/domain/role.ts).
 */

/** A member as the Team page lists them: their profile and how they sign in. */
export interface TeamMember extends Profile {
  /** Login e-mail (`auth.users`); `null` only if it could not be read. */
  email: string | null;
}

/** The things the Edit dialog can change. */
export type TeamEditField = "name" | "phone" | "email" | "password";

/** Which of the fields a viewer may change on one member. */
export type TeamEditAuthority = Record<TeamEditField, boolean>;

/** The signed-in person: judged by the role they work in now. */
export type Viewer = { id: string; role: UserRole };
/** The member a change is about: judged by every role they hold. */
export type Member = { id: string; roles: readonly UserRole[] };

function authority(allowed: boolean): TeamEditAuthority {
  return { name: allowed, phone: allowed, email: allowed, password: allowed };
}

/**
 * What `viewer` may change about `target`.
 *
 *   Super Admin  everything, for anyone — themself and the admins included.
 *   Admin        the name and phone of the field members and other admins;
 *                the e-mail and password (the login — changing someone's is
 *                an account takeover) only of themself and of members whose
 *                roles are all field roles. Nothing at all of the Super
 *                Admin's, nor of a member whose roles could not be read.
 *   anyone else  nothing.
 */
export function teamEditAuthority(viewer: Viewer, target: Member): TeamEditAuthority {
  if (!isOfficeRole(viewer.role)) return authority(false);
  if (isSuperAdminRole(viewer.role)) return authority(true);
  const held = heldBy(target);
  if (!held || held.includes("superadmin")) return authority(false);

  const login = target.id === viewer.id || holdsOnlyRoles(held, FIELD_ROLES);
  return { name: true, phone: true, email: login, password: login };
}

/** Whether the viewer may change anything — i.e. whether to offer Edit at all. */
export function canEditMember(allowed: TeamEditAuthority): boolean {
  return Object.values(allowed).some(Boolean);
}

/** Limits on what the dialog accepts (also set on its inputs). */
export const TEAM_NAME_LENGTH = { min: 2, max: 80 } as const;
export const TEAM_PHONE_MAX_LENGTH = 30;
/** bcrypt, which GoTrue hashes with, ignores everything past 72 bytes. */
export const TEAM_PASSWORD_MAX_LENGTH = 72;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Accounts made before anyone had a real address carry a placeholder on the
 * reserved `.invalid` TLD (`ravi@bsssolar.invalid`) and no usable password: they
 * exist as names on sales but nobody can sign in as them.
 */
export function hasPlaceholderEmail(email: string | null): boolean {
  return email !== null && /\.invalid$/i.test(email.trim());
}

/** Trimmed, with runs of whitespace made single: a name as it is stored. */
function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** What makes two names "the same": case and spacing, nothing cleverer. */
function nameKey(name: string): string {
  return cleanName(name).normalize("NFKC").toLowerCase();
}

/** What the dialog posted. A field that was not posted is `undefined`. */
export interface TeamEditPosted {
  fullName?: string;
  phone?: string;
  email?: string;
  password?: string;
}

/** The member being edited, as the database has them now. */
export type TeamEditTarget = Pick<TeamMember, "id" | "roles" | "full_name" | "phone" | "email">;

/** The team's accounts, for the duplicate checks. */
export type TeamEditAccount = Pick<DirectoryAccount, "id" | "fullName" | "email">;

/** The `profiles` columns an edit writes. */
export interface TeamProfilePatch {
  full_name?: string;
  phone?: string | null;
}

/** What an edit writes to Auth (`auth.admin.updateUserById`). */
export interface TeamAuthPatch {
  email?: string;
  /** Held only long enough to be sent; never returned, logged or stored. */
  password?: string;
  /** Kept in `user_metadata.full_name` so Auth and the profile agree. */
  fullName?: string;
}

/** `null` = nothing to write there. Both `null` = nothing changed. */
export interface TeamEditPlan {
  profile: TeamProfilePatch | null;
  auth: TeamAuthPatch | null;
}

/** What an admin is told about another admin's login, which is not theirs to change. */
export const ADMIN_LOGIN_RESERVED =
  "Only the Super Admin can change another admin's e-mail or password.";

/** Why `viewer` may not make the change they asked for on `target`. */
function refusal(viewer: Viewer, target: TeamEditTarget): string {
  if (!isOfficeRole(viewer.role)) return "Only office staff can edit team members.";
  const held = heldBy(target);
  if (!held) return ROLES_UNREAD;
  if (held.includes("superadmin")) {
    return "Only the Super Admin can change the Super Admin's details.";
  }
  return ADMIN_LOGIN_RESERVED;
}

/**
 * Turn a submitted edit into what to write — or the reason it cannot be.
 *
 * Everything is decided here, before the first write, so a refused edit leaves
 * nothing half-done:
 *   1. a viewer with no authority over the member at all is refused; otherwise a
 *      field they may not change is refused if it differs from what the member
 *      has now (posting a field unchanged is harmless, so a client that sends the
 *      whole form is not penalised);
 *   2. what changed is validated;
 *   3. a name or e-mail another account already has is refused. Names must stay
 *      unique because the bulk import finds coordinators by name.
 * A password counts as changed whenever it is not blank — blank keeps the
 * current one.
 */
export function planTeamEdit(input: {
  viewer: Viewer;
  target: TeamEditTarget;
  posted: TeamEditPosted;
  accounts: readonly TeamEditAccount[];
}): ActionResult<TeamEditPlan> {
  const { viewer, target, posted, accounts } = input;
  const allowed = teamEditAuthority(viewer, target);
  // Nothing here is theirs to change: refuse even a form that changes nothing.
  if (!canEditMember(allowed)) return fail(refusal(viewer, target));

  const name = posted.fullName === undefined ? undefined : cleanName(posted.fullName);
  const phone = posted.phone === undefined ? undefined : posted.phone.trim() || null;
  const email = posted.email === undefined ? undefined : posted.email.trim().toLowerCase();
  // Passwords are kept exactly as typed — the sign-in form does not trim either —
  // but one made only of spaces is a blank field, not a password.
  const password = posted.password?.trim() ? posted.password : undefined;

  const changed: Record<TeamEditField, boolean> = {
    name: name !== undefined && name !== target.full_name,
    phone: phone !== undefined && phone !== (target.phone?.trim() || null),
    email: email !== undefined && email !== (target.email ?? "").toLowerCase(),
    password: password !== undefined,
  };

  for (const field of Object.keys(changed) as TeamEditField[]) {
    if (changed[field] && !allowed[field]) return fail(refusal(viewer, target));
  }

  if (changed.name && name !== undefined) {
    const length = [...name].length;
    if (length < TEAM_NAME_LENGTH.min || length > TEAM_NAME_LENGTH.max) {
      return fail(
        `The name must be ${TEAM_NAME_LENGTH.min}–${TEAM_NAME_LENGTH.max} characters.`,
      );
    }
  }
  if (changed.phone && phone && phone.length > TEAM_PHONE_MAX_LENGTH) {
    return fail(`The phone number can be at most ${TEAM_PHONE_MAX_LENGTH} characters.`);
  }
  if (changed.email && email !== undefined) {
    if (email.length > EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(email)) {
      return fail("Enter a valid e-mail address.");
    }
  }
  if (changed.password && password !== undefined) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      return fail(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if (password.length > TEAM_PASSWORD_MAX_LENGTH) {
      return fail(`The password can be at most ${TEAM_PASSWORD_MAX_LENGTH} characters.`);
    }
  }

  const others = accounts.filter((account) => account.id !== target.id);
  if (changed.name && name !== undefined) {
    const key = nameKey(name);
    if (others.some((account) => nameKey(account.fullName) === key)) {
      return fail(
        `Another team member is already named "${name}". Names must be unique — the bulk import finds coordinators by name.`,
      );
    }
  }
  if (changed.email && email !== undefined) {
    if (others.some((account) => account.email?.toLowerCase() === email)) {
      return fail(`${email} already belongs to another team member.`);
    }
  }

  const profile: TeamProfilePatch = {};
  if (changed.name && name !== undefined) profile.full_name = name;
  if (changed.phone && phone !== undefined) profile.phone = phone;

  const auth: TeamAuthPatch = {};
  if (changed.email && email !== undefined) auth.email = email;
  if (changed.password) auth.password = password;
  if (changed.name && name !== undefined) auth.fullName = name;

  return ok({
    profile: Object.keys(profile).length > 0 ? profile : null,
    auth: Object.keys(auth).length > 0 ? auth : null,
  });
}

// --- Deleting a member ---------------------------------------------------------

/** Whether a viewer may delete a member, and if not, what to tell them. */
export type TeamDeleteAuthority = { allowed: true } | { allowed: false; reason: string };

/**
 * Whether `viewer` may delete `target`. The Team table offers Delete only where
 * this allows it and `deleteTeamMember` asks it again, so the rule lives here
 * once. It matches the database's `profiles_delete` policy — and must, since
 * the delete itself goes through the Auth admin API, which no policy sees:
 *
 *   nobody       themself, the Super Admin (the seat is immutable from the
 *                app), or a member whose roles could not be read;
 *   Super Admin  field members and admins;
 *   Admin        members whose roles are all field roles (FIELD_ROLES) — never
 *                another admin (while admins are deleters at all; see
 *                DELETE_ROLES);
 *   anyone else  nobody.
 *
 * Whether the member still has work attached is a separate question
 * (`deletionBlocker`), answered on the server with the counts.
 */
export function teamDeleteAuthority(viewer: Viewer, target: Member): TeamDeleteAuthority {
  if (target.id === viewer.id) {
    return { allowed: false, reason: "You cannot delete your own account." };
  }
  const held = heldBy(target);
  if (!held) return { allowed: false, reason: ROLES_UNREAD };
  if (held.includes("superadmin")) {
    return { allowed: false, reason: "The Super Admin account cannot be deleted here." };
  }
  if (!canDeleteRole(viewer.role)) {
    return { allowed: false, reason: `Only ${deleteRolesLabel()} can delete team members.` };
  }
  if (!isSuperAdminRole(viewer.role) && !holdsOnlyRoles(held, FIELD_ROLES)) {
    return { allowed: false, reason: "Only the Super Admin can delete an admin." };
  }
  return { allowed: true };
}
