import type pg from "pg";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  anonClient,
  clientAs,
  rolledBack,
  serviceClient,
  signedInAs,
  USERS,
  type Db,
  type SeedUser,
} from "./helpers";
import { createAccounts, createFixtures, must, uniqueTag } from "./fixtures";
import type { TablesInsert } from "@/lib/supabase/database.types";

/**
 * The service desk (migration 20261217120100):
 *   - a supervisor reads, raises and edits every ticket with the office's
 *     powers inside the ticket module (can_manage_tickets()), never deletes
 *     one, and reads no sales, money or other people's profiles — only those
 *     of the service engineers and supervisors they assign;
 *   - a coordinator raises a ticket for a client of theirs — open, unassigned,
 *     in their own name — and the request carries only the project, the type
 *     and the complaint (the service sheet, charges, dates and number are the
 *     system's);
 *   - closed_at follows the status;
 *   - service_tickets_list and ticket_project_options are definer views whose
 *     WHERE clause is the access rule;
 *   - supervisors are field staff for the team rules (guard_profile_role,
 *     profiles_delete).
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const people = createAccounts(svc);
const RUN = uniqueTag();
/** Marks every ticket this file writes, so a sweep removes them all. */
const TAG = `Supervisor suite ${RUN}`;

const RAHUL = USERS.rahul.id;
const PRIYA = USERS.priya.id;
const VINEETH = USERS.vineeth.id;
const ANIL = USERS.anil.id;
const SUPERVISOR = USERS.supervisor.id;

/** Seeded project P9 — Latha Krishnan, Sneha's client (nobody else's). */
const SNEHA_PROJECT = "20000000-0000-0000-0000-000000000009";

/** Rahul's sale (Priya shares it) and Rahul's own, with tickets on the first. */
let shared: { workOrderId: string; projectId: string };
let rahulOnly: { workOrderId: string; projectId: string };
let assignedTicket = "";

beforeAll(async () => {
  shared = await fx.approvedProject({
    workOrder: {
      client_name: `Desk Shared ${RUN}`,
      client_phone: "+91 90000 11111",
      address: "Kowdiar, Thiruvananthapuram",
      consumer_number: "1100223344",
      kseb_section: "Kowdiar",
    },
    project: { panel_brand: "Suite Panels", inverter_brand: "Suite Inverters" },
    partners: [PRIYA],
  });
  rahulOnly = await fx.approvedProject({
    workOrder: { client_name: `Desk Rahul ${RUN}` },
  });
  assignedTicket = await fx.ticket({
    project_id: shared.projectId,
    assigned_to: VINEETH,
    created_by: RAHUL,
    nature_of_complaint: TAG,
  });
});

afterAll(async () => {
  await svc.from("service_tickets").delete().like("nature_of_complaint", `${TAG}%`);
  await fx.cleanup();
  await people.cleanup();
});

/** Statements from here on run through RLS as this user (as PostgREST does). */
async function actAs(db: pg.Client, userId: string): Promise<void> {
  await db.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  await db.query("set local role authenticated");
}

async function ticketRow(id: string) {
  return must(
    await svc.from("service_tickets").select("*").eq("id", id).single(),
    "ticket",
  );
}

