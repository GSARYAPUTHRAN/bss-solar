import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { describe, it, expect, afterAll } from "vitest";
import { rolledBack, serviceClient, USERS } from "./helpers";
import { createFixtures, uniqueTag } from "./fixtures";
import { describe as describeNotification } from "@/lib/domain/notifications";

/**
 * The one-time steps of the team-feedback schema migration (20261217120100),
 * replayed inside a transaction that is always rolled back, over a database
 * set up to look as production does before it:
 *   - closed_at is backfilled from the visit for a completed ticket (the office
 *     often fills in the sheet days later), from the last change otherwise;
 *   - the previous build's "feasibility expiring" claims are carried over to
 *     the work-order keys the alerts now use, so nothing is sent twice.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterAll(() => fx.cleanup());

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

/** The migration as shipped, minus its own BEGIN/COMMIT (the test's transaction holds it). */
function schemaMigration(): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith("20261217120100"));
  expect(files).toHaveLength(1);
  return readFileSync(`${MIGRATIONS_DIR}${files[0]}`, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^(begin|commit);$/gm, "");
}

describe("the closed_at backfill", () => {
  type Case = {
    status: "open" | "completed" | "cancelled";
    serviceDate: string | null;
    createdAt: string;
    updatedAt: string;
    /** The closed_at the backfill must give it. */
    closedAt: string | null;
  };
  const RAISED = "2026-03-01T04:00:00Z";
  const CASES: Record<string, Case> = {
    // Visited on 2 March, the sheet typed in on 11 March: closed by the end of
    // the visit day (IST), not on the day of the office's edit.
    "sheet filled in later": {
      status: "completed",
      serviceDate: "2026-03-02",
      createdAt: RAISED,
      updatedAt: "2026-03-11T06:00:00Z",
      closedAt: "2026-03-02T23:59:59+05:30",
    },
    // Last touched on the visit day itself: that is the closer bound.
    "closed and left alone": {
      status: "completed",
      serviceDate: "2026-03-02",
      createdAt: RAISED,
      updatedAt: "2026-03-02T09:00:00Z",
      closedAt: "2026-03-02T09:00:00Z",
    },
    // A visit date before the ticket was raised: never closed before it.
    "visit dated before it was raised": {
      status: "completed",
      serviceDate: "2026-02-20",
      createdAt: RAISED,
      updatedAt: "2026-03-05T00:00:00Z",
      closedAt: RAISED,
    },
    // No visit to go by: the last change.
    "cancelled": {
      status: "cancelled",
      serviceDate: "2026-03-02",
      createdAt: RAISED,
      updatedAt: "2026-03-11T06:00:00Z",
      closedAt: "2026-03-11T06:00:00Z",
    },
    "completed with no visit date": {
      status: "completed",
      serviceDate: null,
      createdAt: RAISED,
      updatedAt: "2026-03-11T06:00:00Z",
      closedAt: "2026-03-11T06:00:00Z",
    },
    "still open": {
      status: "open",
      serviceDate: null,
      createdAt: RAISED,
      updatedAt: "2026-03-11T06:00:00Z",
      closedAt: null,
    },
  };

  /** The service tickets table as it was before the release: no closed_at. */
  async function asBeforeTheRelease(db: pg.Client, ids: Record<string, string>) {
    // Off, so the rows can be written as the old build left them (the guard
    // would stamp a service date on completing; the touch trigger updated_at).
    await db.query(
      `alter table public.service_tickets
         disable trigger t_ticket_guard, disable trigger t_ticket_updated`,
    );
    for (const [name, c] of Object.entries(CASES)) {
      await db.query(
        `update public.service_tickets
            set status = $2, service_date = $3, created_at = $4, updated_at = $5
          where id = $1`,
        [ids[name], c.status, c.serviceDate, c.createdAt, c.updatedAt],
      );
    }
    await db.query(
      `alter table public.service_tickets
         enable trigger t_ticket_guard, enable trigger t_ticket_updated`,
    );
    // The list view built on the column goes with it (rolled back after).
    await db.query("alter table public.service_tickets drop column closed_at cascade");
  }

  it("dates a completed ticket by its visit, not by the office's later edits", async () => {
    const ids: Record<string, string> = {};
    for (const name of Object.keys(CASES)) {
      ids[name] = await fx.ticket({ status: "open", nature_of_complaint: `Backfill ${name} ${RUN}` });
    }

    await rolledBack(async (db) => {
      await asBeforeTheRelease(db, ids);
      await db.query(schemaMigration());

      const { rows } = await db.query<{ id: string; closed_ms: number | null; updated_ms: number }>(
        `select id::text,
                (extract(epoch from closed_at) * 1000)::float8 as closed_ms,
                (extract(epoch from updated_at) * 1000)::float8 as updated_ms
           from public.service_tickets where id = any($1::uuid[])`,
        [Object.values(ids)],
      );
      for (const [name, c] of Object.entries(CASES)) {
        const row = rows.find((r) => r.id === ids[name]);
        expect(row?.closed_ms ?? null, name).toBe(c.closedAt === null ? null : Date.parse(c.closedAt));
        // "Last edited" is left as it was (the reports read it).
        expect(row?.updated_ms, name).toBe(Date.parse(c.updatedAt));
      }
    });
  });
});

