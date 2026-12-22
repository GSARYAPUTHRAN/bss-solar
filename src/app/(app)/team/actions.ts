"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assertLiveSession, requireAdmin, requireDeleter } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent } from "@/server/audit-events";
import { profilesRepository } from "@/server/data";
import { str, text } from "@/server/form";
import { fail, ok, type ActionResult } from "@/lib/result";
import { withFlash } from "@/lib/flash";
import { MIN_PASSWORD_LENGTH } from "@/lib/constants";
import { heldRolesLabel, holdsRole } from "@/lib/domain/role";
import {
  OWN_ROLES_RESERVED,
  SUPERADMIN_IMMUTABLE,
  deletionBlocker,
  parseHeldRoles,
  planTeamEdit,
  roleChangeAuthority,
  roleChangeBlocker,
  sameRoles,
  teamDeleteAuthority,
  type TeamAuthPatch,
  type TeamProfilePatch,
} from "@/lib/domain/team";
import type { Json } from "@/lib/supabase/database.types";
import type { UserRole } from "@/lib/types";

/*
 * The SuperAdmin is the top of the hierarchy and is immutable from the app: the
 * seat cannot be granted, revoked, or reassigned here by anyone — not an admin,
 * and not the SuperAdmin themselves (SUPERADMIN_IMMUTABLE). A DB trigger rejects
 * it independently, and a unique index caps the seat at one. Provisioning and
 * recovery are SQL-only; see supabase/production-bootstrap.sql.
 */

/**
 * Add a member from /team/new: an Auth account (the service role — only Auth's
 * admin API can create one), then their roles and phone written with the
 * signed-in admin's OWN session, so the database's guard rules on the roles
 * exactly as on any other change (`profilesRepository.updateMember`). Roles
 * come from the form's checkbox group: field roles in any combination, or
 * Admin alone (`parseHeldRoles`). A new account starts as a coordinator
 * (`handle_new_user`); with other roles it works in the highest of them.
 */
export async function createTeamMember(formData: FormData) {
  const me = await requireAdmin();
  // The account is created with the service role: no RLS behind this check.
  await assertLiveSession(me.id);

  const fullName = text(formData.get("full_name"));
  const email = text(formData.get("email"));
  const password = text(formData.get("password"));
  const phone = str(formData.get("phone"));

  // `role` is what the form posted before members could hold several roles (a
  // page loaded before a deploy); it means that one role.
  const posted = formData.getAll("roles");
  const roles = parseHeldRoles(posted.length > 0 ? posted : formData.getAll("role"));
  if (!roles.ok) {
    redirect(`/team/new?error=${encodeURIComponent(roles.error)}`);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    redirect(
      `/team/new?error=${encodeURIComponent(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)}`,
    );
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    redirect(
      `/team/new?error=${encodeURIComponent(e instanceof Error ? e.message : "Admin client unavailable")}`,
    );
  }

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
    // Marks an account the office made. Auth merges it with its own provider
    // details and no user can write it, so the sign-up trigger can later refuse
    // a staff profile to any account without it (DEPLOY.md, "Pending").
    app_metadata: { bss_staff: true },
  });

  if (error || !data.user) {
    redirect(
      `/team/new?error=${encodeURIComponent(error?.message ?? "Could not create user")}`,
    );
  }

  // The account itself is made by the sign-in service, outside the row
  // triggers' sight: say who made it (the profile row it creates is logged by
  // the database as it is written).
  await logAuditEvent({
    actorId: me.id,
    action: "team.member_created",
    table: "profiles",
    recordId: data.user.id,
    label: fullName,
    detail: { roles: roles.data },
  });

  const updates: { phone?: string | null; roles?: UserRole[] } = {};
  if (phone) updates.phone = phone;
  if (!sameRoles(roles.data, ["coordinator"])) updates.roles = roles.data;

  if (Object.keys(updates).length > 0) {
    const { error: profileError } = await profilesRepository.updateMember(
      data.user.id,
      updates,
    );
    if (profileError) {
      // Roll back the just-created auth user so it isn't orphaned and the
      // email can be reused on retry.
      await admin.auth.admin.deleteUser(data.user.id);
      redirect(
        `/team/new?error=${encodeURIComponent(`Could not add the member: ${profileError}`)}`,
      );
    }
  }

  revalidatePath("/team");
  redirect(withFlash("/team", "Team member added."));
}

/** `null` before the first submit. `warning`: saved, but with something to act on. */
export type TeamEditState = ActionResult<{ message: string; warning?: boolean }> | null;

type AdminClient = ReturnType<typeof createAdminClient>;

