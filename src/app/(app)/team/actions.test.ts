import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "@/lib/types";

// redirect() throws in Next; emulate that so the target can be asserted.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  assertLiveSession: vi.fn(),
  requireAdmin: vi.fn(),
  requireDeleter: vi.fn(),
  requireSuperAdmin: vi.fn(),
}));
const adminClient = vi.hoisted(() => ({
  auth: { admin: { deleteUser: vi.fn(), createUser: vi.fn(), updateUserById: vi.fn() } },
  from: vi.fn(),
  rpc: vi.fn(),
}));
const createAdminClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));
vi.mock("@/server/data/profiles.repository", () => ({
  profilesRepository: {
    byId: vi.fn(),
    accounts: vi.fn(),
    adminCount: vi.fn(),
    ownedWorkCount: vi.fn(),
    updateMember: vi.fn(),
  },
}));

import { revalidatePath } from "next/cache";
import { MIN_PASSWORD_LENGTH } from "@/lib/constants";
import { assertLiveSession, requireAdmin, requireDeleter } from "@/lib/auth";
import { profilesRepository } from "@/server/data";
import { createTeamMember, deleteTeamMember, updateTeamMember, updateUserRoles } from "./actions";

const profiles = vi.mocked(profilesRepository);

const ADMIN = { id: "admin-1", role: "admin", roles: ["admin"], full_name: "BSS Admin" } as Profile;
const SUPERADMIN = {
  id: "super-1",
  role: "superadmin",
  roles: ["superadmin"],
  full_name: "Boss",
} as Profile;
/** Priya never logged a work order — she only joined Rahul's sale. */
const PRIYA = {
  id: "priya-1",
  role: "coordinator",
  roles: ["coordinator"],
  full_name: "Priya Suresh",
} as Profile;

const NOTHING = { workOrders: 0, projects: 0, activeTickets: 0 };
const SHARES_ONE_SALE = { workOrders: 1, projects: 1, activeTickets: 0 };

/** Every write the action makes to `profiles`: (patch, column, value). */
const profileWrite = vi.hoisted(() => vi.fn());

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN);
  vi.mocked(requireDeleter).mockResolvedValue(SUPERADMIN);
  vi.mocked(assertLiveSession).mockResolvedValue(undefined);
  profiles.byId.mockResolvedValue(PRIYA);
  profiles.adminCount.mockResolvedValue(2);
  profiles.ownedWorkCount.mockResolvedValue(NOTHING);
  profiles.updateMember.mockResolvedValue({ error: null });
  adminClient.auth.admin.deleteUser.mockResolvedValue({ error: null });
  adminClient.auth.admin.updateUserById.mockResolvedValue({ error: null });
  adminClient.auth.admin.createUser.mockResolvedValue({ data: { user: { id: "new-1" } }, error: null });
  createAdminClient.mockReturnValue(adminClient);
  // Profile edits go through team_update_profile (so the audit log names the
  // admin); the audit events are best-effort calls to log_audit_event.
  adminClient.rpc.mockImplementation(async (name: string, args: { p_patch?: unknown; p_id?: string }) =>
    name === "team_update_profile" ? profileWrite(args.p_patch, "id", args.p_id) : { error: null },
  );
  profileWrite.mockResolvedValue({ error: null });
  profiles.accounts.mockResolvedValue({ accounts: DIRECTORY, error: null });
});

// --- the service role's extra check -----------------------------------------------

