import { randomUUID } from "node:crypto";
import { describe, it, expect, afterAll } from "vitest";
import type pg from "pg";
import {
  anonClient,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
  withDb,
} from "./helpers";
import { createAccounts, must, uniqueTag } from "./fixtures";
import type { UserRole } from "@/lib/types";

/**
 * A person HOLDS one or more roles (`profiles.roles`) and works in one of them
 * at a time (`profiles.role`, which every permission reads) — migration
 * 20261218120000. This pins the database's side of it:
 *
 * - the shape of the roles column (its CHECKs) and the guard's tidying, with
 *   the previous build's path (writing `role` alone) still meaning "this role
 *   only";
 * - switch_role(): the signed-in person moves between the roles they hold,
 *   and nobody else does;
 * - who may change whose roles, and what the roles held must keep (a sale's
 *   coordinator keeps a role that can own it, an engineer with open tickets
 *   keeps the engineer's role) — adding a role is always allowed;
 * - an office edit taking a role away and work that needs it given at the same
 *   moment: one waits for the other (the check locks the person's profile
 *   row), never both commit;
 * - every check on the person something is ABOUT (owning a sale, holding a
 *   ticket, being seen as an engineer, being deleted, the directories) reads
 *   the roles held, whatever role that person is working in now;
 * - tickets follow the mode: an engineer's assigned tickets are theirs only
 *   while they work as an engineer.
 *
 * Faisal Hameed is the seeded two-role account (coordinator + service
 * engineer, working as a coordinator): owns Noushad Ali's sale and holds
 * ticket BSS-2606-1005 on Arun's client. Almost everything here runs in a
 * transaction that is rolled back; what goes through the API puts Faisal back
 * to coordinator when it is done.
 */
const svc = serviceClient();
const people = createAccounts(svc);
const tag = uniqueTag();

const FAISAL = USERS.faisal.id;
const ADMIN = USERS.admin.id;
const SUPER = USERS.superadmin.id;
const RAHUL = USERS.rahul.id;
const ANIL = USERS.anil.id;
const VINEETH = USERS.vineeth.id;
const SUPERVISOR = USERS.supervisor.id;
const FAISAL_TICKET = "BSS-2606-1005";
const FAISAL_PROJECT = "20000000-0000-0000-0000-000000000016";
const OTHER_TICKET = "BSS-2606-1004"; // Vineeth's, scheduled

afterAll(async () => {
  await svc.from("profiles").update({ role: "coordinator" }).eq("id", FAISAL);
  await people.cleanup();
});

type Outcome = {
  rows: pg.QueryResultRow[];
  rowCount: number;
  error: pg.DatabaseError | null;
};

/**
 * Runs one statement as `who` — through RLS as that signed-in person, as
 * PostgREST does — or, for null, as a server context (no auth.uid(), the
 * service role's path). Inside a savepoint, so a refusal leaves the
 * surrounding (rolled-back) transaction usable.
 */
async function as(
  db: pg.Client,
  who: string | null,
  sql: string,
  params: unknown[] = [],
): Promise<Outcome> {
  await db.query("savepoint attempt");
  try {
    if (who) {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: who, role: "authenticated" }),
      ]);
      await db.query("set local role authenticated");
    } else {
      await db.query("select set_config('request.jwt.claims', '', true)");
    }
    const result = await db.query(sql, params);
    await db.query("reset role");
    await db.query("select set_config('request.jwt.claims', '', true)");
    await db.query("release savepoint attempt");
    return { rows: result.rows, rowCount: result.rowCount ?? 0, error: null };
  } catch (error) {
    await db.query("rollback to savepoint attempt");
    return { rows: [], rowCount: 0, error: error as pg.DatabaseError };
  }
}

function refused(outcome: Outcome, code: string, message: string | RegExp): void {
  expect(outcome.error, "expected a refusal").not.toBeNull();
  expect(outcome.error?.code).toBe(code);
  if (typeof message === "string") expect(outcome.error?.message).toBe(message);
  else expect(outcome.error?.message).toMatch(message);
}

function allowed(outcome: Outcome): Outcome {
  expect(outcome.error?.message ?? null).toBeNull();
  return outcome;
}

