import { describe, it, expect, vi, beforeEach } from "vitest";

// redirect() throws in Next; emulate that so we can assert the target.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

// The path the proxy forwards (lib/supabase/middleware.ts), read only when a
// guard offers a role switch.
const requestHeaders = vi.hoisted(() => vi.fn(async () => new Headers()));
vi.mock("next/headers", () => ({ headers: requestHeaders }));

import {
  getProfile,
  requireProfile,
  requireRole,
  requireAdmin,
  requireDeleter,
  requireSuperAdmin,
  requireTicketManager,
  requireTicketRaiser,
  requireTicketRole,
  requireWorkOrderRole,
} from "./auth";
import { createClient } from "@/lib/supabase/server";
import { canDeleteRole } from "@/lib/domain/role";
import { PROFILE_COLUMNS, type Profile, type UserRole } from "./types";

const mockedCreateClient = vi.mocked(createClient);

function fakeSupabase(opts: {
  user: { id: string } | null;
  profile?: { id: string; role: UserRole; roles?: UserRole[]; full_name: string } | null;
  onSelect?: (columns: string) => void;
}) {
  return {
    auth: {
      getUser: async () => ({ data: { user: opts.user } }),
    },
    from: () => ({
      select: (columns: string) => {
        opts.onSelect?.(columns);
        return {
          eq: () => ({
            single: async () => ({ data: opts.profile ?? null }),
          }),
        };
      },
    }),
  } as never;
}

function signInAs(role: UserRole, roles: UserRole[] = [role]) {
  const id = `${role}-1`;
  mockedCreateClient.mockResolvedValue(
    fakeSupabase({ user: { id }, profile: { id, role, roles, full_name: role } }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requestHeaders.mockImplementation(async () => new Headers());
});

describe("getProfile", () => {
  it("returns null when there is no authenticated user", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: null }));
    expect(await getProfile()).toBeNull();
  });

  it("returns the profile for an authenticated user", async () => {
    mockedCreateClient.mockResolvedValue(
      fakeSupabase({
        user: { id: "u1" },
        profile: { id: "u1", role: "coordinator", full_name: "Rahul" },
      }),
    );
    const profile = await getProfile();
    expect(profile?.id).toBe("u1");
    expect(profile?.role).toBe("coordinator");
  });

  it("reads the roles held with the role worked in (the shared column list)", async () => {
    const selected: string[] = [];
    mockedCreateClient.mockResolvedValue(
      fakeSupabase({
        user: { id: "u2" },
        profile: { id: "u2", role: "coordinator", roles: ["coordinator", "service_engineer"], full_name: "Faisal" },
        onSelect: (columns) => selected.push(columns),
      }),
    );
    const profile = await getProfile();
    expect(selected).toEqual([PROFILE_COLUMNS]);
    expect(PROFILE_COLUMNS.split(", ")).toEqual(
      expect.arrayContaining(["id", "full_name", "phone", "role", "roles", "created_at"]),
    );
    expect(profile?.roles).toEqual(["coordinator", "service_engineer"]);
  });

  it("returns null for a signed-in user without a profile row", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: { id: "ghost" }, profile: null }));
    expect(await getProfile()).toBeNull();
  });
});

describe("requireProfile", () => {
  it("redirects to /login when unauthenticated", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: null }));
    await expect(requireProfile()).rejects.toThrow("REDIRECT:/login");
  });

  it("redirects to /login when the profile row is missing", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: { id: "ghost" }, profile: null }));
    await expect(requireProfile()).rejects.toThrow("REDIRECT:/login");
  });

  it("admits a service engineer (signed in is enough)", async () => {
    signInAs("service_engineer");
    expect((await requireProfile()).role).toBe("service_engineer");
  });
});

describe("requireRole", () => {
  it("passes through when the role is allowed", async () => {
    signInAs("admin");
    const profile = await requireRole("admin");
    expect(profile.role).toBe("admin");
  });

  it("redirects a coordinator away from an admin-only route", async () => {
    signInAs("coordinator");
    // homeForRole('coordinator') === '/work-orders'
    await expect(requireRole("admin")).rejects.toThrow("REDIRECT:/work-orders");
  });

  it("redirects a service engineer to their tickets", async () => {
    signInAs("service_engineer");
    await expect(requireRole("coordinator")).rejects.toThrow("REDIRECT:/tickets");
  });

  it("redirects unauthenticated callers to /login before checking roles", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: null }));
    await expect(requireRole("admin")).rejects.toThrow("REDIRECT:/login");
  });

  it("admits nobody when given no roles", async () => {
    signInAs("superadmin");
    await expect(requireRole()).rejects.toThrow("REDIRECT:/");
  });
});