/** A posted text field, or `undefined` when the form did not carry it. */
function postedText(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

/** Everywhere a member's name shows: their row, the sales and projects they are on. */
function revalidateMemberNames() {
  revalidatePath("/team");
  revalidatePath("/work-orders");
  revalidatePath("/projects");
  revalidatePath("/");
}

/**
 * An upstream error as a sentence, with `secret` blotted out in case it echoes
 * the value back (Auth's messages do not, but the password must never surface).
 */
function sentence(message: string, secret: string | undefined): string {
  const safe = secret ? message.split(secret).join("•••") : message;
  return /[.!?]$/.test(safe) ? safe : `${safe}.`;
}

/**
 * Write the sign-in part of an edit to Auth: the e-mail (confirmed on the spot,
 * so no mail is sent), the password, and the name Auth keeps in `user_metadata`
 * (merged, so nothing else in it is lost). Resolves to why Auth refused, or
 * `null`.
 */
async function updateSignIn(
  admin: AdminClient,
  id: string,
  patch: TeamAuthPatch,
): Promise<string | null> {
  let error: { message: string; code?: string } | null;
  try {
    ({ error } = await admin.auth.admin.updateUserById(id, {
      ...(patch.email !== undefined && { email: patch.email, email_confirm: true }),
      ...(patch.password !== undefined && { password: patch.password }),
      ...(patch.fullName !== undefined && { user_metadata: { full_name: patch.fullName } }),
    }));
  } catch {
    return "The sign-in service did not respond.";
  }
  if (!error) return null;

  switch (error.code) {
    case "email_exists":
    case "user_already_exists":
      return `${patch.email ?? "That e-mail"} already belongs to another account.`;
    case "same_password":
      return "That is already their password — leave the field blank to keep it.";
    case "user_not_found":
      return "That team member no longer exists.";
    default:
      return `Could not update the account: ${sentence(error.message, patch.password)}`;
  }
}

/**
 * End every session of an account whose password was just reset, so a phone
 * that is still signed in does not stay so. Auth's current version does this
 * itself on a password change; it is not left to that. Resolves to whether it
 * is certain.
 */
async function endSessions(admin: AdminClient, id: string): Promise<boolean> {
  try {
    const { error } = await admin.rpc("end_user_sessions", { p_user: id });
    if (!error) return true;
    console.error("[team] sessions not ended after a password reset:", error.message);
  } catch (error) {
    console.error("[team] sessions not ended after a password reset:", error);
  }
  return false;
}

/** What the office is told once a password is changed. */
function passwordSaved(name: string, own: boolean, ended: boolean) {
  if (!ended) {
    return {
      warning: true,
      message: `The new password is saved, but ${own ? "your" : `${name}'s`} open sessions could not be ended: a device already signed in may stay signed in. Set another new password to try again.`,
    };
  }
  return {
    message: own
      ? "Saved. You are now signed out on every device, this one too: sign in again with the new password."
      : `Saved. ${name} is signed out on every device and must sign in again with the new password.`,
  };
}

/**
 * Edit a member's name, phone, e-mail or password from the Team page. Role is not
 * editable here (see `updateUserRoles`, and the immutable Super Admin seat).
 *
 * Who may change what is `teamEditAuthority` (lib/domain/team.ts): an admin may
 * not touch another admin's login or the Super Admin at all. It is enforced here
 * against the member as the database has them *now* — the posted form says only
 * which member and what to change, never what they are — and everything is
 * validated and checked for duplicates before the first write.
 *
 * The profile is written first and Auth second; if Auth refuses (a duplicate
 * e-mail that slipped in, a weak password) the profile is put back, so the edit
 * lands whole or not at all. Runs from a dialog that keeps the user's input on
 * error, so it answers with a result rather than redirecting. The password is
 * only ever passed through to Auth: it is not returned, logged or stored.
 */
export async function updateTeamMember(
  _prev: TeamEditState,
  formData: FormData,
): Promise<TeamEditState> {
  const me = await requireAdmin();
  // Auth details are changed with the service role: no RLS behind this check.
  await assertLiveSession(me.id);

  const [target, directory] = await Promise.all([
    profilesRepository.byId(text(formData.get("id"))),
    profilesRepository.accounts(),
  ]);
  if (!target) return fail("That team member no longer exists.");
  // The duplicate checks need the whole team: without it, refuse rather than guess.
  if (directory.error) {
    return fail("Could not check the team's accounts just now — try again.");
  }

  const plan = planTeamEdit({
    viewer: me,
    target: {
      ...target,
      email: directory.accounts.find((a) => a.id === target.id)?.email ?? null,
    },
    posted: {
      fullName: postedText(formData, "full_name"),
      phone: postedText(formData, "phone"),
      email: postedText(formData, "email"),
      password: postedText(formData, "password"),
    },
    accounts: directory.accounts,
  });
  if (!plan.ok) return plan;
  const { profile, auth } = plan.data;
  if (!profile && !auth) return ok({ message: "No changes to save." });

  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Admin client unavailable");
  }

  // Through team_update_profile so the audit log names the admin: a plain
  // service-role update has no signed-in user for the database to record.
  const writeProfile = (patch: TeamProfilePatch) =>
    admin.rpc("team_update_profile", { p_actor: me.id, p_id: target.id, p_patch: patch as Json });

  if (profile) {
    const { error } = await writeProfile(profile);
    if (error) return fail(`Could not save the changes: ${error.message}`);
  }

  if (auth) {
    const refused = await updateSignIn(admin, target.id, auth);
    if (refused) {
      if (!profile) return fail(`${refused} Nothing was saved.`);

      // Put the profile back as it was.
      const before: TeamProfilePatch = {};
      if (profile.full_name !== undefined) before.full_name = target.full_name;
      if (profile.phone !== undefined) before.phone = target.phone;
      const { error } = await writeProfile(before);
      return fail(
        error
          ? `${refused} The new name or phone could not be undone — check ${target.full_name}'s details.`
          : `${refused} Nothing was saved.`,
      );
    }
  }

  const passwordReset = auth?.password !== undefined;
  const sessionsEnded = passwordReset && (await endSessions(admin, target.id));

  // Sign-in details live in Auth, not in a table the log watches: record that
  // they changed and which (never the values).
  if (auth) {
    await logAuditEvent({
      actorId: me.id,
      action: "team.credentials_changed",
      table: "profiles",
      recordId: target.id,
      label: target.full_name,
      detail: {
        fields: [
          auth.email !== undefined && "email",
          auth.password !== undefined && "password",
          auth.fullName !== undefined && "name",
        ].filter(Boolean),
        ...(passwordReset && { sessions_ended: sessionsEnded }),
      },
    });
  }

  revalidateMemberNames();
  return ok(
    passwordReset
      ? passwordSaved(profile?.full_name ?? target.full_name, target.id === me.id, sessionsEnded)
      : { message: "Saved." },
  );
}

