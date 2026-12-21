import { describe, it, expect } from "vitest";
import type { UserRole } from "@/lib/types";
import { MIN_PASSWORD_LENGTH } from "@/lib/constants";
import {
  ADMIN_HELD_ALONE,
  ADMIN_LOGIN_RESERVED,
  ROLES_UNREAD,
  SUPERADMIN_IMMUTABLE,
  TEAM_PASSWORD_MAX_LENGTH,
  TEAM_PHONE_MAX_LENGTH,
  canEditMember,
  deletionBlocker,
  hasPlaceholderEmail,
  planTeamEdit,
  roleChangeAuthority,
  roleChangeBlocker,
  parseHeldRoles,
  sameRoles,
  teamDeleteAuthority,
  teamEditAuthority,
  toggleHeldRole,
  type OwnedWork,
  type TeamEditAccount,
  type TeamEditAuthority,
  type TeamEditPosted,
  type TeamEditTarget,
} from "./team";

const NOTHING: OwnedWork = { workOrders: 0, projects: 0, activeTickets: 0 };

describe("deletionBlocker", () => {
  it("allows deleting a member with nothing attached", () => {
    expect(deletionBlocker("Rahul", NOTHING)).toBeNull();
  });

  it("refuses while they own or share sales work, naming what to move", () => {
    expect(deletionBlocker("Rahul", { ...NOTHING, workOrders: 2, projects: 1 })).toBe(
      "Rahul still owns or shares 2 work orders and 1 project. Take them off those sales (Change coordinators on each work order) or delete that business first.",
    );
    expect(deletionBlocker("Rahul", { ...NOTHING, projects: 3 })).toBe(
      "Rahul still owns or shares 3 projects. Take them off those sales (Change coordinators on each work order) or delete that business first.",
    );
  });

  it("counts a shared sale like an owned one", () => {
    // Priya only ever joined Rahul's sale: still business that would be stranded.
    expect(deletionBlocker("Priya", { ...NOTHING, workOrders: 1 })).toMatch(
      /^Priya still owns or shares 1 work order\./,
    );
  });

  it("refuses while an engineer still has open tickets", () => {
    expect(deletionBlocker("Vineeth", { ...NOTHING, activeTickets: 1 })).toBe(
      "Vineeth still has 1 open service ticket. Reassign them to another engineer or supervisor first.",
    );
    expect(deletionBlocker("Vineeth", { ...NOTHING, activeTickets: 2 })).toMatch(
      /2 open service tickets/,
    );
  });
});

describe("roleChangeBlocker", () => {
  const change = (overrides: Partial<Parameters<typeof roleChangeBlocker>[0]>) =>
    roleChangeBlocker({
      name: "Vineeth",
      from: ["coordinator"],
      to: ["admin"],
      adminCount: 2,
      owned: NOTHING,
      ...overrides,
    });
  const SALES: OwnedWork = { ...NOTHING, workOrders: 1, projects: 1 };
  const TICKETS: OwnedWork = { ...NOTHING, activeTickets: 2 };

  it("allows an ordinary change", () => {
    expect(change({})).toBeNull();
    expect(change({ from: ["coordinator"], to: ["service_engineer"] })).toBeNull();
    expect(change({ from: ["service_engineer"], to: ["coordinator"] })).toBeNull();
    expect(change({ from: ["coordinator"], to: ["coordinator", "supervisor"] })).toBeNull();
  });

  it("is a no-op when the roles held do not change, in whatever order they come", () => {
    expect(
      change({
        from: ["service_engineer", "coordinator"],
        to: ["coordinator", "service_engineer"],
        owned: { ...SALES, activeTickets: 3 },
      }),
    ).toBeNull();
    expect(change({ from: ["admin"], to: ["admin"], adminCount: 1, owned: SALES })).toBeNull();
  });

  it("never removes the last administrator, whatever they become", () => {
    for (const to of [["coordinator"], ["service_engineer"], ["coordinator", "supervisor"]] as const) {
      expect(change({ from: ["admin"], to: [...to], adminCount: 1 })).toBe(
        "At least one administrator is required.",
      );
    }
    expect(change({ from: ["admin"], to: ["coordinator"], adminCount: 2 })).toBeNull();
  });

  it("does not count non-office changes against the last administrator", () => {
    expect(
      change({ from: ["service_engineer"], to: ["coordinator", "service_engineer"], adminCount: 1 }),
    ).toBeNull();
  });

  it("lets a coordinator with sales also become an engineer or a supervisor (the roles are added)", () => {
    expect(change({ from: ["coordinator"], to: ["coordinator", "service_engineer"], owned: SALES })).toBeNull();
    expect(change({ from: ["coordinator"], to: ["coordinator", "supervisor"], owned: SALES })).toBeNull();
    expect(
      change({ from: ["coordinator"], to: ["coordinator", "supervisor", "service_engineer"], owned: SALES }),
    ).toBeNull();
    // …or move between the roles that may own one.
    expect(change({ from: ["coordinator"], to: ["admin"], owned: SALES })).toBeNull();
  });

  it("refuses to take the last role that can own a sale from someone who owns or shares one", () => {
    expect(change({ from: ["coordinator"], to: ["service_engineer"], owned: { ...NOTHING, workOrders: 1 } })).toBe(
      "Vineeth owns or shares 1 work order. Only coordinators and admins can own sales work — keep Coordinator, or take them off those sales first.",
    );
    expect(
      change({ from: ["coordinator", "service_engineer"], to: ["service_engineer"], owned: SALES }),
    ).toBe(
      "Vineeth owns or shares 1 work order and 1 project. Only coordinators and admins can own sales work — keep Coordinator, or take them off those sales first.",
    );
    expect(
      change({ from: ["coordinator"], to: ["supervisor"], owned: { ...NOTHING, workOrders: 2, projects: 1 } }),
    ).toMatch(/^Vineeth owns or shares 2 work orders and 1 project\. Only coordinators and admins/);
    // A partner who owns nothing else is on a sale all the same.
    expect(change({ from: ["coordinator"], to: ["supervisor"], owned: { ...NOTHING, projects: 3 } })).toMatch(
      /owns or shares 3 projects/,
    );
  });

  it("refuses to take every role that may hold tickets from someone who still holds open tickets", () => {
    expect(change({ from: ["service_engineer"], to: ["coordinator"], owned: { ...NOTHING, activeTickets: 1 } })).toBe(
      "Vineeth still has 1 open service ticket. Only service engineers and supervisors can hold tickets — keep Service Engineer or Supervisor, or reassign them first.",
    );
    // A supervisor may hold tickets too: taking that role away is the same.
    expect(change({ from: ["coordinator", "supervisor"], to: ["coordinator"], owned: TICKETS })).toMatch(
      /still has 2 open service tickets\. Only service engineers and supervisors/,
    );
    expect(
      change({ from: ["supervisor", "service_engineer"], to: ["coordinator"], owned: TICKETS }),
    ).toMatch(/still has 2 open service tickets/);
    expect(change({ from: ["coordinator", "service_engineer"], to: ["coordinator"], owned: TICKETS })).toMatch(
      /still has 2 open service tickets/,
    );
    expect(change({ from: ["service_engineer"], to: ["admin"], owned: TICKETS })).toMatch(
      /still has 2 open service tickets/,
    );
  });

  it("lets an engineer with open tickets take on another role, keeping Service Engineer", () => {
    expect(change({ from: ["service_engineer"], to: ["coordinator", "service_engineer"], owned: TICKETS })).toBeNull();
    expect(change({ from: ["service_engineer"], to: ["supervisor", "service_engineer"], owned: TICKETS })).toBeNull();
  });

  it("checks the sales before the tickets, as the database does", () => {
    expect(
      change({ from: ["coordinator", "service_engineer"], to: ["supervisor"], owned: { ...SALES, activeTickets: 1 } }),
    ).toMatch(/Only coordinators and admins can own sales work/);
  });
});

