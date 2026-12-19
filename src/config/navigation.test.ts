import { describe, it, expect } from "vitest";
import type { UserRole } from "@/lib/types";
import { navForRole, homeForRole, MODULES } from "./navigation";

const ALL_ROLES: UserRole[] = ["coordinator", "service_engineer", "supervisor", "admin", "superadmin"];
const hrefsFor = (role: UserRole) => navForRole(role).map((m) => m.href);

describe("navForRole", () => {
  it("gives admins every module but the supervisor's own ways into the services report and the plants", () => {
    expect(hrefsFor("admin")).toEqual(
      MODULES.filter(
        (m) =>
          m.href !== "/reports/services" && m.href !== "/projects/service-plants" && m.href !== "/audit",
      ).map((m) => m.href),
    );
    expect(hrefsFor("admin")).toEqual([
      "/",
      "/reports",
      "/collections",
      "/work-orders",
      "/projects",
      "/tickets",
      "/team",
      "/onboarding",
    ]);
  });

  it("keeps the collection desk to the office", () => {
    for (const role of ALL_ROLES) {
      const office = role === "admin" || role === "superadmin";
      expect(hrefsFor(role).includes("/collections")).toBe(office);
    }
  });

  it("puts Reports right after the Dashboard, for the office only", () => {
    const reports = MODULES.find((m) => m.href === "/reports");
    expect(reports).toEqual({
      href: "/reports",
      label: "Reports",
      icon: "reports",
      roles: ["admin"],
    });
    expect(hrefsFor("superadmin")).toContain("/reports");
  });

  it("gives coordinators the sales pipeline and their clients' service tickets", () => {
    expect(hrefsFor("coordinator")).toEqual(["/work-orders", "/projects", "/tickets"]);
  });

  it("gives supervisors the service tickets, the services report and the service-only plants — nothing else", () => {
    expect(hrefsFor("supervisor")).toEqual([
      "/tickets",
      "/reports/services",
      "/projects/service-plants",
    ]);
    expect(navForRole("supervisor").map((m) => m.label)).toEqual([
      "Service Tickets",
      "Service report",
      "Service-only plants",
    ]);
  });

  it("never offers coordinators or engineers the service-only plants", () => {
    for (const role of ["coordinator", "service_engineer"] as const) {
      expect(hrefsFor(role)).not.toContain("/projects/service-plants");
    }
  });

  it("restricts service engineers to their service tickets", () => {
    expect(hrefsFor("service_engineer")).toEqual(["/tickets"]);
    expect(navForRole("service_engineer").map((m) => m.label)).toEqual(["Service Tickets"]);
  });

  it("gives the SuperAdmin everything an admin gets, and the audit log", () => {
    // The registry lists only the minimum role, so this pins the inheritance.
    expect(hrefsFor("superadmin").filter((h) => h !== "/audit")).toEqual(hrefsFor("admin"));
    expect(hrefsFor("superadmin")).toContain("/audit");
  });

  it("shows the audit log to the SuperAdmin alone", () => {
    for (const role of ALL_ROLES) {
      expect(hrefsFor(role).includes("/audit"), role).toBe(role === "superadmin");
    }
  });

  it("does not leak office modules to field roles", () => {
    for (const role of ["coordinator", "service_engineer", "supervisor"] as const) {
      expect(hrefsFor(role)).not.toContain("/");
      expect(hrefsFor(role)).not.toContain("/reports");
      expect(hrefsFor(role)).not.toContain("/team");
      expect(hrefsFor(role)).not.toContain("/onboarding");
    }
    // The monthly management report and the money in the pipeline stay the
    // office's; a supervisor sees neither.
    expect(hrefsFor("supervisor")).not.toContain("/work-orders");
    expect(hrefsFor("supervisor")).not.toContain("/projects");
  });

  it("lists only real roles, and the SuperAdmin by name only for its own audit log (it inherits the rest)", () => {
    for (const entry of MODULES) {
      expect(entry.roles.length).toBeGreaterThan(0);
      for (const role of entry.roles) expect(ALL_ROLES).toContain(role);
      if (entry.href === "/audit") expect(entry.roles).toEqual(["superadmin"]);
      else expect(entry.roles).not.toContain("superadmin");
    }
  });

  it("has unique hrefs that are in-app paths", () => {
    const hrefs = MODULES.map((m) => m.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const href of hrefs) expect(href).toMatch(/^\/(?!\/)/);
  });
});

describe("homeForRole", () => {
  it.each<[UserRole, string]>([
    ["admin", "/"],
    ["superadmin", "/"],
    ["coordinator", "/work-orders"],
    ["service_engineer", "/tickets"],
    ["supervisor", "/tickets"],
  ])("lands %s on %s", (role, home) => {
    expect(homeForRole(role)).toBe(home);
  });

  it.each(ALL_ROLES)("sends %s to a module it can see (no redirect loop)", (role) => {
    expect(hrefsFor(role)).toContain(homeForRole(role));
  });
});