/**
 * Change the roles a member holds, from the Team page's roles editor. Whose
 * roles the viewer may change at all is `roleChangeAuthority`
 * (lib/domain/team.ts): never their own (they switch between them from the
 * header) or the Super Admin's, and another admin's only as the Super Admin —
 * judged by the roles the database holds now, never by what the page showed.
 * What the roles may become is `parseHeldRoles` (field roles together, or
 * Admin alone) and `roleChangeBlocker` (the last admin, sales, open tickets).
 *
 * Written with the admin's own session, so the database's guard rules on it
 * too. If the role the member works in is taken away, the database moves them
 * to the first role left (coordinator, then supervisor, then service
 * engineer); their open pages catch up the next time they look.
 */
export async function updateUserRoles(
  userId: string,
  posted: readonly string[],
): Promise<ActionResult> {
  const me = await requireAdmin();

  const roles = parseHeldRoles(posted);
  if (!roles.ok) return roles;

  // Nobody edits their own roles (an admin could lock themself out).
  if (userId === me.id) return fail(OWN_ROLES_RESERVED);

  const target = await profilesRepository.byId(userId);
  if (!target) return fail("That team member no longer exists.");

  // The seat is immutable from the app, in both directions and for everyone.
  if (holdsRole(target.roles, "superadmin")) return fail(SUPERADMIN_IMMUTABLE);

  // Only the Super Admin may change an admin's roles: otherwise an admin could
  // make another admin a coordinator and then delete them or change their login.
  const authority = roleChangeAuthority(me, target);
  if (!authority.allowed) return fail(authority.reason);

  if (sameRoles(target.roles, roles.data)) return ok(undefined);

  // Never strand anything: the last administrator, the sales a coordinator logs
  // or merely shares (a partner on someone else's sale counts), or an
  // engineer's open tickets (see lib/domain/team.ts).
  const [adminCount, owned] = await Promise.all([
    profilesRepository.adminCount(),
    profilesRepository.ownedWorkCount(userId),
  ]);
  const blocker = roleChangeBlocker({
    name: target.full_name,
    from: target.roles,
    to: roles.data,
    adminCount,
    owned,
  });
  if (blocker) return fail(blocker);

  const { error } = await profilesRepository.updateMember(userId, { roles: roles.data });
  if (error) return fail(error);

  revalidatePath("/team");
  return ok(undefined);
}