describe("a supervisor", () => {
  it("reads every ticket", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const all = must(await svc.from("service_tickets").select("id"), "all tickets");
    const seen = must(await supervisor.from("service_tickets").select("id"), "seen");
    expect(seen.map((t) => t.id).sort()).toEqual(all.map((t) => t.id).sort());
    expect(seen.length).toBeGreaterThanOrEqual(5);
  });

  it("raises a ticket with an engineer and a date, as the office does", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const { data, error } = await supervisor
      .from("service_tickets")
      .insert({
        project_id: rahulOnly.projectId,
        ticket_type: "adhoc",
        status: "scheduled",
        assigned_to: ANIL,
        scheduled_date: "2026-12-20",
        nature_of_complaint: `${TAG}: raised by the supervisor`,
        created_by: SUPERVISOR,
      })
      .select("ticket_no, status, assigned_to, scheduled_date, created_by")
      .single();
    expect(error).toBeNull();
    expect(data).toMatchObject({
      status: "scheduled",
      assigned_to: ANIL,
      scheduled_date: "2026-12-20",
      created_by: SUPERVISOR,
    });
    expect(data?.ticket_no).toMatch(/^BSS-\d{4}-\d{4,}$/);
  });

  it("still refuses a ticket to someone who is neither an engineer nor a supervisor", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const { error } = await supervisor.from("service_tickets").insert({
      project_id: rahulOnly.projectId,
      status: "scheduled",
      assigned_to: RAHUL,
      nature_of_complaint: `${TAG}: to a coordinator`,
    });
    expect(error?.code).toBe("23514");
  });

  it("edits the whole sheet of any ticket: engineer, schedule, findings and charges", async () => {
    const id = await fx.ticket({
      project_id: SNEHA_PROJECT,
      assigned_to: ANIL,
      nature_of_complaint: `${TAG}: to edit`,
    });
    const supervisor = await signedInAs(USERS.supervisor);
    const { data, error } = await supervisor
      .from("service_tickets")
      .update({
        assigned_to: VINEETH,
        scheduled_date: "2026-12-22",
        status: "in_progress",
        defects_found: "Loose DC connector",
        service_charge: 1500,
        total: 1500,
      })
      .eq("id", id)
      .select("assigned_to, scheduled_date, status, defects_found, total");
    expect(error).toBeNull();
    expect(data).toEqual([
      {
        assigned_to: VINEETH,
        scheduled_date: "2026-12-22",
        status: "in_progress",
        defects_found: "Loose DC connector",
        total: 1500,
      },
    ]);
  });

  it("reopens a closed ticket, which an engineer may not", async () => {
    const id = await fx.ticket({
      project_id: rahulOnly.projectId,
      assigned_to: VINEETH,
      status: "completed",
      nature_of_complaint: `${TAG}: to reopen`,
    });
    const vineeth = await signedInAs(USERS.vineeth);
    const refused = await vineeth
      .from("service_tickets")
      .update({ status: "in_progress" })
      .eq("id", id);
    expect(refused.error?.code).toBe("42501");

    const supervisor = await signedInAs(USERS.supervisor);
    const { data, error } = await supervisor
      .from("service_tickets")
      .update({ status: "scheduled" })
      .eq("id", id)
      .select("status, closed_at");
    expect(error).toBeNull();
    expect(data).toEqual([{ status: "scheduled", closed_at: null }]);
  });

  it("never deletes a ticket", async () => {
    const id = await fx.ticket({
      project_id: rahulOnly.projectId,
      nature_of_complaint: `${TAG}: to keep`,
    });
    const supervisor = await signedInAs(USERS.supervisor);
    const { data, error } = await supervisor
      .from("service_tickets")
      .delete()
      .eq("id", id)
      .select("id");
    expect(error).toBeNull();
    expect(data ?? []).toEqual([]);
    expect((await ticketRow(id)).id).toBe(id);
  });

  it("reads no sales, money or incentives", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    for (const table of [
      "work_orders",
      "projects",
      "payments",
      "coordinator_incentives",
      "coordinator_incentive_payments",
      "work_order_coordinators",
      "project_milestones",
    ] as const) {
      const { data, error } = await supervisor.from(table).select("*").limit(5);
      expect(error, table).toBeNull();
      expect(data ?? [], table).toEqual([]);
    }
    for (const view of ["work_orders_list", "projects_list"] as const) {
      const { data } = await supervisor.from(view).select("id").limit(5);
      expect(data ?? [], view).toEqual([]);
    }
  });

  it("cannot log a work order", async () => {
    const supervisor = await signedInAs(USERS.supervisor);
    const { error } = await supervisor.from("work_orders").insert({
      coordinator_id: SUPERVISOR,
      client_name: `${TAG}: not a sale`,
      plant_capacity: "3kW",
      total_cost: 1,
    });
    expect(error).not.toBeNull();
    expect(
      must(
        await svc.from("work_orders").select("id").eq("client_name", `${TAG}: not a sale`),
        "work orders",
      ),
    ).toEqual([]);
  });

  it("is told apart by is_supervisor() and can_manage_tickets()", async () => {
    const cases: [SeedUser, boolean, boolean][] = [
      [USERS.supervisor, true, true],
      [USERS.admin, false, true],
      [USERS.superadmin, false, true],
      [USERS.rahul, false, false],
      [USERS.vineeth, false, false],
    ];
    for (const [user, supervisor, manages] of cases) {
      const client = await signedInAs(user);
      expect(must(await client.rpc("is_supervisor"), "is_supervisor"), user.email).toBe(
        supervisor,
      );
      expect(
        must(await client.rpc("can_manage_tickets"), "can_manage_tickets"),
        user.email,
      ).toBe(manages);
      // Never office staff: no money, no sales, no deletes.
      expect(must(await client.rpc("is_admin"), "is_admin"), user.email).toBe(
        user === USERS.admin || user === USERS.superadmin,
      );
    }
    const anon = anonClient();
    expect(must(await anon.rpc("can_manage_tickets"), "anon")).toBe(false);
  });
});

