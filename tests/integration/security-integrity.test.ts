import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  USERS,
  anonClient,
  clientAs,
  localConfig,
  rolledBack,
  serviceClient,
  signedInAs,
  withDb,
  type Db,
  type SeedUser,
} from "./helpers";
import { createAccounts, createFixtures, must, uniqueTag } from "./fixtures";

/**
 * The security review's integrity gaps (migration 20261225120000), each written
 * as the attack — a signed-in person calling the API directly with their own
 * session — and then the legitimate way of doing the same thing, including the
 * exact writes the previous build makes while it is still live.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const people = createAccounts(svc);
const RUN = uniqueTag();
const LONG_AGO = "2020-01-01T00:00:00+00:00";

let sale: { workOrderId: string; projectId: string };
let admin: Db;

const recent = (stamp: string) => Date.now() - Date.parse(stamp) < 10 * 60_000;

beforeAll(async () => {
  admin = await signedInAs(USERS.admin);
  sale = await fx.approvedProject({ workOrder: { client_name: `Integrity ${RUN}` } });
});

afterAll(async () => {
  await fx.cleanup();
  await people.cleanup();
});

describe("who recorded a payment", () => {
  const COLUMNS = "id, recorded_by, created_at, amount, purpose";
  const entry = () => ({
    work_order_id: sale.workOrderId,
    amount: 100,
    paid_on: "2026-11-01",
    purpose: "write_off" as const,
    notes: "Integrity suite",
  });

  it("is the session's, however an admin's own request signs and dates it", async () => {
    const row = must(
      await admin
        .from("payments")
        .insert({ ...entry(), recorded_by: USERS.superadmin.id, created_at: LONG_AGO })
        .select(COLUMNS)
        .single(),
      "forged insert",
    );
    expect(row.recorded_by).toBe(USERS.admin.id);
    expect(recent(row.created_at)).toBe(true);

    for (const forged of [USERS.superadmin.id, null]) {
      const after = must(
        await admin
          .from("payments")
          .update({ recorded_by: forged, created_at: LONG_AGO, amount: 150 })
          .eq("id", row.id)
          .select(COLUMNS)
          .single(),
        "forged update",
      );
      // The honest part of the request is saved; the rest never sticks.
      expect(after).toEqual({ ...row, amount: 150 });
    }
  });

  it("takes the live build's own writes unchanged, and a correction by someone else keeps the recorder", async () => {
    const row = must(
      await admin
        .from("payments")
        .insert({
          work_order_id: sale.workOrderId,
          amount: 250,
          paid_on: "2026-11-02",
          method: "upi",
          purpose: "contract",
          paid_by_office: false,
          reference: "UTR1",
          notes: null,
          recorded_by: USERS.admin.id,
        })
        .select(COLUMNS)
        .single(),
      "as the app records",
    );
    expect(row.recorded_by).toBe(USERS.admin.id);
    const superadmin = await signedInAs(USERS.superadmin);
    const corrected = must(
      await superadmin.from("payments").update({ amount: 260 }).eq("id", row.id).select(COLUMNS).single(),
      "correction",
    );
    expect(corrected).toEqual({ ...row, amount: 260 });
  });

  it("keeps what a server context gives: a restore, the seed, an old import", async () => {
    const row = must(
      await svc
        .from("payments")
        .insert({ ...entry(), recorded_by: USERS.superadmin.id, created_at: LONG_AGO })
        .select(COLUMNS)
        .single(),
      "restore",
    );
    expect(row.recorded_by).toBe(USERS.superadmin.id);
    expect(Date.parse(row.created_at)).toBe(Date.parse(LONG_AGO));
  });

  it("goes blank, not stuck, when the recorder's own account is deleted by a signed-in person", async () => {
    const leaver = await people.account("admin");
    const theirs = await clientAs(leaver.email, leaver.password);
    const row = must(await theirs.from("payments").insert(entry()).select(COLUMNS).single(), "their entry");
    const ticket = must(
      await theirs
        .from("service_tickets")
        .insert({ project_id: sale.projectId, ticket_type: "adhoc", status: "open" })
        .select("id, created_by")
        .single(),
      "their ticket",
    );
    fx.trackTicket(ticket.id);
    expect([row.recorded_by, ticket.created_by]).toEqual([leaver.id, leaver.id]);

    const superadmin = await signedInAs(USERS.superadmin);
    must(await superadmin.from("profiles").delete().eq("id", leaver.id).select("id"), "delete the profile");
    expect(must(await svc.from("payments").select(COLUMNS).eq("id", row.id).single(), "entry")).toEqual({
      ...row,
      recorded_by: null,
    });
    expect(
      must(await svc.from("service_tickets").select("created_by").eq("id", ticket.id).single(), "ticket").created_by,
    ).toBeNull();
  });
});

describe("who raised a ticket", () => {
  const COLUMNS = "id, created_by, created_at, nature_of_complaint";

  it.each([
    ["a supervisor", USERS.supervisor],
    ["an admin", USERS.admin],
  ])("is %s's own session, never the name in the request", async (_who, user: SeedUser) => {
    const db = await signedInAs(user);
    const row = must(
      await db
        .from("service_tickets")
        .insert({
          project_id: sale.projectId,
          ticket_type: "adhoc",
          status: "open",
          created_by: USERS.priya.id,
          created_at: LONG_AGO,
        })
        .select(COLUMNS)
        .single(),
      "forged insert",
    );
    fx.trackTicket(row.id);
    expect(row.created_by).toBe(user.id);
    expect(recent(row.created_at)).toBe(true);

    for (const forged of [USERS.priya.id, null]) {
      const after = must(
        await db
          .from("service_tickets")
          .update({ created_by: forged, created_at: LONG_AGO, nature_of_complaint: "No output" })
          .eq("id", row.id)
          .select(COLUMNS)
          .single(),
        "forged update",
      );
      expect(after).toEqual({ ...row, nature_of_complaint: "No output" });
    }
  });

  it("an engineer still cannot touch it, and still moves the status", async () => {
    const ticket = await fx.ticket({ assigned_to: USERS.anil.id, created_by: USERS.admin.id });
    const anil = await signedInAs(USERS.anil);
    const forged = await anil
      .from("service_tickets")
      .update({ created_by: USERS.anil.id })
      .eq("id", ticket)
      .select("id");
    expect(forged.error?.code).toBe("42501");
    must(await anil.from("service_tickets").update({ status: "in_progress" }).eq("id", ticket).select("id"), "status");
    const row = must(await svc.from("service_tickets").select("created_by").eq("id", ticket).single(), "ticket");
    expect(row.created_by).toBe(USERS.admin.id);
  });
});

describe("the stage clock", () => {
  const clock = async (id = sale.projectId) =>
    must(await svc.from("projects").select("stage_entered_at, current_stage").eq("id", id).single(), "clock");

  it("cannot be rewound by an admin, alone or beside another change", async () => {
    const before = await clock();
    must(
      await admin.from("projects").update({ stage_entered_at: LONG_AGO }).eq("id", sale.projectId).select("id"),
      "rewind",
    );
    expect(await clock()).toEqual(before);
    must(
      await admin
        .from("projects")
        .update({ stage_entered_at: LONG_AGO, current_stage: before.current_stage })
        .eq("id", sale.projectId)
        .select("id"),
      "rewind beside an unchanged stage",
    );
    expect(await clock()).toEqual(before);
  });

  it("is still restamped when the stage really changes, and set by a server context", async () => {
    must(
      await svc.from("projects").update({ stage_entered_at: LONG_AGO }).eq("id", sale.projectId).select("id"),
      "server",
    );
    expect(Date.parse((await clock()).stage_entered_at)).toBe(Date.parse(LONG_AGO));
    must(
      await admin
        .from("projects")
        .update({ current_stage: "panel_installation", stage_entered_at: LONG_AGO })
        .eq("id", sale.projectId)
        .select("id"),
      "a real change of stage",
    );
    expect(recent((await clock()).stage_entered_at)).toBe(true);
  });
});

describe("a profile row", () => {
  const COLUMNS = "id, full_name, phone, role, roles, created_at";
  const row = async (id: string) =>
    must(await svc.from("profiles").select(COLUMNS).eq("id", id).single(), "profile");

  it.each([
    ["a coordinator", USERS.rahul],
    ["an engineer", USERS.anil],
    ["a supervisor", USERS.supervisor],
  ])("%s cannot rename themself, or change anything else on it", async (_who, user: SeedUser) => {
    const db = await signedInAs(user);
    const before = await row(user.id);
    for (const patch of [
      { full_name: "BSS Admin" },
      { phone: "9999999999" },
      { created_at: LONG_AGO },
      { full_name: "BSS Admin", role: before.role },
    ]) {
      const { error } = await db.from("profiles").update(patch).eq("id", user.id).select("id");
      expect(error?.code, JSON.stringify(patch)).toBe("42501");
    }
    expect(await row(user.id)).toEqual(before);
  });

  it("someone with two roles still switches between them, but takes nothing else along", async () => {
    const both = await people.account(["coordinator", "service_engineer"]);
    const db = await clientAs(both.email, both.password);
    expect((await db.rpc("switch_role", { p_role: "service_engineer" })).error).toBeNull();
    expect((await row(both.id)).role).toBe("service_engineer");
    // The plain update RLS lets them make.
    must(await db.from("profiles").update({ role: "coordinator" }).eq("id", both.id).select("id"), "switch");
    const smuggled = await db
      .from("profiles")
      .update({ role: "service_engineer", full_name: "BSS Admin" })
      .eq("id", both.id)
      .select("id");
    expect(smuggled.error?.code).toBe("42501");
    expect(await row(both.id)).toMatchObject({ role: "coordinator", full_name: both.fullName });
  });

  it("an admin cannot touch the Super Admin's, directly or through the team page's function", async () => {
    const before = await row(USERS.superadmin.id);
    for (const patch of [{ full_name: "Nobody" }, { phone: null }, { roles: ["coordinator" as const] }]) {
      const { error } = await admin.from("profiles").update(patch).eq("id", USERS.superadmin.id).select("id");
      expect(error?.code, JSON.stringify(patch)).toBe("42501");
    }
    const { error } = await svc.rpc("team_update_profile", {
      p_actor: USERS.admin.id,
      p_id: USERS.superadmin.id,
      p_patch: { full_name: "Nobody" },
    });
    expect(error?.code).toBe("42501");
    expect(await row(USERS.superadmin.id)).toEqual(before);
  });

  it("the Super Admin still edits their own details, and never their seat", async () => {
    const before = await row(USERS.superadmin.id);
    const superadmin = await signedInAs(USERS.superadmin);
    must(await superadmin.from("profiles").update({ phone: "9847000006" }).eq("id", before.id).select("id"), "own phone");
    const viaTeam = await svc.rpc("team_update_profile", {
      p_actor: before.id,
      p_id: before.id,
      p_patch: { phone: before.phone },
    });
    expect(viaTeam.error).toBeNull();
    const seat = await superadmin
      .from("profiles")
      .update({ role: "admin", roles: ["admin"] })
      .eq("id", before.id)
      .select("id");
    expect(seat.error?.code).toBe("42501");
    expect(await row(before.id)).toEqual(before);
  });

  it("the office still edits members the way both builds do, and never their joining day", async () => {
    const member = await people.account();
    // createTeamMember's write, then the roles editor's.
    must(
      await admin
        .from("profiles")
        .update({ phone: "9847000010", roles: ["coordinator", "supervisor"] })
        .eq("id", member.id)
        .select("id"),
      "new member",
    );
    const renamed = await svc.rpc("team_update_profile", {
      p_actor: USERS.admin.id,
      p_id: member.id,
      p_patch: { full_name: `Renamed ${RUN}` },
    });
    expect(renamed.error).toBeNull();
    const before = await row(member.id);
    expect(before).toMatchObject({
      full_name: `Renamed ${RUN}`,
      phone: "9847000010",
      roles: ["coordinator", "supervisor"],
    });
    for (const db of [admin, svc]) {
      const { error } = await db.from("profiles").update({ created_at: LONG_AGO }).eq("id", member.id).select("id");
      expect(error?.code).toBe("42501");
    }
    expect(await row(member.id)).toEqual(before);
  });
});

describe("the address in the audit log", () => {
  /** What an admin's phone change is logged with, under these gateway headers. */
  async function loggedIp(headers: Record<string, string>): Promise<string | null> {
    return rolledBack(async (db) => {
      await db.query("select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)", [
        JSON.stringify({ sub: USERS.admin.id, role: "authenticated" }),
        JSON.stringify(headers),
      ]);
      await db.query("update profiles set phone = '9000000001' where id = $1", [USERS.priya.id]);
      const { rows } = await db.query<{ ip: string | null }>(
        "select ip from audit_log where txid = txid_current() and table_name = 'profiles'",
      );
      expect(rows).toHaveLength(1);
      return rows[0].ip;
    });
  }

  it("shows the real one beside a forged one, whatever else the caller types", async () => {
    expect(
      await loggedIp({
        "x-forwarded-for": "203.0.113.9, 198.51.100.7",
        "x-bss-client-ip": "203.0.113.9",
        "cf-connecting-ip": "198.51.100.7",
      }),
    ).toBe("203.0.113.9 via 198.51.100.7");
    expect(await loggedIp({ "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "198.51.100.7" })).toBe("198.51.100.7");
  });

  it("keeps the person's own address for a request the app's server forwards", async () => {
    expect(
      await loggedIp({
        "x-forwarded-for": "76.76.21.21",
        "cf-connecting-ip": "76.76.21.21",
        "x-bss-client-ip": "203.0.113.9",
      }),
    ).toBe("203.0.113.9 via 76.76.21.21");
  });

  it("falls back to x-forwarded-for where there is no Cloudflare header", async () => {
    expect(await loggedIp({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" })).toBe("198.51.100.1");
    expect(await loggedIp({ "cf-connecting-ip": " ", "x-forwarded-for": "198.51.100.1" })).toBe("198.51.100.1");
    expect(await loggedIp({})).toBeNull();
  });

  it("the Super Admin can ask what a request would be logged as, and nobody else can", async () => {
    const { url, anonKey } = localConfig();
    const superadmin = await signedInAs(USERS.superadmin);
    const token = (await superadmin.auth.getSession()).data.session!.access_token;
    // The documented check, as written in docs/AUDIT.md: a GET, so read only.
    const reply = await fetch(`${url}/rest/v1/rpc/audit_request_address`, {
      headers: {
        apikey: anonKey,
        authorization: `Bearer ${token}`,
        "cf-connecting-ip": "198.51.100.7",
        "x-bss-client-ip": "203.0.113.9",
      },
    });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({
      recorded: "203.0.113.9 via 198.51.100.7",
      cf_connecting_ip: "198.51.100.7",
      x_bss_client_ip: "203.0.113.9",
    });
    for (const db of [admin, await signedInAs(USERS.rahul), anonClient(), svc]) {
      expect((await db.rpc("audit_request_address")).error?.code).toBe("42501");
    }
  });
});

describe("the sessions after a password reset", () => {
  const sessions = (id: string) =>
    withDb(async (db) => {
      const { rows } = await db.query<{ n: number }>(
        "select count(*)::int as n from auth.sessions where user_id = $1",
        [id],
      );
      return rows[0].n;
    });

  it("end_user_sessions ends one account's, on every device: no refresh, no live session", async () => {
    const who = await people.account();
    const bystander = await people.account();
    const phone = await clientAs(who.email, who.password);
    const laptop = await clientAs(who.email, who.password);
    const other = await clientAs(bystander.email, bystander.password);
    expect(await sessions(who.id)).toBe(2);

    const ended = await svc.rpc("end_user_sessions", { p_user: who.id });
    expect(ended).toMatchObject({ error: null, data: 2 });
    expect(await sessions(who.id)).toBe(0);
    for (const device of [phone, laptop]) {
      const held = (await device.auth.getSession()).data.session!;
      // What the proxy asks on every request…
      expect((await device.auth.getUser(held.access_token)).error).not.toBeNull();
      // …and the renewal a thief would live on.
      expect((await device.auth.refreshSession({ refresh_token: held.refresh_token })).data.session).toBeNull();
    }
    expect((await other.auth.refreshSession()).error).toBeNull();
    // They sign in again as usual; and ending none is not an error.
    await clientAs(who.email, who.password);
    expect((await svc.rpc("end_user_sessions", { p_user: bystander.id })).data).toBe(1);
    expect((await svc.rpc("end_user_sessions", { p_user: bystander.id })).data).toBe(0);
  });

  it("nobody but the server's service role can call it, not even on themself", async () => {
    for (const user of [USERS.rahul, USERS.admin, USERS.superadmin]) {
      const db = await signedInAs(user);
      expect((await db.rpc("end_user_sessions", { p_user: USERS.rahul.id })).error?.code).toBe("42501");
    }
    expect((await anonClient().rpc("end_user_sessions", { p_user: USERS.rahul.id })).error?.code).toBe("42501");
  });
});

describe("accounts the office makes", () => {
  it("carry bss_staff beside Auth's own details, and still start as coordinators", async () => {
    const { data, error } = await svc.auth.admin.createUser({
      email: `staff-${RUN}@bsssolar.test`,
      password: "Disposable@12345",
      email_confirm: true,
      user_metadata: { full_name: `Staff ${RUN}` },
      app_metadata: { bss_staff: true },
    });
    expect(error).toBeNull();
    const id = data.user!.id;
    try {
      const stored = (await svc.auth.admin.getUserById(id)).data.user!;
      expect(stored.app_metadata).toEqual({ bss_staff: true, provider: "email", providers: ["email"] });
      expect(must(await svc.from("profiles").select("roles").eq("id", id).single(), "profile").roles).toEqual([
        "coordinator",
      ]);
      // The user cannot write it themselves, so it can be trusted later.
      const them = await clientAs(`staff-${RUN}@bsssolar.test`, "Disposable@12345");
      await them.auth.updateUser({ data: { bss_staff: false } });
      expect((await svc.auth.admin.getUserById(id)).data.user!.app_metadata.bss_staff).toBe(true);
    } finally {
      await svc.auth.admin.deleteUser(id);
    }
  });
});

describe("verify-production's sign-up check", () => {
  it("passes only when sign-up and anonymous sign-ins are both off", async () => {
    const { authSettingsProblems } = await import("../../scripts/auth-settings.mjs");
    const safe = { disable_signup: true, external: { anonymous_users: false } };
    expect(authSettingsProblems(safe)).toEqual([]);
    expect(authSettingsProblems({ ...safe, disable_signup: false })).toHaveLength(1);
    expect(authSettingsProblems({ ...safe, external: { anonymous_users: true } })).toHaveLength(1);
    // A field that is missing is not taken for "off".
    expect(authSettingsProblems({})).toHaveLength(2);
  });

  it("reads the real endpoint, and fails on this stack, which allows sign-up", async () => {
    const { checkAuthSettings } = await import("../../scripts/auth-settings.mjs");
    const { url, anonKey } = localConfig();
    await expect(checkAuthSettings(url, anonKey)).rejects.toThrow(/sign up/i);
    await expect(checkAuthSettings(undefined, anonKey)).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });
});
