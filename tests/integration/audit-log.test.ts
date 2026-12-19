import type pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  USERS,
  anonClient,
  rolledBack,
  serviceClient,
  signedInAs,
  withDb,
  type SeedUser,
} from "./helpers";

/**
 * The audit log (migrations 20261222120000 / 20261222120100, docs/AUDIT.md):
 * every insert, update and delete on a business table is recorded by the
 * database itself, with who did it, the value before and after, and when;
 * only the Super Admin reads it; nobody — not even the service role — can
 * change or delete an entry; and a table added later cannot slip past it.
 *
 * Row-level scenarios run over a direct connection in a transaction that is
 * always rolled back, acting as a person exactly the way PostgREST does
 * (request.jwt.claims, request.headers): the trigger reads nothing else.
 * Access scenarios go through the real API as each role.
 */

type LogRow = {
  table_name: string;
  record_id: string | null;
  record_label: string | null;
  sale_id: string | null;
  operation: string;
  action: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  source: string;
  changed: Record<string, unknown> | null;
  ip: string | null;
  user_agent: string | null;
};

/** Act as `user` for the rest of the transaction, as PostgREST would. */
async function actAs(db: pg.Client, user: SeedUser | null, headers: Record<string, string> = {}) {
  await db.query("select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)", [
    user ? JSON.stringify({ sub: user.id, role: "authenticated" }) : JSON.stringify({ role: "service_role" }),
    JSON.stringify(headers),
  ]);
}

/** The log rows this transaction wrote, oldest first. */
async function logged(db: pg.Client, table?: string): Promise<LogRow[]> {
  const { rows } = await db.query<LogRow>(
    `select table_name, record_id, record_label, sale_id, operation, action, actor_id,
            actor_name, actor_role, source, changed, ip, user_agent
       from audit_log
      where txid = txid_current() and ($1::text is null or table_name = $1)
      order by at, id`,
    [table ?? null],
  );
  return rows;
}

async function one<T extends pg.QueryResultRow>(db: pg.Client, sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await db.query<T>(sql, params);
  expect(rows, sql).toHaveLength(1);
  return rows[0];
}

const SEED_PROJECT = "20000000-0000-0000-0000-000000000003";
const SEED_TICKET = "30000000-0000-0000-0000-000000000001";

