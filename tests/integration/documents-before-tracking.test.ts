import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, afterEach } from "vitest";
import { rolledBack, serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must, uniqueTag } from "./fixtures";
import { isDocumentsReady } from "@/lib/domain/documents-handover";
import { paymentSummary, withLedger } from "@/lib/domain/payment";
import type { TablesInsert } from "@/lib/supabase/database.types";
import type { Payment } from "@/lib/types";

/**
 * Documents handed over before the app tracked handovers (migration
 * 20261217130000):
 *   - the one-time backfill flags every plant then commissioned, live, fully
 *     paid and without a recorded handover, commissioned before 2026-12-17
 *     00:00 IST (or with no commissioning time: imported) — not one that owes
 *     money, is cancelled, was handed over on a day, or was commissioned
 *     later — and leaves updated_at alone;
 *   - projects_list.documents_pending and dashboard_metrics().documents_pending
 *     leave flagged plants out, and clearing the flag (the office's undo)
 *     brings them back;
 *   - a recorded day clears the flag (one or the other, never both);
 *   - a restore from the deletion log (DEPLOY.md) brings the flag back, and a
 *     snapshot from before it existed comes back without it.
 */
const svc = serviceClient();
const fx = createFixtures(svc);
const RUN = uniqueTag();

afterEach(() => fx.cleanup());

const MIGRATIONS_DIR = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));

/** A migration as shipped, minus its own BEGIN/COMMIT (the test's transaction holds it). */
function migration(prefix: string): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith(prefix));
  expect(files).toHaveLength(1);
  return readFileSync(`${MIGRATIONS_DIR}${files[0]}`, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^(begin|commit);$/gm, "");
}

const PAID = { total_cost: 100000, advance_amount: 100000 } as const;

/** Commissioned at this moment (null: imported, no commissioning time). */
const commissionedAt = (completed_at: string | null) =>
  ({ is_completed: true, current_stage: "plant_commissioning", completed_at }) as const;

async function listRow(projectId: string) {
  return must(
    await svc
      .from("projects_list")
      .select("documents_handed_over_on, documents_pending, documents_handed_over_before_tracking")
      .eq("id", projectId)
      .single(),
    "projects_list",
  );
}

async function stored(projectId: string) {
  return must(
    await svc
      .from("projects")
      .select(
        "is_completed, documents_handed_over_on, documents_handed_over_by, documents_handed_over_before_tracking",
      )
      .eq("id", projectId)
      .single(),
    "project",
  );
}

async function kpi(): Promise<number> {
  return Number(
    must(
      await (await signedInAs(USERS.admin)).rpc("dashboard_metrics").single(),
      "dashboard_metrics",
    ).documents_pending,
  );
}