/**
 * Destructive — deleters only (DELETE_ROLES), and then only whom
 * `teamDeleteAuthority` allows: the Super Admin may delete admins, coordinators
 * and engineers; an admin only coordinators and engineers; nobody themself or
 * the Super Admin. Removes the auth user; the profile row goes with it via
 * `on delete cascade`.
 *
 * That cascade runs as the service role, which the deletion log's trigger does
 * not record, so the profile's snapshot is logged here first (`deleted_records`,
 * with who deleted it). When Auth then reports an error, the profile is looked
 * up again: still there, the log row is taken back; gone (the answer was lost,
 * not the delete), the row stays and the delete is reported done; unknown, the
 * row stays and the user is told to check.
 *
 * A sale's coordinators (`work_order_coordinators`) reference the member with
 * `on delete restrict`, so a member who still owns or shares business cannot be
 * deleted — take them off those sales or delete that business first.
 * Tickets reference their engineer with `on delete set null`, so an engineer with
 * open tickets is refused too, rather than leaving those jobs silently unowned.
 */
export async function deleteTeamMember(formData: FormData) {
  const me = await requireDeleter();
  // The account is deleted with the service role: no RLS behind this check.
  await assertLiveSession(me.id);
  const userId = text(formData.get("user_id"));

  if (userId === me.id) {
    redirect(
      `/team?error=${encodeURIComponent("You cannot delete your own account.")}`,
    );
  }

  const target = await profilesRepository.byId(userId);
  if (!target) {
    redirect(
      `/team?error=${encodeURIComponent("That team member no longer exists.")}`,
    );
  }

  // The SuperAdmin account cannot be removed from the app either. Unreachable
  // today (the seat holds one member and they cannot delete themselves), but the
  // rule should not depend on that coincidence.
  if (holdsRole(target.roles, "superadmin")) {
    redirect(
      `/team?error=${encodeURIComponent(
        "The Super Admin account cannot be deleted here.",
      )}`,
    );
  }

  // An admin may delete members whose roles are all field roles, never another
  // admin — judged by every role held, whatever they work in now (the
  // database's `profiles_delete` policy says the same, but the delete below
  // goes through Auth's admin API, which no policy sees).
  const authority = teamDeleteAuthority(me, target);
  if (!authority.allowed) {
    redirect(`/team?error=${encodeURIComponent(authority.reason)}`);
  }

  // Refuse up front rather than letting the FK restrict surface as GoTrue's
  // opaque "Database error deleting user" (or, for tickets, silently unassign).
  const blocker = deletionBlocker(
    target.full_name,
    await profilesRepository.ownedWorkCount(userId),
  );
  if (blocker) redirect(`/team?error=${encodeURIComponent(blocker)}`);

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    redirect(
      `/team?error=${encodeURIComponent(e instanceof Error ? e.message : "Admin client unavailable")}`,
    );
  }

  const logged = await admin
    .from("deleted_records")
    .insert({
      table_name: "profiles",
      record_id: target.id,
      snapshot: {
        id: target.id,
        full_name: target.full_name,
        phone: target.phone,
        role: target.role,
        roles: target.roles,
        created_at: target.created_at,
      },
      deleted_by: me.id,
      deleted_by_name: me.full_name,
    })
    .select("id")
    .single();
  if (logged.error || !logged.data) {
    redirect(
      `/team?error=${encodeURIComponent(
        `Could not delete ${target.full_name}: the delete could not be logged (${
          logged.error?.message ?? "no row written"
        }).`,
      )}`,
    );
  }

  let failure: string | null;
  try {
    const { error } = await admin.auth.admin.deleteUser(userId);
    failure = error ? error.message : null;
  } catch (e) {
    failure = e instanceof Error ? e.message : "the sign-in service did not respond";
  }
  if (failure !== null) {
    // Auth may have deleted the account even though its answer was lost (a
    // gateway timeout, a dropped connection), so ask the database rather than
    // trust the error. The log row is taken back only when the member is
    // verifiably still there: it is the one record of who deleted them.
    const still = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
    if (still.error) {
      redirect(
        `/team?error=${encodeURIComponent(
          `The delete of ${target.full_name} may not have finished (${failure}). Reload the team list to check.`,
        )}`,
      );
    }
    if (still.data) {
      // Nothing was deleted: the log must not say otherwise.
      const rollback = await admin.from("deleted_records").delete().eq("id", logged.data.id);
      redirect(
        `/team?error=${encodeURIComponent(
          `Could not delete ${target.full_name}: ${failure}${
            rollback.error
              ? ` (its deletion-log entry could not be removed: ${rollback.error.message})`
              : ""
          }`,
        )}`,
      );
    }
    // Gone: the delete went through after all, so the log row stays.
  }

  // The cascade that removed the profile ran as the service role, so the
  // database logged it without a person: this names who did it.
  await logAuditEvent({
    actorId: me.id,
    action: "team.member_deleted",
    table: "profiles",
    recordId: target.id,
    label: target.full_name,
    detail: { roles: target.roles },
  });

  revalidatePath("/team");
  revalidatePath("/work-orders/duplicates");
  redirect(
    withFlash(
      "/team",
      `${target.full_name} (${heldRolesLabel(target.roles)}) was deleted.`,
    ),
  );
}