describe("what is recorded", () => {
  it("records a sale and its money with the person, the label and only the changed values", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin, {
        "x-forwarded-for": "198.51.100.1",
        "x-bss-client-ip": "203.0.113.9",
        "x-bss-client-ua": "Mozilla/5.0 (Linux; Android 14)",
      });
      const wo = await one<{ id: string }>(
        db,
        `insert into work_orders (coordinator_id, client_name, plant_capacity, total_cost)
         values ($1, 'Audit Ravi Kumar', '3kW', 100000) returning id`,
        [USERS.rahul.id],
      );
      await db.query("update work_orders set total_cost = 120000 where id = $1", [wo.id]);

      const sale = await logged(db, "work_orders");
      expect(sale.map((r) => r.operation)).toEqual(["INSERT", "UPDATE"]);
      expect(sale[0]).toMatchObject({
        record_id: wo.id,
        record_label: "Audit Ravi Kumar",
        sale_id: wo.id,
        actor_id: USERS.admin.id,
        actor_role: "admin",
        source: "app",
        // What the person's device said, and where the gateway saw it come from.
        ip: "203.0.113.9 via 198.51.100.1",
        user_agent: "Mozilla/5.0 (Linux; Android 14)",
      });
      expect(sale[0].actor_name).toBeTruthy();
      // INSERT: the row without its id, noise or empty columns.
      expect(sale[0].changed).toMatchObject({ client_name: "Audit Ravi Kumar", total_cost: 100000 });
      expect(sale[0].changed).not.toHaveProperty("id");
      expect(sale[0].changed).not.toHaveProperty("updated_at");
      expect(sale[0].changed).not.toHaveProperty("plant_capacity_kw");
      // UPDATE: exactly the changed column, old and new.
      expect(sale[1].changed).toEqual({ total_cost: { old: 100000, new: 120000 } });

      // The creator's membership is logged; the empty incentive opened with it is not.
      expect((await logged(db, "work_order_coordinators")).map((r) => r.operation)).toEqual(["INSERT"]);
      expect(await logged(db, "coordinator_incentives")).toEqual([]);

      // A payment, changed by someone else: labelled with the sale's client.
      const pay = await one<{ id: string }>(
        db,
        `insert into payments (work_order_id, amount, paid_on) values ($1, 25000, current_date) returning id`,
        [wo.id],
      );
      await actAs(db, USERS.superadmin);
      await db.query("update payments set amount = 52000 where id = $1", [pay.id]);
      await db.query("delete from payments where id = $1", [pay.id]);
      const money = await logged(db, "payments");
      expect(money.map((r) => [r.operation, r.actor_id, r.record_label, r.sale_id])).toEqual([
        ["INSERT", USERS.admin.id, "Audit Ravi Kumar", wo.id],
        ["UPDATE", USERS.superadmin.id, "Audit Ravi Kumar", wo.id],
        ["DELETE", USERS.superadmin.id, "Audit Ravi Kumar", wo.id],
      ]);
      expect(money[1].changed).toEqual({ amount: { old: 25000, new: 52000 } });
      expect(money[2].changed).toMatchObject({ amount: 52000 });
      expect(money[1].ip).toBeNull();
    });
  });

  it("records every audited table's insert, update and delete", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      const wo = await one<{ id: string }>(
        db,
        `insert into work_orders (coordinator_id, client_name, plant_capacity, total_cost)
         values ($1, 'Audit Every Table', '3kW', 100000) returning id`,
        [USERS.rahul.id],
      );
      // Sale coordinators and incentives.
      await db.query(
        "insert into work_order_coordinators (work_order_id, coordinator_id, sort_order) values ($1, $2, 2)",
        [wo.id, USERS.priya.id],
      );
      await db.query("update coordinator_incentives set amount = 5000 where work_order_id = $1 and coordinator_id = $2", [
        wo.id,
        USERS.priya.id,
      ]);
      await db.query("update work_order_coordinators set added_by = $3 where work_order_id = $1 and coordinator_id = $2", [
        wo.id,
        USERS.priya.id,
        USERS.superadmin.id,
      ]);
      const inst = await one<{ id: string }>(
        db,
        `insert into coordinator_incentive_payments (work_order_id, coordinator_id, amount, paid_on)
         values ($1, $2, 1000, current_date) returning id`,
        [wo.id, USERS.priya.id],
      );
      await db.query("update coordinator_incentive_payments set amount = 1500 where id = $1", [inst.id]);
      await db.query("delete from coordinator_incentive_payments where id = $1", [inst.id]);
      await db.query("delete from work_order_coordinators where work_order_id = $1 and coordinator_id = $2", [
        wo.id,
        USERS.priya.id,
      ]);

      // Follow-ups.
      const fu = await one<{ id: string }>(
        db,
        `insert into collection_followups (work_order_id, outcome, note) values ($1, 'called', 'Rang twice') returning id`,
        [wo.id],
      );
      await db.query("update collection_followups set note = 'Rang thrice' where id = $1", [fu.id]);
      await db.query("delete from collection_followups where id = $1", [fu.id]);

      // A project and its steps (the seeded, still-pending steps are not logged on their own).
      const project = await one<{ id: string }>(
        db,
        "insert into projects (work_order_id, coordinator_id) values ($1, $2) returning id",
        [wo.id, USERS.rahul.id],
      );
      await db.query("update projects set documents_note = 'Invoice copy' where id = $1", [project.id]);
      const step = await one<{ id: string; stage: string }>(
        db,
        "select id, stage::text from project_milestones where project_id = $1 order by sort_order limit 1",
        [project.id],
      );
      await db.query("update project_milestones set notes = 'Checked roof' where id = $1", [step.id]);
      await db.query("delete from project_milestones where id = $1", [step.id]);

      // A service-only plant and a ticket on it.
      const plant = await one<{ id: string }>(
        db,
        "insert into service_plants (client_name, client_phone) values ('Audit Plant', '9876543210') returning id",
      );
      await db.query("update service_plants set notes = 'Roof access by ladder' where id = $1", [plant.id]);
      const ticket = await one<{ id: string; ticket_no: string }>(
        db,
        "insert into service_tickets (service_plant_id, ticket_type) values ($1, 'adhoc') returning id, ticket_no",
        [plant.id],
      );
      await db.query("update service_tickets set action_taken = 'Cleaned panels' where id = $1", [ticket.id]);
      await db.query("delete from service_tickets where id = $1", [ticket.id]);
      await db.query("delete from service_plants where id = $1", [plant.id]);

      // A team member.
      await db.query("update profiles set phone = '9999999999' where id = $1", [USERS.priya.id]);

      // The sale itself, and everything under it.
      await db.query("delete from projects where id = $1", [project.id]);
      await db.query("delete from work_orders where id = $1", [wo.id]);

      const rows = await logged(db);
      const ops = (table: string) => [...new Set(rows.filter((r) => r.table_name === table).map((r) => r.operation))].sort();
      const IUD = ["DELETE", "INSERT", "UPDATE"];
      expect(ops("work_orders")).toEqual(["DELETE", "INSERT"]);
      expect(ops("work_order_coordinators")).toEqual(IUD);
      expect(ops("coordinator_incentives")).toEqual(["DELETE", "UPDATE"]);
      expect(ops("coordinator_incentive_payments")).toEqual(IUD);
      expect(ops("collection_followups")).toEqual(IUD);
      expect(ops("projects")).toEqual(IUD);
      expect(ops("project_milestones")).toEqual(["DELETE", "UPDATE"]);
      expect(ops("service_plants")).toEqual(IUD);
      expect(ops("service_tickets")).toEqual(IUD);
      expect(ops("profiles")).toEqual(["UPDATE"]);
      expect(rows.every((r) => r.actor_id === USERS.admin.id && r.source === "app")).toBe(true);

      // Labels: the client for a sale's family, the stage for a step, the number for a ticket.
      const label = (table: string, op: string) =>
        rows.find((r) => r.table_name === table && r.operation === op)?.record_label;
      expect(label("project_milestones", "UPDATE")).toBe(`Audit Every Table — ${step.stage.replaceAll("_", " ")}`);
      expect(label("collection_followups", "INSERT")).toBe("Audit Every Table");
      expect(label("service_tickets", "UPDATE")).toBe(ticket.ticket_no);
      expect(label("service_plants", "INSERT")).toBe("Audit Plant");
      expect(label("coordinator_incentives", "UPDATE")).toMatch(/^Audit Every Table — /);
      // A row deleted with its sale still reads as the sale's (the cascade runs after the sale is gone).
      expect(label("work_orders", "DELETE")).toBe("Audit Every Table");
      expect(rows.filter((r) => r.operation === "DELETE" && r.sale_id === wo.id).every((r) => r.record_label)).toBe(true);

      // The deletion log keeps its snapshots under the same transaction.
      const { rows: deletions } = await db.query("select 1 from deleted_records where tx = txid_current()");
      expect(deletions.length).toBeGreaterThan(0);
    });
  });

  it("records nothing for an update that changes nothing, or only noise", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      await db.query("update projects set documents_note = documents_note where id = $1", [SEED_PROJECT]);
      await db.query("update projects set updated_at = now() + interval '1 hour' where id = $1", [SEED_PROJECT]);
      await db.query("update service_tickets set updated_at = now() + interval '1 hour' where id = $1", [SEED_TICKET]);
      expect(await logged(db)).toEqual([]);
    });
  });

  it("leaves no entry behind when the change is rolled back", async () => {
    const marker = `Audit rollback ${Date.now()}`;
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      await db.query("update projects set documents_note = $2 where id = $1", [SEED_PROJECT, marker]);
      expect(await logged(db, "projects")).toHaveLength(1);
    });
    await withDb(async (db) => {
      const { rows } = await db.query("select 1 from audit_log where changed::text like $1", [`%${marker}%`]);
      expect(rows).toEqual([]);
    });
  });

  it("names a coordinator, an engineer and a supervisor for their own changes", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.rahul);
      await db.query("update work_orders set notes = 'Client prefers mornings' where coordinator_id = $1 and id = (select min(id::text)::uuid from work_orders where coordinator_id = $1)", [USERS.rahul.id]);
      await actAs(db, USERS.anil);
      await db.query("update service_tickets set status = 'in_progress' where ticket_no = 'BSS-2606-1009'");
      await actAs(db, USERS.supervisor);
      await db.query("update service_tickets set defects_found = 'Loose MC4' where id = $1", [SEED_TICKET]);
      const rows = (await logged(db)).filter((r) => r.table_name === "work_orders" || r.table_name === "service_tickets");
      expect(rows.map((r) => [r.actor_id, r.actor_role])).toEqual([
        [USERS.rahul.id, "coordinator"],
        [USERS.anil.id, "service_engineer"],
        [USERS.supervisor.id, "supervisor"],
      ]);
    });
  });

  it("tells the server, the sign-in service and direct SQL apart when nobody is signed in", async () => {
    await rolledBack(async (db) => {
      await actAs(db, null); // the service role
      await db.query("update projects set documents_note = 'by the server' where id = $1", [SEED_PROJECT]);
      // A server action acting for a person names them (audit_set_actor, as team_update_profile does).
      await db.query("select audit_set_actor($1, 'service')", [USERS.admin.id]);
      await db.query("update projects set documents_note = 'for the admin' where id = $1", [SEED_PROJECT]);
      await db.query(
        "select set_config('request.jwt.claims', '', true), set_config('bss.audit_actor', '', true), set_config('bss.audit_source', '', true)",
      );
      await db.query("update projects set documents_note = 'by the owner' where id = $1", [SEED_PROJECT]);
      expect((await logged(db, "projects")).map((r) => [r.source, r.actor_id])).toEqual([
        ["service", null],
        ["service", USERS.admin.id],
        ["sql", null],
      ]);
    });
  });

  it("does not let a signed-in person pass themselves off as someone else", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.supervisor);
      await db.query("select set_config('bss.audit_actor', $1, true), set_config('bss.audit_mute', 'on', true)", [
        USERS.superadmin.id,
      ]);
      await db.query("update service_tickets set defects_found = 'impostor' where id = $1", [SEED_TICKET]);
      expect((await logged(db, "service_tickets")).map((r) => r.actor_id)).toEqual([USERS.supervisor.id]);
    });
  });
});