describe("the actions that use the service role ask the Auth server about the session", () => {
  // Their writes bypass RLS, so the app's check is the only one: a session
  // signed out elsewhere must not pass on a locally valid token.
  const SIGNED_OUT = new Error("REDIRECT:/login");

  it("createTeamMember: checks the guard's own session, and creates nothing when it is not live", async () => {
    const data = form({ full_name: "Faisal Hameed", email: "faisal@bsssolar.in", password: "a-long-enough-secret" });
    data.append("roles", "coordinator");
    vi.mocked(assertLiveSession).mockRejectedValueOnce(SIGNED_OUT);
    await expect(createTeamMember(data)).rejects.toThrow("REDIRECT:/login");
    expect(assertLiveSession).toHaveBeenCalledWith(ADMIN.id);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(adminClient.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("updateTeamMember: checks the guard's own session, and changes nothing when it is not live", async () => {
    vi.mocked(assertLiveSession).mockRejectedValueOnce(SIGNED_OUT);
    await expect(
      updateTeamMember(null, form({ id: "priya-1", password: "a-brand-new-secret" })),
    ).rejects.toThrow("REDIRECT:/login");
    expect(assertLiveSession).toHaveBeenCalledWith(ADMIN.id);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(profileWrite).not.toHaveBeenCalled();
  });

  it("deleteTeamMember: checks the guard's own session, and deletes nothing when it is not live", async () => {
    vi.mocked(assertLiveSession).mockRejectedValueOnce(SIGNED_OUT);
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow("REDIRECT:/login");
    expect(assertLiveSession).toHaveBeenCalledWith(SUPERADMIN.id);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(adminClient.auth.admin.deleteUser).not.toHaveBeenCalled();
  });

  it("updateUserRoles writes with the admin's own session (the database rules), so it needs no extra check", async () => {
    await updateUserRoles("priya-1", ["coordinator", "service_engineer"]);
    expect(assertLiveSession).not.toHaveBeenCalled();
  });

  it("the check runs once per act, after the role guard", async () => {
    const data = form({ full_name: "Faisal Hameed", email: "faisal@bsssolar.in", password: "a-long-enough-secret" });
    data.append("roles", "coordinator");
    await expect(createTeamMember(data)).rejects.toThrow(/^REDIRECT:\/team\?flash=/);
    expect(assertLiveSession).toHaveBeenCalledTimes(1);
    expect(vi.mocked(requireAdmin).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(assertLiveSession).mock.invocationCallOrder[0],
    );
  });
});

// --- createTeamMember --------------------------------------------------------------

describe("createTeamMember", () => {
  /** The /team/new form, with the roles ticked. */
  function newMember(roles: string[], fields: Record<string, string> = {}): FormData {
    const data = form({
      full_name: "Faisal Hameed",
      email: "faisal@bsssolar.in",
      password: "a-long-enough-secret",
      ...fields,
    });
    for (const role of roles) data.append("roles", role);
    return data;
  }
  const refused = (message: string) => ({ ok: false, error: message });
  const ADDED = `REDIRECT:/team?flash=${encodeURIComponent("Team member added.")}`;

  it("creates the account with the service role and writes the roles with the admin's own session", async () => {
    await expect(
      createTeamMember(newMember(["service_engineer", "coordinator"], { phone: "9847000010" })),
    ).rejects.toThrow(ADDED);
    expect(adminClient.auth.admin.createUser).toHaveBeenCalledWith({
      email: "faisal@bsssolar.in",
      password: "a-long-enough-secret",
      email_confirm: true,
      user_metadata: { full_name: "Faisal Hameed" },
      // Marked as made by the office (release N of the sign-up gate).
      app_metadata: { bss_staff: true },
    });
    expect(profiles.updateMember).toHaveBeenCalledWith("new-1", {
      phone: "9847000010",
      roles: ["coordinator", "service_engineer"],
    });
    // The service role never writes the profile: the database's guard rules on the roles.
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("writes nothing more for a plain coordinator with no phone (the account starts as one)", async () => {
    await expect(createTeamMember(newMember(["coordinator"]))).rejects.toThrow(ADDED);
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("makes an admin, who holds that role alone", async () => {
    await expect(createTeamMember(newMember(["admin"]))).rejects.toThrow(ADDED);
    expect(profiles.updateMember).toHaveBeenCalledWith("new-1", { roles: ["admin"] });
  });

  it("still takes the single role a page loaded before the change posts", async () => {
    await expect(createTeamMember(newMember([], { role: "supervisor" }))).rejects.toThrow(ADDED);
    expect(profiles.updateMember).toHaveBeenCalledWith("new-1", { roles: ["supervisor"] });
  });

  it.each([
    ["no role", [], "Choose at least one role."],
    ["Admin with another role", ["admin", "coordinator"], "Admin is held on its own — untick the other roles, or untick Admin."],
    ["the Super Admin seat", ["superadmin"], "The Super Admin role cannot be changed here. It is set directly on the database."],
    ["an unknown role", ["owner"], "Invalid role."],
  ])("refuses %s before creating anything", async (_what, roles, message) => {
    await expect(createTeamMember(newMember(roles))).resolves.toEqual(refused(message));
    expect(adminClient.auth.admin.createUser).not.toHaveBeenCalled();
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("refuses a short password before creating anything", async () => {
    await expect(createTeamMember(newMember(["coordinator"], { password: "short" }))).resolves.toEqual(
      refused(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`),
    );
    expect(adminClient.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("removes the new account again when the roles are refused, so the e-mail can be reused", async () => {
    profiles.updateMember.mockResolvedValue({ error: "Only an administrator can change a user role" });
    await expect(createTeamMember(newMember(["service_engineer"]))).resolves.toEqual(
      refused("Could not add the member: Only an administrator can change a user role"),
    );
    expect(adminClient.auth.admin.deleteUser).toHaveBeenCalledWith("new-1");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports Auth's refusal and writes no profile", async () => {
    adminClient.auth.admin.createUser.mockResolvedValue({
      data: { user: null },
      error: { message: "A user with this email address has already been registered" },
    });
    await expect(createTeamMember(newMember(["coordinator", "supervisor"]))).resolves.toEqual(
      refused("A user with this email address has already been registered"),
    );
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("is for the office only: a refused guard creates nothing", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(createTeamMember(newMember(["coordinator"]))).rejects.toThrow("REDIRECT:/work-orders");
    expect(adminClient.auth.admin.createUser).not.toHaveBeenCalled();
  });
});

// --- updateUserRoles ---------------------------------------------------------------

describe("updateUserRoles", () => {
  const SAVED = { ok: true, data: undefined };

  it("makes a coordinator with no sales an engineer", async () => {
    await expect(updateUserRoles("priya-1", ["service_engineer"])).resolves.toEqual(SAVED);
    expect(profiles.updateMember).toHaveBeenCalledWith("priya-1", { roles: ["service_engineer"] });
    expect(revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("gives a coordinator more roles, written in rank order", async () => {
    await expect(
      updateUserRoles("priya-1", ["service_engineer", "coordinator", "supervisor"]),
    ).resolves.toEqual(SAVED);
    expect(profiles.updateMember).toHaveBeenCalledWith("priya-1", {
      roles: ["coordinator", "supervisor", "service_engineer"],
    });
  });

  it("lets a coordinator who shares a sale also become an engineer, keeping Coordinator", async () => {
    profiles.ownedWorkCount.mockResolvedValue(SHARES_ONE_SALE);
    await expect(updateUserRoles("priya-1", ["coordinator", "service_engineer"])).resolves.toEqual(SAVED);
  });

  it("will not take Coordinator from a member of a shared sale, and says how to fix it", async () => {
    profiles.ownedWorkCount.mockResolvedValue(SHARES_ONE_SALE);
    await expect(updateUserRoles("priya-1", ["service_engineer"])).resolves.toEqual({
      ok: false,
      error:
        "Priya Suresh owns or shares 1 work order and 1 project. Only coordinators and admins can own sales work — keep Coordinator, or take them off those sales first.",
    });
    expect(profiles.ownedWorkCount).toHaveBeenCalledWith("priya-1");
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("will not take Service Engineer from someone with open tickets", async () => {
    profiles.byId.mockResolvedValue({
      ...PRIYA,
      role: "service_engineer",
      roles: ["coordinator", "service_engineer"],
    } as Profile);
    profiles.ownedWorkCount.mockResolvedValue({ ...NOTHING, activeTickets: 2 });
    await expect(updateUserRoles("priya-1", ["coordinator"])).resolves.toEqual({
      ok: false,
      error:
        "Priya Suresh still has 2 open service tickets. Only service engineers and supervisors can hold tickets — keep Service Engineer or Supervisor, or reassign them first.",
    });
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("lets a member of a shared sale move between the roles that may own one", async () => {
    profiles.ownedWorkCount.mockResolvedValue(SHARES_ONE_SALE);
    await expect(updateUserRoles("priya-1", ["admin"])).resolves.toEqual(SAVED);
    expect(profiles.updateMember).toHaveBeenCalledWith("priya-1", { roles: ["admin"] });
  });

  it("writes nothing when the roles held are unchanged", async () => {
    await expect(updateUserRoles("priya-1", ["coordinator"])).resolves.toEqual(SAVED);
    expect(profiles.ownedWorkCount).not.toHaveBeenCalled();
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it.each([
    ["no role", [], "Choose at least one role."],
    ["Admin with another role", ["admin", "service_engineer"], "Admin is held on its own — untick the other roles, or untick Admin."],
    ["an unknown role", ["owner"], "Invalid role."],
  ])("refuses %s without reading the member", async (_what, roles, error) => {
    await expect(updateUserRoles("priya-1", roles)).resolves.toEqual({ ok: false, error });
    expect(profiles.byId).not.toHaveBeenCalled();
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("never lets anyone change their own roles", async () => {
    await expect(updateUserRoles("admin-1", ["coordinator"])).resolves.toEqual({
      ok: false,
      error: "You cannot change your own roles.",
    });
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("refuses a member whose roles could not be read rather than guess", async () => {
    profiles.byId.mockResolvedValue({ ...PRIYA, roles: [] } as unknown as Profile);
    await expect(updateUserRoles("priya-1", ["service_engineer"])).resolves.toEqual({
      ok: false,
      error: "This member's roles could not be read. Reload the page and try again.",
    });
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("reports the database's refusal as it is", async () => {
    profiles.updateMember.mockResolvedValue({ error: "Only an administrator can change a user role" });
    await expect(updateUserRoles("priya-1", ["supervisor"])).resolves.toEqual({
      ok: false,
      error: "Only an administrator can change a user role",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  describe("an admin's role", () => {
    const MEERA_ADMIN = {
      id: "admin-2",
      role: "admin",
      roles: ["admin"],
      full_name: "Meera Pillai",
    } as Profile;

    beforeEach(() => {
      profiles.byId.mockResolvedValue(MEERA_ADMIN);
    });

    it.each([["coordinator"], ["service_engineer"], ["coordinator", "supervisor"]])(
      "is not another admin's to change (to %s): demote-then-delete is closed",
      async (...to) => {
        await expect(updateUserRoles("admin-2", to)).resolves.toEqual({
          ok: false,
          error: "Only the Super Admin can change an admin's role.",
        });
        expect(profiles.updateMember).not.toHaveBeenCalled();
      },
    );

    it("is refused even though the Super Admin keeps the office staffed", async () => {
      // Two office accounts besides the target, so the last-admin rule would allow it.
      profiles.adminCount.mockResolvedValue(3);
      await expect(updateUserRoles("admin-2", ["coordinator"])).resolves.toMatchObject({ ok: false });
      expect(profiles.updateMember).not.toHaveBeenCalled();
    });

    it("is the Super Admin's to change, into several field roles too", async () => {
      vi.mocked(requireAdmin).mockResolvedValue(SUPERADMIN);
      await expect(updateUserRoles("admin-2", ["coordinator", "service_engineer"])).resolves.toEqual(SAVED);
      expect(profiles.updateMember).toHaveBeenCalledWith("admin-2", {
        roles: ["coordinator", "service_engineer"],
      });
    });

    it("never leaves the office without an administrator", async () => {
      vi.mocked(requireAdmin).mockResolvedValue(SUPERADMIN);
      profiles.adminCount.mockResolvedValue(1);
      await expect(updateUserRoles("admin-2", ["coordinator"])).resolves.toEqual({
        ok: false,
        error: "At least one administrator is required.",
      });
    });

    it("judges by the roles the database holds now", async () => {
      // Priya was promoted since the page loaded: she is an admin now.
      profiles.byId.mockResolvedValue({ ...PRIYA, role: "admin", roles: ["admin"] } as Profile);
      await expect(updateUserRoles("priya-1", ["service_engineer"])).resolves.toEqual({
        ok: false,
        error: "Only the Super Admin can change an admin's role.",
      });
      expect(profiles.updateMember).not.toHaveBeenCalled();
    });
  });

  it("judges a member who works in a field role by every role they hold", async () => {
    // Faisal is out on a ticket: he works as an engineer but also coordinates.
    profiles.byId.mockResolvedValue({
      id: "faisal-1",
      role: "service_engineer",
      roles: ["coordinator", "service_engineer"],
      full_name: "Faisal Hameed",
    } as Profile);
    await expect(updateUserRoles("faisal-1", ["coordinator", "supervisor", "service_engineer"])).resolves.toEqual(
      SAVED,
    );
  });

  it("keeps the Super Admin seat immutable, whoever asks", async () => {
    profiles.byId.mockResolvedValue(SUPERADMIN);
    await expect(updateUserRoles("super-1", ["admin"])).resolves.toEqual({
      ok: false,
      error: "The Super Admin role cannot be changed here. It is set directly on the database.",
    });
    profiles.byId.mockResolvedValue(PRIYA);
    vi.mocked(requireAdmin).mockResolvedValue(SUPERADMIN);
    await expect(updateUserRoles("priya-1", ["superadmin"])).resolves.toEqual({
      ok: false,
      error: "The Super Admin role cannot be changed here. It is set directly on the database.",
    });
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });

  it("refuses a viewer who is not office even if the guard let them through", async () => {
    vi.mocked(requireAdmin).mockResolvedValue({
      id: "coord-9",
      role: "coordinator",
      roles: ["coordinator"],
      full_name: "Sneha Das",
    } as Profile);
    await expect(updateUserRoles("priya-1", ["service_engineer"])).resolves.toEqual({
      ok: false,
      error: "Only office staff can change roles.",
    });
    expect(profiles.updateMember).not.toHaveBeenCalled();
  });
});

describe("deleteTeamMember", () => {
  /** What reaches the deletion log: (row, returned columns) and (column, value). */
  const logInsert = vi.fn();
  const logDelete = vi.fn();
  /** The check, after Auth reports an error, of whether the member is still there. */
  const profileLookup = vi.fn();
  const ENGINEER = {
    id: "eng-1",
    role: "service_engineer",
    roles: ["service_engineer"],
    full_name: "Vineeth Nair",
  } as Profile;
  const OTHER_ADMIN = {
    id: "admin-2",
    role: "admin",
    roles: ["admin"],
    full_name: "Meera Pillai",
  } as Profile;
  const SEAT = { id: "super-1", role: "superadmin", roles: ["superadmin"], full_name: "Boss" } as Profile;
  /** Priya as the database has her, every column. */
  const PRIYA_ROW = {
    ...PRIYA,
    phone: "9847000003",
    created_at: "2026-06-01T04:30:00+00:00",
  } as Profile;

  const refused = (message: string) => `REDIRECT:/team?error=${encodeURIComponent(message)}`;

  function expectNothingDeleted() {
    expect(logInsert).not.toHaveBeenCalled();
    expect(adminClient.auth.admin.deleteUser).not.toHaveBeenCalled();
  }

  beforeEach(() => {
    profiles.byId.mockResolvedValue(PRIYA_ROW);
    logInsert.mockReset().mockResolvedValue({ data: { id: 77 }, error: null });
    logDelete.mockReset().mockResolvedValue({ error: null });
    // By default the member is still there (Auth's error was a real refusal).
    profileLookup.mockReset().mockResolvedValue({ data: { id: "priya-1" }, error: null });
    adminClient.from.mockImplementation((table: string) => {
      if (table === "profiles") {
        return {
          select: (columns: string) => ({
            eq: (column: string, value: unknown) => ({
              maybeSingle: () => profileLookup(columns, column, value),
            }),
          }),
        };
      }
      if (table !== "deleted_records") throw new Error(`unexpected table ${table}`);
      return {
        insert: (row: unknown) => ({
          select: (columns: string) => ({ single: () => logInsert(row, columns) }),
        }),
        delete: () => ({ eq: (column: string, value: unknown) => logDelete(column, value) }),
      };
    });
  });

  it("is for deleters only: a refused guard reads and deletes nothing", async () => {
    vi.mocked(requireDeleter).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      "REDIRECT:/work-orders",
    );
    expect(profiles.byId).not.toHaveBeenCalled();
    expectNothingDeleted();
  });

  it.each([
    ["an admin", ADMIN],
    ["the Super Admin", SUPERADMIN],
  ])("lets %s delete a coordinator, logging who did it first", async (_who, me) => {
    vi.mocked(requireDeleter).mockResolvedValue(me);
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      `REDIRECT:/team?flash=${encodeURIComponent("Priya Suresh (Coordinator) was deleted.")}`,
    );
    expect(adminClient.from).toHaveBeenCalledWith("deleted_records");
    expect(logInsert).toHaveBeenCalledWith(
      {
        table_name: "profiles",
        record_id: "priya-1",
        snapshot: {
          id: "priya-1",
          full_name: "Priya Suresh",
          phone: "9847000003",
          role: "coordinator",
          roles: ["coordinator"],
          created_at: "2026-06-01T04:30:00+00:00",
        },
        deleted_by: me.id,
        deleted_by_name: me.full_name,
      },
      "id",
    );
    expect(adminClient.auth.admin.deleteUser).toHaveBeenCalledWith("priya-1");
    // Logged before the account goes, so a delete is never unrecorded.
    expect(logInsert.mock.invocationCallOrder[0]).toBeLessThan(
      adminClient.auth.admin.deleteUser.mock.invocationCallOrder[0],
    );
    expect(logDelete).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/team");
  });

  it("names every role a deleted member held", async () => {
    vi.mocked(requireDeleter).mockResolvedValue(ADMIN);
    profiles.byId.mockResolvedValue({
      id: "faisal-1",
      role: "service_engineer",
      roles: ["coordinator", "service_engineer"],
      full_name: "Faisal Hameed",
    } as Profile);
    await expect(deleteTeamMember(form({ user_id: "faisal-1" }))).rejects.toThrow(
      `REDIRECT:/team?flash=${encodeURIComponent("Faisal Hameed (Coordinator and Service Engineer) was deleted.")}`,
    );
    expect(logInsert.mock.calls[0][0]).toMatchObject({
      snapshot: { role: "service_engineer", roles: ["coordinator", "service_engineer"] },
    });
  });

  it("never lets an admin delete a member who holds the admin role, whatever they work as", async () => {
    vi.mocked(requireDeleter).mockResolvedValue(ADMIN);
    profiles.byId.mockResolvedValue({ ...OTHER_ADMIN, role: "coordinator" } as Profile);
    await expect(deleteTeamMember(form({ user_id: "admin-2" }))).rejects.toThrow(
      refused("Only the Super Admin can delete an admin."),
    );
    expectNothingDeleted();
  });

  it("lets an admin delete a service engineer", async () => {
    vi.mocked(requireDeleter).mockResolvedValue(ADMIN);
    profiles.byId.mockResolvedValue(ENGINEER);
    await expect(deleteTeamMember(form({ user_id: "eng-1" }))).rejects.toThrow(
      /^REDIRECT:\/team\?flash=/,
    );
    expect(adminClient.auth.admin.deleteUser).toHaveBeenCalledWith("eng-1");
  });

  it("never lets an admin delete another admin", async () => {
    vi.mocked(requireDeleter).mockResolvedValue(ADMIN);
    profiles.byId.mockResolvedValue(OTHER_ADMIN);
    await expect(deleteTeamMember(form({ user_id: "admin-2" }))).rejects.toThrow(
      refused("Only the Super Admin can delete an admin."),
    );
    expectNothingDeleted();
    expect(profiles.ownedWorkCount).not.toHaveBeenCalled();
  });

  it("lets the Super Admin delete an admin", async () => {
    profiles.byId.mockResolvedValue(OTHER_ADMIN);
    await expect(deleteTeamMember(form({ user_id: "admin-2" }))).rejects.toThrow(
      `REDIRECT:/team?flash=${encodeURIComponent("Meera Pillai (Admin) was deleted.")}`,
    );
    expect(adminClient.auth.admin.deleteUser).toHaveBeenCalledWith("admin-2");
  });

  it.each([
    ["an admin", ADMIN],
    ["the Super Admin", SUPERADMIN],
  ])("never lets %s delete their own account", async (_who, me) => {
    vi.mocked(requireDeleter).mockResolvedValue(me);
    profiles.byId.mockResolvedValue(me);
    await expect(deleteTeamMember(form({ user_id: me.id }))).rejects.toThrow(
      refused("You cannot delete your own account."),
    );
    expectNothingDeleted();
  });

  it.each([
    ["an admin", ADMIN],
    ["the Super Admin (as another account)", { ...SUPERADMIN, id: "super-2" } as Profile],
  ])("never lets %s delete the Super Admin", async (_who, me) => {
    vi.mocked(requireDeleter).mockResolvedValue(me);
    profiles.byId.mockResolvedValue(SEAT);
    await expect(deleteTeamMember(form({ user_id: "super-1" }))).rejects.toThrow(
      refused("The Super Admin account cannot be deleted here."),
    );
    expectNothingDeleted();
  });

  it("says so when the member is already gone", async () => {
    profiles.byId.mockResolvedValue(null);
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      refused("That team member no longer exists."),
    );
    expectNothingDeleted();
  });

  it("deletes nothing when the delete cannot be logged", async () => {
    logInsert.mockResolvedValue({ data: null, error: { message: "permission denied" } });
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      refused(
        "Could not delete Priya Suresh: the delete could not be logged (permission denied).",
      ),
    );
    expect(adminClient.auth.admin.deleteUser).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("takes the log row back when the account could not be deleted", async () => {
    adminClient.auth.admin.deleteUser.mockResolvedValue({
      error: { message: "Database error deleting user" },
    });
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      refused("Could not delete Priya Suresh: Database error deleting user"),
    );
    // Only after checking, with the service role, that she is still there.
    expect(profileLookup).toHaveBeenCalledWith("id", "id", "priya-1");
    expect(logDelete).toHaveBeenCalledWith("id", 77);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("does not look the member up again when the delete simply worked", async () => {
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      /^REDIRECT:\/team\?flash=/,
    );
    expect(profileLookup).not.toHaveBeenCalled();
  });

  it("says so when the log row could not be taken back either", async () => {
    adminClient.auth.admin.deleteUser.mockResolvedValue({
      error: { message: "Database error deleting user" },
    });
    logDelete.mockResolvedValue({ error: { message: "connection lost" } });
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      refused(
        "Could not delete Priya Suresh: Database error deleting user (its deletion-log entry could not be removed: connection lost)",
      ),
    );
  });

  it.each([
    ["answers with an error", () => ({ error: { message: "Gateway Timeout", status: 504 } })],
    [
      "throws",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])(
    "keeps the log row and reports the delete when Auth %s but the member is gone",
    async (_what, reply) => {
      // The delete went through; only its answer was lost.
      adminClient.auth.admin.deleteUser.mockImplementation(async () => reply());
      profileLookup.mockResolvedValue({ data: null, error: null });
      await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
        `REDIRECT:/team?flash=${encodeURIComponent("Priya Suresh (Coordinator) was deleted.")}`,
      );
      expect(logDelete).not.toHaveBeenCalled();
      expect(revalidatePath).toHaveBeenCalledWith("/team");
      expect(revalidatePath).toHaveBeenCalledWith("/work-orders/duplicates");
    },
  );

  it("keeps the log row and says the outcome is unknown when the member cannot be looked up", async () => {
    adminClient.auth.admin.deleteUser.mockResolvedValue({
      error: { message: "Gateway Timeout", status: 504 },
    });
    profileLookup.mockResolvedValue({ data: null, error: { message: "connection refused" } });
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      refused(
        "The delete of Priya Suresh may not have finished (Gateway Timeout). Reload the team list to check.",
      ),
    );
    expect(logDelete).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("will not delete a member who only shares a sale, and says how to fix it", async () => {
    profiles.ownedWorkCount.mockResolvedValue(SHARES_ONE_SALE);
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      `REDIRECT:/team?error=${encodeURIComponent(
        "Priya Suresh still owns or shares 1 work order and 1 project. Take them off those sales (Change coordinators on each work order) or delete that business first.",
      )}`,
    );
    expectNothingDeleted();
  });

  it("deletes a member with nothing attached", async () => {
    await expect(deleteTeamMember(form({ user_id: "priya-1" }))).rejects.toThrow(
      /^REDIRECT:\/team\?flash=/,
    );
    expect(adminClient.auth.admin.deleteUser).toHaveBeenCalledWith("priya-1");
  });
});

// --- updateTeamMember ------------------------------------------------------------

/** Created with a placeholder e-mail and no usable password; the name is misspelled. */
const RAVEE = {
  id: "ravee-1",
  role: "coordinator",
  roles: ["coordinator"],
  full_name: "Ravee Kumar",
  phone: "9048001332",
} as Profile;
/** Another admin: the viewer may fix their name, but not their login. */
const MEERA = {
  id: "admin-2",
  role: "admin",
  roles: ["admin"],
  full_name: "Meera Pillai",
  phone: null,
} as Profile;
const BOSS = {
  id: "super-1",
  role: "superadmin",
  roles: ["superadmin"],
  full_name: "Boss",
  phone: null,
} as Profile;

const DIRECTORY = [
  { id: "ravee-1", fullName: "Ravee Kumar", email: "ravi@bsssolar.invalid", role: "coordinator" as const },
  { id: "priya-1", fullName: "Priya Suresh", email: "priya@bsssolar.test", role: "coordinator" as const },
  { id: "admin-1", fullName: "BSS Admin", email: "admin@bsssolar.test", role: "admin" as const },
  { id: "admin-2", fullName: "Meera Pillai", email: "meera@bsssolar.test", role: "admin" as const },
  { id: "super-1", fullName: "Boss", email: "super@bsssolar.test", role: "superadmin" as const },
];

const NEW_PASSWORD = "a-brand-new-secret";

/** The edit dialog's form for `id`. */
function edit(id: string, fields: Record<string, string> = {}): FormData {
  return form({ id, ...fields });
}

/** Nothing reached the database, Auth or the caches. */
function expectNothingWritten() {
  expect(profileWrite).not.toHaveBeenCalled();
  expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
}

/** What the office is told after resetting someone's password. */
const signedOut = (name: string) => ({
  ok: true,
  data: {
    message: `Saved. ${name} is signed out on every device and must sign in again with the new password.`,
  },
});

describe("updateTeamMember", () => {
  beforeEach(() => {
    profiles.byId.mockResolvedValue(RAVEE);
  });

  describe("fixing a coordinator", () => {
    it("renames them: the profile first, then the name Auth keeps, and says Saved.", async () => {
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({ ok: true, data: { message: "Saved." } });

      expect(profileWrite).toHaveBeenCalledTimes(1);
      expect(profileWrite).toHaveBeenCalledWith({ full_name: "Ravi Kumar" }, "id", "ravee-1");
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith("ravee-1", {
        user_metadata: { full_name: "Ravi Kumar" },
      });
      // Profile before Auth, so a refusal from Auth can still undo it.
      expect(profileWrite.mock.invocationCallOrder[0]).toBeLessThan(
        adminClient.auth.admin.updateUserById.mock.invocationCallOrder[0],
      );
    });

    it("refreshes everywhere the name shows: team, work orders, projects, dashboard", async () => {
      await updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" }));
      const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
      expect(paths).toEqual(expect.arrayContaining(["/team", "/work-orders", "/projects", "/"]));
    });

    it("gives a placeholder account a real e-mail and a password, confirmed so nobody is mailed", async () => {
      await expect(
        updateTeamMember(
          null,
          edit("ravee-1", { email: "Ravi@BSSSolar.in", password: NEW_PASSWORD }),
        ),
      ).resolves.toEqual(signedOut("Ravee Kumar"));

      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith("ravee-1", {
        email: "ravi@bsssolar.in",
        email_confirm: true,
        password: NEW_PASSWORD,
      });
      // The profile has nothing to change, so it is not written.
      expect(profileWrite).not.toHaveBeenCalled();
    });

    it("changes just the phone without touching Auth", async () => {
      await updateTeamMember(null, edit("ravee-1", { phone: "9847012345" }));
      expect(profileWrite).toHaveBeenCalledWith({ phone: "9847012345" }, "id", "ravee-1");
      expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
    });

    it("clears a phone that is emptied", async () => {
      await updateTeamMember(null, edit("ravee-1", { phone: "" }));
      expect(profileWrite).toHaveBeenCalledWith({ phone: null }, "id", "ravee-1");
    });

    it("sends a form that repeats the current values as no change at all", async () => {
      await expect(
        updateTeamMember(
          null,
          edit("ravee-1", {
            full_name: "Ravee Kumar",
            phone: "9048001332",
            email: "ravi@bsssolar.invalid",
            password: "",
          }),
        ),
      ).resolves.toEqual({ ok: true, data: { message: "No changes to save." } });
      expectNothingWritten();
    });

    it("never writes a role, whatever the form says", async () => {
      await updateTeamMember(
        null,
        edit("ravee-1", { full_name: "Ravi Kumar", role: "superadmin" }),
      );
      expect(JSON.stringify(profileWrite.mock.calls)).not.toMatch(/role|superadmin/);
      expect(JSON.stringify(adminClient.auth.admin.updateUserById.mock.calls)).not.toMatch(
        /role|superadmin/,
      );
    });

    it("sends Auth one call with only what changed, so nobody's session is touched", async () => {
      // No sign-out, no ban, no session refresh: just the new e-mail, confirmed.
      await updateTeamMember(null, edit("ravee-1", { email: "ravi@bsssolar.in" }));
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledTimes(1);
      const [, attributes] = adminClient.auth.admin.updateUserById.mock.calls[0];
      expect(Object.keys(attributes).sort()).toEqual(["email", "email_confirm"]);
      expect(adminClient.auth.admin.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe("who may edit whom", () => {
    it("lets an admin fix another admin's name and phone", async () => {
      profiles.byId.mockResolvedValue(MEERA);
      await expect(
        updateTeamMember(null, edit("admin-2", { full_name: "Meera Pillay", phone: "9847000000" })),
      ).resolves.toEqual({ ok: true, data: { message: "Saved." } });
      expect(profileWrite).toHaveBeenCalledWith(
        { full_name: "Meera Pillay", phone: "9847000000" },
        "id",
        "admin-2",
      );
    });

    it.each([
      ["e-mail", { email: "meera@elsewhere.in" }],
      ["password", { password: NEW_PASSWORD }],
    ])("refuses an admin changing another admin's %s, and writes nothing", async (_f, fields) => {
      profiles.byId.mockResolvedValue(MEERA);
      await expect(updateTeamMember(null, edit("admin-2", fields))).resolves.toEqual({
        ok: false,
        error: "Only the Super Admin can change another admin's e-mail or password.",
      });
      expectNothingWritten();
    });

    it("refuses the whole edit when a forbidden change rides along with a permitted one", async () => {
      profiles.byId.mockResolvedValue(MEERA);
      await expect(
        updateTeamMember(null, edit("admin-2", { full_name: "Meera Pillay", email: "meera@elsewhere.in" })),
      ).resolves.toMatchObject({ ok: false });
      expectNothingWritten();
    });

    it.each([
      ["name", { full_name: "Not the boss" }],
      ["phone", { phone: "9847000000" }],
      ["e-mail", { email: "boss@elsewhere.in" }],
      ["password", { password: NEW_PASSWORD }],
    ])("refuses an admin changing the Super Admin's %s, and writes nothing", async (_f, fields) => {
      profiles.byId.mockResolvedValue(BOSS);
      await expect(updateTeamMember(null, edit("super-1", fields))).resolves.toEqual({
        ok: false,
        error: "Only the Super Admin can change the Super Admin's details.",
      });
      expectNothingWritten();
    });

    it("lets the Super Admin change an admin's e-mail and password", async () => {
      vi.mocked(requireAdmin).mockResolvedValue(SUPERADMIN);
      profiles.byId.mockResolvedValue(MEERA);
      await expect(
        updateTeamMember(null, edit("admin-2", { email: "meera@bsssolar.in", password: NEW_PASSWORD })),
      ).resolves.toEqual(signedOut("Meera Pillai"));
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith("admin-2", {
        email: "meera@bsssolar.in",
        email_confirm: true,
        password: NEW_PASSWORD,
      });
    });

    it("lets the Super Admin change their own details", async () => {
      vi.mocked(requireAdmin).mockResolvedValue(SUPERADMIN);
      profiles.byId.mockResolvedValue(BOSS);
      await expect(
        updateTeamMember(null, edit("super-1", { full_name: "BSS Boss", email: "boss@bsssolar.in" })),
      ).resolves.toEqual({ ok: true, data: { message: "Saved." } });
    });

    it("lets an admin change their own e-mail and password", async () => {
      profiles.byId.mockResolvedValue(ADMIN);
      await expect(
        updateTeamMember(null, edit("admin-1", { email: "office@bsssolar.in", password: NEW_PASSWORD })),
      ).resolves.toEqual({
        ok: true,
        data: {
          message:
            "Saved. You are now signed out on every device, this one too: sign in again with the new password.",
        },
      });
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith("admin-1", {
        email: "office@bsssolar.in",
        email_confirm: true,
        password: NEW_PASSWORD,
      });
    });

    it("judges by the role the database holds, not the one the form claims", async () => {
      // The form insists Meera is a coordinator; the database says admin.
      profiles.byId.mockResolvedValue(MEERA);
      await expect(
        updateTeamMember(null, edit("admin-2", { role: "coordinator", email: "meera@elsewhere.in" })),
      ).resolves.toMatchObject({ ok: false });
      expectNothingWritten();
    });

    it("lets an admin fix the login of a member who holds several field roles", async () => {
      profiles.byId.mockResolvedValue({
        ...RAVEE,
        role: "service_engineer",
        roles: ["coordinator", "service_engineer"],
      } as Profile);
      await expect(
        updateTeamMember(null, edit("ravee-1", { email: "ravi@bsssolar.in" })),
      ).resolves.toEqual({ ok: true, data: { message: "Saved." } });
    });

    it("refuses an admin's edit of a member whose roles could not be read", async () => {
      profiles.byId.mockResolvedValue({ ...RAVEE, roles: [] } as unknown as Profile);
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({
        ok: false,
        error: "This member's roles could not be read. Reload the page and try again.",
      });
      expectNothingWritten();
    });

    it("refuses a viewer who is not office even if the guard let them through", async () => {
      vi.mocked(requireAdmin).mockResolvedValue({
        id: "coord-9",
        role: "coordinator",
        roles: ["coordinator"],
        full_name: "Sneha Das",
      } as Profile);
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({ ok: false, error: "Only office staff can edit team members." });
      expectNothingWritten();
    });

    it("stops at the guard when the viewer is not signed in as office", async () => {
      vi.mocked(requireAdmin).mockRejectedValue(new Error("REDIRECT:/work-orders"));
      await expect(updateTeamMember(null, edit("ravee-1", { full_name: "Ravi" }))).rejects.toThrow(
        "REDIRECT:/work-orders",
      );
      expect(profiles.byId).not.toHaveBeenCalled();
      expectNothingWritten();
    });
  });

  describe("refusals before anything is written", () => {
    it("says so when the member is gone", async () => {
      profiles.byId.mockResolvedValue(null);
      await expect(updateTeamMember(null, edit("ghost", { full_name: "Ravi Kumar" }))).resolves.toEqual({
        ok: false,
        error: "That team member no longer exists.",
      });
      expectNothingWritten();
    });

    it("refuses a name another account already has, ignoring case and spacing", async () => {
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "  priya   SURESH " })),
      ).resolves.toEqual({
        ok: false,
        error:
          'Another team member is already named "priya SURESH". Names must be unique — the bulk import finds coordinators by name.',
      });
      expectNothingWritten();
    });

    it("refuses an e-mail another account already has", async () => {
      await expect(
        updateTeamMember(null, edit("ravee-1", { email: "Priya@bsssolar.test" })),
      ).resolves.toEqual({
        ok: false,
        error: "priya@bsssolar.test already belongs to another team member.",
      });
      expectNothingWritten();
    });

    it("checks duplicates before the first write, so a duplicate e-mail leaves the new name unsaved", async () => {
      await expect(
        updateTeamMember(
          null,
          edit("ravee-1", { full_name: "Ravi Kumar", email: "priya@bsssolar.test" }),
        ),
      ).resolves.toMatchObject({ ok: false });
      expect(profileWrite).not.toHaveBeenCalled();
    });

    it.each([
      ["a name that is too short", { full_name: "R" }, /name must be 2–80/],
      ["a name that is too long", { full_name: "R".repeat(81) }, /name must be 2–80/],
      ["an e-mail that is not one", { email: "ravi@" }, /valid e-mail/],
      ["an e-mail that is blank", { email: "" }, /valid e-mail/],
      ["a password that is too short", { password: "short" }, /at least 12 characters/],
    ])("refuses %s", async (_what, fields, message) => {
      await expect(updateTeamMember(null, edit("ravee-1", fields))).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(message),
      });
      expectNothingWritten();
    });

    it("refuses, rather than guess, when the team's accounts cannot be read", async () => {
      profiles.accounts.mockResolvedValue({ accounts: [], error: "boom" });
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({
        ok: false,
        error: "Could not check the team's accounts just now — try again.",
      });
      expectNothingWritten();
    });

    it("explains a missing service-role key instead of failing", async () => {
      createAdminClient.mockImplementationOnce(() => {
        throw new Error("SUPABASE_SERVICE_ROLE_KEY is required for admin operations.");
      });
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({
        ok: false,
        error: "SUPABASE_SERVICE_ROLE_KEY is required for admin operations.",
      });
      expectNothingWritten();
    });
  });

  describe("when a write fails", () => {
    it("reports a profile that would not save, and never reaches Auth", async () => {
      profileWrite.mockResolvedValueOnce({ error: { message: "permission denied" } });
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar", email: "ravi@bsssolar.in" })),
      ).resolves.toEqual({ ok: false, error: "Could not save the changes: permission denied" });
      expect(adminClient.auth.admin.updateUserById).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it("puts the profile back when Auth refuses, and says nothing was saved", async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({
        error: { message: "A user with this email address has already been registered", code: "email_exists" },
      });
      await expect(
        updateTeamMember(
          null,
          edit("ravee-1", { full_name: "Ravi Kumar", phone: "9847012345", email: "ravi@bsssolar.in" }),
        ),
      ).resolves.toEqual({
        ok: false,
        error: "ravi@bsssolar.in already belongs to another account. Nothing was saved.",
      });

      // The write, then exactly the columns it changed, back to what they were.
      expect(profileWrite).toHaveBeenCalledTimes(2);
      expect(profileWrite).toHaveBeenNthCalledWith(
        1,
        { full_name: "Ravi Kumar", phone: "9847012345" },
        "id",
        "ravee-1",
      );
      expect(profileWrite).toHaveBeenNthCalledWith(
        2,
        { full_name: "Ravee Kumar", phone: "9048001332" },
        "id",
        "ravee-1",
      );
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it("restores only what it changed", async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({ error: { message: "nope" } });
      await updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" }));
      expect(profileWrite).toHaveBeenNthCalledWith(2, { full_name: "Ravee Kumar" }, "id", "ravee-1");
    });

    it("says so when the profile could not be put back either", async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({
        error: { message: "Database error updating user" },
      });
      profileWrite
        .mockResolvedValueOnce({ error: null })
        .mockResolvedValueOnce({ error: { message: "connection lost" } });
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({
        ok: false,
        error:
          "Could not update the account: Database error updating user. The new name or phone could not be undone — check Ravee Kumar's details.",
      });
    });

    it("rolls the profile back when Auth does not answer at all", async () => {
      adminClient.auth.admin.updateUserById.mockRejectedValue(new TypeError("fetch failed"));
      await expect(
        updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar" })),
      ).resolves.toEqual({
        ok: false,
        error: "The sign-in service did not respond. Nothing was saved.",
      });
      expect(profileWrite).toHaveBeenCalledTimes(2);
      expect(profileWrite).toHaveBeenLastCalledWith({ full_name: "Ravee Kumar" }, "id", "ravee-1");
    });

    it("does not touch the profile when only the sign-in was edited and Auth refuses", async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({
        error: { message: "Password is known to be weak and easily guessable", code: "weak_password" },
      });
      await expect(
        updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD })),
      ).resolves.toEqual({
        ok: false,
        error:
          "Could not update the account: Password is known to be weak and easily guessable. Nothing was saved.",
      });
      expect(profileWrite).not.toHaveBeenCalled();
    });

    it.each([
      ["same_password", "That is already their password — leave the field blank to keep it."],
      ["user_not_found", "That team member no longer exists."],
    ])("explains Auth's %s", async (code, message) => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({ error: { message: "x", code } });
      await expect(
        updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD })),
      ).resolves.toEqual({ ok: false, error: `${message} Nothing was saved.` });
    });
  });

  describe("the sessions after a password reset", () => {
    const calls = (name: string) => adminClient.rpc.mock.calls.filter(([fn]) => fn === name);
    /** What `team.credentials_changed` says. */
    const recorded = () => calls("log_audit_event").at(-1)?.[1].p_detail;
    /** `end_user_sessions` answers with this; everything else as usual. */
    function sessionsAnswer(answer: () => Promise<unknown>) {
      const usual = adminClient.rpc.getMockImplementation()!;
      adminClient.rpc.mockImplementation(async (name: string, args: never) =>
        name === "end_user_sessions" ? answer() : usual(name, args),
      );
    }

    it("are ended once Auth has the new password, and the log says so", async () => {
      await updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD }));
      expect(calls("end_user_sessions")).toEqual([["end_user_sessions", { p_user: "ravee-1" }]]);
      const at = adminClient.rpc.mock.calls.findIndex(([fn]) => fn === "end_user_sessions");
      expect(adminClient.auth.admin.updateUserById.mock.invocationCallOrder[0]).toBeLessThan(
        adminClient.rpc.mock.invocationCallOrder[at],
      );
      expect(recorded()).toEqual({ fields: ["password"], sessions_ended: true });
    });

    it.each([
      ["refuses", async () => ({ error: { message: "permission denied for table sessions" } })],
      ["does not answer", async () => Promise.reject(new Error("fetch failed"))],
    ])("are honestly reported as still open when the database %s", async (_what, answer) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      sessionsAnswer(answer);
      await expect(
        updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD })),
      ).resolves.toEqual({
        ok: true,
        data: {
          warning: true,
          message:
            "The new password is saved, but Ravee Kumar's open sessions could not be ended: a device already signed in may stay signed in. Set another new password to try again.",
        },
      });
      expect(recorded()).toEqual({ fields: ["password"], sessions_ended: false });
      consoleError.mockRestore();
    });

    it("are left alone when the password did not change, or Auth refused it", async () => {
      await updateTeamMember(null, edit("ravee-1", { email: "ravi@bsssolar.in" }));
      expect(recorded()).toEqual({ fields: ["email"] });
      adminClient.auth.admin.updateUserById.mockResolvedValue({ error: { message: "x", code: "same_password" } });
      await updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD }));
      expect(calls("end_user_sessions")).toEqual([]);
    });
  });

  describe("the password", () => {
    let consoles: ReturnType<typeof vi.spyOn>[];

    beforeEach(() => {
      consoles = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation(() => {}),
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function expectNeverSeen(value: unknown) {
      expect(JSON.stringify(value)).not.toContain(NEW_PASSWORD);
      for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
    }

    it("is not in the answer, and nothing is logged, when the edit succeeds", async () => {
      const result = await updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD }));
      expect(result).toEqual(signedOut("Ravee Kumar"));
      expectNeverSeen(result);
      // It reached Auth, and only Auth.
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith(
        "ravee-1",
        expect.objectContaining({ password: NEW_PASSWORD }),
      );
      expect(JSON.stringify(profileWrite.mock.calls)).not.toContain(NEW_PASSWORD);
    });

    it("is not in the answer when it is refused as too short", async () => {
      const result = await updateTeamMember(null, edit("ravee-1", { password: "short-pw" }));
      expect(JSON.stringify(result)).not.toContain("short-pw");
    });

    it("is blotted out of an Auth error that echoes it, and nothing is logged", async () => {
      adminClient.auth.admin.updateUserById.mockResolvedValue({
        error: { message: `Password "${NEW_PASSWORD}" is not allowed` },
      });
      const result = await updateTeamMember(null, edit("ravee-1", { password: NEW_PASSWORD }));
      expect(result).toEqual({
        ok: false,
        error: 'Could not update the account: Password "•••" is not allowed. Nothing was saved.',
      });
      expectNeverSeen(result);
    });

    it("is not in the answer when an admin is refused", async () => {
      profiles.byId.mockResolvedValue(MEERA);
      const result = await updateTeamMember(null, edit("admin-2", { password: NEW_PASSWORD }));
      expect(result).toMatchObject({ ok: false });
      expectNeverSeen(result);
    });

    it("keeps the current one when the field is blank", async () => {
      await updateTeamMember(null, edit("ravee-1", { full_name: "Ravi Kumar", password: "" }));
      expect(adminClient.auth.admin.updateUserById).toHaveBeenCalledWith("ravee-1", {
        user_metadata: { full_name: "Ravi Kumar" },
      });
    });
  });
});

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