/** A new sign-in inside the transaction: holds `roles`, works in `active` (default: the first). */
async function person(db: pg.Client, roles: UserRole[], active?: UserRole): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into auth.users
       (instance_id, id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated',
             'authenticated', $2, $3::jsonb, now(), now())`,
    [id, `multi-role-${id.slice(0, 8)}@bsssolar.test`, JSON.stringify({ full_name: `Multi ${id.slice(0, 8)}` })],
  );
  if (roles.length !== 1 || roles[0] !== "coordinator" || (active && active !== "coordinator")) {
    await db.query("update public.profiles set roles = $2::public.user_role[], role = $3 where id = $1", [
      id,
      roles,
      active ?? roles[0],
    ]);
  }
  return id;
}

async function stored(db: pg.Client, id: string): Promise<{ role: string; roles: string[] }> {
  const { rows } = await db.query(
    "select role::text as role, roles::text[] as roles from public.profiles where id = $1",
    [id],
  );
  return rows[0] as { role: string; roles: string[] };
}

const setRoles = (roles: UserRole[]) => [
  "update public.profiles set roles = $2::public.user_role[] where id = $1",
  roles,
] as const;

async function updateRoles(db: pg.Client, who: string | null, id: string, roles: UserRole[]) {
  return as(db, who, setRoles(roles)[0], [id, roles]);
}

async function updateRole(db: pg.Client, who: string | null, id: string, role: UserRole) {
  return as(db, who, "update public.profiles set role = $2 where id = $1", [id, role]);
}

async function ticketId(db: pg.Client, ticketNo: string): Promise<string> {
  const { rows } = await db.query("select id from public.service_tickets where ticket_no = $1", [ticketNo]);
  return rows[0].id as string;
}

async function newSale(db: pg.Client, ownerId: string): Promise<string> {
  const { rows } = await db.query(
    `insert into public.work_orders (coordinator_id, client_name, plant_capacity, total_cost, status)
     values ($1, $2, '5kW', 300000, 'approved') returning id`,
    [ownerId, `Multi-role ${tag} ${randomUUID().slice(0, 6)}`],
  );
  return rows[0].id as string;
}

describe("the seed", () => {
  it("has Faisal holding two roles, working as a coordinator, owning one sale and holding one ticket", async () => {
    await withDb(async (db) => {
      expect(await stored(db, FAISAL)).toEqual({
        role: "coordinator",
        roles: ["coordinator", "service_engineer"],
      });
      const sales = await db.query(
        "select p.id from public.projects p join public.work_order_coordinators c on c.work_order_id = p.work_order_id where c.coordinator_id = $1",
        [FAISAL],
      );
      expect(sales.rows.map((r) => r.id)).toEqual([FAISAL_PROJECT]);
      const tickets = await db.query(
        "select ticket_no, status::text from public.service_tickets where assigned_to = $1",
        [FAISAL],
      );
      expect(tickets.rows).toEqual([{ ticket_no: FAISAL_TICKET, status: "scheduled" }]);
      // Everyone else holds exactly the role they work in.
      const others = await db.query(
        "select count(*)::int as n from public.profiles where id <> $1 and roles <> array[role]",
        [FAISAL],
      );
      expect(others.rows[0].n).toBe(0);
    });
  });
});

describe("the roles column", () => {
  const CHECKS = [
    "profiles_roles_not_empty",
    "profiles_roles_no_nulls",
    "profiles_role_is_held",
    "profiles_office_role_alone",
    "profiles_superadmin_alone",
  ] as const;

  // Each CHECK on its own: the guard's tidying (which would repair most of
  // these rows) is switched off and the other CHECKs dropped, inside a
  // transaction that is rolled back. Then the row goes through once the CHECK
  // itself is dropped too — it was that CHECK that refused it.
  it.each([
    ["profiles_roles_not_empty", "holds at least one role", [], "coordinator"],
    ["profiles_roles_no_nulls", "holds no unknown (NULL) role", ["coordinator", null], "coordinator"],
    ["profiles_role_is_held", "works only in a role held", ["coordinator"], "service_engineer"],
    // `role = any ('{NULL}')` is NULL, which a plain CHECK would let through.
    ["profiles_role_is_held", "works in a role known to be held, not beside a NULL", [null], "coordinator"],
    ["profiles_office_role_alone", "holds an admin role alone", ["admin", "coordinator"], "admin"],
    ["profiles_office_role_alone", "holds the SuperAdmin role alone", ["coordinator", "superadmin"], "coordinator"],
    ["profiles_superadmin_alone", "is the SuperAdmin only while working as one", ["superadmin"], "admin"],
    ["profiles_superadmin_alone", "never adds a role to the SuperAdmin", ["superadmin", "coordinator"], "superadmin"],
  ] as const)("%s: a person %s", async (check, _what, roles, role) => {
    await rolledBack(async (db) => {
      await db.query("set local session_replication_role = replica");
      for (const other of CHECKS.filter((c) => c !== check)) {
        await db.query(`alter table public.profiles drop constraint ${other}`);
      }
      // Whoever works as the SuperAdmin is the seat's holder (one only: a
      // unique index), so that row is the one rewritten.
      const target = role === "superadmin" ? SUPER : RAHUL;
      const write = () =>
        as(db, null, "update public.profiles set roles = $2::public.user_role[], role = $3 where id = $1", [
          target,
          roles,
          role,
        ]);
      const refusedWrite = await write();
      expect(refusedWrite.error?.code).toBe("23514");
      expect(refusedWrite.error?.constraint).toBe(check);
      await db.query(`alter table public.profiles drop constraint ${check}`);
      allowed(await write());
    });
  });

  it("accepts any mix of the field roles, working in one of them", async () => {
    await rolledBack(async (db) => {
      await db.query("set local session_replication_role = replica");
      allowed(
        await as(db, null, "update public.profiles set roles = $2::public.user_role[], role = 'supervisor' where id = $1", [
          RAHUL,
          ["coordinator", "supervisor", "service_engineer"],
        ]),
      );
    });
  });

  it("starts every new sign-in as a coordinator only", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      expect(await stored(db, id)).toEqual({ role: "coordinator", roles: ["coordinator"] });
    });
  });

  it("keeps the roles once each, in rank order", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      allowed(await updateRoles(db, ADMIN, id, ["service_engineer", "supervisor", "service_engineer", "coordinator"]));
      expect(await stored(db, id)).toEqual({
        role: "coordinator",
        roles: ["coordinator", "supervisor", "service_engineer"],
      });
    });
  });

  it("moves someone whose working role is taken away into the highest role left", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator", "supervisor", "service_engineer"], "service_engineer");
      allowed(await updateRoles(db, ADMIN, id, ["supervisor", "coordinator"]));
      expect(await stored(db, id)).toEqual({ role: "coordinator", roles: ["coordinator", "supervisor"] });
    });
  });

  it("refuses an empty set however it is written", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator", "supervisor"]);
      const outcome = await updateRoles(db, null, id, []);
      expect(outcome.error?.code).toBe("23514");
      expect(["profiles_roles_not_empty", "profiles_role_is_held"]).toContain(outcome.error?.constraint);
    });
  });
});

describe("the previous build's path: writing `role` alone", () => {
  it("to a role not held makes the person that role only (the Team page's role picker)", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator", "service_engineer"]);
      allowed(await updateRole(db, ADMIN, id, "supervisor"));
      expect(await stored(db, id)).toEqual({ role: "supervisor", roles: ["supervisor"] });
      // Promoting to admin the old way still works, and leaves admin alone.
      allowed(await updateRole(db, ADMIN, id, "admin"));
      expect(await stored(db, id)).toEqual({ role: "admin", roles: ["admin"] });
    });
  });

  it("is still refused for an owner it would take off their sales, with the message pinned elsewhere", async () => {
    await rolledBack(async (db) => {
      refused(
        await updateRole(db, ADMIN, FAISAL, "supervisor"),
        "23514",
        "This member still owns or shares work orders or projects — take them off those sales before making them a supervisor",
      );
    });
  });

  it("restores a profile saved before roles existed (no roles) as holding its role", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      await db.query("delete from public.profiles where id = $1", [id]);
      allowed(
        await as(db, null, "insert into public.profiles (id, full_name, role, roles) values ($1, 'Restored', 'supervisor', null)", [id]),
      );
      expect(await stored(db, id)).toEqual({ role: "supervisor", roles: ["supervisor"] });

      await db.query("delete from public.profiles where id = $1", [id]);
      // Naming only the role (the column default left in roles) holds that role.
      allowed(
        await as(db, null, "insert into public.profiles (id, full_name, role) values ($1, 'Restored', 'service_engineer')", [id]),
      );
      expect(await stored(db, id)).toEqual({ role: "service_engineer", roles: ["service_engineer"] });
    });
  });
});

describe("switch_role()", () => {
  it("moves the signed-in person between the roles they hold", async () => {
    const faisal = await signedInAs(USERS.faisal);
    try {
      expect((await faisal.rpc("switch_role", { p_role: "service_engineer" })).error).toBeNull();
      expect((await faisal.rpc("current_user_role")).data).toBe("service_engineer");
      expect((await faisal.rpc("is_service_engineer")).data).toBe(true);
      // Roles held are untouched by a switch.
      const row = must(await svc.from("profiles").select("role, roles").eq("id", FAISAL).single(), "faisal");
      expect(row).toEqual({ role: "service_engineer", roles: ["coordinator", "service_engineer"] });

      expect((await faisal.rpc("switch_role", { p_role: "coordinator" })).error).toBeNull();
      expect((await faisal.rpc("current_user_role")).data).toBe("coordinator");
    } finally {
      await svc.from("profiles").update({ role: "coordinator" }).eq("id", FAISAL);
    }
  });

  it.each([
    ["Faisal into a role he does not hold", USERS.faisal, "supervisor"],
    ["a coordinator into the office", USERS.rahul, "admin"],
    ["an engineer into a coordinator", USERS.anil, "coordinator"],
    ["an admin into the SuperAdmin seat", USERS.admin, "superadmin"],
  ] as const)("refuses %s", async (_what, user, role) => {
    const { error } = await (await signedInAs(user)).rpc("switch_role", { p_role: role });
    expect(error?.code).toBe("42501");
    expect(error?.message).toBe("You do not hold that role");
    const row = must(await svc.from("profiles").select("role").eq("id", user.id).single(), "unchanged");
    expect(row.role).not.toBe(role);
  });

  it("is not there for anyone signed out", async () => {
    const { error } = await anonClient().rpc("switch_role", { p_role: "coordinator" });
    expect(error?.code).toBe("42501");
  });

  it("refuses a switch into a role the office takes away while it waits (no false success)", async () => {
    const p = await people.account(["coordinator", "supervisor"], "coordinator");
    await withDb(async (office) => {
      await withDb(async (member) => {
        await member.query("select set_config('request.jwt.claims', $1, false)", [
          JSON.stringify({ sub: p.id, role: "authenticated" }),
        ]);
        await member.query("set role authenticated");
        const { rows } = await member.query("select pg_backend_pid() as pid");
        const memberPid = rows[0].pid as number;

        await office.query("begin");
        await office.query("update public.profiles set roles = '{coordinator}' where id = $1", [p.id]);

        // The member's switch reads the row before the office commits and waits on its lock.
        const switching = member
          .query("select public.switch_role('supervisor')")
          .then(() => null, (error: pg.DatabaseError) => error);
        let waiting = false;
        for (let i = 0; i < 100 && !waiting; i++) {
          // pg_stat_activity is a snapshot taken once per transaction; the office is
          // inside one, so drop the snapshot or every poll sees the first reading.
          await office.query("select pg_stat_clear_snapshot()");
          const { rows: activity } = await office.query(
            "select wait_event_type from pg_stat_activity where pid = $1",
            [memberPid],
          );
          waiting = activity[0]?.wait_event_type === "Lock";
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiting, "the switch waits for the office's update").toBe(true);
        await office.query("commit");

        const error = await switching;
        expect(error?.code).toBe("42501");
        expect(error?.message).toBe("You do not hold that role");
      });
    });
    const row = must(await svc.from("profiles").select("role, roles").eq("id", p.id).single(), "after race");
    expect(row).toEqual({ role: "coordinator", roles: ["coordinator"] });
  });

  it("is executable by signed-in people only, and its helpers by the server only", async () => {
    await withDb(async (db) => {
      const can = async (who: string, fn: string) =>
        (await db.query("select has_function_privilege($1, $2, 'execute') as ok", [who, fn])).rows[0].ok;
      expect(await can("authenticated", "public.switch_role(public.user_role)")).toBe(true);
      expect(await can("anon", "public.switch_role(public.user_role)")).toBe(false);
      for (const fn of ["public.canonical_roles(public.user_role[])", "public.ranked_role(public.user_role[])"]) {
        expect(await can("anon", fn), fn).toBe(false);
        expect(await can("authenticated", fn), fn).toBe(false);
        expect(await can("service_role", fn), fn).toBe(true);
      }
    });
  });
});

describe("who may change whose roles", () => {
  it("lets the signed-in person switch by writing their own role, to a role they hold only", async () => {
    await rolledBack(async (db) => {
      allowed(await updateRole(db, FAISAL, FAISAL, "service_engineer"));
      expect(await stored(db, FAISAL)).toEqual({ role: "service_engineer", roles: ["coordinator", "service_engineer"] });
      refused(await updateRole(db, FAISAL, FAISAL, "supervisor"), "42501", "Only an administrator can change a user role");
    });
  });

  it("lets an admin give a field member more roles, or fewer", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      allowed(await updateRoles(db, ADMIN, id, ["coordinator", "supervisor", "service_engineer"]));
      allowed(await updateRoles(db, ADMIN, id, ["service_engineer"]));
      expect(await stored(db, id)).toEqual({ role: "service_engineer", roles: ["service_engineer"] });
    });
  });

  it("lets an admin make a field member an admin, and an admin's roles alone", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator", "service_engineer"]);
      const both = await updateRoles(db, ADMIN, id, ["admin", "coordinator"]);
      expect(both.error?.code).toBe("23514");
      expect(both.error?.constraint).toBe("profiles_office_role_alone");
      allowed(await updateRoles(db, ADMIN, id, ["admin"]));
      expect(await stored(db, id)).toEqual({ role: "admin", roles: ["admin"] });
    });
  });

  it("leaves an admin's roles to the Super Admin", async () => {
    await rolledBack(async (db) => {
      const other = await person(db, ["admin"]);
      refused(
        await updateRoles(db, ADMIN, other, ["coordinator"]),
        "42501",
        "Only the Super Admin can change an admin's role",
      );
      allowed(await updateRoles(db, SUPER, other, ["coordinator", "supervisor"]));
      expect(await stored(db, other)).toEqual({ role: "coordinator", roles: ["coordinator", "supervisor"] });
    });
  });

  it("never moves the SuperAdmin seat from the application", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      const seat = "The SuperAdmin role cannot be granted or revoked from the application";
      refused(await updateRoles(db, ADMIN, id, ["superadmin"]), "42501", seat);
      refused(await updateRoles(db, SUPER, id, ["superadmin"]), "42501", seat);
      refused(await updateRoles(db, SUPER, SUPER, ["admin"]), "42501", seat);
    });
  });

  it("lets nobody change their own roles", async () => {
    await rolledBack(async (db) => {
      refused(
        await updateRoles(db, FAISAL, FAISAL, ["coordinator", "supervisor", "service_engineer"]),
        "42501",
        "Only an administrator can change a user role",
      );
      // An admin is caught by the admin rule, the Super Admin by the seat rule.
      refused(
        await updateRoles(db, ADMIN, ADMIN, ["coordinator"]),
        "42501",
        "Only the Super Admin can change an admin's role",
      );
      refused(
        await updateRoles(db, SUPER, SUPER, ["admin"]),
        "42501",
        "The SuperAdmin role cannot be granted or revoked from the application",
      );
      expect(await stored(db, ADMIN)).toEqual({ role: "admin", roles: ["admin"] });
      expect(await stored(db, SUPER)).toEqual({ role: "superadmin", roles: ["superadmin"] });
    });
  });

  it("refuses everyone but the member a switch of their working role", async () => {
    await rolledBack(async (db) => {
      refused(
        await updateRole(db, ADMIN, FAISAL, "service_engineer"),
        "42501",
        "Only the member can switch between the roles they hold",
      );
      // A coordinator cannot write anyone else's profile at all.
      expect(allowed(await updateRole(db, RAHUL, FAISAL, "service_engineer")).rowCount).toBe(0);
      expect((await stored(db, FAISAL)).role).toBe("coordinator");
      // A server context may (the provisioning path).
      allowed(await updateRole(db, null, FAISAL, "service_engineer"));
    });
  });

  it("refuses a coordinator or engineer any change to someone's roles", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator"]);
      for (const who of [RAHUL, ANIL, SUPERVISOR]) {
        const outcome = await updateRoles(db, who, id, ["coordinator", "supervisor"]);
        // RLS hides another person's row from the update, or the guard refuses it.
        if (outcome.error) refused(outcome, "42501", "Only an administrator can change a user role");
        else expect(outcome.rowCount, who).toBe(0);
      }
      expect(await stored(db, id)).toEqual({ role: "coordinator", roles: ["coordinator"] });
    });
  });
});

describe("what the roles held must keep", () => {
  it("lets a coordinator who owns sales take on the engineer's role", async () => {
    await rolledBack(async (db) => {
      allowed(await updateRoles(db, ADMIN, RAHUL, ["coordinator", "service_engineer"]));
      expect(await stored(db, RAHUL)).toEqual({ role: "coordinator", roles: ["coordinator", "service_engineer"] });
      allowed(await updateRoles(db, ADMIN, RAHUL, ["coordinator", "supervisor", "service_engineer"]));
    });
  });

  it("refuses taking the coordinator's role from someone still on a sale — the server too", async () => {
    await rolledBack(async (db) => {
      for (const who of [ADMIN, null]) {
        refused(
          await updateRoles(db, who, FAISAL, ["service_engineer"]),
          "23514",
          "This member still owns or shares work orders or projects — take them off those sales before making them a service engineer",
        );
        refused(
          await updateRoles(db, who, FAISAL, ["supervisor", "service_engineer"]),
          "23514",
          "This member still owns or shares work orders or projects — take them off those sales before making them a supervisor and service engineer",
        );
      }
      // A partner on someone else's sale counts too.
      const sale = await newSale(db, RAHUL);
      const partner = await person(db, ["coordinator", "service_engineer"]);
      allowed(await as(db, null, "select public.set_work_order_coordinators($1, $2::uuid[])", [sale, [RAHUL, partner]]));
      refused(await updateRoles(db, ADMIN, partner, ["service_engineer"]), "23514", /^This member still owns or shares/);
    });
  });

  it("refuses taking every role that may hold tickets from someone with open tickets, until they are closed", async () => {
    await rolledBack(async (db) => {
      const message = "This member still holds open service tickets — reassign them, or keep Service Engineer or Supervisor";
      refused(await updateRoles(db, ADMIN, FAISAL, ["coordinator"]), "23514", message);
      refused(await updateRoles(db, null, FAISAL, ["coordinator"]), "23514", message);
      // The compat path (writing a role not held) is the same change.
      const id = await person(db, ["coordinator", "service_engineer"], "service_engineer");
      await db.query(
        "insert into public.service_tickets (ticket_type, status, assigned_to) values ('adhoc', 'in_progress', $1)",
        [id],
      );
      // (Writing a role not held makes them that role only.)
      refused(await updateRole(db, ADMIN, id, "admin"), "23514", message);
      refused(await updateRoles(db, ADMIN, id, ["coordinator"]), "23514", message);
      // A supervisor may hold tickets too: the engineer's role may go while
      // Supervisor stays (the compat path to Supervisor alone included), but
      // not both.
      allowed(await updateRole(db, ADMIN, id, "supervisor"));
      expect(await stored(db, id)).toEqual({ role: "supervisor", roles: ["supervisor"] });
      allowed(await updateRoles(db, ADMIN, id, ["coordinator", "supervisor"]));
      expect(await stored(db, id)).toEqual({ role: "supervisor", roles: ["coordinator", "supervisor"] });
      refused(await updateRoles(db, ADMIN, id, ["coordinator"]), "23514", message);
      refused(await updateRole(db, ADMIN, id, "admin"), "23514", message);

      await db.query("update public.service_tickets set status = 'completed' where assigned_to = $1", [id]);
      allowed(await updateRoles(db, ADMIN, id, ["coordinator"]));
      expect(await stored(db, id)).toEqual({ role: "coordinator", roles: ["coordinator"] });
    });
  });

  it("never stands in the way of a switch", async () => {
    await rolledBack(async (db) => {
      // Faisal owns a sale and holds an open ticket: both modes stay open to him.
      allowed(await as(db, FAISAL, "select public.switch_role('service_engineer')"));
      allowed(await as(db, FAISAL, "select public.switch_role('coordinator')"));
      expect(await stored(db, FAISAL)).toEqual({ role: "coordinator", roles: ["coordinator", "service_engineer"] });
    });
  });
});

describe("a role taken away at the moment work that needs it is given", () => {
  /**
   * Polls from its own connection (so every look is fresh) until backend `pid`
   * waits on a lock — false if `done()` says it finished first, or it never does.
   */
  async function waitsOnLock(watch: pg.Client, pid: number, done: () => boolean): Promise<boolean> {
    for (let i = 0; i < 100; i++) {
      if (done()) return false;
      const { rows } = await watch.query("select wait_event_type from pg_stat_activity where pid = $1", [pid]);
      if (rows[0]?.wait_event_type === "Lock") return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  /**
   * Two sessions: `first` runs and is not committed yet; `second` starts and
   * must wait for it — the check on the person locks their profile row — and,
   * once `first` commits, sees what it did. Without that lock both commit.
   */
  async function race(
    first: (db: pg.Client) => Promise<Outcome>,
    second: (db: pg.Client) => Promise<Outcome>,
  ): Promise<{ waited: boolean; outcome: Outcome }> {
    return withDb((a) =>
      withDb((b) =>
        withDb(async (watch) => {
          const { rows } = await b.query("select pg_backend_pid() as pid");
          const pid = rows[0].pid as number;
          await a.query("begin");
          await b.query("begin");
          try {
            allowed(await first(a));
            let settled = false;
            const pending = second(b).finally(() => {
              settled = true;
            });
            const waited = await waitsOnLock(watch, pid, () => settled);
            await a.query("commit");
            return { waited, outcome: await pending };
          } finally {
            await a.query("rollback");
            await b.query("rollback");
          }
        }),
      ),
    );
  }

  /** The office takes everything but `left` from `id` (the first session). */
  const takeAway = (id: string, left: UserRole[]) => (db: pg.Client) =>
    as(db, ADMIN, setRoles(left)[0], [id, left]);

  const scheduleFor = (id: string) => (db: pg.Client) =>
    as(
      db,
      SUPERVISOR,
      "insert into public.service_tickets (ticket_type, status, assigned_to) values ('adhoc', 'scheduled', $1)",
      [id],
    );

  it("refuses a ticket to someone whose engineer's role is being taken away", async () => {
    const p = await people.account(["coordinator", "service_engineer"], "coordinator");
    const { waited, outcome } = await race(takeAway(p.id, ["coordinator"]), scheduleFor(p.id));
    expect(waited, "the ticket waits for the office's edit").toBe(true);
    refused(outcome, "23514", "A service ticket can only be assigned to a service engineer or a supervisor");
  });

  it("refuses the office's edit when a ticket was given first", async () => {
    const p = await people.account(["coordinator", "service_engineer"], "coordinator");
    try {
      const { waited, outcome } = await race(scheduleFor(p.id), takeAway(p.id, ["coordinator"]));
      expect(waited, "the edit waits for the ticket").toBe(true);
      refused(
        outcome,
        "23514",
        "This member still holds open service tickets — reassign them, or keep Service Engineer or Supervisor",
      );
      const row = must(await svc.from("profiles").select("roles").eq("id", p.id).single(), "after race");
      expect(row.roles).toEqual(["coordinator", "service_engineer"]);
    } finally {
      await withDb((db) => db.query("delete from public.service_tickets where assigned_to = $1", [p.id]));
    }
  });

  it("refuses a sale to, or a share of one for, someone whose coordinator's role is being taken away", async () => {
    const owner = await people.account(["coordinator", "service_engineer"], "coordinator");
    const own = await race(takeAway(owner.id, ["service_engineer"]), (db) =>
      as(
        db,
        null,
        "insert into public.work_orders (coordinator_id, client_name, plant_capacity, total_cost) values ($1, $2, '3kW', 200000)",
        [owner.id, `Multi-role race owner ${tag}`],
      ),
    );
    expect(own.waited, "the sale waits for the office's edit").toBe(true);
    refused(own.outcome, "23514", "A work order can only be owned by a coordinator or office staff");

    const partner = await people.account(["coordinator", "service_engineer"], "coordinator");
    const share = await race(takeAway(partner.id, ["service_engineer"]), async (db) => {
      const sale = await newSale(db, RAHUL);
      return as(db, ADMIN, "select public.set_work_order_coordinators($1, $2::uuid[])", [sale, [RAHUL, partner.id]]);
    });
    expect(share.waited, "the share waits for the office's edit").toBe(true);
    refused(share.outcome, "23514", /^Only coordinator or office accounts can share a sale/);
  });

  it("fails an import row naming someone whose coordinator's role is being taken away", async () => {
    const p = await people.account(["coordinator", "service_engineer"], "coordinator");
    const { waited, outcome } = await race(takeAway(p.id, ["service_engineer"]), (db) =>
      as(db, ADMIN, "select * from public.import_projects($1::jsonb, $2, false)", [
        JSON.stringify([
          {
            row_no: 1,
            client_name: `Multi-role race import ${tag}`,
            plant_capacity: "5kW",
            total_cost: 300000,
            consumer_number: `MR-RACE-${tag}`,
            coordinator_ids: [p.id],
          },
        ]),
        RAHUL,
      ]),
    );
    expect(waited, "the import waits for the office's edit").toBe(true);
    allowed(outcome);
    expect(outcome.rows[0]?.status).toBe("failed");
    expect(outcome.rows[0]?.message).toMatch(/^Not a coordinator or office account/);
  });
});

describe("checks on another person read the roles they hold", () => {
  /** Faisal working as an engineer, inside the transaction. */
  async function faisalAsEngineer(db: pg.Client) {
    allowed(await as(db, FAISAL, "select public.switch_role('service_engineer')"));
  }

  it("puts a coordinator working as an engineer on a sale, and only someone who holds a role that can own one", async () => {
    await rolledBack(async (db) => {
      await faisalAsEngineer(db);
      const sale = await newSale(db, RAHUL);
      allowed(await as(db, ADMIN, "select public.set_work_order_coordinators($1, $2::uuid[])", [sale, [RAHUL, FAISAL]]));
      refused(
        await as(db, ADMIN, "select public.set_work_order_coordinators($1, $2::uuid[])", [sale, [RAHUL, ANIL]]),
        "23514",
        /^Only coordinator or office accounts can share a sale/,
      );
      // And as a sale's first coordinator.
      allowed(
        await as(
          db,
          null,
          "insert into public.work_orders (coordinator_id, client_name, plant_capacity, total_cost) values ($1, $2, '3kW', 200000)",
          [FAISAL, `Multi-role owner ${tag}`],
        ),
      );
      refused(
        await as(
          db,
          null,
          "insert into public.work_orders (coordinator_id, client_name, plant_capacity, total_cost) values ($1, $2, '3kW', 200000)",
          [ANIL, `Multi-role engineer ${tag}`],
        ),
        "23514",
        "A work order can only be owned by a coordinator or office staff",
      );
    });
  });

  it("imports a sale for a coordinator working as an engineer — by id, by e-mail, or as the default", async () => {
    await rolledBack(async (db) => {
      await faisalAsEngineer(db);
      const row = (n: number, values: Record<string, unknown>) => ({
        row_no: n,
        client_name: `Multi-role import ${tag} #${n}`,
        plant_capacity: "5kW",
        total_cost: 300000,
        consumer_number: `MR-${tag}-${n}`,
        ...values,
      });
      const outcome = allowed(
        await as(db, ADMIN, "select * from public.import_projects($1::jsonb, $2, false)", [
          JSON.stringify([
            row(1, { coordinator_ids: [FAISAL] }),
            row(2, { coordinator_email: USERS.faisal.email }),
            row(3, {}),
            row(4, { coordinator_email: USERS.anil.email }),
          ]),
          FAISAL,
        ]),
      );
      const byRow = new Map(outcome.rows.map((r) => [r.row_no as number, r]));
      for (const n of [1, 2, 3]) expect(byRow.get(n)?.status, byRow.get(n)?.message).toBe("imported");
      expect(byRow.get(4)?.status).toBe("failed");
      expect(byRow.get(4)?.message).toBe(
        `coordinator_email "${USERS.anil.email}" is not a coordinator or office account`,
      );
      refused(
        await as(db, ADMIN, "select * from public.import_projects($1::jsonb, $2, false)", [
          JSON.stringify([row(5, {})]),
          ANIL,
        ]),
        "22023",
        /^The default coordinator must be a coordinator or office account/,
      );
    });
  });

  it("shows supervisors and coordinators everyone who may hold a ticket, whatever they work as", async () => {
    await rolledBack(async (db) => {
      // A supervisor may be sent on a job too (2026-12-24): they are listed.
      const supervisorToo = await person(db, ["coordinator", "supervisor"]);
      for (const who of [SUPERVISOR, RAHUL]) {
        for (const id of [FAISAL, supervisorToo]) {
          const seen = allowed(await as(db, who, "select id from public.profiles where id = $1", [id]));
          expect(seen.rowCount, `${who} sees ${id}`).toBe(1);
        }
      }
      // Someone who holds neither role stays hidden.
      const coordinatorOnly = await person(db, ["coordinator"]);
      const hidden = allowed(await as(db, SUPERVISOR, "select id from public.profiles where id = $1", [coordinatorOnly]));
      expect(hidden.rowCount).toBe(0);
    });
  });

  it("assigns a ticket to someone who holds the engineer's role while they work as a coordinator", async () => {
    await rolledBack(async (db) => {
      expect((await stored(db, FAISAL)).role).toBe("coordinator");
      allowed(
        await as(
          db,
          SUPERVISOR,
          "insert into public.service_tickets (ticket_type, status, assigned_to) values ('adhoc', 'scheduled', $1)",
          [FAISAL],
        ),
      );
      const other = await ticketId(db, OTHER_TICKET);
      const moved = allowed(
        await as(db, SUPERVISOR, "update public.service_tickets set assigned_to = $2 where id = $1", [other, FAISAL]),
      );
      expect(moved.rowCount).toBe(1);
      refused(
        await as(db, SUPERVISOR, "update public.service_tickets set assigned_to = $2 where id = $1", [other, RAHUL]),
        "23514",
        "A service ticket can only be assigned to a service engineer or a supervisor",
      );
    });
  });

  it("names everyone by the highest role they hold in the directories", async () => {
    await rolledBack(async (db) => {
      await faisalAsEngineer(db);
      const fieldOnly = await person(db, ["supervisor", "service_engineer"], "service_engineer");

      const owners = allowed(await as(db, RAHUL, "select id, role::text as role from public.coordinator_directory()"));
      expect(owners.rows.find((r) => r.id === FAISAL)?.role).toBe("coordinator");
      expect(owners.rows.some((r) => r.id === fieldOnly)).toBe(false);
      expect(owners.rows.some((r) => r.id === ANIL)).toBe(false);

      const accounts = allowed(await as(db, ADMIN, "select id, role::text as role from public.account_directory()"));
      const roleOf = (id: string) => accounts.rows.find((r) => r.id === id)?.role;
      expect(roleOf(FAISAL)).toBe("coordinator");
      expect(roleOf(fieldOnly)).toBe("supervisor");
      expect(roleOf(ANIL)).toBe("service_engineer");
      expect(roleOf(SUPER)).toBe("superadmin");
    });
  });
});