describe("reading it as the Super Admin", () => {
  it("finds a field two people fought over, a sale's whole family, and text", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      const wo = await one<{ id: string }>(
        db,
        `insert into work_orders (coordinator_id, client_name, plant_capacity, total_cost)
         values ($1, 'Audit Conflict Client', '3kW', 100000) returning id`,
        [USERS.rahul.id],
      );
      const pay = await one<{ id: string }>(
        db,
        "insert into payments (work_order_id, amount, paid_on) values ($1, 25000, current_date) returning id",
        [wo.id],
      );
      await db.query("update payments set amount = 26000 where id = $1", [pay.id]);
      await actAs(db, USERS.superadmin);
      await db.query("update payments set amount = 52000 where id = $1", [pay.id]);
      await db.query("update payments set notes = 'only one person touched this' where id = $1", [pay.id]);

      // Read exactly as the API would: the authenticated role, row-level security on.
      await db.query("set local role authenticated");
      const { rows: contested } = await db.query<{ id: string; record_id: string; changed: Record<string, unknown> }>(
        "select * from audit_conflict_entries(now() - interval '1 day')",
      );
      const mine = contested.filter((r) => r.record_id === pay.id);
      expect(mine).toHaveLength(2);
      expect(mine.every((r) => "amount" in r.changed)).toBe(true);

      const { rows: family } = await db.query<{ table_name: string; row_hash: string }>(
        "select table_name, row_hash from audit_search(p_sale => $1, p_hash => true, p_limit => 100)",
        [wo.id],
      );
      expect(new Set(family.map((r) => r.table_name))).toEqual(new Set(["work_orders", "work_order_coordinators", "payments"]));
      expect(family.every((r) => /^[0-9a-f]{64}$/.test(r.row_hash))).toBe(true);

      const { rows: found } = await db.query("select id from audit_search(p_q => 'Conflict Client', p_limit => 100)");
      expect(found.length).toBe(family.length);

      // Keyset paging: the page after the first two holds the rest, no repeats.
      const { rows: first } = await db.query<{ id: string; at: string }>(
        "select id, at::text from audit_search(p_sale => $1, p_limit => 2)",
        [wo.id],
      );
      const { rows: rest } = await db.query<{ id: string }>(
        "select id from audit_search(p_sale => $1, p_before_at => $2::timestamptz, p_before_id => $3, p_limit => 100)",
        [wo.id, first[1].at, first[1].id],
      );
      expect(new Set([...first, ...rest].map((r) => r.id)).size).toBe(family.length);
    });
  });
});

