import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { istToday, serviceClient, signedInAs, USERS } from "./helpers";
import { createFixtures, must } from "./fixtures";
import {
  FEASIBILITY_WARNING_DAYS,
  KSEB_FEES,
  feasibilityStatus,
  type FeasibilityState,
} from "@/lib/domain/kseb";
import { addDays } from "@/lib/domain/dates";
import { todayISO } from "@/lib/format";

/**
 * The KSEB feasibility rule exists twice: in SQL (`feasibility_validity_days()`,
 * `feasibility_warning_days()`, the `projects_list` feasibility columns and the
 * dashboard KPIs — migrations 20261217120100 / 20261217120200) and in
 * `lib/domain/kseb.ts`, which pages use to badge a project. A feasibility is
 * valid 30 days from its date and never renewed: the deadline is date + 30,
 * days left count down to it (negative once it has passed), and a commissioned,
 * cancelled or refunded project has no days left. A day of drift between the
 * two means a project shows "valid" while the dashboard counts it expired.
 * These tests pin them together, using the database's own IST "today".
 *
 * The old renewal columns keep their names for the previous build with fixed
 * meanings (feasibility-work-orders.test.ts pins those too): one period, no
 * renewals, no extension cost.
 */
const svc = serviceClient();
const fx = createFixtures(svc);

describe("the SQL rule's constants ≡ kseb.ts", () => {
  it("uses the same validity and expiring window as the app", async () => {
    const days = must(await svc.rpc("feasibility_validity_days"), "validity days");
    const warning = must(await svc.rpc("feasibility_warning_days"), "warning days");
    expect(days).toBe(KSEB_FEES.feasibilityValidityDays);
    expect(warning).toBe(FEASIBILITY_WARNING_DAYS);
  });

  it("ist_today() is the app's todayISO()", async () => {
    expect(await istToday()).toBe(todayISO());
  });
});

