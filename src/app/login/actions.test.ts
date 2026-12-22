import { beforeEach, describe, expect, it, vi } from "vitest";

// redirect() throws in Next; emulate that so the target can be asserted.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-forwarded-for": "203.0.113.7" })),
}));

// The sign-in is recorded in the audit log after the response.
const after = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ after }));
const logAuditEvent = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/server/audit-events", () => ({
  logAuditEvent,
  currentClient: vi.fn(async () => ({ ip: "203.0.113.7", userAgent: "UA" })),
}));

const signInWithPassword = vi.fn();
const getUser = vi.fn();
const signOut = vi.fn();
/** The signed-in account's `profiles` read: (id) → its answer. */
const profileRead = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { signInWithPassword, getUser, signOut },
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, id: string) => ({ maybeSingle: async () => profileRead(table, id) }),
      }),
    }),
  })),
}));

import { __resetRateLimiter } from "@/lib/rate-limit";
import { LOGIN_RATE_LIMIT } from "@/lib/constants";
import { NO_PROFILE, SIGN_IN_FAILED, WRONG_PASSWORD } from "@/lib/domain/login-error";
import { refuse } from "@/lib/result";
import { login } from "./actions";

function credentials(password = "wrong"): FormData {
  const fd = new FormData();
  fd.set("email", "office@bss.example");
  fd.set("password", password);
  return fd;
}

/** GoTrue answering after a network round trip. */
function slowSignIn(result: { error: { message: string } | null }) {
  return () => new Promise((resolve) => setTimeout(() => resolve(result), 20));
}

const WRONG = { data: { user: null, session: null }, error: { message: "Invalid login credentials" } };
/** GoTrue's answer to a good password: the user and their new session. */
const SIGNED_IN = { data: { user: { id: "user-1" }, session: { access_token: "t" } }, error: null };

beforeEach(() => {
  __resetRateLimiter();
  after.mockReset();
  logAuditEvent.mockClear();
  signInWithPassword.mockReset();
  getUser.mockReset();
  signOut.mockReset().mockResolvedValue({ error: null });
  profileRead.mockReset();
  profileRead.mockResolvedValue({ data: { role: "admin" }, error: null });
});

describe("login throttle", () => {
  it("lets at most the limit of a parallel burst reach GoTrue", async () => {
    signInWithPassword.mockImplementation(slowSignIn(WRONG));

    const outcomes = await Promise.allSettled(
      Array.from({ length: 10 }, () => login(credentials())),
    );

    expect(signInWithPassword).toHaveBeenCalledTimes(LOGIN_RATE_LIMIT.max);
    const throttled = outcomes.filter(
      (o) => o.status === "fulfilled" && /^Too many/.test(o.value.error),
    );
    expect(throttled).toHaveLength(10 - LOGIN_RATE_LIMIT.max);
  });

  it("counts a failure once — the limit is reached after exactly max failures", async () => {
    signInWithPassword.mockResolvedValue(WRONG);
    for (let i = 0; i < LOGIN_RATE_LIMIT.max; i++) {
      await expect(login(credentials())).resolves.toEqual(refuse(WRONG_PASSWORD));
    }
    await expect(login(credentials())).resolves.toEqual({ ok: false, error: expect.stringMatching(/^Too many failed/) });
    expect(signInWithPassword).toHaveBeenCalledTimes(LOGIN_RATE_LIMIT.max);
  });

  it("a successful sign-in clears earlier failures", async () => {
    signInWithPassword.mockResolvedValue(WRONG);
    for (let i = 0; i < LOGIN_RATE_LIMIT.max - 1; i++) {
      await expect(login(credentials())).resolves.toEqual(refuse(WRONG_PASSWORD));
    }

    signInWithPassword.mockResolvedValueOnce(SIGNED_IN);
    await expect(login(credentials("right"))).rejects.toThrow(/^REDIRECT:\/$/);

    // The slate is clean: the full allowance of failures is available again.
    for (let i = 0; i < LOGIN_RATE_LIMIT.max; i++) {
      await expect(login(credentials())).resolves.toEqual(refuse(WRONG_PASSWORD));
    }
    await expect(login(credentials())).resolves.toEqual({ ok: false, error: expect.stringMatching(/^Too many failed/) });
  });
});

describe("signing in", () => {
  it("goes to the home of the role on the profile of the user GoTrue signed in, without asking GoTrue again", async () => {
    signInWithPassword.mockResolvedValue(SIGNED_IN);
    profileRead.mockResolvedValue({ data: { role: "service_engineer" }, error: null });
    await expect(login(credentials("right"))).rejects.toThrow(/^REDIRECT:\/tickets$/);
    expect(profileRead).toHaveBeenCalledWith("profiles", "user-1");
    expect(getUser).not.toHaveBeenCalled();
  });

  it("records the sign-in in the audit log after the response, never before", async () => {
    signInWithPassword.mockResolvedValue(SIGNED_IN);
    profileRead.mockResolvedValue({ data: { role: "admin" }, error: null });
    await expect(login(credentials("right"))).rejects.toThrow(/^REDIRECT:\/$/);
    expect(logAuditEvent).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledOnce();
    await after.mock.calls[0][0]();
    expect(logAuditEvent).toHaveBeenCalledWith({
      actorId: "user-1",
      action: "auth.login",
      client: { ip: "203.0.113.7", userAgent: "UA" },
    });
  });

  it("records no sign-in when the password was wrong", async () => {
    signInWithPassword.mockResolvedValue({ data: { user: null }, error: { message: "Invalid login credentials" } });
    await expect(login(credentials())).resolves.toEqual(refuse(WRONG_PASSWORD));
    expect(after).not.toHaveBeenCalled();
  });

  it("never passes on the Auth service's own words when it does not know them", async () => {
    signInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { message: "fetch failed: ECONNRESET 10.0.0.4" },
    });
    await expect(login(credentials())).resolves.toEqual(refuse(SIGN_IN_FAILED));
  });

  it("signs an account without a staff profile straight back out and says why (no bounce back to sign-in)", async () => {
    signInWithPassword.mockResolvedValue(SIGNED_IN);
    profileRead.mockResolvedValue({ data: null, error: null });
    await expect(login(credentials("right"))).resolves.toEqual(refuse(NO_PROFILE));
    // Only this device's session: never anyone else's.
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("does not sign anyone out because the profile could not be read", async () => {
    signInWithPassword.mockResolvedValue(SIGNED_IN);
    profileRead.mockResolvedValue({ data: null, error: { message: "upstream timeout" } });
    await expect(login(credentials("right"))).rejects.toThrow(/^REDIRECT:\/work-orders$/);
    expect(signOut).not.toHaveBeenCalled();
  });
});