describe("sameRoles", () => {
  it("compares the roles held, not their order or repeats", () => {
    expect(sameRoles(["coordinator", "service_engineer"], ["service_engineer", "coordinator"])).toBe(true);
    expect(sameRoles(["coordinator"], ["coordinator", "coordinator"])).toBe(true);
    expect(sameRoles(["coordinator"], ["coordinator", "supervisor"])).toBe(false);
    expect(sameRoles([], [])).toBe(true);
  });
});

describe("parseHeldRoles", () => {
  it("accepts any combination of the field roles, in rank order", () => {
    expect(parseHeldRoles(["service_engineer", "coordinator"])).toEqual({
      ok: true,
      data: ["coordinator", "service_engineer"],
    });
    expect(parseHeldRoles(["supervisor", "service_engineer", "coordinator", "supervisor"])).toEqual({
      ok: true,
      data: ["coordinator", "supervisor", "service_engineer"],
    });
    expect(parseHeldRoles(["supervisor"])).toEqual({ ok: true, data: ["supervisor"] });
  });

  it("accepts Admin on its own", () => {
    expect(parseHeldRoles(["admin"])).toEqual({ ok: true, data: ["admin"] });
  });

  it("refuses Admin with any other role", () => {
    expect(parseHeldRoles(["admin", "coordinator"])).toEqual({ ok: false, error: ADMIN_HELD_ALONE });
    expect(parseHeldRoles(["service_engineer", "admin"])).toEqual({ ok: false, error: ADMIN_HELD_ALONE });
  });

  it("asks for at least one role", () => {
    expect(parseHeldRoles([])).toEqual({ ok: false, error: "Choose at least one role." });
  });

  it("never gives the Super Admin seat, alone or with others", () => {
    const seat = { ok: false, error: SUPERADMIN_IMMUTABLE };
    expect(parseHeldRoles(["superadmin"])).toEqual(seat);
    expect(parseHeldRoles(["coordinator", "superadmin"])).toEqual(seat);
  });

  it.each([
    ["not a list", "coordinator"],
    ["a list with something that is not text", ["coordinator", 7]],
    ["an unknown role", ["owner"]],
    ["a role in the wrong case", ["Coordinator"]],
    ["nothing at all", undefined],
  ])("refuses %s, as a server action may be sent anything", (_what, posted) => {
    expect(parseHeldRoles(posted)).toEqual({ ok: false, error: "Invalid role." });
  });
});

describe("toggleHeldRole", () => {
  it("adds and removes field roles, in rank order", () => {
    expect(toggleHeldRole(["coordinator"], "service_engineer", true)).toEqual(["coordinator", "service_engineer"]);
    expect(toggleHeldRole(["service_engineer"], "coordinator", true)).toEqual(["coordinator", "service_engineer"]);
    expect(toggleHeldRole(["coordinator", "service_engineer"], "coordinator", false)).toEqual(["service_engineer"]);
  });

  it("makes Admin exclusive: ticking it leaves it alone, ticking a field role unticks it", () => {
    expect(toggleHeldRole(["coordinator", "supervisor"], "admin", true)).toEqual(["admin"]);
    expect(toggleHeldRole(["admin"], "coordinator", true)).toEqual(["coordinator"]);
  });

  it("can leave nothing ticked (the form then asks for a role)", () => {
    expect(toggleHeldRole(["admin"], "admin", false)).toEqual([]);
  });

  it("never ticks the Super Admin seat", () => {
    expect(toggleHeldRole(["coordinator"], "superadmin", true)).toEqual(["coordinator"]);
  });
});

// --- Editing a member ----------------------------------------------------------

const ALL: TeamEditAuthority = { name: true, phone: true, email: true, password: true };
const NONE: TeamEditAuthority = { name: false, phone: false, email: false, password: false };
const PROFILE_ONLY: TeamEditAuthority = { name: true, phone: true, email: false, password: false };