describe("a coordinator raising a ticket", () => {
  it("raises one for a client of theirs: open, unassigned, in their name, the rest reset", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const { data, error } = await rahul
      .from("service_tickets")
      .insert({
        project_id: rahulOnly.projectId,
        ticket_type: "adhoc",
        status: "open",
        created_by: RAHUL,
        nature_of_complaint: `${TAG}: inverter shows E-07`,
        // Nothing below is the coordinator's to give.
        ticket_no: `BSS-FORGED-${RUN}`,
        scheduled_date: "2026-12-30",
        service_date: "2026-12-01",
        defects_found: "Made up",
        action_taken: "Made up",
        sys_make: "Made up",
        spv_string_readings: [{ string: 1, voltage: "1" }],
        service_charge: 5000,
        cost_of_spares: 100,
        amc_charge: 200,
        total: 5300,
        created_at: "2020-01-01T00:00:00Z",
        updated_at: "2020-01-01T00:00:00Z",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const row = await ticketRow(data!.id);
    expect(row).toMatchObject({
      project_id: rahulOnly.projectId,
      ticket_type: "adhoc",
      status: "open",
      assigned_to: null,
      created_by: RAHUL,
      nature_of_complaint: `${TAG}: inverter shows E-07`,
      scheduled_date: null,
      service_date: null,
      defects_found: null,
      action_taken: null,
      sys_make: null,
      spv_string_readings: [],
      mppt_readings: [],
      service_charge: 0,
      cost_of_spares: 0,
      amc_charge: 0,
      total: 0,
      closed_at: null,
    });
    expect(row.ticket_no).toMatch(/^BSS-\d{4}-\d{4,}$/);
    expect(Date.now() - Date.parse(row.created_at)).toBeLessThan(10 * 60_000);
    expect(row.updated_at).toBe(row.created_at);
  });

  it("raises one for a sale they share", async () => {
    const priya = await signedInAs(USERS.priya);
    const { error } = await priya.from("service_tickets").insert({
      project_id: shared.projectId,
      status: "open",
      created_by: PRIYA,
      nature_of_complaint: `${TAG}: shared sale`,
    });
    expect(error).toBeNull();
  });

  it("is refused for anyone else's client, for someone else's name, assigned, or not open", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const base: TablesInsert<"service_tickets"> = {
      project_id: rahulOnly.projectId,
      status: "open",
      created_by: RAHUL,
      nature_of_complaint: `${TAG}: refused`,
    };
    const attempts: TablesInsert<"service_tickets">[] = [
      { ...base, project_id: SNEHA_PROJECT },
      { ...base, project_id: null },
      { ...base, created_by: PRIYA },
      { ...base, created_by: undefined },
      { ...base, assigned_to: VINEETH },
      { ...base, status: "scheduled" },
      { ...base, status: "completed" },
    ];
    for (const values of attempts) {
      const { error } = await rahul.from("service_tickets").insert(values);
      expect(error?.code, JSON.stringify(values)).toBe("42501");
    }
    expect(
      must(
        await svc.from("service_tickets").select("id").eq("nature_of_complaint", `${TAG}: refused`),
        "refused tickets",
      ),
    ).toEqual([]);
  });

  it("never edits or deletes a ticket, even their own request", async () => {
    const rahul = await signedInAs(USERS.rahul);
    const { data } = await rahul
      .from("service_tickets")
      .insert({
        project_id: rahulOnly.projectId,
        status: "open",
        created_by: RAHUL,
        nature_of_complaint: `${TAG}: own request`,
      })
      .select("id")
      .single();
    const id = data!.id;
    const edited = await rahul
      .from("service_tickets")
      .update({ nature_of_complaint: `${TAG}: edited` })
      .eq("id", id)
      .select("id");
    expect(edited.data ?? []).toEqual([]);
    const deleted = await rahul.from("service_tickets").delete().eq("id", id).select("id");
    expect(deleted.data ?? []).toEqual([]);
    expect((await ticketRow(id)).nature_of_complaint).toBe(`${TAG}: own request`);
  });

  it("is not a service engineer's to do", async () => {
    const vineeth = await signedInAs(USERS.vineeth);
    const { error } = await vineeth.from("service_tickets").insert({
      project_id: rahulOnly.projectId,
      status: "open",
      created_by: VINEETH,
      nature_of_complaint: `${TAG}: engineer`,
    });
    expect(error?.code).toBe("42501");
  });

  it("keeps an office-given ticket number, which a coordinator's never is", async () => {
    const number = `BSS-OFFICE-${RUN}`;
    const admin = await signedInAs(USERS.admin);
    const { data, error } = await admin
      .from("service_tickets")
      .insert({
        project_id: rahulOnly.projectId,
        status: "open",
        ticket_no: number,
        nature_of_complaint: `${TAG}: office number`,
      })
      .select("ticket_no")
      .single();
    expect(error).toBeNull();
    expect(data?.ticket_no).toBe(number);
  });
});