type Guard = () => Promise<Profile>;

/**
 * Every guard × every role. `null` = admitted; otherwise the redirect target,
 * which is always the caller's own home (homeForRole) — never a page that
 * would bounce them again.
 */
// A supervisor's home is the ticket list (homeForRole).
const SUPERVISOR_HOME = "/tickets";

const MATRIX: [string, Guard, Record<UserRole, string | null>][] = [
  [
    "requireAdmin",
    requireAdmin,
    { admin: null, superadmin: null, coordinator: "/work-orders", service_engineer: "/tickets", supervisor: SUPERVISOR_HOME },
  ],
  [
    "requireSuperAdmin",
    requireSuperAdmin,
    { admin: "/", superadmin: null, coordinator: "/work-orders", service_engineer: "/tickets", supervisor: SUPERVISOR_HOME },
  ],
  [
    // Admins delete too, for now (DELETE_ROLES); field roles never do.
    "requireDeleter",
    requireDeleter,
    { admin: null, superadmin: null, coordinator: "/work-orders", service_engineer: "/tickets", supervisor: SUPERVISOR_HOME },
  ],
  [
    "requireWorkOrderRole",
    requireWorkOrderRole,
    { admin: null, superadmin: null, coordinator: null, service_engineer: "/tickets", supervisor: SUPERVISOR_HOME },
  ],
  [
    "requireTicketRole",
    requireTicketRole,
    { admin: null, superadmin: null, coordinator: null, service_engineer: null, supervisor: null },
  ],
  [
    // Running tickets: the office and supervisors.
    "requireTicketManager",
    requireTicketManager,
    { admin: null, superadmin: null, coordinator: "/work-orders", service_engineer: "/tickets", supervisor: null },
  ],
  [
    // Raising one: the managers, and coordinators for their own clients.
    "requireTicketRaiser",
    requireTicketRaiser,
    { admin: null, superadmin: null, coordinator: null, service_engineer: "/tickets", supervisor: null },
  ],
];

describe.each(MATRIX)("%s", (_name, guard, expected) => {
  it.each(Object.entries(expected) as [UserRole, string | null][])(
    "%s → %s",
    async (role, target) => {
      signInAs(role);
      if (target === null) {
        const profile = await guard();
        expect(profile.role).toBe(role);
        expect(profile.id).toBe(`${role}-1`);
      } else {
        await expect(guard()).rejects.toThrow(`REDIRECT:${target}`);
      }
    },
  );

  it("sends an unauthenticated caller to /login", async () => {
    mockedCreateClient.mockResolvedValue(fakeSupabase({ user: null }));
    await expect(guard()).rejects.toThrow("REDIRECT:/login");
  });
});

describe("requireDeleter follows the one switch", () => {
  it.each(["admin", "superadmin", "coordinator", "service_engineer", "supervisor"] as UserRole[])(
    "admits %s exactly when DELETE_ROLES does",
    async (role) => {
      signInAs(role);
      const admitted = await requireDeleter().then(
        () => true,
        () => false,
      );
      expect(admitted).toBe(canDeleteRole(role));
    },
  );
});

