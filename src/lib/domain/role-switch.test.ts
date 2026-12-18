import { describe, expect, it } from "vitest";
import { homeForRole, navForRole } from "@/config/navigation";
import type { UserRole } from "@/lib/types";
import {
  REQUEST_PATH_HEADER,
  SWITCH_PATH,
  safeReturnPath,
  switchHref,
  switchTargetFor,
  officeChangedRolesMessage,
  switchedElsewhereMessage,
  switchedMessage,
} from "./role-switch";
import { TICKET_MANAGER_ROLES, TICKET_RAISER_ROLES, WORK_ORDER_ROLES } from "./role";

const FAISAL = { role: "service_engineer" as UserRole, roles: ["coordinator", "service_engineer"] as UserRole[] };

describe("safeReturnPath", () => {
  it("keeps an in-app path with its query", () => {
    expect(safeReturnPath("/work-orders/10000000-0000-0000-0000-000000000021")).toBe(
      "/work-orders/10000000-0000-0000-0000-000000000021",
    );
    expect(safeReturnPath("/tickets?status=open&q=BSS-2606")).toBe("/tickets?status=open&q=BSS-2606");
    expect(safeReturnPath("/")).toBe("/");
  });

  it.each([
    ["another site", "https://evil.example/x"],
    ["a protocol-relative address", "//evil.example/x"],
    ["a backslash trick", "/\\evil.example"],
    ["a backslash anywhere", "/work-orders\\..\\x"],
    ["a scheme", "javascript:alert(1)"],
    ["a relative path", "work-orders"],
    ["a control character", "/work-orders\n/x"],
    ["nothing", ""],
    ["not text", 42],
    ["a missing value", null],
  ])("refuses %s", (_what, value) => {
    expect(safeReturnPath(value)).toBeNull();
  });

  it("never returns to the switch page itself, the sign-in flow or an API route", () => {
    expect(safeReturnPath(SWITCH_PATH)).toBeNull();
    expect(safeReturnPath(`${SWITCH_PATH}?to=coordinator`)).toBeNull();
    expect(safeReturnPath("/login")).toBeNull();
    expect(safeReturnPath("/auth/callback")).toBeNull();
    expect(safeReturnPath("/api/cron/daily")).toBeNull();
    // …but a page that merely starts with the same letters is fine.
    expect(safeReturnPath("/switchboard")).toBe("/switchboard");
  });

  // The URL parser collapses dot segments, so these only become "//host"
  // after parsing: what comes out is checked as well as what goes in.
  it.each([
    "/.//evil.com",
    "/a/..//evil.com",
    "/%2e//evil.com",
    "/%2E%2E//evil.com",
    "/%2E%2E/..//evil.com",
    "/.//evil.example/login?next=/",
  ])("refuses %s, which parses to another site", (value) => {
    expect(safeReturnPath(value)).toBeNull();
  });

  it("still keeps a path whose dot segments stay inside the app", () => {
    expect(safeReturnPath("/projects/./abc")).toBe("/projects/abc");
    expect(safeReturnPath("/projects/x/../abc")).toBe("/projects/abc");
  });

  it("drops what belongs to the visit, not the page: router internals and an old toast", () => {
    expect(safeReturnPath("/projects?_rsc=abc&tab=documents")).toBe("/projects?tab=documents");
    expect(safeReturnPath("/team?flash=Saved.&flashType=success")).toBe("/team");
  });

  it("drops a path too long to be real rather than cutting it", () => {
    expect(safeReturnPath(`/tickets?q=${"x".repeat(2100)}`)).toBeNull();
  });
});

describe("switchTargetFor", () => {
  it("offers the role the page admits when the person holds it but works in another", () => {
    expect(switchTargetFor(FAISAL, WORK_ORDER_ROLES)).toBe("coordinator");
  });

  it("offers nothing when they already work in an admitted role", () => {
    expect(switchTargetFor({ ...FAISAL, role: "coordinator" }, WORK_ORDER_ROLES)).toBeNull();
  });

  it("offers nothing when they hold none of the admitted roles — they just go home", () => {
    expect(switchTargetFor(FAISAL, TICKET_MANAGER_ROLES)).toBeNull();
    expect(switchTargetFor({ role: "service_engineer", roles: ["service_engineer"] }, WORK_ORDER_ROLES)).toBeNull();
  });

  it("picks the highest-ranked admitted role held: coordinator, then supervisor", () => {
    const all = { role: "service_engineer" as UserRole, roles: ["service_engineer", "supervisor", "coordinator"] as UserRole[] };
    expect(switchTargetFor(all, TICKET_RAISER_ROLES)).toBe("coordinator");
    expect(switchTargetFor(all, TICKET_MANAGER_ROLES)).toBe("supervisor");
  });

  it("offers nothing for a missing or empty set of roles", () => {
    expect(switchTargetFor({ role: "service_engineer", roles: undefined }, WORK_ORDER_ROLES)).toBeNull();
    expect(switchTargetFor({ role: "service_engineer", roles: [] }, WORK_ORDER_ROLES)).toBeNull();
  });
});

describe("switchHref", () => {
  it("names the role and the page to come back to", () => {
    expect(switchHref("coordinator", "/work-orders/abc?tab=payments")).toBe(
      "/switch?to=coordinator&next=%2Fwork-orders%2Fabc%3Ftab%3Dpayments",
    );
  });

  it("leaves out a way back that is unknown or unsafe", () => {
    expect(switchHref("coordinator", null)).toBe("/switch?to=coordinator");
    expect(switchHref("supervisor", "//evil.example")).toBe("/switch?to=supervisor");
  });
});

describe("messages and plumbing", () => {
  it("says which role the person works in now", () => {
    expect(switchedMessage("service_engineer")).toBe("Now working as Service Engineer.");
    expect(switchedElsewhereMessage("coordinator")).toBe(
      "Now working as Coordinator (switched on another device).",
    );
    // The office taking the role worked in away is not a switch of theirs.
    expect(officeChangedRolesMessage("coordinator")).toBe(
      "The office changed your roles — now working as Coordinator.",
    );
  });

  it("uses a header name of the app's own", () => {
    expect(REQUEST_PATH_HEADER).toBe("x-bss-path");
  });

  it("lands every role on a home that its own menu offers (a switch never bounces)", () => {
    for (const role of ["coordinator", "service_engineer", "supervisor"] as UserRole[]) {
      expect(navForRole(role).map((item) => item.href)).toContain(homeForRole(role));
    }
  });
});