describe("closed_at", () => {
  it("is stamped on completing or cancelling, kept while closed, cleared on reopening", async () => {
    const id = await fx.ticket({
      project_id: rahulOnly.projectId,
      assigned_to: VINEETH,
      status: "scheduled",
      nature_of_complaint: `${TAG}: clock`,
    });
    expect((await ticketRow(id)).closed_at).toBeNull();

    // The engineer completes it.
    const vineeth = await signedInAs(USERS.vineeth);
    must(
      await vineeth
        .from("service_tickets")
        .update({ status: "completed" })
        .eq("id", id)
        .select("id"),
      "complete",
    );
    const completed = await ticketRow(id);
    expect(completed.closed_at).not.toBeNull();
    expect(Date.now() - Date.parse(completed.closed_at!)).toBeLessThan(10 * 60_000);

    // Edited while closed (and an attempt to set it by hand): it stays.
    const supervisor = await signedInAs(USERS.supervisor);
    must(
      await supervisor
        .from("service_tickets")
        .update({ action_taken: "Re-terminated", closed_at: "2020-01-01T00:00:00Z" })
        .eq("id", id)
        .select("id"),
      "edit closed",
    );
    expect((await ticketRow(id)).closed_at).toBe(completed.closed_at);

    // Completed → cancelled: still closed, still the first stamp.
    must(
      await supervisor
        .from("service_tickets")
        .update({ status: "cancelled" })
        .eq("id", id)
        .select("id"),
      "cancel",
    );
    expect((await ticketRow(id)).closed_at).toBe(completed.closed_at);

    // Reopened: cleared; a hand-set value on an open ticket is cleared too.
    must(
      await supervisor
        .from("service_tickets")
        .update({ status: "open", closed_at: "2020-01-01T00:00:00Z" })
        .eq("id", id)
        .select("id"),
      "reopen",
    );
    expect((await ticketRow(id)).closed_at).toBeNull();

    // Cancelled straight from open: stamped.
    must(
      await supervisor
        .from("service_tickets")
        .update({ status: "cancelled" })
        .eq("id", id)
        .select("id"),
      "cancel open",
    );
    expect((await ticketRow(id)).closed_at).not.toBeNull();
  });

  it("is now() on a ticket inserted closed by a signed-in user, whatever the request says", async () => {
    const admin = await signedInAs(USERS.admin);
    const { data } = await admin
      .from("service_tickets")
      .insert({
        project_id: rahulOnly.projectId,
        status: "completed",
        assigned_to: ANIL,
        closed_at: "2020-01-01T00:00:00Z",
        nature_of_complaint: `${TAG}: inserted closed`,
      })
      .select("closed_at")
      .single();
    expect(Date.now() - Date.parse(data!.closed_at!)).toBeLessThan(10 * 60_000);
  });

  it("may be given by a server context inserting an already-closed ticket (the seed)", async () => {
    const given = await fx.ticket({
      project_id: rahulOnly.projectId,
      status: "completed",
      closed_at: "2026-06-01T10:00:00+00:00",
      nature_of_complaint: `${TAG}: seeded closed`,
    });
    expect(Date.parse((await ticketRow(given)).closed_at!)).toBe(
      Date.parse("2026-06-01T10:00:00+00:00"),
    );
    const open = await fx.ticket({
      project_id: rahulOnly.projectId,
      status: "open",
      closed_at: "2026-06-01T10:00:00+00:00",
      nature_of_complaint: `${TAG}: seeded open`,
    });
    expect((await ticketRow(open)).closed_at).toBeNull();
  });

  it("is the last change of a closed ticket restored from before it existed, as the backfill dates it", async () => {
    // A deletion-log snapshot logged before this release has no closed_at: the
    // ticket was closed at its last change at the latest, not on the restore day.
    const restored = await fx.ticket({
      project_id: rahulOnly.projectId,
      status: "completed",
      service_date: "2026-03-02",
      created_at: "2026-03-01T04:00:00+00:00",
      updated_at: "2026-03-02T09:00:00+00:00",
      nature_of_complaint: `${TAG}: restored closed`,
    });
    const row = await ticketRow(restored);
    expect(Date.parse(row.closed_at!)).toBe(Date.parse("2026-03-02T09:00:00+00:00"));
    expect(Date.parse(row.updated_at)).toBe(Date.parse("2026-03-02T09:00:00+00:00"));
  });
});