describe("who can read it, and that nobody can change it", () => {
  it("lets the Super Admin read it, and nobody else — not even a count", async () => {
    const superadmin = await signedInAs(USERS.superadmin);
    const { data, error } = await superadmin.from("audit_log").select("id, action").limit(5);
    expect(error).toBeNull();
    expect(data!.length).toBeGreaterThan(0);
    const search = await superadmin.rpc("audit_search", { p_limit: 3 });
    expect(search.error).toBeNull();
    expect(search.data).toHaveLength(3);

    for (const user of [USERS.admin, USERS.rahul, USERS.anil, USERS.supervisor, USERS.faisal]) {
      const db = await signedInAs(user);
      const rows = await db.from("audit_log").select("id").limit(1);
      expect(rows.data ?? [], user.email).toEqual([]);
      const rpc = await db.rpc("audit_search", { p_limit: 1 });
      expect(rpc.error?.message, user.email).toMatch(/Only the Super Admin/);
      const summary = await db.rpc("audit_user_summary", { p_actor: user.id });
      expect(summary.error?.message, user.email).toMatch(/Only the Super Admin/);
      const conflicts = await db.rpc("audit_conflict_entries", { p_from: "2020-01-01T00:00:00Z" });
      expect(conflicts.error?.message, user.email).toMatch(/Only the Super Admin/);
    }
    const anon = anonClient();
    expect((await anon.from("audit_log").select("id").limit(1)).error).not.toBeNull();
    expect((await anon.rpc("audit_search", { p_limit: 1 })).error).not.toBeNull();
  });

  it("refuses updates, deletes and inserts through the API to everyone, the service role included", async () => {
    const clients = [
      ["superadmin", await signedInAs(USERS.superadmin)],
      ["admin", await signedInAs(USERS.admin)],
      ["service_role", serviceClient()],
    ] as const;
    const before = await withDb(async (db) => (await db.query("select count(*)::int as n, max(id) as m from audit_log")).rows[0]);
    for (const [who, db] of clients) {
      const upd = await db.from("audit_log").update({ actor_name: "someone else" }).gte("id", 0).select("id");
      expect(upd.error, `${who} update`).not.toBeNull();
      const del = await db.from("audit_log").delete().gte("id", 0).select("id");
      expect(del.error, `${who} delete`).not.toBeNull();
      const ins = await db
        .from("audit_log")
        .insert({ source: "app", table_name: "payments", operation: "UPDATE" } as never)
        .select("id");
      expect(ins.error, `${who} insert`).not.toBeNull();
      // The internal functions are not callable through the API.
      for (const fn of ["audit_set_actor", "audit_drop_month", "audit_attach", "audit_month_export"]) {
        const r = await db.rpc(fn as never, {} as never);
        expect(r.error, `${who} ${fn}`).not.toBeNull();
      }
    }
    for (const db of [await signedInAs(USERS.superadmin), anonClient()]) {
      const r = await db.rpc("log_audit_event", { p_actor: USERS.admin.id, p_action: "forged.event" });
      expect(r.error).not.toBeNull();
    }
    const after = await withDb(async (db) => (await db.query("select count(*)::int as n, max(id) as m from audit_log")).rows[0]);
    expect(after).toEqual(before);
  });

  it("refuses an update, delete or truncate even to the database owner", async () => {
    await rolledBack(async (db) => {
      for (const sql of [
        "update audit_log set actor_name = 'x' where id = (select min(id) from audit_log)",
        "delete from audit_log where id = (select min(id) from audit_log)",
        "truncate audit_log",
        "truncate audit_partitions.audit_log_default",
      ]) {
        await db.query("savepoint s");
        await expect(db.query(sql), sql).rejects.toThrow(/append-only/);
        await db.query("rollback to savepoint s");
      }
    });
  });

  it("keeps the monthly partitions out of the API", async () => {
    await withDb(async (db) => {
      const { rows } = await db.query<{ relname: string; schema: string }>(
        `select c.relname, c.relnamespace::regnamespace::text as schema
           from pg_inherits i join pg_class c on c.oid = i.inhrelid
          where i.inhparent = 'public.audit_log'::regclass`,
      );
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect(new Set(rows.map((r) => r.schema))).toEqual(new Set(["audit_partitions"]));
      const { rows: usage } = await db.query<{ r: string; ok: boolean }>(
        `select r, has_schema_privilege(r, 'audit_partitions', 'usage') as ok
           from unnest(array['anon', 'authenticated', 'service_role']) r`,
      );
      expect(usage.every((u) => !u.ok)).toBe(true);
    });
  });

  it("the team page's profile edit names the admin who made it", async () => {
    const svc = serviceClient();
    const { data: before } = await svc.from("profiles").select("phone").eq("id", USERS.sneha.id).single();
    const phone = `98${Date.now().toString().slice(-8)}`;
    try {
      const { error } = await svc.rpc("team_update_profile", {
        p_actor: USERS.admin.id,
        p_id: USERS.sneha.id,
        p_patch: { phone },
      });
      expect(error).toBeNull();
      const { rows } = await withDb((db) =>
        db.query<LogRow>(
          `select actor_id, source, changed from audit_log
            where table_name = 'profiles' and record_id = $1 order by at desc, id desc limit 1`,
          [USERS.sneha.id],
        ),
      );
      expect(rows[0]).toMatchObject({ actor_id: USERS.admin.id, source: "service" });
      expect(rows[0].changed).toEqual({ phone: { old: before!.phone, new: phone } });
      // Only an office account may be named as the one who made it.
      const refused = await svc.rpc("team_update_profile", {
        p_actor: USERS.rahul.id,
        p_id: USERS.sneha.id,
        p_patch: { phone: "1" },
      });
      expect(refused.error?.message).toMatch(/Only office staff/);
    } finally {
      await svc.rpc("team_update_profile", {
        p_actor: USERS.admin.id,
        p_id: USERS.sneha.id,
        p_patch: { phone: before!.phone },
      });
    }
  });
});