describe("projects_list feasibility columns ≡ feasibilityStatus()", () => {
  let today = "";
  /** Fixture client name → what the business rules say it must be. */
  const expected = new Map<
    string,
    { state: FeasibilityState; daysLeft: number | null; expired: boolean }
  >();

  async function project(
    name: string,
    feasibilityDate: string | null,
    want: { state: FeasibilityState; daysLeft: number | null },
    completedAt: string | null = null,
    cancel: {
      cancellation: "cancelled" | "refunded";
      cancelled_on: string | null;
    } | null = null,
  ) {
    expected.set(name, { ...want, expired: want.state === "expired" });
    await fx.approvedProject({
      workOrder: { client_name: name },
      project: {
        feasibility_date: feasibilityDate,
        ...(completedAt && {
          is_completed: true,
          current_stage: "plant_commissioning",
          completed_at: completedAt,
        }),
        ...cancel,
      },
    });
  }

  beforeAll(async () => {
    today = await istToday();
    const ago = (days: number) => addDays(today, -days);
    const warn = FEASIBILITY_WARNING_DAYS;

    await project("Feasibility Fresh", today, { state: "on_track", daysLeft: 30 });
    await project("Feasibility Before Warning", ago(30 - warn - 1), {
      state: "on_track",
      daysLeft: warn + 1,
    });
    await project("Feasibility Warning Edge", ago(30 - warn), {
      state: "expiring",
      daysLeft: warn,
    });
    await project("Feasibility Last Day", ago(30), { state: "expiring", daysLeft: 0 });
    // KSEB never renews it: the day after the deadline it has expired, and it
    // stays expired, the days left counting further below zero.
    await project("Feasibility Expired Yesterday", ago(31), { state: "expired", daysLeft: -1 });
    await project("Feasibility Expired Long Ago", ago(100), { state: "expired", daysLeft: -70 });
    await project("Feasibility Future", addDays(today, 5), { state: "on_track", daysLeft: 35 });
    await project("Feasibility Not Set", null, { state: "not_set", daysLeft: null });

    // Commissioned at 01:30 IST on the day after the deadline — still the
    // deadline day in UTC. Either way it is closed: no days left, not expired.
    const start = ago(200);
    await project(
      "Feasibility Commissioned Late",
      start,
      { state: "closed", daysLeft: null },
      `${addDays(start, 30)}T20:00:00Z`,
    );
    await project(
      "Feasibility Commissioned In Time",
      ago(20),
      { state: "closed", daysLeft: null },
      `${ago(2)}T06:30:00Z`,
    );

    // A cancelled or refunded project's deadline no longer counts, whether it
    // was cancelled inside the 30 days, after them, or long ago.
    const closed = { state: "closed", daysLeft: null } as const;
    await project("Feasibility Cancelled In Window", ago(25), closed, null, {
      cancellation: "cancelled",
      cancelled_on: ago(3),
    });
    await project("Feasibility Refunded After Deadline", ago(60), closed, null, {
      cancellation: "refunded",
      cancelled_on: ago(29),
    });
    await project("Feasibility Cancelled Long Ago", ago(130), closed, null, {
      cancellation: "cancelled",
      cancelled_on: ago(99),
    });
    // Cancelled after commissioning: closed either way.
    await project(
      "Feasibility Cancelled After Commissioning",
      ago(100),
      closed,
      `${addDays(ago(100), 40)}T06:30:00Z`,
      { cancellation: "refunded", cancelled_on: ago(5) },
    );
    // An import that never knew the date, and has no deadline to count.
    await project("Feasibility Cancelled No Date", null, { state: "not_set", daysLeft: null }, null, {
      cancellation: "cancelled",
      cancelled_on: null,
    });
  });

  afterAll(() => fx.cleanup());

  /** What kseb.ts says about a view row. */
  function appStatus(row: {
    feasibility_date: string | null;
    completed_at: string | null;
    is_completed: boolean | null;
    cancellation: string | null;
    cancelled_on: string | null;
  }) {
    return feasibilityStatus({
      feasibilityDate: row.feasibility_date,
      completedAt: row.completed_at,
      isCompleted: row.is_completed,
      cancelledOn: row.cancelled_on,
      isCancelled: row.cancellation !== null,
      today,
    });
  }

  const COLUMNS =
    "client_name, is_completed, completed_at, feasibility_date, cancellation, cancelled_on, feasibility_periods, feasibility_renewals, feasibility_valid_until, feasibility_days_left, feasibility_extension_cost, feasibility_expired";

  it("agrees for every project, row for row", async () => {
    const rows = must(await svc.from("projects_list").select(COLUMNS), "projects_list");
    expect(rows.length).toBeGreaterThan(expected.size);

    for (const row of rows) {
      const app = appStatus(row);
      const hasDate = row.feasibility_date !== null;
      expect({
        client: row.client_name,
        validUntil: row.feasibility_valid_until,
        daysLeft: row.feasibility_days_left,
        expired: row.feasibility_expired,
        // The previous build's columns: one period, no renewal, no cost.
        periods: row.feasibility_periods,
        renewals: row.feasibility_renewals,
        extensionCost: Number(row.feasibility_extension_cost),
      }).toEqual({
        client: row.client_name,
        validUntil: app.validUntil,
        daysLeft: app.daysLeft,
        expired: app.state === "expired",
        periods: hasDate ? 1 : null,
        renewals: hasDate ? 0 : null,
        extensionCost: 0,
      });
    }
  });

  it("puts each boundary case in the state the business rules require", async () => {
    const rows = must(
      await svc
        .from("projects_list")
        .select(COLUMNS)
        .in("client_name", [...expected.keys()]),
      "fixture projects",
    );
    expect(rows).toHaveLength(expected.size);

    for (const row of rows) {
      const want = expected.get(row.client_name!)!;
      const app = appStatus(row);
      expect({
        client: row.client_name,
        state: app.state,
        daysLeft: row.feasibility_days_left,
        expired: row.feasibility_expired,
        validUntil: row.feasibility_valid_until,
      }).toEqual({
        client: row.client_name,
        state: want.state,
        daysLeft: want.daysLeft,
        expired: want.expired,
        validUntil: row.feasibility_date
          ? addDays(row.feasibility_date, KSEB_FEES.feasibilityValidityDays)
          : null,
      });
    }
  });

  it("dashboard feasibility and incentive KPIs agree with the app's rules", async () => {
    const admin = await signedInAs(USERS.admin);
    const m = must(
      await admin.rpc("dashboard_metrics").single(),
      "dashboard_metrics",
    );

    const projects = must(
      await svc
        .from("projects")
        .select(
          "work_order_id, feasibility_date, completed_at, is_completed, cancellation, cancelled_on",
        ),
      "projects",
    );
    const statuses = projects.map(appStatus);
    const expiring = statuses.filter((s) => s.state === "expiring").length;
    const expired = statuses.filter((s) => s.state === "expired").length;
    // Every coordinator's unpaid incentive on a sale that has a project.
    const sold = new Set(projects.map((p) => p.work_order_id));
    const incentives = must(
      await svc
        .from("coordinator_incentives")
        .select("work_order_id, coordinator_id, amount")
        .not("amount", "is", null),
      "incentives",
    );
    const instalments = must(
      await svc
        .from("coordinator_incentive_payments")
        .select("work_order_id, coordinator_id, amount"),
      "instalments",
    );
    // Still to pay: the agreed amount less what the instalments have covered.
    const incentivePending = incentives
      .filter((i) => sold.has(i.work_order_id))
      .reduce((sum, i) => {
        const paid = instalments
          .filter(
            (p) => p.work_order_id === i.work_order_id && p.coordinator_id === i.coordinator_id,
          )
          .reduce((total, p) => total + Number(p.amount), 0);
        return sum + Number(i.amount) - paid;
      }, 0);

    // The fixtures alone: two expiring (10 and 0 days left), two expired.
    expect(expiring).toBeGreaterThanOrEqual(2);
    expect(expired).toBeGreaterThanOrEqual(2);
    expect(Number(m.feasibility_expiring)).toBe(expiring);
    expect(Number(m.feasibility_expired)).toBe(expired);
    // Deprecated for the previous build: nothing is borne without renewals.
    expect(Number(m.feasibility_extension_cost)).toBe(0);
    expect(Number(m.incentive_pending)).toBe(incentivePending);
  });
});
