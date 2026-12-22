import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, it, expect, afterAll } from "vitest";
import { rolledBack, serviceClient, USERS } from "./helpers";
import { createFixtures, uniqueTag } from "./fixtures";

/**
 * The 2026-11-04 migrations, the three 2026-12-17 team-feedback ones, the
 * 2026-12-18 multi-role and service ones and the 2026-12-19 ledger request ids
 * and single-pass KPIs are idempotent and keep their promises when replayed
 * over a database that already has them (CI re-applies migrations; a hand-run
 * must be safe too). Each is replayed twice inside a transaction that is
 * rolled back, so the stored database is never touched.
 *
 * Only the latest migration that defines an object can be replayed over the
 * current database unchanged: 20261104120100 (the list views and the KPIs) and
 * 20261125120000 (guard_profile_role, profiles_delete) are superseded by the
 * 2026-12-17 ones, which take their place below; 20261104120100's backfill is
 * still replayed on its own. A migration that a later one partly supersedes is
 * replayed followed by the later ones, in migration order, which must bring
 * the database back exactly: 20261104120200 (import_projects) by
 * 20261218120000; 20261217120100/120200 (the role guard, the engineers' and
 * delete policies, the ticket guard and policy, stamp_project_documents, the
 * list views) by 20261217130000 (documents handed over before the app tracked
 * handovers: stamp_project_documents and projects_list), 20261218120000 and
 * the 2026-12-18 service ones (the ticket guard, equipment_brands(), the list
 * views, engineer_tickets()). 20261217130000 can no longer run on its own:
 * its projects_list has fewer columns than today's, which CREATE OR REPLACE
 * VIEW refuses — 20261217120200, which drops and recreates the list views,
 * goes first. 20261218120000 skips its service_tickets_list once the view has
 * the 2026-12-18 site columns, so it re-runs followed by the two service ones.
 * 20261219120100 redefines dashboard_metrics() (one pass over projects_list),
 * so every chain through 20261217120200, which drops and recreates it, ends
 * with it.
 *
 * 20261220120100 (milestone dates, the meter step, the survey on the work
 * order) redefines guard_work_order_update, create_project_on_approval,
 * seed_project_milestones and import_projects, so every chain that replays an
 * older definition of one of them ends with it (its data steps are
 * idempotent: see tests/integration/milestone-dates-and-steps.test.ts).
 *
 * 20261221120100 (a plant's full details) appends columns to
 * service_tickets_list and service_plants_list and redefines
 * engineer_tickets(), so every chain through 20261218120200 ends with it — and
 * the two views are dropped before 20261218120200 replays (its narrower
 * CREATE OR REPLACE VIEW would be refused).
 *
 * 20261223120000 (the system type and who handles the loan) redefines
 * guard_work_order_update and import_projects and appends columns to
 * work_orders_list, so every chain that replays an older definition of one of
 * them ends with it — and work_orders_list is dropped before 20261218120200
 * replays, like the service views.
 *
 * 20261224120000 (a supervisor may hold a ticket) redefines
 * guard_service_ticket(), guard_profile_role() and profiles_select_engineers,
 * so every chain that replays an older definition of one of them (the
 * 2026-12-17 schema, multi-role and service-only plants migrations) ends with
 * it.
 *
 * 20261225120000 (who recorded what) redefines only audit_row_change() and
 * team_update_profile(), which no chain below replays: it stands on its own.
 *
 * 20261226120000 (a coordinator's ticket needs approval) appends columns to
 * service_tickets_list, ticket_site_options, ticket_site_history(),
 * ticket_site_tickets() and dashboard_metrics(), so every chain through
 * 20261218120200, 20261219120100 or 20261221120100 ends with it — and what each
 * of those defines more narrowly is dropped before it replays (NARROWER).
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterAll(() => fx.cleanup());

const MIGRATIONS_DIR = fileURLToPath(
  new URL("../../supabase/migrations/", import.meta.url),
);

function migrationFile(prefix: string): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith(prefix));
  expect(files, `exactly one migration ${prefix}…`).toHaveLength(1);
  return files[0];
}

/**
 * The migration as shipped, minus its own BEGIN/COMMIT so that a test can run it
 * inside a transaction it then rolls back. Line endings are normalised first (a
 * Windows checkout has CRLF).
 */