describe("the backfill", () => {
  it("flags the plants commissioned and paid up before 2026-12-17 IST, and only those", async () => {
    const sale = (
      name: string,
      workOrder: Partial<TablesInsert<"work_orders">>,
      project: Partial<TablesInsert<"projects">>,
    ) =>
      fx.approvedProject({
        workOrder: { client_name: `Before Tracking ${name} ${RUN}`, ...workOrder },
        project,
      });
    // Flagged.
    const paidBefore = await sale("Paid", PAID, commissionedAt("2026-11-20T06:00:00Z"));
    const imported = await sale("Imported", PAID, commissionedAt(null));
    const lastMinute = await sale("Last Minute", PAID, commissionedAt("2026-12-16T18:29:59Z"));
    // Not flagged.
    const owing = await sale(
      "Owing",
      { total_cost: 100000, advance_amount: 50000 },
      commissionedAt("2026-11-20T06:00:00Z"),
    );
    const cancelled = await sale("Cancelled", PAID, {
      ...commissionedAt("2026-11-20T06:00:00Z"),
      cancellation: "cancelled",
    });
    const handed = await sale("Handed", PAID, {
      ...commissionedAt("2026-11-20T06:00:00Z"),
      documents_handed_over_on: "2026-12-01",
    });
    // 2026-12-17 00:00 IST itself is after the cutoff.
    const atCutoff = await sale("At Cutoff", PAID, commissionedAt("2026-12-16T18:30:00Z"));
    const after = await sale("After", PAID, commissionedAt("2026-12-17T10:00:00+05:30"));
    const live = await sale("Live", PAID, {});

    const flagged = [paidBefore, imported, lastMinute].map((s) => s.projectId);
    const left = [owing, cancelled, handed, atCutoff, after, live].map((s) => s.projectId);
    const ids = [...flagged, ...left];

    await rolledBack(async (db) => {
      const rows = async () =>
        (
          await db.query<{
            id: string;
            flag: boolean;
            pending: boolean | null;
            updated_at: string;
          }>(
            `select p.id::text, p.documents_handed_over_before_tracking as flag,
                    l.documents_pending as pending, p.updated_at::text
               from public.projects p
               join public.projects_list l on l.id = p.id
              where p.id = any($1::uuid[])`,
            [ids],
          )
        ).rows;
      const before = new Map(
        (
          await db.query<{ id: string; updated_at: string }>(
            "select id::text, updated_at::text from public.projects where id = any($1::uuid[])",
            [ids],
          )
        ).rows.map((r) => [r.id, r.updated_at]),
      );

      // Production before the migration: no flag, and the list view of the
      // team-feedback release (dropped with the column, rebuilt as it was).
      await db.query(
        "alter table public.projects drop column documents_handed_over_before_tracking cascade",
      );
      await db.query(migration("20261217120200"));
      expect(
        (
          await db.query<{ n: number }>(
            "select count(*)::int as n from public.projects_list where id = any($1::uuid[]) and documents_pending",
            [ids],
          )
        ).rows[0].n,
      ).toBe(5); // paidBefore, imported, lastMinute, atCutoff, after

      await db.query(migration("20261217130000"));

      const after1 = await rows();
      expect(after1).toHaveLength(ids.length);
      for (const id of flagged) {
        const row = after1.find((r) => r.id === id);
        expect(row?.flag, id).toBe(true);
        // No longer "Documents to hand over".
        expect(row?.pending, id).toBe(false);
      }
      for (const id of left) {
        expect(after1.find((r) => r.id === id)?.flag, id).toBe(false);
      }
      // Commissioned on or after the cutoff: still to hand over.
      expect(after1.find((r) => r.id === atCutoff.projectId)?.pending).toBe(true);
      expect(after1.find((r) => r.id === after.projectId)?.pending).toBe(true);
      // "Last edited" is left as it was.
      for (const row of after1) {
        expect(row.updated_at, row.id).toBe(before.get(row.id));
      }

      // The office undoes one; running the migration again flags nothing more.
      await db.query(
        "update public.projects set documents_handed_over_before_tracking = false where id = $1",
        [paidBefore.projectId],
      );
      await db.query(migration("20261217130000"));
      const after2 = await rows();
      expect(after2.find((r) => r.id === paidBefore.projectId)).toMatchObject({
        flag: false,
        pending: true,
      });
      expect(after2.filter((r) => r.flag).map((r) => r.id).sort()).toEqual(
        [imported.projectId, lastMinute.projectId].sort(),
      );
    });
  });
});