/** A person as both sides need them: the role worked in, and the roles held. */
type Who = { id: string; role: UserRole; roles: UserRole[] };
const who = (id: string, role: UserRole, roles: UserRole[] = [role]): Who => ({ id, role, roles });

const SUPER = who("super-1", "superadmin");
const ADMIN = who("admin-1", "admin");
const OTHER_ADMIN = who("admin-2", "admin");
const COORDINATOR = who("coord-1", "coordinator");
const ENGINEER = who("eng-1", "service_engineer");
const SUPERVISOR = who("sup-1", "supervisor");
/** Coordinator and service engineer, out on a ticket. */
const FAISAL_ON_A_TICKET = who("faisal-1", "service_engineer", ["coordinator", "service_engineer"]);

describe("teamEditAuthority", () => {
  // Every viewer against every kind of target. The Super Admin is exactly one
  // account, so as a target it is either the viewer (themself) or someone else's.
  type Case = {
    viewer: string;
    by: Who;
    target: string;
    of: Who;
    expected: TeamEditAuthority;
  };
  const MATRIX: Case[] = [
    // The Super Admin: everything, for anyone — admins and themself included.
    { viewer: "superadmin", by: SUPER, target: "themself", of: SUPER, expected: ALL },
    { viewer: "superadmin", by: SUPER, target: "an admin", of: ADMIN, expected: ALL },
    { viewer: "superadmin", by: SUPER, target: "a coordinator", of: COORDINATOR, expected: ALL },
    { viewer: "superadmin", by: SUPER, target: "a service engineer", of: ENGINEER, expected: ALL },
    { viewer: "superadmin", by: SUPER, target: "a supervisor", of: SUPERVISOR, expected: ALL },
    // An admin: name and phone of everyone but the Super Admin; the login only
    // of the field roles and themself.
    { viewer: "admin", by: ADMIN, target: "the superadmin", of: SUPER, expected: NONE },
    { viewer: "admin", by: ADMIN, target: "themself", of: ADMIN, expected: ALL },
    { viewer: "admin", by: ADMIN, target: "another admin", of: OTHER_ADMIN, expected: PROFILE_ONLY },
    { viewer: "admin", by: ADMIN, target: "a coordinator", of: COORDINATOR, expected: ALL },
    { viewer: "admin", by: ADMIN, target: "a service engineer", of: ENGINEER, expected: ALL },
    { viewer: "admin", by: ADMIN, target: "a supervisor", of: SUPERVISOR, expected: ALL },
    // Everyone else gets nothing — not even their own row.
    { viewer: "coordinator", by: COORDINATOR, target: "the superadmin", of: SUPER, expected: NONE },
    { viewer: "coordinator", by: COORDINATOR, target: "an admin", of: ADMIN, expected: NONE },
    { viewer: "coordinator", by: COORDINATOR, target: "themself", of: COORDINATOR, expected: NONE },
    { viewer: "coordinator", by: COORDINATOR, target: "a service engineer", of: ENGINEER, expected: NONE },
    { viewer: "service_engineer", by: ENGINEER, target: "the superadmin", of: SUPER, expected: NONE },
    { viewer: "service_engineer", by: ENGINEER, target: "an admin", of: ADMIN, expected: NONE },
    { viewer: "service_engineer", by: ENGINEER, target: "a coordinator", of: COORDINATOR, expected: NONE },
    { viewer: "service_engineer", by: ENGINEER, target: "themself", of: ENGINEER, expected: NONE },
    { viewer: "coordinator", by: COORDINATOR, target: "a supervisor", of: SUPERVISOR, expected: NONE },
    { viewer: "service_engineer", by: ENGINEER, target: "a supervisor", of: SUPERVISOR, expected: NONE },
    { viewer: "supervisor", by: SUPERVISOR, target: "the superadmin", of: SUPER, expected: NONE },
    { viewer: "supervisor", by: SUPERVISOR, target: "an admin", of: ADMIN, expected: NONE },
    { viewer: "supervisor", by: SUPERVISOR, target: "a coordinator", of: COORDINATOR, expected: NONE },
    { viewer: "supervisor", by: SUPERVISOR, target: "a service engineer", of: ENGINEER, expected: NONE },
    { viewer: "supervisor", by: SUPERVISOR, target: "themself", of: SUPERVISOR, expected: NONE },
  ];

  it.each(MATRIX)("a $viewer viewing $target", ({ by, of, expected }) => {
    expect(teamEditAuthority(by, of)).toEqual(expected);
  });

  it("covers every viewer role against every target role", () => {
    const roles: UserRole[] = ["superadmin", "admin", "coordinator", "service_engineer", "supervisor"];
    const covered = new Set(MATRIX.map(({ by, of }) => `${by.role}>${of.role}`));
    for (const viewer of roles) {
      for (const target of roles) {
        expect(covered.has(`${viewer}>${target}`), `${viewer} > ${target}`).toBe(true);
      }
    }
  });

  it("keeps an admin's hands off another admin's login but not off their profile", () => {
    const allowed = teamEditAuthority(ADMIN, OTHER_ADMIN);
    expect(allowed.email).toBe(false);
    expect(allowed.password).toBe(false);
    expect(allowed.name).toBe(true);
    expect(allowed.phone).toBe(true);
  });

  it("returns a fresh object each call, so a caller cannot corrupt the next answer", () => {
    const first = teamEditAuthority(SUPER, ADMIN);
    first.email = false;
    expect(teamEditAuthority(SUPER, ADMIN).email).toBe(true);
  });
});