describe("service_tickets_list", () => {
  const COLUMNS =
    "id, ticket_no, client_name, assignee_name, created_by, created_by_name, closed_at, updated_at, client_phone, address, plant_capacity, consumer_number, kseb_section, panel_brand, inverter_brand";

  async function listed(client: Db) {
    return must(
      await client.from("service_tickets_list").select(COLUMNS).eq("id", assignedTicket),
      "service_tickets_list",
    );
  }

  it("shows the office and supervisors every ticket, with every name filled in", async () => {
    const total = must(await svc.from("service_tickets").select("id"), "tickets").length;
    for (const user of [USERS.admin, USERS.superadmin, USERS.supervisor]) {
      const client = await signedInAs(user);
      const { count } = await client
        .from("service_tickets_list")
        .select("id", { count: "exact", head: true });
      expect(count, user.email).toBe(total);
      expect(await listed(client), user.email).toEqual([
        expect.objectContaining({
          client_name: `Desk Shared ${RUN}`,
          assignee_name: "Vineeth Nair",
          created_by: RAHUL,
          created_by_name: "Rahul Menon",
          closed_at: null,
          client_phone: "+91 90000 11111",
          address: "Kowdiar, Thiruvananthapuram",
          plant_capacity: "5kW",
          consumer_number: "1100223344",
          kseb_section: "Kowdiar",
          panel_brand: "Suite Panels",
          inverter_brand: "Suite Inverters",
        }),
      ]);
    }
  });

  it("shows an engineer only the tickets assigned to them", async () => {
    const vineeth = await signedInAs(USERS.vineeth);
    expect(await listed(vineeth)).toHaveLength(1);
    const rows = must(
      await vineeth.from("service_tickets_list").select("assigned_to"),
      "vineeth's list",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.assigned_to).toBe(VINEETH);

    const anil = await signedInAs(USERS.anil);
    expect(await listed(anil)).toEqual([]);
  });

  it("shows a coordinator the tickets of their own clients (shared sales included), nobody else's", async () => {
    for (const user of [USERS.rahul, USERS.priya]) {
      const client = await signedInAs(user);
      expect(await listed(client), user.email).toEqual([
        expect.objectContaining({ assignee_name: "Vineeth Nair", client_name: `Desk Shared ${RUN}` }),
      ]);
    }
    const rahul = await signedInAs(USERS.rahul);
    const visible = new Set(
      must(await rahul.from("projects_list").select("id"), "rahul's projects").map((p) => p.id),
    );
    const rows = must(await rahul.from("service_tickets_list").select("project_id"), "list");
    for (const row of rows) expect(visible.has(row.project_id!)).toBe(true);

    for (const user of [USERS.arun, USERS.sneha]) {
      expect(await listed(await signedInAs(user)), user.email).toEqual([]);
    }
  });

  it("is closed to anyone signed out", async () => {
    const { data, error } = await anonClient().from("service_tickets_list").select("id");
    expect(error?.code).toBe("42501");
    expect(data).toBeNull();
  });
});

