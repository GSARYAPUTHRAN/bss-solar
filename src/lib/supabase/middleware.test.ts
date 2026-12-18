import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(),
}));

import { NextRequest } from "next/server";
import { isPublicPath, isSessionlessPath, updateSession } from "./middleware";
import { createServerClient } from "@supabase/ssr";

const mocked = vi.mocked(createServerClient);

/** What the proxy asked of the client: the Auth server, the local check, `profiles`. */
const asked = { getUser: vi.fn(), getClaims: vi.fn(), profile: vi.fn() };

/**
 * The Auth server's answer for the request's session (`user`), and what the
 * account's own `profiles` read returns (by default, its row).
 */
function withUser(
  user: { id: string } | null,
  profile: { data: { id: string } | null; error: { message: string } | null } = {
    data: user ? { id: user.id } : null,
    error: null,
  },
) {
  asked.getUser.mockResolvedValue({ data: { user } });
  asked.profile.mockResolvedValue(profile);
  mocked.mockReturnValue({
    auth: { getUser: asked.getUser, getClaims: asked.getClaims },
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => ({
          maybeSingle: () => asked.profile(table, column, value),
        }),
      }),
    }),
  } as never);
}

function req(path: string) {
  return new NextRequest(`http://localhost:3000${path}`);
}

beforeEach(() => vi.clearAllMocks());

describe("updateSession (route protection)", () => {
  it("redirects an unauthenticated user to /login", async () => {
    withUser(null);
    const res = await updateSession(req("/work-orders"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("lets an unauthenticated user reach /login", async () => {
    withUser(null);
    const res = await updateSession(req("/login"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("redirects an authenticated user away from /login", async () => {
    withUser({ id: "u1" });
    const res = await updateSession(req("/login"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/");
    expect(asked.profile).toHaveBeenCalledWith("profiles", "id", "u1");
  });

  it("redirects /signup to /login", async () => {
    withUser({ id: "u1" });
    const res = await updateSession(req("/signup"));
    expect(res.headers.get("location")).toContain("/login");
  });

  it("lets an authenticated user through to a protected route", async () => {
    withUser({ id: "u1" });
    const res = await updateSession(req("/work-orders"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("keeps API routes other than cron behind sign-in", async () => {
    withUser(null);
    for (const path of ["/api/other", "/api/cronjob", "/notifications"]) {
      const res = await updateSession(req(path));
      expect(res.headers.get("location")).toContain("/login");
    }
  });

  it.each([
    "/api/cron/daily",
    "/sw.js",
    "/manifest.webmanifest",
    "/offline.html",
    "/icons/icon-192.png",
  ])(
    "serves %s without a session and without an auth round-trip",
    async (path) => {
      withUser(null);
      const res = await updateSession(req(path));
      expect(res.headers.get("location")).toBeNull();
      expect(mocked).not.toHaveBeenCalled();
    },
  );
});

describe("updateSession (asks the Auth server on every request)", () => {
  it.each(["/", "/work-orders", "/projects/x.png", "/notifications"])(
    "checks the session of %s with the Auth server, not a local token check",
    async (path) => {
      withUser({ id: "u1" });
      await updateSession(req(path));
      expect(asked.getUser).toHaveBeenCalledTimes(1);
      expect(asked.getClaims).not.toHaveBeenCalled();
      // The profile is only ever read on /login.
      expect(asked.profile).not.toHaveBeenCalled();
    },
  );

  it("sends a session the Auth server refuses (signed out elsewhere, revoked) to /login", async () => {
    // The local token check would still accept it until it expires: this is the check that does not.
    withUser(null);
    const res = await updateSession(req("/projects"));
    expect(res.headers.get("location")).toContain("/login");
  });
});

describe("updateSession (never loops between a page and /login)", () => {
  /** Where a page guard sends someone it turns away: /login (lib/auth.ts). */
  it("lets a deleted account's leftover token reach the sign-in page", async () => {
    // The account is gone, so the Auth server refuses its token and the
    // profile row went with it (on delete cascade).
    withUser(null, { data: null, error: null });
    const page = await updateSession(req("/"));
    expect(page.headers.get("location")).toContain("/login");
    const login = await updateSession(req("/login"));
    expect(login.headers.get("location")).toBeNull();
  });

  it("keeps a signed-in account without a profile row on the sign-in page", async () => {
    // Every page guard sends it to /login; bouncing it on to "/" would loop.
    withUser({ id: "ghost" }, { data: null, error: null });
    const res = await updateSession(req("/login"));
    expect(res.headers.get("location")).toBeNull();
    expect(asked.profile).toHaveBeenCalledWith("profiles", "id", "ghost");
  });

  it("keeps someone on the sign-in page when their profile cannot be read", async () => {
    withUser({ id: "u1" }, { data: null, error: { message: "upstream timeout" } });
    const res = await updateSession(req("/login"));
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("updateSession (the path a guard may send back to)", () => {
  /** A request header the proxy forwards to the page, as Next encodes it. */
  const forwarded = (res: Response, name: string) =>
    res.headers.get(`x-middleware-request-${name}`);

  it("tells the page which path (with its query) is being opened", async () => {
    withUser({ id: "u1" });
    const res = await updateSession(req("/work-orders/abc?tab=payments"));
    expect(forwarded(res, "x-bss-path")).toBe("/work-orders/abc?tab=payments");
  });

  it("overwrites whatever path the browser claims", async () => {
    withUser({ id: "u1" });
    const res = await updateSession(
      new NextRequest("http://localhost:3000/tickets", { headers: { "x-bss-path": "https://evil.example" } }),
    );
    expect(forwarded(res, "x-bss-path")).toBe("/tickets");
  });

  it("keeps it when the session's cookies are refreshed on the way", async () => {
    mocked.mockImplementation((_url, _key, options) => {
      const cookies = (options as unknown as { cookies: { setAll: (c: unknown[]) => void } }).cookies;
      return {
        auth: {
          getUser: async () => {
            cookies.setAll([{ name: "sb-token", value: "fresh", options: {} }]);
            return { data: { user: { id: "u1" } } };
          },
        },
      } as never;
    });
    const res = await updateSession(req("/projects?status=active"));
    expect(forwarded(res, "x-bss-path")).toBe("/projects?status=active");
    expect(forwarded(res, "cookie")).toContain("sb-token=fresh");
    expect(res.cookies.get("sb-token")?.value).toBe("fresh");
  });
});

describe("public path rules", () => {
  it("matches whole path segments, not string prefixes", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/auth/callback")).toBe(true);
    expect(isPublicPath("/icons/badge-72.png")).toBe(true);
    expect(isPublicPath("/icons-private")).toBe(false);
    expect(isPublicPath("/loginx")).toBe(false);
    expect(isPublicPath("/api/cron-admin")).toBe(false);
  });

  it("only treats exact PWA files as public", () => {
    expect(isSessionlessPath("/sw.js")).toBe(true);
    expect(isSessionlessPath("/sw.js.map")).toBe(false);
    expect(isSessionlessPath("/manifest.webmanifest")).toBe(true);
    expect(isSessionlessPath("/offline.html")).toBe(true);
    expect(isSessionlessPath("/offline.html/x")).toBe(false);
    expect(isSessionlessPath("/work-orders")).toBe(false);
    expect(isSessionlessPath("/login")).toBe(false);
  });
});