describe("the feasibility alerts' claims", () => {
  /** The key the alerts claim now, built by the app itself. */
  function newKey(workOrderId: string, validUntil: string, threshold: number): string {
    const key = describeNotification({
      actorId: null,
      type: "feasibility.expiring",
      coordinatorIds: [],
      workOrderId,
      projectId: null,
      clientName: "Anyone",
      daysLeft: threshold,
      validUntil,
      threshold,
    }).dedupeKey;
    expect(key).not.toBeNull();
    return key!;
  }

  it("move from the project to its work order, once, so no alert is sent twice", async () => {
    const sale = await fx.approvedProject({ workOrder: { client_name: `Claims ${RUN}` } });
    const deadline = "2026-12-23";

    await rolledBack(async (db) => {
      // What the previous build claimed: per project, at 7 days and at 1 day.
      const old = [
        [USERS.admin.id, `feasibility.expiring:${sale.projectId}:${deadline}:d7`],
        [USERS.rahul.id, `feasibility.expiring:${sale.projectId}:${deadline}:d7`],
        [USERS.rahul.id, `feasibility.expiring:${sale.projectId}:${deadline}:d1`],
        // Not carried: the retired renewal notice, and a project since deleted.
        [USERS.rahul.id, `feasibility.extended:${sale.projectId}:${deadline}`],
        [USERS.rahul.id, `feasibility.expiring:00000000-0000-0000-0000-0000000000ff:${deadline}:d7`],
      ];
      for (const [recipient, key] of old) {
        await db.query(
          "insert into public.notification_dedupe (recipient_id, dedupe_key) values ($1, $2)",
          [recipient, key],
        );
      }
      const claims = async () =>
        (
          await db.query<{ recipient_id: string; dedupe_key: string }>(
            `select recipient_id::text, dedupe_key from public.notification_dedupe
              where dedupe_key like any (array[$1, $2, $3])
              order by recipient_id, dedupe_key`,
            [
              `%:${sale.projectId}:%`,
              `%:${sale.workOrderId}:%`,
              "%:00000000-0000-0000-0000-0000000000ff:%",
            ],
          )
        ).rows;

      await db.query(schemaMigration());
      const carried = [
        ...old.map(([recipient_id, dedupe_key]) => ({ recipient_id, dedupe_key })),
        { recipient_id: USERS.admin.id, dedupe_key: newKey(sale.workOrderId, deadline, 7) },
        { recipient_id: USERS.rahul.id, dedupe_key: newKey(sale.workOrderId, deadline, 7) },
        { recipient_id: USERS.rahul.id, dedupe_key: newKey(sale.workOrderId, deadline, 1) },
      ].sort((a, b) =>
        `${a.recipient_id}|${a.dedupe_key}` < `${b.recipient_id}|${b.dedupe_key}` ? -1 : 1,
      );
      expect(
        (await claims()).sort((a, b) =>
          `${a.recipient_id}|${a.dedupe_key}` < `${b.recipient_id}|${b.dedupe_key}` ? -1 : 1,
        ),
      ).toEqual(carried);

      // Run again: nothing more.
      await db.query(schemaMigration());
      expect(await claims()).toHaveLength(carried.length);
    });
  });
});