describe("coverage", () => {
  it("every table of the schema is audited or exempted on purpose, and every audited one has the trigger", async () => {
    await withDb(async (db) => {
      const { rows: unclassified } = await db.query<{ relname: string }>(
        `select c.relname from pg_class c
          where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
            and not c.relispartition
            and c.relname not in (select table_name from audit_registry)
          order by 1`,
      );
      expect(
        unclassified.map((r) => r.relname),
        "audit_attach() or audit_exempt() each new table in its migration",
      ).toEqual([]);

      const { rows: audited } = await db.query<{ table_name: string; has_trigger: boolean }>(
        `select r.table_name,
                exists (select 1 from pg_trigger t
                         where t.tgrelid = format('public.%I', r.table_name)::regclass
                           and t.tgname = 'aa_audit_row' and t.tgenabled = 'O') as has_trigger
           from audit_registry r where r.audited order by 1`,
      );
      expect(audited.filter((a) => !a.has_trigger)).toEqual([]);
      expect(audited.map((a) => a.table_name)).toEqual([
        "collection_followups",
        "coordinator_incentive_payments",
        "coordinator_incentives",
        "payments",
        "profiles",
        "project_milestones",
        "projects",
        "service_plants",
        "service_tickets",
        "work_order_coordinators",
        "work_orders",
      ]);
      // An exempt table never carries the trigger (notifications especially).
      const { rows: stray } = await db.query(
        `select r.table_name from audit_registry r
          where not r.audited and r.table_name not like 'audit%'
            and exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', r.table_name)::regclass
                          and t.tgname = 'aa_audit_row')`,
      );
      expect(stray).toEqual([]);
      // The log started with one event, and nothing before it was invented.
      const { rows: start } = await db.query("select 1 from audit_log where action = 'audit.enabled'");
      expect(start).toHaveLength(1);
    });
  });

  it("creates the months ahead, and running it again changes nothing", async () => {
    await rolledBack(async (db) => {
      await db.query("select audit_ensure_partitions(3)");
      const { rows } = await db.query<{ made: { created: number; skipped: unknown[] } }>(
        "select audit_ensure_partitions(3) as made",
      );
      expect(rows[0].made).toEqual({ created: 0, skipped: [] });
    });
  });

  it("never drops a month that is younger than the months kept, or without the phrase", async () => {
    await rolledBack(async (db) => {
      const month = (await db.query<{ m: string }>("select to_char(now(), 'YYYY-MM-01') as m")).rows[0].m;
      await db.query("savepoint s");
      await expect(db.query("select audit_drop_month($1::date, 'nope')", [month])).rejects.toThrow(/Not dropped/);
      await db.query("rollback to savepoint s");
      await expect(
        db.query("select audit_drop_month($1::date, $2)", [month, `DROP AUDIT ${month.slice(0, 7)}`]),
      ).rejects.toThrow(/newer than the 24 months kept/);
    });
  });
});