function body(prefix: string): string {
  const sql = readFileSync(
    `${MIGRATIONS_DIR}${migrationFile(prefix)}`,
    "utf8",
  ).replace(/\r\n/g, "\n");
  const lines = sql.match(/^(begin|commit);$/gm) ?? [];
  // The enum migrations have no transaction of their own (see their headers).
  if (prefix === "20261104120000" || prefix === "20261217120000") {
    expect(lines).toEqual([]);
    return sql;
  }
  expect(lines, "the migration's own transaction lines").toEqual([
    "begin;",
    "commit;",
  ]);
  return sql.replace(/^(begin|commit);$/gm, "");
}

/** Everything a replay must leave exactly as it was. */
async function fingerprint(db: pg.Client): Promise<Record<string, string>> {
  const one = async (sql: string) =>
    (await db.query<{ v: string }>(sql)).rows[0].v;
  return {
    instalments: await one(
      `select coalesce(md5(string_agg(t::text, '|' order by t.id)), '') as v
         from public.coordinator_incentive_payments t`,
    ),
    incentives: await one(
      `select md5(string_agg(t::text, '|' order by t.work_order_id, t.coordinator_id)) as v
         from public.coordinator_incentives t`,
    ),
    payments: await one(
      `select md5(string_agg(t::text, '|' order by t.id)) as v from public.payments t`,
    ),
    columns: await one(
      `select md5(string_agg(c.table_name || '.' || c.column_name || ':' || c.data_type,
                             ',' order by c.table_name, c.ordinal_position)) as v
         from information_schema.columns c where c.table_schema = 'public'`,
    ),
    views: await one(
      `select md5(string_agg(pg_get_viewdef(c.oid), '|' order by c.relname)) as v
         from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'v'`,
    ),
    functions: await one(
      `select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.proname, p.oid)) as v
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'`,
    ),
    triggers: await one(
      `select md5(string_agg(pg_get_triggerdef(t.oid), '|' order by t.tgname)) as v
         from pg_trigger t where not t.tgisinternal and t.tgrelid::regclass::text like 'public.%'`,
    ),
    policies: await one(
      `select md5(string_agg(p.tablename || '.' || p.policyname || ':' || coalesce(p.qual, '') ||
                             coalesce(p.with_check, ''), '|' order by p.tablename, p.policyname)) as v
         from pg_policies p where p.schemaname = 'public'`,
    ),
    constraints: await one(
      `select md5(string_agg(conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid),
                             '|' order by conrelid::regclass::text, conname)) as v
         from pg_constraint where connamespace = 'public'::regnamespace`,
    ),
    indexes: await one(
      `select md5(string_agg(indexdef, '|' order by tablename, indexname)) as v
         from pg_indexes where schemaname = 'public'`,
    ),
    // Who may write which ledger column (the request ids are insert-only).
    ledger_grants: await one(
      `select md5(string_agg(table_name || '.' || column_name || ':' || grantee || ':' || privilege_type,
                             '|' order by table_name, column_name, grantee, privilege_type)) as v
         from information_schema.column_privileges
        where table_schema = 'public'
          and table_name in ('payments', 'coordinator_incentive_payments')`,
    ),
  };
}

/**
 * The migrations after 20261217120200, in order: each supersedes parts of it
 * and of the ones before.
 */
const AFTER_TEAM_FEEDBACK_VIEWS =
  "20261217130000+20261218120000+20261218120100+20261218120200+20261219120100+20261220120100+20261221120100+20261223120000+20261224120000+20261226120000";