describe("ticket_project_options", () => {
  const COLUMNS = [
    "address",
    "cancellation",
    "client_name",
    "client_phone",
    "id",
    "is_completed",
    "plant_capacity",
  ];

  it("offers the office and supervisors every project — names, no money", async () => {
    const all = must(await svc.from("projects").select("id"), "projects").map((p) => p.id);
    for (const user of [USERS.admin, USERS.supervisor]) {
      const rows = must(
        await (await signedInAs(user)).from("ticket_project_options").select("*"),
        "options",
      );
      expect(rows.map((r) => r.id).sort(), user.email).toEqual([...all].sort());
      expect(Object.keys(rows[0]).sort()).toEqual(COLUMNS);
      expect(rows.find((r) => r.id === shared.projectId)).toMatchObject({
        client_name: `Desk Shared ${RUN}`,
        client_phone: "+91 90000 11111",
        is_completed: false,
        cancellation: null,
      });
    }
  });

  it("offers a coordinator exactly the projects of their sales", async () => {
    for (const user of [USERS.rahul, USERS.priya, USERS.sneha]) {
      const client = await signedInAs(user);
      const options = must(await client.from("ticket_project_options").select("id"), "options");
      const own = must(await client.from("projects_list").select("id"), "own");
      expect(options.map((r) => r.id).sort(), user.email).toEqual(own.map((r) => r.id).sort());
    }
    const priya = must(
      await (await signedInAs(USERS.priya)).from("ticket_project_options").select("id"),
      "priya",
    ).map((r) => r.id);
    expect(priya).toContain(shared.projectId);
    expect(priya).not.toContain(rahulOnly.projectId);
  });

  it("offers an engineer nothing, and is closed to anyone signed out", async () => {
    const vineeth = await signedInAs(USERS.vineeth);
    expect(must(await vineeth.from("ticket_project_options").select("id"), "engineer")).toEqual(
      [],
    );
    const { error } = await anonClient().from("ticket_project_options").select("id");
    expect(error?.code).toBe("42501");
  });
});