describe("a plant handed over before the app tracked handovers", () => {
  it("is not pending, nor counted on the dashboard — until the office undoes it", async () => {
    const before = await kpi();
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Before Tracking Pending ${RUN}`, ...PAID },
      project: commissionedAt("2026-11-20T06:00:00Z"),
    });
    expect((await listRow(projectId)).documents_pending).toBe(true);
    expect(await kpi()).toBe(before + 1);

    must(
      await svc
        .from("projects")
        .update({ documents_handed_over_before_tracking: true })
        .eq("id", projectId)
        .select("id"),
      "flag",
    );
    expect(await listRow(projectId)).toEqual({
      documents_handed_over_on: null,
      documents_pending: false,
      documents_handed_over_before_tracking: true,
    });
    expect(await kpi()).toBe(before);

    // The office's undo (projectsRepository.setDocumentsHandover(id, null)).
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({
          documents_handed_over_on: null,
          documents_note: null,
          documents_handed_over_before_tracking: false,
        })
        .eq("id", projectId)
        .select("id"),
      "undo",
    );
    expect(await listRow(projectId)).toMatchObject({
      documents_pending: true,
      documents_handed_over_before_tracking: false,
    });
    expect(await kpi()).toBe(before + 1);
  });

  it("gives way to a recorded day: one or the other, never both", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Before Tracking Day ${RUN}`, ...PAID },
      project: {
        ...commissionedAt("2026-11-20T06:00:00Z"),
        documents_handed_over_before_tracking: true,
      },
    });
    expect((await stored(projectId)).documents_handed_over_before_tracking).toBe(true);

    // The office records the day (the previous build sends the day alone).
    const admin = await signedInAs(USERS.admin);
    must(
      await admin
        .from("projects")
        .update({ documents_handed_over_on: "2026-12-17" })
        .eq("id", projectId)
        .select("id"),
      "record a day",
    );
    expect(await stored(projectId)).toMatchObject({
      documents_handed_over_on: "2026-12-17",
      documents_handed_over_by: USERS.admin.id,
      documents_handed_over_before_tracking: false,
    });

    // The flag is not set over a recorded day.
    must(
      await svc
        .from("projects")
        .update({ documents_handed_over_before_tracking: true })
        .eq("id", projectId)
        .select("id"),
      "flag over a day",
    );
    expect((await stored(projectId)).documents_handed_over_before_tracking).toBe(false);
    expect((await listRow(projectId)).documents_pending).toBe(false);
  });

  it("isDocumentsReady reads it as projects_list.documents_pending does", async () => {
    const { projectId, workOrderId } = await fx.approvedProject({
      workOrder: { client_name: `Before Tracking Twin ${RUN}`, total_cost: 100000, advance_amount: 20000 },
      project: {
        ...commissionedAt("2026-11-20T06:00:00Z"),
        documents_handed_over_before_tracking: true,
      },
    });
    await fx.payment(workOrderId, { amount: 80000 });
    const ledger = must(
      await svc.from("payments").select("*").eq("work_order_id", workOrderId),
      "ledger",
    ) as unknown as Payment[];
    const project = await stored(projectId);
    const ready = isDocumentsReady({
      isCompleted: project.is_completed,
      cancellation: null,
      balanceDue: paymentSummary(
        withLedger({ total_cost: 100000, advance_amount: 20000 }, ledger),
      ).balanceDue,
      handedOverOn: project.documents_handed_over_on,
      handedOverBeforeTracking: project.documents_handed_over_before_tracking,
    });
    expect(ready).toBe(false);
    expect(ready).toBe((await listRow(projectId)).documents_pending);
  });
});

describe("restoring a deleted project (DEPLOY.md)", () => {
  it("brings the flag back, and a snapshot from before it existed comes back without it", async () => {
    const { projectId } = await fx.approvedProject({
      workOrder: { client_name: `Before Tracking Restore ${RUN}`, ...PAID },
      project: {
        ...commissionedAt("2026-11-20T06:00:00Z"),
        documents_handed_over_before_tracking: true,
      },
    });

    await rolledBack(async (db) => {
      const snapshot = (
        await db.query<{ snapshot: Record<string, unknown> }>(
          "select to_jsonb(p) as snapshot from public.projects p where id = $1",
          [projectId],
        )
      ).rows[0].snapshot;
      expect(snapshot.documents_handed_over_before_tracking).toBe(true);

      // As recipe c) puts a project back: the SQL Editor, nobody signed in.
      const restore = async (snap: Record<string, unknown>) => {
        await db.query("delete from public.projects where id = $1", [projectId]);
        return (
          await db.query<{ flag: boolean }>(
            `insert into public.projects
             select (jsonb_populate_record(null::public.projects,
                       $1::jsonb - 'coordinator_incentive' - 'incentive_paid_on')).*
             returning documents_handed_over_before_tracking as flag`,
            [JSON.stringify(snap)],
          )
        ).rows[0].flag;
      };

      expect(await restore(snapshot)).toBe(true);
      // Deleted before 2026-12-17: the key is missing, the column comes back
      // empty — and the trigger makes that "not flagged" instead of a refusal.
      const older = { ...snapshot };
      delete older.documents_handed_over_before_tracking;
      expect(await restore(older)).toBe(false);
    });
  });
});