/**
 * What a migration defines with fewer columns than today: CREATE OR REPLACE
 * refuses to narrow it, so it is dropped first. The chain ends with the
 * migrations that put today's back.
 */
const NARROWER: Record<string, string[]> = {
  // Since: the plant details (20261221120100), the system type
  // (20261223120000) and the ticket approval (20261226120000).
  "20261218120200": [
    "view if exists public.service_plants_list",
    "view if exists public.service_tickets_list",
    "view if exists public.work_orders_list",
    "view if exists public.ticket_site_options",
    "function if exists public.ticket_site_history(uuid)",
  ],
  "20261219120100": ["function if exists public.dashboard_metrics()"],
  "20261221120100": [
    "view if exists public.service_tickets_list",
    "function if exists public.ticket_site_tickets(text, uuid)",
  ],
};

describe.each([
  ["20261104120000", "the purposes migration"],
  [
    `20261104120200+20261217120200+${AFTER_TEAM_FEEDBACK_VIEWS}`,
    "the import v4 migration, then the team-feedback views, documents-before-tracking, multi-role, service and single-pass KPIs ones",
  ],
  ["20261217120000", "the supervisor enum migration"],
  [
    `20261217120100+20261217120200+${AFTER_TEAM_FEEDBACK_VIEWS}`,
    "the team-feedback schema and views migrations, then the documents-before-tracking, multi-role, service and single-pass KPIs ones",
  ],
  [
    `20261217120200+${AFTER_TEAM_FEEDBACK_VIEWS}`,
    "the team-feedback views migration, then the documents-before-tracking, multi-role, service and single-pass KPIs ones",
  ],
  [
    "20261218120000+20261218120100+20261218120200+20261220120100+20261221120100+20261223120000+20261224120000+20261226120000",
    "the multi-role migration, then the two service ones, the milestone dates and steps one, the plant details one, the system type one, the supervisor-assignable one and the ticket approval one",
  ],
  ["20261218120100+20261224120000", "the service-only plants migration, then the supervisor-assignable one"],
  [
    "20261218120200+20261221120100+20261223120000+20261226120000",
    "the service views migration, then the plant details, system type and ticket approval ones",
  ],
  [
    "20261218120100+20261218120200+20261221120100+20261223120000+20261224120000+20261226120000",
    "the two service migrations, then the plant details, system type, supervisor-assignable and ticket approval ones",
  ],
  ["20261219120000", "the ledger request ids migration"],
  ["20261219120100+20261226120000", "the single-pass KPIs migration, then the ticket approval one"],
  ["20261220120000", "the meter installation stage migration"],
  [
    "20261220120100+20261223120000",
    "the milestone dates and steps migration, then the system type one",
  ],
  ["20261221120000", "the collection follow-ups migration"],
  ["20261221120100+20261226120000", "the plant details migration, then the ticket approval one"],
  ["20261223120000", "the system type and loan handler migration"],
  ["20261224120000", "the supervisor-assignable migration"],
  ["20261225120000", "the security integrity migration"],
  ["20261226120000", "the ticket approval migration"],
])("re-running %s", (prefixes, what) => {
  it(`${what} changes nothing, twice over`, async () => {
    await fx.approvedProject({
      workOrder: { client_name: `Replay ${prefixes} ${RUN}` },
    });
    await rolledBack(async (db) => {
      // The migration, then the later ones that redefine what it defines.
      const replay = async () => {
        for (const prefix of prefixes.split("+")) {
          for (const dropped of NARROWER[prefix] ?? []) await db.query(`drop ${dropped}`);
          await db.query(body(prefix));
        }
      };
      const before = await fingerprint(db);
      await replay();
      expect(await fingerprint(db), "after one replay").toEqual(before);
      await replay();
      expect(await fingerprint(db), "after two replays").toEqual(before);
    });
  });
});

