import { describe, it, expect } from "vitest";
import type { UserRole } from "@/lib/types";
import {
  ASSIGNABLE_ROLES,
  DELETE_ROLES,
  OFFICE_ROLES,
  ROLE_LABELS,
  ROLE_RANK,
  TICKET_ASSIGNEE_ROLES,
  TICKET_MANAGER_ROLES,
  TICKET_RAISER_ROLES,
  TICKET_ROLES,
  WORK_ORDER_OWNER_ROLES,
  WORK_ORDER_ROLES,
  canDeleteRole,
  canHoldTickets,
  canManageTickets,
  canonicalRoles,
  canUseWorkOrders,
  ticketAssigneeLabel,
  deleteRolesLabel,
  heldRolesLabel,
  holdsAnyRole,
  holdsOfficeRole,
  holdsOnlyRoles,
  holdsRole,
  isAssignableRole,
  isCoordinatorRole,
  isOfficeRole,
  isServiceEngineerRole,
  isSuperAdminRole,
  isSupervisorRole,
  isUserRole,
  rankedRole,
  roleOptions,
} from "./role";

const ALL_ROLES: UserRole[] = [
  "coordinator",
  "service_engineer",
  "admin",
  "superadmin",
  "supervisor",
];

describe("ROLE_LABELS", () => {
  it("labels every role", () => {
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...ALL_ROLES].sort());
    expect(ROLE_LABELS.service_engineer).toBe("Service Engineer");
    expect(ROLE_LABELS.supervisor).toBe("Supervisor");
    for (const role of ALL_ROLES) expect(ROLE_LABELS[role].trim()).not.toBe("");
  });
});

describe("isOfficeRole", () => {
  it("includes the SuperAdmin — it is a superset of admin", () => {
    expect(isOfficeRole("superadmin")).toBe(true);
    expect(isOfficeRole("admin")).toBe(true);
  });

  it("excludes the field roles — a supervisor is not the office", () => {
    expect(isOfficeRole("coordinator")).toBe(false);
    expect(isOfficeRole("service_engineer")).toBe(false);
    expect(isOfficeRole("supervisor")).toBe(false);
  });

  it("agrees with OFFICE_ROLES", () => {
    expect(OFFICE_ROLES).toEqual(["admin", "superadmin"]);
    for (const role of ALL_ROLES) expect(isOfficeRole(role)).toBe(OFFICE_ROLES.includes(role));
  });
});

describe("isSuperAdminRole / isServiceEngineerRole / isSupervisorRole / isCoordinatorRole", () => {
  it.each(ALL_ROLES)("classifies %s", (role) => {
    expect(isSuperAdminRole(role)).toBe(role === "superadmin");
    expect(isServiceEngineerRole(role)).toBe(role === "service_engineer");
    expect(isSupervisorRole(role)).toBe(role === "supervisor");
    expect(isCoordinatorRole(role)).toBe(role === "coordinator");
  });
});

describe("module role sets", () => {
  it("keeps service engineers and supervisors out of the sales pipeline", () => {
    expect([...WORK_ORDER_ROLES].sort()).toEqual(["admin", "coordinator", "superadmin"]);
    expect(canUseWorkOrders("service_engineer")).toBe(false);
    expect(canUseWorkOrders("supervisor")).toBe(false);
    for (const role of ["coordinator", "admin", "superadmin"] as const) {
      expect(canUseWorkOrders(role)).toBe(true);
    }
  });

  it("never lets a service engineer or supervisor own a work order (mirrors guard_work_order_owner)", () => {
    expect(WORK_ORDER_OWNER_ROLES).not.toContain("service_engineer");
    expect(WORK_ORDER_OWNER_ROLES).not.toContain("supervisor");
    expect([...WORK_ORDER_OWNER_ROLES].sort()).toEqual(["admin", "coordinator", "superadmin"]);
  });

  it("opens service tickets to every role", () => {
    expect([...TICKET_ROLES].sort()).toEqual([...ALL_ROLES].sort());
  });

  it("lets the office and supervisors run tickets (twin of can_manage_tickets())", () => {
    expect([...TICKET_MANAGER_ROLES].sort()).toEqual(["admin", "superadmin", "supervisor"]);
    for (const role of ALL_ROLES) {
      expect(canManageTickets(role)).toBe(TICKET_MANAGER_ROLES.includes(role));
    }
    expect(canManageTickets("coordinator")).toBe(false);
    expect(canManageTickets("service_engineer")).toBe(false);
  });

  it("lets the managers and coordinators raise tickets, never an engineer", () => {
    expect([...TICKET_RAISER_ROLES].sort()).toEqual([
      "admin",
      "coordinator",
      "superadmin",
      "supervisor",
    ]);
    expect(TICKET_RAISER_ROLES).not.toContain("service_engineer");
  });

  it("gives the office every module", () => {
    for (const role of OFFICE_ROLES) {
      expect(WORK_ORDER_ROLES).toContain(role);
      expect(TICKET_ROLES).toContain(role);
    }
  });
});

