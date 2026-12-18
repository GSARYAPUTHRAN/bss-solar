import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { localConfig, serviceClient } from "./helpers";
import { createAccounts, must } from "./fixtures";

/**
 * Who is signed in, against the real Auth server: the proxy
 * (lib/supabase/middleware.ts) asks it on every request (`getUser()`), and the
 * pages behind it only verify the session's token locally
 * (lib/supabase/verified-user.ts, ES256). With the session cookies a browser
 * would hold:
 *
 * - a session signed out on another device keeps a token that still verifies
 *   locally until it expires — and the proxy refuses it, which is why it keeps
 *   asking the Auth server; so does the service role's own check
 *   (`assertLiveSession`);
 * - an account that lost its staff profile, or was deleted, is turned away by
 *   the pages and lands on a sign-in page that stays put — never a loop
 *   between "/" and "/login".
 */

/** The request's cookies, as the browser would send them. */
const jar = vi.hoisted(() => ({ current: [] as { name: string; value: string }[] }));
vi.mock("@/lib/supabase/server", () => ({
  // What lib/supabase/server.ts builds, reading this test's cookie jar.
  createClient: async () => {
    const { url, anonKey } = localConfig();
    return createServerClient(url, anonKey, {
      cookies: { getAll: () => jar.current, setAll: () => {} },
    });
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

import { updateSession } from "@/lib/supabase/middleware";
import { assertLiveSession, getProfile, requireProfile } from "@/lib/auth";
import { verifiedUserId } from "@/lib/supabase/verified-user";
import { createClient } from "@/lib/supabase/server";

const svc = serviceClient();
const people = createAccounts(svc);

/** Sign in as a browser would, and return the session cookies it was given. */
async function signIn(email: string, password: string) {
  const { url, anonKey } = localConfig();
  const cookies = new Map<string, string>();
  const browser = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
      setAll: (set) =>
        set.forEach(({ name, value, options }) =>
          options?.maxAge === 0 ? cookies.delete(name) : cookies.set(name, value),
        ),
    },
  });
  const { error } = await browser.auth.signInWithPassword({ email, password });
  expect(error).toBeNull();
  const held = [...cookies].map(([name, value]) => ({ name, value }));
  expect(held.length).toBeGreaterThan(0);
  return { browser, cookies: held };
}

/** The proxy's answer for `path` with these cookies: where it redirects, or null. */
async function proxy(path: string, cookies: { name: string; value: string }[]) {
  const request = new NextRequest(`http://localhost:3000${path}`, {
    headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; ") },
  });
  const location = (await updateSession(request)).headers.get("location");
  return location === null ? null : new URL(location).pathname;
}

/** Render-time identity with these cookies, as a page's guard sees it. */
async function asPage(cookies: { name: string; value: string }[]) {
  jar.current = cookies;
  return {
    localId: await verifiedUserId(await createClient()),
    profile: await getProfile(),
    guard: await requireProfile().then(
      () => "admitted",
      (e: Error) => e.message,
    ),
  };
}

beforeAll(() => {
  const { url, anonKey } = localConfig();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anonKey);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  jar.current = [];
  await people.cleanup();
});

describe("a live session", () => {
  it("passes the proxy and the page, and is bounced off the sign-in page to the console", async () => {
    const who = await people.account("coordinator");
    const { cookies } = await signIn(who.email, who.password);

    expect(await proxy("/work-orders", cookies)).toBeNull();
    expect(await proxy("/login", cookies)).toBe("/");
    const page = await asPage(cookies);
    expect(page.localId).toBe(who.id);
    expect(page.profile?.id).toBe(who.id);
    expect(page.guard).toBe("admitted");
    jar.current = cookies;
    await expect(assertLiveSession(who.id)).resolves.toBeUndefined();
  });
});

describe("a session signed out on another device", () => {
  it("still verifies locally, so the proxy's Auth server check is what refuses it", async () => {
    const who = await people.account("coordinator");
    const { browser, cookies } = await signIn(who.email, who.password);
    // "Sign out" elsewhere ends every session of the account (global scope).
    expect((await browser.auth.signOut({ scope: "global" })).error).toBeNull();

    // The old token's signature and expiry are still good: a local check alone would admit it.
    jar.current = cookies;
    expect(await verifiedUserId(await createClient())).toBe(who.id);

    // The proxy asks the Auth server, which knows the session is gone.
    expect(await proxy("/work-orders", cookies)).toBe("/login");
    expect(await proxy("/login", cookies)).toBeNull();
    // And the service role's actions ask it themselves.
    jar.current = cookies;
    await expect(assertLiveSession(who.id)).rejects.toThrow("REDIRECT:/login");
  });
});

describe("never a loop between a page and /login", () => {
  it("an account whose profile row is gone: the page sends it to /login, and /login keeps it", async () => {
    const who = await people.account("coordinator");
    const { cookies } = await signIn(who.email, who.password);
    must(await svc.from("profiles").delete().eq("id", who.id).select("id"), "delete the profile");

    expect(await proxy("/", cookies)).toBeNull(); // the Auth server still knows the account
    const page = await asPage(cookies);
    expect(page.profile).toBeNull();
    expect(page.guard).toBe("REDIRECT:/login");
    expect(await proxy("/login", cookies)).toBeNull(); // not bounced back to "/"
  });

  it("a deleted account: its leftover token is refused by the proxy, and /login keeps it", async () => {
    const who = await people.account("coordinator");
    const { cookies } = await signIn(who.email, who.password);
    expect((await svc.auth.admin.deleteUser(who.id)).error).toBeNull();

    expect(await proxy("/", cookies)).toBe("/login");
    expect(await proxy("/login", cookies)).toBeNull();
    expect((await asPage(cookies)).guard).toBe("REDIRECT:/login");
  });
});
