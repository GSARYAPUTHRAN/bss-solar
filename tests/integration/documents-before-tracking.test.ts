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
 *     later, nor one that may only have been settled since the cutoff (already
 *     announced as ready, or a sale entered before it whose ledger or terms
 *     changed after it) — and leaves updated_at alone;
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
    const OWING = { total_cost: 100000, advance_amount: 50000 } as const;
    const NOVEMBER = commissionedAt("2026-11-20T06:00:00Z");
    // Flagged.
    const paidBefore = await sale("Paid", PAID, NOVEMBER);
    const imported = await sale("Imported", PAID, commissionedAt(null));
    const lastMinute = await sale("Last Minute", PAID, commissionedAt("2026-12-16T18:29:59Z"));
    // Settled by a payment before the cutoff; a KSEB fee since does not count.
    const paidByPayment = await sale("Paid By Payment", OWING, NOVEMBER);
    // Entered on or after the cutoff (an import of an older plant): its
    // records are as entered, so a payment recorded with it does not count.
    const importedToday = await sale("Imported Today", OWING, NOVEMBER);
    // Not flagged.
    const owing = await sale("Owing", OWING, NOVEMBER);
    const cancelled = await sale("Cancelled", PAID, { ...NOVEMBER, cancellation: "cancelled" });
    const handed = await sale("Handed", PAID, {
      ...NOVEMBER,
      documents_handed_over_on: "2026-12-01",
    });
    // 2026-12-17 00:00 IST itself is after the cutoff.
    const atCutoff = await sale("At Cutoff", PAID, commissionedAt("2026-12-16T18:30:00Z"));
    const after = await sale("After", PAID, commissionedAt("2026-12-17T10:00:00+05:30"));
    const live = await sale("Live", PAID, {});
    // Possibly settled only since the cutoff — not known to be paid up before
    // tracking began, so still "Ready to hand over":
    // a payment recorded after it,
    const settledAfter = await sale("Settled After", OWING, NOVEMBER);
    // a write-off recorded before it but corrected after it,
    const writeOffCorrected = await sale("Write Off Corrected", OWING, NOVEMBER);
    // a refund deleted after it,
    const refundDeleted = await sale("Refund Deleted", PAID, NOVEMBER);
    // the contract terms edited after it,
    const termsEdited = await sale("Terms Edited", PAID, NOVEMBER);
    // or anything the live build has already announced as ready.
    const announced = await sale("Announced", PAID, NOVEMBER);

    const flagged = [paidBefore, imported, lastMinute, paidByPayment, importedToday].map(
      (s) => s.projectId,
    );
    const left = [
      owing,
      cancelled,
      handed,
      atCutoff,
      after,
      live,
      settledAfter,
      writeOffCorrected,
      refundDeleted,
      termsEdited,
      announced,
    ].map((s) => s.projectId);
    const settledSince = [settledAfter, writeOffCorrected, refundDeleted, termsEdited, announced];
    const ids = [...flagged, ...left];
    const allSales = [
      paidBefore,
      imported,
      lastMinute,
      paidByPayment,
      importedToday,
      owing,
      cancelled,
      handed,
      atCutoff,
      after,
      live,
      ...settledSince,
    ];

    await rolledBack(async (db) => {
      // Every sale was entered in November and last edited then (the
      // fixtures' rows are dated by the test run's clock) — but for the one
      // whose terms were edited after the cutoff, and the import entered on
      // the day.
      await db.query("alter table public.work_orders disable trigger t_wo_updated");
      await db.query(
        "update public.work_orders set created_at = $2, updated_at = $2 where id = any($1::uuid[])",
        [allSales.map((s) => s.workOrderId), "2026-11-01T10:00:00+05:30"],
      );
      await db.query("update public.work_orders set updated_at = $2 where id = $1", [
        termsEdited.workOrderId,
        "2026-12-17T10:00:00+05:30",
      ]);
      await db.query(
        "update public.work_orders set created_at = $2, updated_at = $2 where id = $1",
        [importedToday.workOrderId, "2026-12-17T11:00:00+05:30"],
      );
      await db.query("alter table public.work_orders enable trigger t_wo_updated");

      const ledger = async (
        workOrderId: string,
        purpose: "contract" | "kseb_fees" | "refund" | "write_off",
        amount: number,
        createdAt: string,
        updatedAt: string = createdAt,
      ) =>
        db.query(
          `insert into public.payments
             (work_order_id, amount, paid_on, purpose, notes, created_at, updated_at)
           values ($1, $2, '2026-11-25', $3::public.payment_purpose, 'Fixture', $4, $5)`,
          [workOrderId, amount, purpose, createdAt, updatedAt],
        );
      await ledger(paidByPayment.workOrderId, "contract", 50000, "2026-12-10T10:00:00+05:30");
      await ledger(paidByPayment.workOrderId, "kseb_fees", 2000, "2026-12-17T10:00:00+05:30");
      await ledger(importedToday.workOrderId, "contract", 50000, "2026-12-17T11:00:00+05:30");
      await ledger(settledAfter.workOrderId, "contract", 50000, "2026-12-17T10:00:00+05:30");
      await ledger(
        writeOffCorrected.workOrderId,
        "write_off",
        50000,
        "2026-12-10T10:00:00+05:30",
        "2026-12-17T10:00:00+05:30",
      );
      // The refund itself is gone; the deletion log remembers it.
      await db.query(
        `insert into public.deleted_records (table_name, record_id, snapshot, deleted_at)
         values ('payments', gen_random_uuid()::text,
                 jsonb_build_object('work_order_id', $1::text, 'purpose', 'refund',
                                    'amount', 10000),
                 timestamptz '2026-12-17 10:00:00+05:30')`,
        [refundDeleted.workOrderId],
      );
      await db.query(
        "insert into public.notification_dedupe (recipient_id, dedupe_key) values ($1, $2)",
        [USERS.admin.id, `project.documents_ready:${announced.projectId}`],
      );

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
      const pendingBefore = (
        await db.query<{ id: string }>(
          "select id::text from public.projects_list where id = any($1::uuid[]) and documents_pending",
          [ids],
        )
      ).rows.map((r) => r.id);
      expect(pendingBefore.sort()).toEqual(
        [
          ...flagged,
          atCutoff.projectId,
          after.projectId,
          ...settledSince.map((s) => s.projectId),
        ].sort(),
      );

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
      // Commissioned on or after the cutoff, or settled since: still to hand over.
      for (const s of [atCutoff, after, ...settledSince]) {
        expect(after1.find((r) => r.id === s.projectId)?.pending, s.projectId).toBe(true);
      }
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
        flagged.filter((id) => id !== paidBefore.projectId).sort(),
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