describe("DELETE_ROLES — who may delete", () => {
  it("is the Super Admin and, for now, the Admin", () => {
    expect(DELETE_ROLES).toEqual(["admin", "superadmin"]);
  });

  it("never includes a field role", () => {
    expect(DELETE_ROLES).not.toContain("coordinator");
    expect(DELETE_ROLES).not.toContain("service_engineer");
    expect(DELETE_ROLES).not.toContain("supervisor");
  });

  it("is office staff only", () => {
    for (const role of DELETE_ROLES) expect(isOfficeRole(role)).toBe(true);
  });

  it.each(ALL_ROLES)("canDeleteRole agrees with the list for %s", (role) => {
    expect(canDeleteRole(role)).toBe(DELETE_ROLES.includes(role));
  });

  it("always keeps the Super Admin a deleter", () => {
    expect(canDeleteRole("superadmin")).toBe(true);
  });
});

describe("deleteRolesLabel", () => {
  it("names who may delete today", () => {
    expect(deleteRolesLabel()).toBe("Admin or Super Admin");
  });

  it("follows the list once admins lose it", () => {
    expect(deleteRolesLabel(["superadmin"])).toBe("Super Admin");
  });

  it("joins a longer list with commas and a final 'or'", () => {
    expect(deleteRolesLabel(["coordinator", "admin", "superadmin"])).toBe(
      "Coordinator, Admin or Super Admin",
    );
  });

  it("is empty for nobody", () => {
    expect(deleteRolesLabel([])).toBe("");
  });

  it("uses the registry's labels", () => {
    expect(deleteRolesLabel(["service_engineer"])).toBe(ROLE_LABELS.service_engineer);
  });
});

describe("roleOptions", () => {
  it("offers coordinator, service engineer, supervisor and admin — in that order", () => {
    expect(roleOptions().map((o) => o.value)).toEqual([
      "coordinator",
      "service_engineer",
      "supervisor",
      "admin",
    ]);
  });

  it("never offers the SuperAdmin seat — it is not assignable from the app", () => {
    expect(roleOptions().map((o) => o.value)).not.toContain("superadmin");
  });

  it("labels every option from the registry", () => {
    for (const option of roleOptions()) {
      expect(option.label).toBe(ROLE_LABELS[option.value]);
    }
  });

  it("returns a fresh array, so a caller cannot corrupt the next picker", () => {
    const first = roleOptions();
    first.push({ value: "superadmin", label: "Super Admin" });
    expect(roleOptions().map((o) => o.value)).not.toContain("superadmin");
  });
});

describe("isAssignableRole", () => {
  it("excludes superadmin, includes the rest", () => {
    expect(isAssignableRole("superadmin")).toBe(false);
    expect(isAssignableRole("admin")).toBe(true);
    expect(isAssignableRole("coordinator")).toBe(true);
    expect(isAssignableRole("service_engineer")).toBe(true);
    expect(isAssignableRole("supervisor")).toBe(true);
  });

  it("agrees with ASSIGNABLE_ROLES", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["coordinator", "service_engineer", "supervisor", "admin"]);
    for (const role of ALL_ROLES) {
      expect(isAssignableRole(role)).toBe(ASSIGNABLE_ROLES.includes(role));
    }
  });
});

describe("isUserRole", () => {
  it.each(ALL_ROLES)("accepts %s", (role) => {
    expect(isUserRole(role)).toBe(true);
  });

  it.each([
    "owner",
    "",
    "SUPERADMIN",
    "Admin",
    "service-engineer",
    "Service_Engineer",
    "engineer",
    " admin",
    "admin ",
    "constructor",
    "toString",
    "__proto__",
  ])("rejects %j arriving from a form or URL", (value) => {
    expect(isUserRole(value)).toBe(false);
  });
});