describe("the instalments migration's backfill", () => {
  it("turns an incentive already marked paid into one instalment, once, and skips the rest", async () => {
    const paid = await fx.approvedProject({
      workOrder: { client_name: `Backfill Paid ${RUN}` },
    });
    const zero = await fx.approvedProject({
      workOrder: { client_name: `Backfill Zero ${RUN}` },
    });
    const partly = await fx.approvedProject({
      workOrder: { client_name: `Backfill Part ${RUN}` },
    });
    await fx.incentive(partly.workOrderId, USERS.rahul.id, { amount: 5000 });
    await fx.incentivePayment(partly.workOrderId, USERS.rahul.id, {
      amount: 1000,
      paid_on: "2026-09-01",
    });

    await rolledBack(async (db) => {
      // The database as it was before the migration: a paid date with no
      // instalment behind it (triggers off so nothing translates or derives it).
      const triggers = [
        ["coordinator_incentives", "t_ci_guard_paid"],
        ["coordinator_incentives", "t_ci_settle_paid"],
      ];
      for (const [table, trigger] of triggers) {
        await db.query(
          `alter table public.${table} disable trigger ${trigger}`,
        );
      }
      await db.query(
        `update public.coordinator_incentives set amount = 7000, paid_on = '2026-10-01'
          where work_order_id = $1 and coordinator_id = $2`,
        [paid.workOrderId, USERS.rahul.id],
      );
      // Who last set it (t_ci_touch stamps the session's user, none here).
      await db.query(
        `update public.coordinator_incentives set updated_by = $3
          where work_order_id = $1 and coordinator_id = $2`,
        [paid.workOrderId, USERS.rahul.id, USERS.admin.id],
      );
      await db.query(
        `update public.coordinator_incentives set amount = 0, paid_on = '2026-10-01'
          where work_order_id = $1 and coordinator_id = $2`,
        [zero.workOrderId, USERS.rahul.id],
      );
      for (const [table, trigger] of triggers) {
        await db.query(`alter table public.${table} enable trigger ${trigger}`);
      }

      const instalmentsOf = async (workOrderId: string) =>
        (
          await db.query(
            `select amount::float8 as amount, paid_on::text as paid_on, note, recorded_by
               from public.coordinator_incentive_payments
              where work_order_id = $1 order by paid_on, amount`,
            [workOrderId],
          )
        ).rows;
      expect(await instalmentsOf(paid.workOrderId)).toEqual([]);

      // The KPIs have since gained columns (20261217120200): drop them so the
      // November migration's CREATE OR REPLACE can put its own back.
      await db.query("drop function if exists public.dashboard_metrics()");
      const migration = body("20261104120100");
      for (const run of ["first", "second"]) {
        await db.query(migration);
        // The whole amount, on the date it was marked paid, attributed to whoever
        // last set it; never a second copy.
        expect(
          await instalmentsOf(paid.workOrderId),
          `${run} run: paid`,
        ).toEqual([
          {
            amount: 7000,
            paid_on: "2026-10-01",
            note: "Migrated",
            recorded_by: USERS.admin.id,
          },
        ]);
        // A zero incentive has nothing to pay.
        expect(
          await instalmentsOf(zero.workOrderId),
          `${run} run: zero`,
        ).toEqual([]);
        // An incentive that already has instalments is left alone.
        expect(
          (await instalmentsOf(partly.workOrderId)).map((r) => r.amount),
          `${run} run: partly paid`,
        ).toEqual([1000]);
      }
      const row = (
        await db.query(
          `select amount::float8 as amount, paid_on::text as paid_on
             from public.coordinator_incentives where work_order_id = $1 and coordinator_id = $2`,
          [paid.workOrderId, USERS.rahul.id],
        )
      ).rows[0];
      expect(row).toEqual({ amount: 7000, paid_on: "2026-10-01" });
    });
  });
});