describe("review fixes", () => {
  it("deleting an approved sale labels every cascaded row with the sale, and the whole-sale view shows them", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      const wo = await one<{ id: string }>(
        db,
        `insert into work_orders (coordinator_id, client_name, plant_capacity, total_cost,
                                  site_survey_on, feasibility_date, status)
         values ($1, 'Audit Cascade Client', '5kW', 300000, '2026-01-05', '2026-01-10', 'pending') returning id`,
        [USERS.rahul.id],
      );
      await db.query("update work_orders set status = 'approved' where id = $1", [wo.id]);
      const project = await one<{ id: string }>(db, "select id from projects where work_order_id = $1", [wo.id]);
      await db.query("insert into payments (work_order_id, amount, paid_on) values ($1, 25000, current_date)", [wo.id]);
      await db.query("insert into collection_followups (work_order_id, outcome, note) values ($1, 'called', 'x')", [wo.id]);
      await db.query("update coordinator_incentives set amount = 4000 where work_order_id = $1", [wo.id]);
      // One step worked on; the other seven stay empty placeholders.
      await db.query(
        "update project_milestones set notes = 'Roof checked' where project_id = $1 and sort_order = 1",
        [project.id],
      );
      const ticket = await one<{ id: string; ticket_no: string }>(
        db,
        "insert into service_tickets (project_id, ticket_type) values ($1, 'adhoc') returning id, ticket_no",
        [project.id],
      );

      const { m: mark } = await one<{ m: string }>(db, "select max(id)::text as m from audit_log");
      await actAs(db, USERS.superadmin);
      await db.query("delete from work_orders where id = $1", [wo.id]);

      const { rows } = await db.query<LogRow & { id: string }>(
        `select id::text, table_name, record_id, record_label, sale_id, operation
           from audit_log where txid = txid_current() and id > $1::bigint order by at, id`,
        [mark],
      );
      expect(new Set(rows.map((r) => `${r.table_name} ${r.operation}`))).toEqual(
        new Set([
          "work_orders DELETE",
          "projects DELETE",
          "work_order_coordinators DELETE",
          "coordinator_incentives DELETE",
          "payments DELETE",
          "collection_followups DELETE",
          "project_milestones DELETE",
          // ON DELETE SET NULL: the ticket loses its project, not its sale.
          "service_tickets UPDATE",
        ]),
      );
      for (const r of rows) {
        expect(r.sale_id, `${r.table_name} ${r.operation}`).toBe(wo.id);
        expect(r.record_label, `${r.table_name} ${r.operation}`).toBeTruthy();
      }
      // Only the step that was worked on; the empty placeholders go unlogged, as their insert did.
      const steps = rows.filter((r) => r.table_name === "project_milestones");
      expect(steps).toHaveLength(1);
      expect(steps[0].record_label).toBe("Audit Cascade Client — kseb portal registration");
      expect(rows.find((r) => r.table_name === "service_tickets")).toMatchObject({
        record_id: ticket.id,
        record_label: ticket.ticket_no,
      });

      // The whole-sale view, read as the Super Admin through the API's role.
      await db.query("set local role authenticated");
      const { rows: family } = await db.query<{ id: string }>(
        "select id::text from audit_search(p_sale => $1, p_limit => 1000)",
        [wo.id],
      );
      const seen = new Set(family.map((r) => r.id));
      expect(rows.filter((r) => !seen.has(r.id))).toEqual([]);
    });
  });

  it("keeps nulls inside a JSON column, and leaves out only the row's empty columns", async () => {
    await rolledBack(async (db) => {
      await actAs(db, USERS.admin);
      const mppt = [{ voltage: 41.2, current: null }, { voltage: null, current: 7.5 }];
      const strings = [{ string: 1, voc: null }];
      const ticket = await one<{ id: string }>(
        db,
        `insert into service_tickets (project_id, ticket_type, mppt_readings, spv_string_readings)
         values ($1, 'adhoc', $2::jsonb, $3::jsonb) returning id`,
        [SEED_PROJECT, JSON.stringify(mppt), JSON.stringify(strings)],
      );
      await db.query("delete from service_tickets where id = $1", [ticket.id]);
      const rows = await logged(db, "service_tickets");
      expect(rows.map((r) => r.operation)).toEqual(["INSERT", "DELETE"]);
      for (const r of rows) {
        expect(r.changed!.mppt_readings).toEqual(mppt);
        expect(r.changed!.spv_string_readings).toEqual(strings);
        expect(Object.values(r.changed!).some((v) => v === null)).toBe(false);
        expect(r.changed).not.toHaveProperty("defects_found");
      }
    });
  });

  it("fingerprints every field the CSV and the report print", async () => {
    await withDb(async (db) => {
      const { rows } = await db.query<{ field: string; same: boolean }>(
        `select f.field,
                audit_row_hash(a) = audit_row_hash(jsonb_populate_record(a, jsonb_build_object(f.field, f.other))) as same
           from audit_log a
           cross join (values ('actor_name', '"Someone else"'::jsonb), ('actor_role', '"admin2"'),
                              ('record_label', '"Another client"'),
                              ('sale_id', '"33333333-3333-4333-8333-333333333333"'),
                              ('ip', '"192.0.2.77"'), ('user_agent', '"Forged/1.0"'),
                              ('changed', '{"amount": 1}'), ('record_id', '"x"')) f(field, other)
          where (a.at, a.id) = (select at, id from audit_log order by at desc, id desc limit 1)`,
      );
      expect(rows).toHaveLength(8);
      expect(rows.filter((r) => r.same).map((r) => r.field)).toEqual([]);
    });
  });

  /** The first day (UTC) of the month `n` months from now, as YYYY-MM-DD. */
  async function monthAhead(db: pg.Client, n: number): Promise<string> {
    return (
      await one<{ m: string }>(
        db,
        "select to_char(date_trunc('month', now() at time zone 'UTC') + make_interval(months => $1), 'YYYY-MM-DD') as m",
        [n],
      )
    ).m;
  }

  const partitionOf = (month: string) => `audit_partitions.audit_log_y${month.slice(0, 4)}m${month.slice(5, 7)}`;

  it("never creates a month whose rows already sit in the default partition, and says so", async () => {
    await rolledBack(async (db) => {
      const m4 = await monthAhead(db, 4);
      const m5 = await monthAhead(db, 5);
      // The daily job makes three months ahead: these two do not exist yet.
      for (const m of [m4, m5]) {
        expect((await one<{ r: string | null }>(db, "select to_regclass($1)::text as r", [partitionOf(m)])).r).toBeNull();
      }
      // An entry for month +5 lands in the default partition.
      await db.query(
        `insert into audit_log (at, source, table_name, operation, action)
         values (($1::date + interval '3 days')::timestamptz, 'sql', 'system', 'EVENT', 'test.default_row')`,
        [m5],
      );
      const { rows } = await db.query<{ r: { created: number; skipped: { month: string; reason: string }[] } }>(
        "select audit_ensure_partitions(5) as r",
      );
      expect(rows[0].r).toEqual({ created: 1, skipped: [{ month: m5.slice(0, 7), reason: "rows_in_default" }] });
      expect((await one<{ r: string | null }>(db, "select to_regclass($1)::text as r", [partitionOf(m4)])).r).not.toBeNull();
      expect((await one<{ r: string | null }>(db, "select to_regclass($1)::text as r", [partitionOf(m5)])).r).toBeNull();
      // The entry is still there, read through audit_log.
      const { rows: kept } = await db.query("select 1 from audit_log where action = 'test.default_row'");
      expect(kept).toHaveLength(1);
      // Running again is quiet about the made month and still refuses the other.
      const again = await one<{ r: { created: number; skipped: unknown[] } }>(db, "select audit_ensure_partitions(5) as r");
      expect(again.r).toEqual({ created: 0, skipped: [{ month: m5.slice(0, 7), reason: "rows_in_default" }] });
    });
  });

  it("waits at most 2 seconds for the log's lock, skips a busy month and keeps the caller's lock timeout", async () => {
    await withDb(async (holder) => {
      await holder.query("begin");
      try {
        // Someone is reading or writing the log (an import, say).
        await holder.query("lock table audit_log in access share mode");
        await rolledBack(async (db) => {
          const m4 = (await monthAhead(db, 4)).slice(0, 7);
          await db.query("set local lock_timeout = '10s'");
          const t0 = performance.now();
          const { r } = await one<{ r: { created: number; skipped: { month: string; reason: string }[] } }>(
            db,
            "select audit_ensure_partitions(4) as r",
          );
          const ms = performance.now() - t0;
          expect(r).toEqual({ created: 0, skipped: [{ month: m4, reason: "busy" }] });
          expect(ms).toBeLessThan(6_000);
          expect((await one<{ t: string }>(db, "select current_setting('lock_timeout') as t")).t).toBe("10s");
        });
      } finally {
        await holder.query("rollback");
      }
    });
  });
});