describe("held roles", () => {
  const FIELD: UserRole[] = ["coordinator", "service_engineer", "supervisor"];
  const FAISAL: UserRole[] = ["coordinator", "service_engineer"];

  it("ranks every role once, highest first (the database's canonical_roles order)", () => {
    expect(ROLE_RANK).toEqual(["superadmin", "admin", "coordinator", "supervisor", "service_engineer"]);
    expect([...ROLE_RANK].sort()).toEqual([...ALL_ROLES].sort());
  });

  it("answers for a role held, whichever role the person works in", () => {
    expect(holdsRole(FAISAL, "service_engineer")).toBe(true);
    expect(holdsRole(FAISAL, "coordinator")).toBe(true);
    expect(holdsRole(FAISAL, "supervisor")).toBe(false);
    expect(holdsAnyRole(FAISAL, WORK_ORDER_OWNER_ROLES)).toBe(true);
    expect(holdsAnyRole(["service_engineer", "supervisor"], WORK_ORDER_OWNER_ROLES)).toBe(false);
    expect(holdsOnlyRoles(FAISAL, FIELD)).toBe(true);
    expect(holdsOnlyRoles(["admin"], FIELD)).toBe(false);
    expect(holdsOfficeRole(["admin"])).toBe(true);
    expect(holdsOfficeRole(["superadmin"])).toBe(true);
    expect(holdsOfficeRole(FAISAL)).toBe(false);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", []],
  ] as const)("refuses everything for a %s set — a query that forgot `roles` never passes", (_what, roles) => {
    for (const role of ALL_ROLES) expect(holdsRole(roles, role)).toBe(false);
    expect(holdsAnyRole(roles, ALL_ROLES)).toBe(false);
    // "Only field roles" is the delete check: an empty set must not read as harmless.
    expect(holdsOnlyRoles(roles, FIELD)).toBe(false);
    expect(holdsOnlyRoles(roles, ALL_ROLES)).toBe(false);
    expect(holdsOfficeRole(roles)).toBe(false);
    expect(canonicalRoles(roles)).toEqual([]);
    expect(rankedRole(roles)).toBeNull();
  });

  it("puts a set once each in rank order, dropping anything that is not a role", () => {
    expect(canonicalRoles(["service_engineer", "coordinator", "service_engineer"])).toEqual(FAISAL);
    expect(canonicalRoles(["service_engineer", "supervisor", "coordinator"])).toEqual([
      "coordinator",
      "supervisor",
      "service_engineer",
    ]);
    expect(canonicalRoles(["owner" as UserRole, "admin"])).toEqual(["admin"]);
  });

  it("names the highest role held (the directories' role, and the next role worked in)", () => {
    expect(rankedRole(FAISAL)).toBe("coordinator");
    expect(rankedRole(["service_engineer", "supervisor"])).toBe("supervisor");
    expect(rankedRole(["service_engineer"])).toBe("service_engineer");
    expect(rankedRole(["superadmin"])).toBe("superadmin");
  });
});

describe("heldRolesLabel", () => {
  it("names the roles held in rank order, joined for a sentence", () => {
    expect(heldRolesLabel(["coordinator"])).toBe("Coordinator");
    expect(heldRolesLabel(["service_engineer", "coordinator"])).toBe("Coordinator and Service Engineer");
    expect(heldRolesLabel(["service_engineer", "supervisor", "coordinator"])).toBe(
      "Coordinator, Supervisor and Service Engineer",
    );
    expect(heldRolesLabel(["superadmin"])).toBe("Super Admin");
  });

  it("is empty for no roles at all", () => {
    expect(heldRolesLabel([])).toBe("");
    expect(heldRolesLabel(undefined)).toBe("");
  });
});

describe("who a ticket may be assigned to", () => {
  it("is a service engineer or a supervisor — by the roles held, whatever is worked in", () => {
    expect(TICKET_ASSIGNEE_ROLES).toEqual(["service_engineer", "supervisor"]);
    expect(canHoldTickets(["service_engineer"])).toBe(true);
    expect(canHoldTickets(["supervisor"])).toBe(true);
    expect(canHoldTickets(["coordinator", "supervisor"])).toBe(true);
    expect(canHoldTickets(["coordinator"])).toBe(false);
    expect(canHoldTickets(["admin"])).toBe(false);
    expect(canHoldTickets([])).toBe(false);
    expect(canHoldTickets(null)).toBe(false);
  });

  it("labels a supervisor who is not an engineer, so the desk can tell", () => {
    expect(ticketAssigneeLabel({ full_name: "Sobha", supervisor: true })).toBe("Sobha (Supervisor)");
    expect(ticketAssigneeLabel({ full_name: "Anil", supervisor: false })).toBe("Anil");
  });
});