describe("profiles of the service engineers", () => {
  async function seenBy(user: SeedUser) {
    return must(
      await (await signedInAs(user)).from("profiles").select("id, role, full_name"),
      "profiles",
    );
  }

  it("are visible to supervisors and coordinators — and the supervisor sees nobody else", async () => {
    // Everyone who HOLDS a role a ticket may be assigned to — Faisal too,
    // while he works as a coordinator, and the supervisors (2026-12-24).
    const assignable = must(
      await svc.from("profiles").select("id").overlaps("roles", ["service_engineer", "supervisor"]),
      "assignable",
    ).map((p) => p.id);
    expect(assignable).toEqual(expect.arrayContaining([ANIL, VINEETH, USERS.faisal.id, SUPERVISOR]));

    const bySupervisor = await seenBy(USERS.supervisor);
    expect(bySupervisor.map((p) => p.id).sort()).toEqual([...assignable].sort());
    expect(bySupervisor.find((p) => p.id === VINEETH)?.full_name).toBe("Vineeth Nair");

    for (const user of [USERS.rahul, USERS.sneha]) {
      const ids = (await seenBy(user)).map((p) => p.id);
      expect(ids, user.email).toEqual(expect.arrayContaining(assignable));
      expect(ids, user.email).not.toContain(USERS.admin.id);
    }
  });

  it("are not shown to other engineers", async () => {
    const ids = (await seenBy(USERS.vineeth)).map((p) => p.id);
    expect(ids).toEqual([VINEETH]);
  });
});

describe("supervisors on the team", () => {
  it("can be made from a coordinator who owns nothing, by the office", async () => {
    const person = await people.account("coordinator");
    const admin = await signedInAs(USERS.admin);
    const { data, error } = await admin
      .from("profiles")
      .update({ role: "supervisor" })
      .eq("id", person.id)
      .select("role");
    expect(error).toBeNull();
    expect(data).toEqual([{ role: "supervisor" }]);
  });

  it("are never made from someone who still owns or shares a sale", async () => {
    const person = await people.account("coordinator");
    await fx.approvedProject({
      workOrder: { client_name: `Desk Owner ${RUN}` },
      partners: [person.id],
    });
    const admin = await signedInAs(USERS.admin);
    const { error } = await admin
      .from("profiles")
      .update({ role: "supervisor" })
      .eq("id", person.id);
    expect(error?.code).toBe("23514");
    expect(error?.message).toBe(
      "This member still owns or shares work orders or projects — take them off those sales before making them a supervisor",
    );
    // The message names the role asked for.
    const engineer = await admin
      .from("profiles")
      .update({ role: "service_engineer" })
      .eq("id", person.id);
    expect(engineer.error?.message).toMatch(/making them a service engineer$/);
  });

  it("are deleted by the office like any field role, and delete nobody", async () => {
    const supervisor = await people.account("supervisor");
    const coordinator = await people.account("coordinator");

    const asSupervisor = await clientAs(supervisor.email, supervisor.password);
    expect(must(await asSupervisor.rpc("can_delete"), "can_delete")).toBe(false);
    const refused = await asSupervisor
      .from("profiles")
      .delete()
      .eq("id", coordinator.id)
      .select("id");
    expect(refused.data ?? []).toEqual([]);

    const admin = await signedInAs(USERS.admin);
    const { data, error } = await admin
      .from("profiles")
      .delete()
      .eq("id", supervisor.id)
      .select("id");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: supervisor.id }]);
  });

  it("cannot change their own role", async () => {
    await rolledBack(async (db) => {
      await actAs(db, SUPERVISOR);
      await db.query("savepoint s");
      await expect(
        db.query("update public.profiles set role = 'admin' where id = $1", [SUPERVISOR]),
      ).rejects.toMatchObject({ code: "42501" });
      await db.query("rollback to savepoint s");
      const { rows } = await db.query<{ role: string }>(
        "select role::text from public.profiles where id = $1",
        [SUPERVISOR],
      );
      expect(rows).toEqual([{ role: "supervisor" }]);
    });
  });
});
