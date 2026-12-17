import { describe, it, expect } from "vitest";
import type { UserRole } from "@/lib/types";
import {
  ASSIGNABLE_ROLES,
  DELETE_ROLES,
  OFFICE_ROLES,
  ROLE_LABELS,
  TICKET_ROLES,
  WORK_ORDER_OWNER_ROLES,
  WORK_ORDER_ROLES,
  canDeleteRole,
  canUseWorkOrders,
  deleteRolesLabel,
  isAssignableRole,
  isOfficeRole,
  isServiceEngineerRole,
  isSuperAdminRole,
  isUserRole,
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

  it("excludes both field roles", () => {
    expect(isOfficeRole("coordinator")).toBe(false);
    expect(isOfficeRole("service_engineer")).toBe(false);
  });

  it("agrees with OFFICE_ROLES", () => {
    expect(OFFICE_ROLES).toEqual(["admin", "superadmin"]);
    for (const role of ALL_ROLES) expect(isOfficeRole(role)).toBe(OFFICE_ROLES.includes(role));
  });
});

describe("isSuperAdminRole / isServiceEngineerRole", () => {
  it.each(ALL_ROLES)("classifies %s", (role) => {
    expect(isSuperAdminRole(role)).toBe(role === "superadmin");
    expect(isServiceEngineerRole(role)).toBe(role === "service_engineer");
  });
});

describe("module role sets", () => {
  it("keeps service engineers out of the sales pipeline", () => {
    expect([...WORK_ORDER_ROLES].sort()).toEqual(["admin", "coordinator", "superadmin"]);
    expect(canUseWorkOrders("service_engineer")).toBe(false);
    for (const role of ["coordinator", "admin", "superadmin"] as const) {
      expect(canUseWorkOrders(role)).toBe(true);
    }
  });

  it("never lets a service engineer own a work order (mirrors guard_work_order_owner)", () => {
    expect(WORK_ORDER_OWNER_ROLES).not.toContain("service_engineer");
    expect([...WORK_ORDER_OWNER_ROLES].sort()).toEqual(["admin", "coordinator", "superadmin"]);
  });

  it("opens service tickets to engineers and the office, not coordinators", () => {
    expect([...TICKET_ROLES].sort()).toEqual(["admin", "service_engineer", "superadmin"]);
    expect(TICKET_ROLES).not.toContain("coordinator");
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
  it("offers coordinator, service engineer and admin — in that order", () => {
    expect(roleOptions().map((o) => o.value)).toEqual(["coordinator", "service_engineer", "admin"]);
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
  });

  it("agrees with ASSIGNABLE_ROLES", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["coordinator", "service_engineer", "admin"]);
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