describe("tickets follow the role worked in", () => {
  const visible = async (db: pg.Client, relation: string, ticketNo: string) =>
    allowed(await as(db, FAISAL, `select 1 from public.${relation} where ticket_no = $1`, [ticketNo])).rowCount;
  // Every way an assigned ticket reaches its engineer: the table (RLS), the
  // desk's list view and the worklist RPC (security definer, so it filters on
  // its own).
  const ASSIGNED_PATHS = ["service_tickets", "service_tickets_list", "engineer_tickets()"];
  const worklist = async (db: pg.Client, who: string) =>
    allowed(await as(db, who, "select ticket_no from public.engineer_tickets() order by ticket_no")).rows.map(
      (r) => r.ticket_no as string,
    );

  it("shows an engineer's assigned ticket only while they work as an engineer", async () => {
    await rolledBack(async (db) => {
      // A ticket on his own client is his as a coordinator.
      await db.query(
        "insert into public.service_tickets (ticket_no, project_id, ticket_type, status, assigned_to) values ($1, $2, 'adhoc', 'scheduled', $3)",
        [`MR-${tag}`, FAISAL_PROJECT, VINEETH],
      );
      for (const relation of ASSIGNED_PATHS) {
        expect(await visible(db, relation, FAISAL_TICKET), relation).toBe(0);
      }
      for (const relation of ["service_tickets", "service_tickets_list"]) {
        expect(await visible(db, relation, `MR-${tag}`), relation).toBe(1);
      }
      // Working as a coordinator, he has no worklist at all.
      expect(await worklist(db, FAISAL)).toEqual([]);
      const asCoordinator = allowed(
        await as(db, FAISAL, "update public.service_tickets set status = 'in_progress' where ticket_no = $1", [FAISAL_TICKET]),
      );
      expect(asCoordinator.rowCount).toBe(0);

      allowed(await as(db, FAISAL, "select public.switch_role('service_engineer')"));
      for (const relation of ASSIGNED_PATHS) {
        expect(await visible(db, relation, FAISAL_TICKET), relation).toBe(1);
      }
      // His worklist is his own job only — not the coordinator's ticket given to Vineeth.
      expect(await worklist(db, FAISAL)).toEqual([FAISAL_TICKET]);
      const asEngineer = allowed(
        await as(db, FAISAL, "update public.service_tickets set status = 'in_progress' where ticket_no = $1", [FAISAL_TICKET]),
      );
      expect(asEngineer.rowCount).toBe(1);

      allowed(await as(db, FAISAL, "select public.switch_role('coordinator')"));
      expect(await worklist(db, FAISAL)).toEqual([]);
    });
  });

  it("names the other role held that would show a ticket, and nothing else (ticket_switch_role)", async () => {
    await rolledBack(async (db) => {
      const PLANT_BABU = "40000000-0000-0000-0000-000000000001";
      const insertTicket = async (no: string, site: "project" | "plant", assignee: string | null) => {
        const { rows } = await db.query(
          `insert into public.service_tickets (ticket_no, project_id, service_plant_id, ticket_type, status, assigned_to)
           values ($1, $2, $3, 'adhoc', $4, $5) returning id`,
          [
            no,
            site === "project" ? FAISAL_PROJECT : null,
            site === "plant" ? PLANT_BABU : null,
            assignee ? "scheduled" : "open",
            assignee,
          ],
        );
        return rows[0].id as string;
      };
      const job = await ticketId(db, FAISAL_TICKET); // his engineer job, on Arun's client
      const client = await insertTicket(`MRS-${tag}`, "project", VINEETH); // his client, Vineeth's job
      const plant = await insertTicket(`MRP-${tag}`, "plant", null); // a service-only plant's
      const roleFor = async (who: string, ticket: string) =>
        (allowed(await as(db, who, "select public.ticket_switch_role($1)::text as role", [ticket])).rows[0]
          ?.role ?? null) as string | null;

      // Working as a coordinator: his job is the engineer's; his client's ticket
      // he already sees; a plant's ticket no role of his would show.
      expect(await roleFor(FAISAL, job)).toBe("service_engineer");
      expect(await roleFor(FAISAL, client)).toBeNull();
      expect(await roleFor(FAISAL, plant)).toBeNull();

      allowed(await as(db, FAISAL, "select public.switch_role('service_engineer')"));
      expect(await roleFor(FAISAL, job)).toBeNull();
      expect(await roleFor(FAISAL, client)).toBe("coordinator");
      expect(await roleFor(FAISAL, plant)).toBeNull();

      // A coordinator who is also a supervisor sees every ticket at the desk.
      const deskToo = await person(db, ["coordinator", "supervisor"], "coordinator");
      expect(await roleFor(deskToo, plant)).toBe("supervisor");
      expect(await roleFor(deskToo, job)).toBe("supervisor");
      // Someone with all three: their own job is the engineer's, before the desk.
      const trio = await person(db, ["coordinator", "supervisor", "service_engineer"], "coordinator");
      const theirs = await insertTicket(`MRE-${tag}`, "plant", trio);
      expect(await roleFor(trio, theirs)).toBe("service_engineer");
      expect(await roleFor(trio, plant)).toBe("supervisor");
      // Out on a job, the desk shows a ticket that is not theirs; one their
      // working role already shows needs no switch.
      allowed(await as(db, trio, "select public.switch_role('service_engineer')"));
      expect(await roleFor(trio, plant)).toBe("supervisor");
      expect(await roleFor(trio, theirs)).toBeNull();
      allowed(await as(db, trio, "select public.switch_role('supervisor')"));
      expect(await roleFor(trio, theirs)).toBeNull();

      // Someone with one role, a ticket that is not there, or nobody signed in: nothing.
      for (const who of [RAHUL, ANIL, VINEETH, SUPERVISOR, ADMIN]) {
        for (const ticket of [job, client, plant]) expect(await roleFor(who, ticket), who).toBeNull();
      }
      expect(await roleFor(FAISAL, randomUUID())).toBeNull();
      expect(allowed(await as(db, null, "select public.ticket_switch_role($1) as role", [job])).rows[0].role).toBeNull();
      const can = async (role: string) =>
        (
          await db.query("select has_function_privilege($1, 'public.ticket_switch_role(uuid)', 'execute') as ok", [
            role,
          ])
        ).rows[0].ok as boolean;
      expect(await can("authenticated")).toBe(true);
      expect(await can("anon")).toBe(false);
    });
  });

  it("leaves a single-role engineer's tickets as they were", async () => {
    await rolledBack(async (db) => {
      const mine = allowed(
        await as(db, VINEETH, "select ticket_no from public.service_tickets_list where assigned_to = $1", [VINEETH]),
      );
      expect(mine.rows.map((r) => r.ticket_no)).toContain(OTHER_TICKET);
      expect(await worklist(db, VINEETH)).toContain(OTHER_TICKET);
    });
  });
});

describe("deleting a profile reads the roles held", () => {
  const remove = async (db: pg.Client, who: string, id: string) =>
    allowed(await as(db, who, "delete from public.profiles where id = $1", [id])).rowCount;

  it("lets the office delete a member who holds field roles only", async () => {
    await rolledBack(async (db) => {
      const id = await person(db, ["coordinator", "supervisor", "service_engineer"], "supervisor");
      expect(await remove(db, RAHUL, id)).toBe(0);
      expect(await remove(db, ADMIN, id)).toBe(1);
    });
  });

  it("leaves an admin to the Super Admin, and the Super Admin to nobody", async () => {
    await rolledBack(async (db) => {
      const other = await person(db, ["admin"]);
      expect(await remove(db, ADMIN, other)).toBe(0);
      expect(await remove(db, SUPER, other)).toBe(1);
      expect(await remove(db, ADMIN, SUPER)).toBe(0);
      expect(await remove(db, SUPER, SUPER)).toBe(0);
    });
  });
});
