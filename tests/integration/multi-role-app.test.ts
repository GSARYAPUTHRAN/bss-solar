import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clientAs, localConfig, serviceClient, signedInAs, USERS, type Db } from "./helpers";
import { createAccounts, must } from "./fixtures";

/**
 * The app's side of holding several roles, against the real database: the
 * profiles repository the Team page and the switcher use, run with a real
 * signed-in session (the request's own client is swapped in for the cookie
 * one), and the notification store's lists of people.
 *
 * - Roles are written with the admin's OWN session (`updateMember`), so the
 *   database's guard rules on every change — what an admin may do, what only
 *   the Super Admin may, and what nobody may.
 * - A person switches themself (`switchRole`), and a role they do not hold is
 *   told apart from any other failure.
 * - Every "people who can do X" list reads the roles HELD, whatever role the
 *   person is working in now.
 *
 * tests/integration/multi-role.test.ts pins the database rules themselves.
 */
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.current }));

import { profilesRepository } from "@/server/data/profiles.repository";
import { serviceRoleStore } from "@/server/notifications/store";

const svc = serviceClient();
const people = createAccounts(svc);

/** Run the repository as `client`, the way a request signed in as them would. */
function as(client: Db) {
  session.current = client;
  return profilesRepository;
}

async function stored(id: string): Promise<{ role: string; roles: string[] }> {
  return must(
    await svc.from("profiles").select("role, roles").eq("id", id).single(),
    "stored roles",
  ) as { role: string; roles: string[] };
}

let admin: Db;
let superAdmin: Db;

beforeAll(async () => {
  // The app's own service-role store, pointed at the local stack.
  const { url, serviceKey } = localConfig();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
  admin = await signedInAs(USERS.admin);
  superAdmin = await signedInAs(USERS.superadmin);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  session.current = null;
  await people.cleanup();
});

describe("writing roles with the admin's own session", () => {
  it("gives a coordinator another role, and takes the one worked in away to the first left", async () => {
    const member = await people.account("coordinator");
    await expect(
      as(admin).updateMember(member.id, { roles: ["coordinator", "service_engineer"] }),
    ).resolves.toEqual({ error: null });
    expect(await stored(member.id)).toEqual({
      role: "coordinator",
      roles: ["coordinator", "service_engineer"],
    });

    await expect(as(admin).updateMember(member.id, { roles: ["service_engineer"] })).resolves.toEqual({
      error: null,
    });
    expect(await stored(member.id)).toEqual({ role: "service_engineer", roles: ["service_engineer"] });
  });

  it("writes a new member's roles and phone together, as /team/new does after creating the account", async () => {
    const member = await people.account("coordinator");
    await expect(
      as(admin).updateMember(member.id, { roles: ["supervisor", "service_engineer"], phone: "9847000077" }),
    ).resolves.toEqual({ error: null });
    const row = must(
      await svc.from("profiles").select("role, roles, phone").eq("id", member.id).single(),
      "new member",
    );
    expect(row).toEqual({ role: "supervisor", roles: ["supervisor", "service_engineer"], phone: "9847000077" });
  });

  it("lets an admin make a field member an admin", async () => {
    const member = await people.account(["coordinator", "supervisor"]);
    await expect(as(admin).updateMember(member.id, { roles: ["admin"] })).resolves.toEqual({ error: null });
    expect(await stored(member.id)).toEqual({ role: "admin", roles: ["admin"] });
  });

  it("leaves another admin's roles to the Super Admin, saying so", async () => {
    const other = await people.account("admin");
    await expect(as(admin).updateMember(other.id, { roles: ["coordinator"] })).resolves.toEqual({
      error: "Only the Super Admin can change an admin's role",
    });
    expect(await stored(other.id)).toEqual({ role: "admin", roles: ["admin"] });

    await expect(
      as(superAdmin).updateMember(other.id, { roles: ["coordinator", "service_engineer"] }),
    ).resolves.toEqual({ error: null });
    expect(await stored(other.id)).toEqual({ role: "coordinator", roles: ["coordinator", "service_engineer"] });
  });

  it("never lets an admin change their own roles (the admin rule catches it first)", async () => {
    await expect(as(admin).updateMember(USERS.admin.id, { roles: ["coordinator"] })).resolves.toEqual({
      error: "Only the Super Admin can change an admin's role",
    });
    expect(await stored(USERS.admin.id)).toEqual({ role: "admin", roles: ["admin"] });
  });

  it("refuses an admin with a field role alongside (the database's CHECK too)", async () => {
    const member = await people.account("coordinator");
    const { error } = await as(admin).updateMember(member.id, { roles: ["admin", "coordinator"] });
    expect(error).not.toBeNull();
    expect(await stored(member.id)).toEqual({ role: "coordinator", roles: ["coordinator"] });
  });

  it("is refused outright for a coordinator", async () => {
    const member = await people.account("coordinator");
    const coordinator = await signedInAs(USERS.rahul);
    const { error } = await as(coordinator).updateMember(member.id, {
      roles: ["coordinator", "supervisor"],
    });
    expect(error).not.toBeNull();
    expect(await stored(member.id)).toEqual({ role: "coordinator", roles: ["coordinator"] });
  });
});