describe("cost", () => {
  const ROWS = Number(process.env.AUDIT_BENCH_ROWS ?? 150);
  const timings: Record<string, number> = {};

  afterAll(() => {
    if (timings.with && timings.without) {
      process.stdout.write(
        `[audit] import of ${ROWS} rows: ${timings.without.toFixed(0)} ms without the log, ${timings.with.toFixed(0)} ms with it (x${(timings.with / timings.without).toFixed(2)})\n`,
      );
    }
  });

  /** One import of ROWS sales (each with a payment and an instalment) as the admin; ms. */
  async function timedImport(db: pg.Client, tag: string): Promise<number> {
    const rows = Array.from({ length: ROWS }, (_, i) => ({
      row_no: i + 1,
      client_name: `Audit bench ${tag} ${i}`,
      plant_capacity: "5kW",
      plan_type: "solar",
      total_cost: 300000,
      advance_amount: 10000,
      order_date: "2026-01-13",
      coordinator_ids: [USERS.rahul.id],
      consumer_number: `AUD-${tag}-${i}`,
      current_stage: "panel_installation",
      is_completed: false,
      incentives: [{ coordinator_id: USERS.rahul.id, amount: 3000, payments: [{ amount: 500, paid_on: "2026-02-01" }] }],
      payments: [{ amount: 50000, paid_on: "2026-02-01" }],
    }));
    await actAs(db, USERS.admin);
    const t0 = performance.now();
    const { rows: out } = await db.query<{ status: string; message: string | null }>("select status, message from import_projects($1::jsonb, $2, true)", [
      JSON.stringify(rows),
      USERS.rahul.id,
    ]);
    const ms = performance.now() - t0;
    expect(out.filter((r) => r.status !== "imported"), JSON.stringify(out[0])).toEqual([]);
    return ms;
  }

  it("keeps a bulk import's overhead modest", { timeout: 300_000 }, async () => {
    await rolledBack(async (db) => {
      // Warm up, then time with the triggers off and on (same transaction, undone after).
      await db.query("savepoint warm");
      await timedImport(db, "warm");
      await db.query("rollback to savepoint warm");

      const { rows: tables } = await db.query<{ table_name: string }>(
        "select table_name from audit_registry where audited",
      );
      await db.query("savepoint off");
      for (const t of tables) await db.query(`alter table public.${t.table_name} disable trigger aa_audit_row`);
      timings.without = await timedImport(db, "off");
      await db.query("rollback to savepoint off");

      timings.with = await timedImport(db, "on");
      const { rows } = await db.query<{ n: number }>(
        "select count(*)::int as n from audit_log where txid = txid_current()",
      );
      // Per sale: the sale, its coordinator, project, payment, instalment and the
      // incentive's amount; the empty steps seeded with the project are not.
      expect(rows[0].n).toBeGreaterThanOrEqual(ROWS * 6);
      expect(timings.with / timings.without).toBeLessThan(3);
    });
  });
});