describe("roleChangeAuthority", () => {
  const YES = { allowed: true };
  const SELF = { allowed: false, reason: "You cannot change your own roles." };
  const SEAT = {
    allowed: false,
    reason: "The Super Admin role cannot be changed here. It is set directly on the database.",
  };
  const ADMINS_RESERVED = {
    allowed: false,
    reason: "Only the Super Admin can change an admin's role.",
  };
  const NOT_OFFICE = { allowed: false, reason: "Only office staff can change roles." };
  const OTHER_COORDINATOR = who("coord-2", "coordinator");
  const OTHER_ENGINEER = who("eng-2", "service_engineer");

  type Case = { viewer: string; by: Who; target: string; of: Who; expected: object };
  const MATRIX: Case[] = [
    // The Super Admin: anyone's but their own — admins included.
    { viewer: "superadmin", by: SUPER, target: "themself", of: SUPER, expected: SELF },
    { viewer: "superadmin", by: SUPER, target: "an admin", of: ADMIN, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a coordinator", of: COORDINATOR, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a service engineer", of: ENGINEER, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a supervisor", of: SUPERVISOR, expected: YES },
    // An admin: the field roles' only.
    { viewer: "admin", by: ADMIN, target: "the superadmin", of: SUPER, expected: SEAT },
    { viewer: "admin", by: ADMIN, target: "themself", of: ADMIN, expected: SELF },
    { viewer: "admin", by: ADMIN, target: "another admin", of: OTHER_ADMIN, expected: ADMINS_RESERVED },
    { viewer: "admin", by: ADMIN, target: "a coordinator", of: COORDINATOR, expected: YES },
    { viewer: "admin", by: ADMIN, target: "a service engineer", of: ENGINEER, expected: YES },
    { viewer: "admin", by: ADMIN, target: "a supervisor", of: SUPERVISOR, expected: YES },
    // Field roles change nobody's, not even their own.
    { viewer: "coordinator", by: COORDINATOR, target: "the superadmin", of: SUPER, expected: NOT_OFFICE },
    { viewer: "coordinator", by: COORDINATOR, target: "an admin", of: ADMIN, expected: NOT_OFFICE },
    { viewer: "coordinator", by: COORDINATOR, target: "themself", of: COORDINATOR, expected: NOT_OFFICE },
    { viewer: "coordinator", by: COORDINATOR, target: "another coordinator", of: OTHER_COORDINATOR, expected: NOT_OFFICE },
    { viewer: "coordinator", by: COORDINATOR, target: "a service engineer", of: ENGINEER, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "the superadmin", of: SUPER, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "an admin", of: ADMIN, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "a coordinator", of: COORDINATOR, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "themself", of: ENGINEER, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "another engineer", of: OTHER_ENGINEER, expected: NOT_OFFICE },
    { viewer: "coordinator", by: COORDINATOR, target: "a supervisor", of: SUPERVISOR, expected: NOT_OFFICE },
    { viewer: "service_engineer", by: ENGINEER, target: "a supervisor", of: SUPERVISOR, expected: NOT_OFFICE },
    { viewer: "supervisor", by: SUPERVISOR, target: "the superadmin", of: SUPER, expected: NOT_OFFICE },
    { viewer: "supervisor", by: SUPERVISOR, target: "an admin", of: ADMIN, expected: NOT_OFFICE },
    { viewer: "supervisor", by: SUPERVISOR, target: "a coordinator", of: COORDINATOR, expected: NOT_OFFICE },
    { viewer: "supervisor", by: SUPERVISOR, target: "a service engineer", of: ENGINEER, expected: NOT_OFFICE },
    { viewer: "supervisor", by: SUPERVISOR, target: "themself", of: SUPERVISOR, expected: NOT_OFFICE },
  ];

  it.each(MATRIX)("a $viewer changing $target", ({ by, of, expected }) => {
    expect(roleChangeAuthority(by, of)).toEqual(expected);
  });

  it("covers every viewer role against every target role", () => {
    const roles: UserRole[] = ["superadmin", "admin", "coordinator", "service_engineer", "supervisor"];
    const covered = new Set(MATRIX.map(({ by, of }) => `${by.role}>${of.role}`));
    for (const viewer of roles) {
      for (const target of roles) {
        expect(covered.has(`${viewer}>${target}`), `${viewer} > ${target}`).toBe(true);
      }
    }
  });

  it("goes by the id for 'yourself', whatever the role", () => {
    expect(roleChangeAuthority(SUPER, { id: SUPER.id, roles: ["coordinator"] })).toEqual(SELF);
  });
});

describe("teamDeleteAuthority", () => {
  const YES = { allowed: true };
  const SELF = { allowed: false, reason: "You cannot delete your own account." };
  const SEAT = { allowed: false, reason: "The Super Admin account cannot be deleted here." };
  const NOT_DELETER = {
    allowed: false,
    reason: "Only Admin or Super Admin can delete team members.",
  };
  const ADMINS_RESERVED = { allowed: false, reason: "Only the Super Admin can delete an admin." };
  const OTHER_COORDINATOR = who("coord-2", "coordinator");
  const OTHER_ENGINEER = who("eng-2", "service_engineer");

  type Case = { viewer: string; by: Who; target: string; of: Who; expected: object };
  // Every viewer against every kind of target; matches the `profiles_delete` policy.
  const MATRIX: Case[] = [
    // The Super Admin: anyone but themself.
    { viewer: "superadmin", by: SUPER, target: "themself", of: SUPER, expected: SELF },
    { viewer: "superadmin", by: SUPER, target: "an admin", of: ADMIN, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a coordinator", of: COORDINATOR, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a service engineer", of: ENGINEER, expected: YES },
    { viewer: "superadmin", by: SUPER, target: "a supervisor", of: SUPERVISOR, expected: YES },
    // An admin: the field roles only — coordinators, engineers and supervisors.
    { viewer: "admin", by: ADMIN, target: "the superadmin", of: SUPER, expected: SEAT },
    { viewer: "admin", by: ADMIN, target: "themself", of: ADMIN, expected: SELF },
    { viewer: "admin", by: ADMIN, target: "another admin", of: OTHER_ADMIN, expected: ADMINS_RESERVED },
    { viewer: "admin", by: ADMIN, target: "a coordinator", of: COORDINATOR, expected: YES },
    { viewer: "admin", by: ADMIN, target: "a service engineer", of: ENGINEER, expected: YES },
    { viewer: "admin", by: ADMIN, target: "a supervisor", of: SUPERVISOR, expected: YES },
    // Field roles delete nobody.
    { viewer: "coordinator", by: COORDINATOR, target: "the superadmin", of: SUPER, expected: SEAT },
    { viewer: "coordinator", by: COORDINATOR, target: "an admin", of: ADMIN, expected: NOT_DELETER },
    { viewer: "coordinator", by: COORDINATOR, target: "themself", of: COORDINATOR, expected: SELF },
    { viewer: "coordinator", by: COORDINATOR, target: "another coordinator", of: OTHER_COORDINATOR, expected: NOT_DELETER },
    { viewer: "coordinator", by: COORDINATOR, target: "a service engineer", of: ENGINEER, expected: NOT_DELETER },
    { viewer: "service_engineer", by: ENGINEER, target: "the superadmin", of: SUPER, expected: SEAT },
    { viewer: "service_engineer", by: ENGINEER, target: "an admin", of: ADMIN, expected: NOT_DELETER },
    { viewer: "service_engineer", by: ENGINEER, target: "a coordinator", of: COORDINATOR, expected: NOT_DELETER },
    { viewer: "service_engineer", by: ENGINEER, target: "themself", of: ENGINEER, expected: SELF },
    { viewer: "service_engineer", by: ENGINEER, target: "another engineer", of: OTHER_ENGINEER, expected: NOT_DELETER },
    { viewer: "coordinator", by: COORDINATOR, target: "a supervisor", of: SUPERVISOR, expected: NOT_DELETER },
    { viewer: "service_engineer", by: ENGINEER, target: "a supervisor", of: SUPERVISOR, expected: NOT_DELETER },
    { viewer: "supervisor", by: SUPERVISOR, target: "the superadmin", of: SUPER, expected: SEAT },
    { viewer: "supervisor", by: SUPERVISOR, target: "an admin", of: ADMIN, expected: NOT_DELETER },
    { viewer: "supervisor", by: SUPERVISOR, target: "a coordinator", of: COORDINATOR, expected: NOT_DELETER },
    { viewer: "supervisor", by: SUPERVISOR, target: "a service engineer", of: ENGINEER, expected: NOT_DELETER },
    { viewer: "supervisor", by: SUPERVISOR, target: "themself", of: SUPERVISOR, expected: SELF },
  ];

  it.each(MATRIX)("a $viewer deleting $target", ({ by, of, expected }) => {
    expect(teamDeleteAuthority(by, of)).toEqual(expected);
  });

  it("covers every viewer role against every target role", () => {
    const roles: UserRole[] = ["superadmin", "admin", "coordinator", "service_engineer", "supervisor"];
    const covered = new Set(MATRIX.map(({ by, of }) => `${by.role}>${of.role}`));
    for (const viewer of roles) {
      for (const target of roles) {
        expect(covered.has(`${viewer}>${target}`), `${viewer} > ${target}`).toBe(true);
      }
    }
  });

  it("never lets anyone delete the Super Admin — not even the Super Admin", () => {
    for (const by of [SUPER, ADMIN, COORDINATOR, ENGINEER, SUPERVISOR]) {
      expect(teamDeleteAuthority(by, SUPER).allowed).toBe(false);
    }
    // A second Super Admin row (impossible by the unique index) is refused too.
    expect(teamDeleteAuthority(SUPER, { id: "super-2", roles: ["superadmin"] }).allowed).toBe(false);
  });

  it("goes by the id for 'yourself', whatever the role", () => {
    expect(teamDeleteAuthority(ADMIN, { id: ADMIN.id, roles: ["coordinator"] })).toEqual(SELF);
  });
});

describe("members who hold several roles", () => {
  // Impossible today (an office role is held alone, by a database CHECK), but
  // the rules must not depend on that: whatever role such a member works in,
  // they keep an admin's protection.
  const ADMIN_AS_COORDINATOR = who("admin-3", "coordinator", ["admin", "coordinator"]);

  it("judges a member by every role held, never by the one they work in", () => {
    // Faisal works as an engineer just now; he holds only field roles.
    expect(teamEditAuthority(ADMIN, FAISAL_ON_A_TICKET)).toEqual(ALL);
    expect(roleChangeAuthority(ADMIN, FAISAL_ON_A_TICKET)).toEqual({ allowed: true });
    expect(teamDeleteAuthority(ADMIN, FAISAL_ON_A_TICKET)).toEqual({ allowed: true });
  });

  it("keeps an admin's protection while they work in a field role", () => {
    expect(teamEditAuthority(ADMIN, ADMIN_AS_COORDINATOR)).toEqual(PROFILE_ONLY);
    expect(roleChangeAuthority(ADMIN, ADMIN_AS_COORDINATOR)).toEqual({
      allowed: false,
      reason: "Only the Super Admin can change an admin's role.",
    });
    expect(teamDeleteAuthority(ADMIN, ADMIN_AS_COORDINATOR)).toEqual({
      allowed: false,
      reason: "Only the Super Admin can delete an admin.",
    });
    // …and the Super Admin keeps theirs over them.
    expect(teamEditAuthority(SUPER, ADMIN_AS_COORDINATOR)).toEqual(ALL);
    expect(roleChangeAuthority(SUPER, ADMIN_AS_COORDINATOR)).toEqual({ allowed: true });
    expect(teamDeleteAuthority(SUPER, ADMIN_AS_COORDINATOR)).toEqual({ allowed: true });
  });

  it("protects the Super Admin seat by the roles held, whatever role is reported", () => {
    const seat = { id: "super-9", roles: ["superadmin"] as UserRole[] };
    expect(teamEditAuthority(ADMIN, seat)).toEqual(NONE);
    expect(roleChangeAuthority(SUPER, seat).allowed).toBe(false);
    expect(teamDeleteAuthority(SUPER, seat).allowed).toBe(false);
  });

  it.each([
    ["missing", undefined],
    ["empty", []],
  ])("offers nothing for a member whose roles are %s — never guesses a field member", (_what, roles) => {
    const unknown = { id: "who-1", roles: roles as unknown as UserRole[] };
    expect(teamEditAuthority(ADMIN, unknown)).toEqual(NONE);
    expect(roleChangeAuthority(ADMIN, unknown)).toEqual({ allowed: false, reason: ROLES_UNREAD });
    expect(roleChangeAuthority(SUPER, unknown)).toEqual({ allowed: false, reason: ROLES_UNREAD });
    expect(teamDeleteAuthority(ADMIN, unknown)).toEqual({ allowed: false, reason: ROLES_UNREAD });
    expect(teamDeleteAuthority(SUPER, unknown)).toEqual({ allowed: false, reason: ROLES_UNREAD });
    // The Super Admin edits anyone's details, so there is nothing to protect there.
    expect(teamEditAuthority(SUPER, unknown)).toEqual(ALL);
  });

  it("refuses an admin's edit of a member whose roles could not be read, saying so", () => {
    const result = planTeamEdit({
      viewer: ADMIN,
      target: {
        id: "who-1",
        roles: [],
        full_name: "Nobody Known",
        phone: null,
        email: "nobody@bsssolar.test",
      },
      posted: { fullName: "Somebody Known" },
      accounts: [],
    });
    expect(result).toEqual({ ok: false, error: ROLES_UNREAD });
  });
});

describe("canEditMember", () => {
  it("is true when any one field may be changed", () => {
    expect(canEditMember(ALL)).toBe(true);
    expect(canEditMember(PROFILE_ONLY)).toBe(true);
    expect(canEditMember({ ...NONE, phone: true })).toBe(true);
  });

  it("is false when nothing may be", () => {
    expect(canEditMember(NONE)).toBe(false);
  });
});

describe("hasPlaceholderEmail", () => {
  it("spots the reserved .invalid domain, in any case", () => {
    expect(hasPlaceholderEmail("ravi@bsssolar.invalid")).toBe(true);
    expect(hasPlaceholderEmail("RAVI@BSSSOLAR.INVALID")).toBe(true);
    expect(hasPlaceholderEmail(" ravi@bsssolar.invalid ")).toBe(true);
  });

  it("leaves real addresses, unknown ones and look-alikes alone", () => {
    expect(hasPlaceholderEmail("ravi@bsssolar.in")).toBe(false);
    expect(hasPlaceholderEmail("ravi@invalid.in")).toBe(false);
    expect(hasPlaceholderEmail("invalid@bsssolar.com")).toBe(false);
    expect(hasPlaceholderEmail(null)).toBe(false);
  });
});

describe("planTeamEdit", () => {
  const RAVEE: TeamEditTarget = {
    id: COORDINATOR.id,
    roles: ["coordinator"],
    full_name: "Ravee Kumar",
    phone: "9048001332",
    email: "ravi@bsssolar.invalid",
  };
  const ACCOUNTS: TeamEditAccount[] = [
    { id: RAVEE.id, fullName: "Ravee Kumar", email: "ravi@bsssolar.invalid" },
    { id: SUPER.id, fullName: "BSS SuperAdmin", email: "super@bsssolar.test" },
    { id: ADMIN.id, fullName: "BSS Admin", email: "admin@bsssolar.test" },
    { id: OTHER_ADMIN.id, fullName: "Meera Pillai", email: "meera@bsssolar.test" },
    { id: "priya-1", fullName: "Priya Suresh", email: "priya@bsssolar.test" },
  ];

  const plan = (
    posted: TeamEditPosted,
    options: { viewer?: Who; target?: TeamEditTarget } = {},
  ) =>
    planTeamEdit({
      viewer: options.viewer ?? ADMIN,
      target: options.target ?? RAVEE,
      posted,
      accounts: ACCOUNTS,
    });

  const refused = (result: ReturnType<typeof plan>) =>
    result.ok ? "(accepted)" : result.error;

  describe("what it writes", () => {
    it("plans nothing when nothing changed", () => {
      expect(plan({})).toEqual({ ok: true, data: { profile: null, auth: null } });
      // A form that posts every field as it already is changes nothing either.
      expect(
        plan({
          fullName: "Ravee Kumar",
          phone: "9048001332",
          email: "ravi@bsssolar.invalid",
          password: "",
        }),
      ).toEqual({ ok: true, data: { profile: null, auth: null } });
    });

    it("renames: the profile, and the name Auth keeps beside the login", () => {
      expect(plan({ fullName: "Ravi Kumar" })).toEqual({
        ok: true,
        data: { profile: { full_name: "Ravi Kumar" }, auth: { fullName: "Ravi Kumar" } },
      });
    });

    it("stores a name trimmed, with runs of spaces made single", () => {
      expect(plan({ fullName: "  Ravi   Kumar  " })).toMatchObject({
        ok: true,
        data: { profile: { full_name: "Ravi Kumar" } },
      });
    });

    it("changes only the phone without touching Auth", () => {
      expect(plan({ phone: " 0471 2439322 " })).toEqual({
        ok: true,
        data: { profile: { phone: "0471 2439322" }, auth: null },
      });
    });

    it("clears the phone when it is emptied", () => {
      expect(plan({ phone: "  " })).toEqual({
        ok: true,
        data: { profile: { phone: null }, auth: null },
      });
      // …and an empty phone on a member who has none is no change.
      expect(plan({ phone: "" }, { target: { ...RAVEE, phone: null } })).toEqual({
        ok: true,
        data: { profile: null, auth: null },
      });
    });

    it("sets the e-mail trimmed and lower-cased", () => {
      expect(plan({ email: "  Ravi.Kumar@BSSSolar.IN " })).toEqual({
        ok: true,
        data: { profile: null, auth: { email: "ravi.kumar@bsssolar.in" } },
      });
    });

    it("does not count a different spelling of the same e-mail as a change", () => {
      expect(
        plan({ email: "RAVI@bsssolar.invalid" }),
      ).toEqual({ ok: true, data: { profile: null, auth: null } });
    });

    it("sets a new password, exactly as typed", () => {
      const password = "  correct horse battery  ";
      expect(plan({ password })).toEqual({
        ok: true,
        data: { profile: null, auth: { password } },
      });
    });

    it.each([undefined, "", "   "])("keeps the current password when the field is %j", (password) => {
      expect(plan({ password })).toEqual({ ok: true, data: { profile: null, auth: null } });
    });

    it("plans every field in one edit", () => {
      expect(
        plan({
          fullName: "Ravi Kumar",
          phone: "9847012345",
          email: "ravi@bsssolar.in",
          password: "a-brand-new-secret",
        }),
      ).toEqual({
        ok: true,
        data: {
          profile: { full_name: "Ravi Kumar", phone: "9847012345" },
          auth: {
            email: "ravi@bsssolar.in",
            password: "a-brand-new-secret",
            fullName: "Ravi Kumar",
          },
        },
      });
    });

    it("never plans a role", () => {
      const result = plan({ fullName: "Ravi Kumar", email: "ravi@bsssolar.in" });
      expect(JSON.stringify(result)).not.toMatch(/role/);
    });
  });

  describe("who may change what", () => {
    it("lets the Super Admin change an admin's e-mail and password", () => {
      const meera: TeamEditTarget = {
        id: OTHER_ADMIN.id,
        roles: ["admin"],
        full_name: "Meera Pillai",
        phone: null,
        email: "meera@bsssolar.test",
      };
      expect(
        plan({ email: "meera@bsssolar.in", password: "a-brand-new-secret" }, { viewer: SUPER, target: meera }),
      ).toEqual({
        ok: true,
        data: {
          profile: null,
          auth: { email: "meera@bsssolar.in", password: "a-brand-new-secret" },
        },
      });
    });

    describe("an admin editing another admin", () => {
      const meera: TeamEditTarget = {
        id: OTHER_ADMIN.id,
        roles: ["admin"],
        full_name: "Meera Pillai",
        phone: null,
        email: "meera@bsssolar.test",
      };
      const asAdmin = (posted: TeamEditPosted) => plan(posted, { viewer: ADMIN, target: meera });

      it("may correct the name and phone", () => {
        expect(asAdmin({ fullName: "Meera Pillay", phone: "9847000000" })).toEqual({
          ok: true,
          data: {
            profile: { full_name: "Meera Pillay", phone: "9847000000" },
            auth: { fullName: "Meera Pillay" },
          },
        });
      });

      it("may not change the e-mail", () => {
        expect(refused(asAdmin({ email: "meera@elsewhere.in" }))).toBe(ADMIN_LOGIN_RESERVED);
      });

      it("may not change the password", () => {
        expect(refused(asAdmin({ password: "a-brand-new-secret" }))).toBe(ADMIN_LOGIN_RESERVED);
      });

      it("is refused whole when a permitted change rides along with a forbidden one", () => {
        expect(refused(asAdmin({ fullName: "Meera Pillay", email: "meera@elsewhere.in" }))).toBe(
          ADMIN_LOGIN_RESERVED,
        );
      });

      it("is not penalised for posting the e-mail unchanged", () => {
        expect(asAdmin({ fullName: "Meera Pillay", email: "meera@bsssolar.test", password: "" })).toMatchObject({
          ok: true,
          data: { profile: { full_name: "Meera Pillay" }, auth: { fullName: "Meera Pillay" } },
        });
      });
    });

    it("lets an admin change their own e-mail and password", () => {
      const self: TeamEditTarget = {
        id: ADMIN.id,
        roles: ["admin"],
        full_name: "BSS Admin",
        phone: null,
        email: "admin@bsssolar.test",
      };
      expect(
        plan({ email: "office@bsssolar.in", password: "a-brand-new-secret" }, { viewer: ADMIN, target: self }),
      ).toMatchObject({ ok: true, data: { auth: { email: "office@bsssolar.in", password: "a-brand-new-secret" } } });
    });

    describe("the Super Admin's own details", () => {
      const boss: TeamEditTarget = {
        id: SUPER.id,
        roles: ["superadmin"],
        full_name: "BSS SuperAdmin",
        phone: null,
        email: "super@bsssolar.test",
      };
      const asAdmin = (posted: TeamEditPosted) => plan(posted, { viewer: ADMIN, target: boss });
      const REFUSAL = "Only the Super Admin can change the Super Admin's details.";

      it.each([
        ["name", { fullName: "Boss" }],
        ["phone", { phone: "9847000000" }],
        ["e-mail", { email: "boss@elsewhere.in" }],
        ["password", { password: "a-brand-new-secret" }],
      ] as [string, TeamEditPosted][])("refuses an admin changing their %s", (_field, posted) => {
        expect(refused(asAdmin(posted))).toBe(REFUSAL);
      });

      it("refuses an admin even when the form changes nothing", () => {
        expect(refused(asAdmin({}))).toBe(REFUSAL);
        expect(refused(asAdmin({ fullName: "BSS SuperAdmin" }))).toBe(REFUSAL);
      });

      it("lets the Super Admin change their own", () => {
        expect(
          plan(
            { fullName: "BSS Super Admin", email: "boss@bsssolar.in", password: "a-brand-new-secret" },
            { viewer: SUPER, target: boss },
          ),
        ).toMatchObject({
          ok: true,
          data: { profile: { full_name: "BSS Super Admin" }, auth: { email: "boss@bsssolar.in" } },
        });
      });
    });

    it.each([
      ["a coordinator", COORDINATOR],
      ["a service engineer", ENGINEER],
    ])("refuses %s, whatever they post", (_who, viewer) => {
      expect(refused(plan({ fullName: "Ravi Kumar" }, { viewer }))).toBe(
        "Only office staff can edit team members.",
      );
      expect(refused(plan({}, { viewer }))).toBe("Only office staff can edit team members.");
    });
  });

  describe("validation", () => {
    it("wants a name of 2 to 80 characters once trimmed", () => {
      const MESSAGE = "The name must be 2–80 characters.";
      expect(refused(plan({ fullName: "" }))).toBe(MESSAGE);
      expect(refused(plan({ fullName: "  R  " }))).toBe(MESSAGE);
      expect(refused(plan({ fullName: "R".repeat(81) }))).toBe(MESSAGE);
      expect(plan({ fullName: "Ra" }).ok).toBe(true);
      expect(plan({ fullName: "R".repeat(80) }).ok).toBe(true);
    });

    it("wants an e-mail address", () => {
      for (const email of ["", "ravi", "ravi@", "@bsssolar.in", "ravi@bsssolar", "ra vi@bsssolar.in", `${"a".repeat(250)}@x.in`]) {
        expect(refused(plan({ email })), email).toBe("Enter a valid e-mail address.");
      }
      expect(plan({ email: "ravi+sales@bsssolar.co.in" }).ok).toBe(true);
    });

    it("caps the phone number", () => {
      expect(refused(plan({ phone: "9".repeat(TEAM_PHONE_MAX_LENGTH + 1) }))).toBe(
        `The phone number can be at most ${TEAM_PHONE_MAX_LENGTH} characters.`,
      );
      expect(plan({ phone: "9".repeat(TEAM_PHONE_MAX_LENGTH) }).ok).toBe(true);
    });

    it("wants a password of the minimum length, and not more than Auth can hash", () => {
      expect(refused(plan({ password: "x".repeat(MIN_PASSWORD_LENGTH - 1) }))).toBe(
        `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      );
      expect(refused(plan({ password: "x".repeat(TEAM_PASSWORD_MAX_LENGTH + 1) }))).toBe(
        `The password can be at most ${TEAM_PASSWORD_MAX_LENGTH} characters.`,
      );
      expect(plan({ password: "x".repeat(MIN_PASSWORD_LENGTH) }).ok).toBe(true);
      expect(plan({ password: "x".repeat(TEAM_PASSWORD_MAX_LENGTH) }).ok).toBe(true);
    });

    it("never repeats the password in a message", () => {
      const password = "short-pw";
      expect(refused(plan({ password }))).not.toContain(password);
    });

    it("does not re-validate what was not changed", () => {
      // A legacy one-letter name that is not being touched must not block a phone fix.
      const legacy: TeamEditTarget = { ...RAVEE, full_name: "R" };
      expect(plan({ fullName: "R", phone: "9847012345" }, { target: legacy }).ok).toBe(true);
    });
  });

  describe("duplicates", () => {
    it("refuses another account's name, ignoring case and spacing", () => {
      for (const fullName of ["Priya Suresh", "priya suresh", "PRIYA   SURESH", " Priya Suresh "]) {
        expect(refused(plan({ fullName })), fullName).toMatch(
          /^Another team member is already named "/,
        );
      }
    });

    it("says why: the importer finds coordinators by name", () => {
      expect(refused(plan({ fullName: "Priya Suresh" }))).toBe(
        'Another team member is already named "Priya Suresh". Names must be unique — the bulk import finds coordinators by name.',
      );
    });

    it("lets a name differ from another's by more than case", () => {
      expect(plan({ fullName: "Priya Suresh Nair" }).ok).toBe(true);
      expect(plan({ fullName: "Priya Sureshan" }).ok).toBe(true);
    });

    it("lets a member change the case of their own name", () => {
      expect(plan({ fullName: "ravee kumar" })).toMatchObject({
        ok: true,
        data: { profile: { full_name: "ravee kumar" } },
      });
    });

    it("does not let a name that is already taken block an edit that leaves the name alone", () => {
      // A duplicate that already exists in the data is not this edit's problem.
      const twin: TeamEditTarget = { ...RAVEE, full_name: "Priya Suresh" };
      expect(plan({ fullName: "Priya Suresh", phone: "9847012345" }, { target: twin })).toMatchObject({
        ok: true,
        data: { profile: { phone: "9847012345" } },
      });
    });

    it("refuses another account's e-mail, ignoring case", () => {
      expect(refused(plan({ email: "Priya@BSSSolar.test" }))).toBe(
        "priya@bsssolar.test already belongs to another team member.",
      );
    });

    it("lets a member keep or re-case their own e-mail", () => {
      expect(plan({ email: "RAVI@bsssolar.invalid" }).ok).toBe(true);
    });

    it("answers a forbidden change before a duplicate, so a refusal reveals nothing about the team", () => {
      const meera: TeamEditTarget = {
        id: OTHER_ADMIN.id,
        roles: ["admin"],
        full_name: "Meera Pillai",
        phone: null,
        email: "meera@bsssolar.test",
      };
      // Super's address is taken, but an admin is told only that it is not theirs to change.
      expect(refused(plan({ email: "super@bsssolar.test" }, { viewer: ADMIN, target: meera }))).toBe(
        ADMIN_LOGIN_RESERVED,
      );
    });

    it("validates before it looks for duplicates", () => {
      const result = planTeamEdit({
        viewer: ADMIN,
        target: RAVEE,
        posted: { fullName: "P" },
        accounts: [{ id: "someone", fullName: "P", email: null }],
      });
      expect(refused(result)).toBe("The name must be 2–80 characters.");
    });
  });
});