describe("guard redirects never loop", () => {
  it("a role turned away by the pipeline guard is admitted where it lands", async () => {
    // Engineers bounced from /work-orders land on /tickets (requireTicketRole).
    signInAs("service_engineer");
    await expect(requireWorkOrderRole()).rejects.toThrow("REDIRECT:/tickets");
    await expect(requireTicketRole()).resolves.toMatchObject({ role: "service_engineer" });
  });

  it("a coordinator bounced from the ticket desk is admitted on /work-orders", async () => {
    signInAs("coordinator");
    await expect(requireTicketManager()).rejects.toThrow("REDIRECT:/work-orders");
    await expect(requireWorkOrderRole()).resolves.toMatchObject({ role: "coordinator" });
  });

  it("a supervisor bounced from the sales pipeline or the office is admitted on /tickets", async () => {
    signInAs("supervisor");
    await expect(requireWorkOrderRole()).rejects.toThrow("REDIRECT:/tickets");
    await expect(requireAdmin()).rejects.toThrow("REDIRECT:/tickets");
    await expect(requireTicketRole()).resolves.toMatchObject({ role: "supervisor" });
  });

  it("an engineer bounced from the ticket desk lands on their own list", async () => {
    signInAs("service_engineer");
    await expect(requireTicketManager()).rejects.toThrow("REDIRECT:/tickets");
    await expect(requireTicketRole()).resolves.toMatchObject({ role: "service_engineer" });
  });
});

describe("a person who holds several roles", () => {
  const FAISAL: UserRole[] = ["coordinator", "service_engineer"];
  const opening = (path: string) =>
    requestHeaders.mockImplementation(async () => new Headers({ "x-bss-path": path }));

  it("is admitted by the role they work in, like anyone", async () => {
    signInAs("coordinator", FAISAL);
    await expect(requireWorkOrderRole()).resolves.toMatchObject({ role: "coordinator", roles: FAISAL });
    signInAs("service_engineer", FAISAL);
    await expect(requireTicketRole()).resolves.toMatchObject({ role: "service_engineer" });
    // Reading the path is only for an offer to switch: nothing here asked.
    expect(requestHeaders).not.toHaveBeenCalled();
  });

  it("is offered the switch, and the way back, for a page of a role they hold but are not working in", async () => {
    signInAs("service_engineer", FAISAL);
    opening("/work-orders/10000000-0000-0000-0000-000000000021?tab=payments");
    await expect(requireWorkOrderRole()).rejects.toThrow(
      "REDIRECT:/switch?to=coordinator&next=%2Fwork-orders%2F10000000-0000-0000-0000-000000000021%3Ftab%3Dpayments",
    );
  });

  it("is never switched by the guard itself: it only redirects to the confirm page", async () => {
    signInAs("service_engineer", FAISAL);
    const calls: string[] = [];
    mockedCreateClient.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({
              data: { id: "u", role: "service_engineer", roles: FAISAL, full_name: "Faisal" },
            }),
          }),
        }),
      }),
      rpc: (fn: string) => {
        calls.push(fn);
        return { error: null };
      },
    } as never);
    await expect(requireWorkOrderRole()).rejects.toThrow(/^REDIRECT:\/switch\?to=coordinator/);
    expect(calls).toEqual([]);
  });

  it("still goes home from a page none of their roles may open", async () => {
    signInAs("coordinator", FAISAL);
    await expect(requireTicketManager()).rejects.toThrow("REDIRECT:/work-orders");
    signInAs("service_engineer", FAISAL);
    await expect(requireAdmin()).rejects.toThrow("REDIRECT:/tickets");
  });

  it("is offered the switch without a way back when the path is unknown or unsafe", async () => {
    signInAs("service_engineer", FAISAL);
    await expect(requireWorkOrderRole()).rejects.toThrow("REDIRECT:/switch?to=coordinator");

    opening("//evil.example/x");
    await expect(requireWorkOrderRole()).rejects.toThrow(/^REDIRECT:\/switch\?to=coordinator$/);

    requestHeaders.mockImplementation(async () => {
      throw new Error("headers() outside a request");
    });
    await expect(requireWorkOrderRole()).rejects.toThrow(/^REDIRECT:\/switch\?to=coordinator$/);
  });

  it("never sends a person back to the switch page from it", async () => {
    signInAs("service_engineer", FAISAL);
    opening("/switch?to=coordinator&next=%2Fwork-orders");
    await expect(requireWorkOrderRole()).rejects.toThrow(/^REDIRECT:\/switch\?to=coordinator$/);
  });

  it("offers a supervisor's page to someone who holds supervisor among three roles", async () => {
    signInAs("coordinator", ["coordinator", "supervisor", "service_engineer"]);
    opening("/reports/services");
    await expect(requireTicketManager()).rejects.toThrow(
      "REDIRECT:/switch?to=supervisor&next=%2Freports%2Fservices",
    );
  });
});
