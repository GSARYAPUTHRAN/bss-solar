import { NextResponse, type NextRequest } from "next/server";
import { todayISO } from "@/lib/format";
import { checkCronRequest } from "@/server/cron/auth";
import {
  cronDeliverer,
  loadFeasibilityClocks,
  runFeasibilityAlerts,
} from "@/server/cron/feasibility";
import { loadMeterWaiting, runMeterReminders } from "@/server/cron/meter";
import { runAuditUpkeep } from "@/server/cron/audit";
import { loadCollectionWatches, runCollectionAlerts } from "@/server/cron/collections";

/**
 * Daily scheduled job (vercel.json: 02:30 UTC = 08:00 IST). Today it sends the
 * KSEB feasibility alerts, the Meter Installation reminders and the collection
 * desk's follow-up alerts (office only), and keeps the audit log's monthly
 * partitions created ahead; add further
 * daily jobs here. Public in the proxy
 * (no session cookie on a cron call) — the bearer secret is the only gate.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const gate = checkCronRequest(request.headers.get("authorization"));
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status, headers: NO_STORE });
  }

  const today = todayISO();
  let deliver: ReturnType<typeof cronDeliverer>;
  try {
    deliver = cronDeliverer();
  } catch (error) {
    console.error("[cron/daily] failed:", error);
    return NextResponse.json(
      { ok: false, error: "The daily job failed. See the server logs." },
      { status: 500, headers: NO_STORE },
    );
  }
  // A failure of one job must not cost the other its run; either failing is a 500.
  const attempt = async <T,>(name: string, job: () => Promise<T>) => {
    try {
      return { ok: true as const, report: await job() };
    } catch (error) {
      console.error(`[cron/daily] ${name} failed:`, error);
      return { ok: false as const, error: `The ${name} failed. See the server logs.` };
    }
  };
  const feasibility = await attempt("feasibility alerts", () =>
    runFeasibilityAlerts({ today, loadSales: loadFeasibilityClocks, deliver }),
  );
  const meter = await attempt("meter reminders", () =>
    runMeterReminders({ today, loadWaiting: loadMeterWaiting, deliver }),
  );
  const collections = await attempt("collection alerts", () =>
    runCollectionAlerts({ today, loadWatches: loadCollectionWatches, deliver }),
  );
  const audit = await attempt("audit log upkeep", () => runAuditUpkeep());
  if (!feasibility.ok || !meter.ok || !collections.ok || !audit.ok) {
    return NextResponse.json(
      { ok: false, error: "The daily job failed. See the server logs." },
      { status: 500, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    {
      ok: true,
      feasibility: feasibility.report,
      meter: meter.report,
      collections: collections.report,
      audit: audit.report,
    },
    { headers: NO_STORE },
  );
}