describe("switching the role worked in", () => {
  it("moves the signed-in person between the roles they hold, and no further", async () => {
    const member = await people.account(["coordinator", "service_engineer"]);
    const them = await clientAs(member.email, member.password);

    await expect(as(them).switchRole("service_engineer")).resolves.toEqual({ error: null, notHeld: false });
    expect((await stored(member.id)).role).toBe("service_engineer");

    await expect(as(them).switchRole("supervisor")).resolves.toEqual({
      error: "You do not hold that role",
      notHeld: true,
    });
    expect((await stored(member.id)).role).toBe("service_engineer");

    await expect(as(them).switchRole("coordinator")).resolves.toEqual({ error: null, notHeld: false });
    expect((await stored(member.id)).role).toBe("coordinator");
  });
});

describe("lists of people read the roles held", () => {
  it("offers a coordinator who is out as an engineer as a sale's owner, and as an engineer", async () => {
    const member = await people.account(["coordinator", "service_engineer"], "service_engineer");
    const owners = await as(admin).coordinators();
    expect(owners.map((p) => p.id)).toContain(member.id);
    const engineers = await as(admin).serviceEngineers();
    expect(engineers.map((p) => p.id)).toContain(member.id);
  });

  it("offers a person working as a coordinator to the engineer pickers when they hold the role", async () => {
    const member = await people.account(["coordinator", "service_engineer"], "coordinator");
    expect((await as(admin).serviceEngineers()).map((p) => p.id)).toContain(member.id);
  });

  it("never offers an engineer-only member as a sale's owner", async () => {
    const member = await people.account("service_engineer");
    expect((await as(admin).coordinators()).map((p) => p.id)).not.toContain(member.id);
  });

  it("filters the Team page by the role held", async () => {
    const member = await people.account(["coordinator", "supervisor"], "coordinator");
    const result = await as(admin).page({
      page: 1,
      pageSize: 100,
      q: member.fullName,
      sort: "full_name",
      dir: "asc",
      filters: { role: "supervisor" },
    });
    expect(result.rows.map((p) => p.id)).toEqual([member.id]);
    expect(result.rows[0]).toMatchObject({ role: "coordinator", roles: ["coordinator", "supervisor"] });

    const notEngineers = await as(admin).page({
      page: 1,
      pageSize: 100,
      q: member.fullName,
      sort: "full_name",
      dir: "asc",
      filters: { role: "service_engineer" },
    });
    expect(notEngineers.rows).toEqual([]);
  });

  it("counts the office by the roles held", async () => {
    const { count } = await svc
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .overlaps("roles", ["admin", "superadmin"]);
    expect(await as(admin).adminCount()).toBe(count);
    expect(count).toBeGreaterThanOrEqual(2);
  });

  it("tells every supervisor about the service desk, whatever role they are working in", async () => {
    const member = await people.account(["coordinator", "supervisor"], "coordinator");
    const supervisors = await serviceRoleStore().supervisorIds();
    expect(supervisors).toContain(member.id);
    expect(supervisors).toContain(USERS.supervisor.id);
    expect(supervisors).not.toContain(USERS.faisal.id);
    expect(await serviceRoleStore().officeIds()).not.toContain(member.id);
  });
});
