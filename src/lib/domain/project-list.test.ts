import { describe, it, expect } from "vitest";
import { addDays, diffDays } from "./dates";
import { feasibilityStatus, KSEB_FEES } from "./kseb";
import { PLAN_TYPES } from "./plan";
import {
  BOARD_ALL,
  BOARD_COLUMNS,
  BOARD_DEFAULT_FILTERS,
  BOARD_LANE_CAP,
  BOARD_SELECT,
  DOCUMENTS_FILTERS,
  DOCUMENTS_FILTER_LABELS,
  FEASIBILITY_FILTERS,
  INCENTIVE_FILTER_LABELS,
  INCENTIVE_FILTERS,
  INCENTIVE_STATE,
  PLAN_FILTERS,
  PROJECT_LIST_FILTER_KEYS,
  PROJECT_PAYMENT_FILTERS,
  PROJECT_PAYMENT_FILTER_LABELS,
  PROJECT_SORT_COLUMNS,
  PROJECT_STATUS_FILTERS,
  PROJECT_STATUS_FILTER_LABELS,
  boardFilterParams,
  boardFiltersFrom,
  incentiveStateLabel,
  isDocumentsFilter,
  isFeasibilityFilter,
  isIncentiveFilter,
  isPlanFilter,
  isProjectPaymentFilter,
  isProjectSortColumn,
  isProjectStatusFilter,
  laneCards,
  listRowFeasibility,
  listRowProgress,
  matchesCoordinator,
  matchesDocumentsFilter,
  matchesFeasibilityFilter,
  matchesProjectPayment,
  matchesProjectStatus,
  matchesSaleIncentiveFilter,
  saleIncentiveState,
  type FeasibilityColumns,
} from "./project-list";
import { PROJECT_SEARCH } from "@/lib/search";
import { projectListRow } from "@/components/projects/project-list-row.fixture";
import type { PlanType, ProjectCancellation, ProjectListRow } from "@/lib/types";

const TODAY = "2026-10-10";

/**
 * A `projects_list` row's feasibility columns as the view computes them
 * (migration 20261217120200): KSEB never renews a feasibility, so the deadline
 * is the date + 30 days and there are no renewals; days-left counts from today
 * to the deadline (negative once it has passed) and is null once the project is
 * commissioned or cancelled / refunded.
 */
function viewRow(
  feasibilityDate: string | null,
  completedAt: string | null = null,
  {
    cancellation = null,
    plan = "solar",
  }: {
    cancellation?: ProjectCancellation | null;
    plan?: PlanType;
  } = {},
): FeasibilityColumns {
  const isCompleted = completedAt !== null;
  const common = { is_completed: isCompleted, cancellation, plan_type: plan };
  if (!feasibilityDate) {
    return {
      ...common,
      feasibility_date: null,
      feasibility_valid_until: null,
      feasibility_days_left: null,
    };
  }
  const validUntil = addDays(feasibilityDate, KSEB_FEES.feasibilityValidityDays);
  return {
    ...common,
    feasibility_date: feasibilityDate,
    feasibility_valid_until: validUntil,
    feasibility_days_left:
      isCompleted || cancellation !== null ? null : diffDays(TODAY, validUntil),
  };
}

describe("listRowFeasibility", () => {
  // Every day from 100 days ago to 10 days ahead, active and commissioned: the
  // classification of the view's columns must equal kseb.ts's own answer.
  const offsets = Array.from({ length: 111 }, (_, i) => i - 100);

  it.each(offsets)("matches feasibilityStatus for an active project started %i days from today", (offset) => {
    const start = addDays(TODAY, offset);
    expect(listRowFeasibility(viewRow(start))).toEqual(
      feasibilityStatus({ feasibilityDate: start, today: TODAY }),
    );
  });

  it.each(offsets.filter((o) => o <= -5))(
    "matches feasibilityStatus for a project commissioned after starting %i days from today",
    (offset) => {
      const start = addDays(TODAY, offset);
      const completedAt = `${addDays(TODAY, -2)}T17:30:00.000Z`;
      expect(listRowFeasibility(viewRow(start, completedAt))).toEqual(
        feasibilityStatus({
          feasibilityDate: start,
          completedAt,
          isCompleted: true,
          today: TODAY,
        }),
      );
    },
  );

  // Every pairing of a feasibility date and a cancellation day, against kseb.ts.
  it("matches feasibilityStatus for a cancelled or refunded project", () => {
    for (const cancellation of ["cancelled", "refunded"] as const) {
      for (const start of [-100, -75, -40, -31, -30, -10, -1, 0].map((o) => addDays(TODAY, o))) {
        for (const stop of [-80, -45, -29, -5, 0, 3].map((o) => addDays(TODAY, o))) {
          expect(listRowFeasibility(viewRow(start, null, { cancellation }))).toEqual(
            feasibilityStatus({
              feasibilityDate: start,
              cancelledOn: stop,
              isCancelled: true,
              today: TODAY,
            }),
          );
        }
      }
    }
  });

  it("matches feasibilityStatus when commissioned and cancelled", () => {
    const start = addDays(TODAY, -90);
    const completedAt = `${addDays(TODAY, -50)}T06:00:00Z`;
    expect(
      listRowFeasibility(viewRow(start, completedAt, { cancellation: "cancelled" })),
    ).toEqual(
      feasibilityStatus({
        feasibilityDate: start,
        completedAt,
        isCompleted: true,
        cancelledOn: addDays(TODAY, -20),
        isCancelled: true,
        today: TODAY,
      }),
    );
  });

  it("counts the last ten days as expiring and the day after the deadline as expired", () => {
    expect(listRowFeasibility(viewRow(addDays(TODAY, -19)))).toEqual({
      state: "on_track",
      validUntil: addDays(TODAY, 11),
      daysLeft: 11,
    });
    expect(listRowFeasibility(viewRow(addDays(TODAY, -20)))).toMatchObject({
      state: "expiring",
      daysLeft: 10,
    });
    expect(listRowFeasibility(viewRow(addDays(TODAY, -30)))).toEqual({
      state: "expiring",
      validUntil: TODAY,
      daysLeft: 0,
    });
    expect(listRowFeasibility(viewRow(addDays(TODAY, -31)))).toEqual({
      state: "expired",
      validUntil: addDays(TODAY, -1),
      daysLeft: -1,
    });
    expect(listRowFeasibility(viewRow(addDays(TODAY, -100)))).toMatchObject({
      state: "expired",
      daysLeft: -70,
    });
  });

  it("is closed — never expiring — for a cancelled project inside the warning window", () => {
    // 5 days left had it stayed live.
    const live = viewRow(addDays(TODAY, -25));
    expect(listRowFeasibility(live).state).toBe("expiring");
    const cancelled = viewRow(addDays(TODAY, -25), null, { cancellation: "refunded" });
    expect(listRowFeasibility(cancelled)).toMatchObject({ state: "closed", daysLeft: null });
  });

  it("is closed — never expired — once commissioned or cancelled past the deadline", () => {
    const start = addDays(TODAY, -60);
    expect(listRowFeasibility(viewRow(start)).state).toBe("expired");
    expect(listRowFeasibility(viewRow(start, `${TODAY}T06:00:00Z`))).toEqual({
      state: "closed",
      validUntil: addDays(start, 30),
      daysLeft: null,
    });
    expect(listRowFeasibility(viewRow(start, null, { cancellation: "cancelled" }))).toMatchObject({
      state: "closed",
      daysLeft: null,
    });
  });

  it("is closed for a cancelled row even when a stale days-left is still present", () => {
    const row: FeasibilityColumns = {
      ...viewRow(addDays(TODAY, -25)),
      cancellation: "cancelled",
    };
    expect(row.feasibility_days_left).toBe(5);
    expect(listRowFeasibility(row)).toMatchObject({ state: "closed", daysLeft: null });
  });

  it("is not_set without a feasibility date", () => {
    expect(listRowFeasibility(viewRow(null))).toEqual({
      state: "not_set",
      validUntil: null,
      daysLeft: null,
    });
    expect(listRowFeasibility(viewRow(null, `${TODAY}T05:00:00Z`)).state).toBe("not_set");
    expect(
      listRowFeasibility(viewRow(null, null, { cancellation: "cancelled" })).state,
    ).toBe("not_set");
    expect(listRowFeasibility(viewRow(null, null, { plan: "custom" })).state).toBe("not_set");
  });
});

describe("matchesFeasibilityFilter", () => {
  const expiring = viewRow(addDays(TODAY, -25)); // 5 days left
  const expired = viewRow(addDays(TODAY, -40)); // 10 days past the deadline
  const onTrack = viewRow(addDays(TODAY, -10)); // 20 days left
  const notSet = viewRow(null);

  it("selects the last ten days before the deadline, the deadline day included", () => {
    expect(matchesFeasibilityFilter(expiring, "expiring")).toBe(true);
    expect(matchesFeasibilityFilter(onTrack, "expiring")).toBe(false);
    expect(matchesFeasibilityFilter(expired, "expiring")).toBe(false);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -19)), "expiring")).toBe(false);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -20)), "expiring")).toBe(true);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -30)), "expiring")).toBe(true);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -31)), "expiring")).toBe(false);
  });

  it("selects live projects past the deadline as expired, from the day after it", () => {
    expect(matchesFeasibilityFilter(expired, "expired")).toBe(true);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -31)), "expired")).toBe(true);
    expect(matchesFeasibilityFilter(viewRow(addDays(TODAY, -30)), "expired")).toBe(false);
    for (const row of [expiring, onTrack, notSet]) {
      expect(matchesFeasibilityFilter(row, "expired")).toBe(false);
    }
  });

  it("never selects a commissioned or cancelled project as expired, however late", () => {
    for (const row of [
      viewRow(addDays(TODAY, -90), `${TODAY}T06:00:00Z`),
      viewRow(addDays(TODAY, -90), null, { cancellation: "refunded" }),
      viewRow(addDays(TODAY, -90), null, { cancellation: "cancelled" }),
      // A row that still carries the days-left it had before it was cancelled.
      { ...viewRow(addDays(TODAY, -90)), cancellation: "cancelled" as const },
    ]) {
      expect(matchesFeasibilityFilter(row, "expired")).toBe(false);
    }
  });

  it("no longer knows the old 'extended' filter (an old link is ignored)", () => {
    expect(isFeasibilityFilter("extended")).toBe(false);
    expect(FEASIBILITY_FILTERS).toEqual(["expiring", "expired", "not_set"]);
  });

  it("selects active projects with no date", () => {
    expect(matchesFeasibilityFilter(notSet, "not_set")).toBe(true);
    expect(matchesFeasibilityFilter(onTrack, "not_set")).toBe(false);
  });

  it("never selects a cancelled or refunded project as expiring or missing its date", () => {
    for (const cancellation of ["cancelled", "refunded"] as const) {
      const expiringButCancelled = viewRow(addDays(TODAY, -25), null, { cancellation });
      expect(matchesFeasibilityFilter(expiringButCancelled, "expiring")).toBe(false);
      // …even a row that still carries the days-left it had before.
      expect(
        matchesFeasibilityFilter(
          { ...viewRow(addDays(TODAY, -25)), cancellation },
          "expiring",
        ),
      ).toBe(false);
      expect(
        matchesFeasibilityFilter(viewRow(null, null, { cancellation }), "not_set"),
      ).toBe(false);
    }
  });

  it("does not miss a feasibility date on a custom plan, which has none", () => {
    expect(matchesFeasibilityFilter(viewRow(null, null, { plan: "custom" }), "not_set")).toBe(
      false,
    );
    expect(matchesFeasibilityFilter(viewRow(null, null, { plan: "solar" }), "not_set")).toBe(true);
  });

  it("never selects a commissioned project — its deadline no longer counts", () => {
    const done = viewRow(addDays(TODAY, -20), `${addDays(TODAY, -1)}T06:00:00Z`);
    const doneLate = viewRow(addDays(TODAY, -60), `${addDays(TODAY, -1)}T06:00:00Z`);
    const doneNoDate = viewRow(null, `${TODAY}T06:00:00Z`);
    for (const filter of FEASIBILITY_FILTERS) {
      expect(matchesFeasibilityFilter(done, filter)).toBe(false);
      expect(matchesFeasibilityFilter(doneLate, filter)).toBe(false);
      expect(matchesFeasibilityFilter(doneNoDate, filter)).toBe(false);
    }
  });

  it("agrees with the badge for every expiring and expired row", () => {
    for (let offset = -100; offset <= 10; offset++) {
      const row = viewRow(addDays(TODAY, offset));
      for (const state of ["expiring", "expired"] as const) {
        expect(matchesFeasibilityFilter(row, state)).toBe(listRowFeasibility(row).state === state);
      }
    }
  });
});

describe("filter guards", () => {
  it("accept only the shared URL values", () => {
    expect(isFeasibilityFilter("expiring")).toBe(true);
    expect(isFeasibilityFilter("soon")).toBe(false);
    expect(isFeasibilityFilter(undefined)).toBe(false);
    expect(isIncentiveFilter("paid")).toBe(true);
    expect(isIncentiveFilter("partly_paid")).toBe(true);
    expect(isIncentiveFilter("all")).toBe(false);
    expect(isProjectStatusFilter("payment_pending")).toBe(true);
    expect(isProjectStatusFilter("")).toBe(false);
  });

  it("know the cancelled, refunded and closed statuses", () => {
    for (const status of ["cancelled", "refunded", "closed"]) {
      expect(isProjectStatusFilter(status)).toBe(true);
    }
    expect(isProjectStatusFilter("canceled")).toBe(false);
  });

  it("know the two plans", () => {
    expect(isPlanFilter("solar")).toBe(true);
    expect(isPlanFilter("custom")).toBe(true);
    expect(isPlanFilter("all")).toBe(false);
    expect(isPlanFilter(null)).toBe(false);
    expect([...PLAN_FILTERS]).toEqual([...PLAN_TYPES]);
  });

  it("read `plan`, `documents` and `payment` from the URL with the other list filters", () => {
    expect(PROJECT_LIST_FILTER_KEYS).toEqual([
      "status",
      "stage",
      "coordinator",
      "financing",
      "feasibility",
      "incentive",
      "plan",
      "documents",
      "payment",
    ]);
  });

  it("know the payment filter, worded as on the work-orders list", () => {
    expect([...PROJECT_PAYMENT_FILTERS]).toEqual(["pending", "settled"]);
    expect(PROJECT_PAYMENT_FILTER_LABELS).toEqual({
      pending: "Balance outstanding",
      settled: "Paid in full",
    });
    expect(isProjectPaymentFilter("pending")).toBe(true);
    expect(isProjectPaymentFilter("settled")).toBe(true);
    for (const value of ["all", "overdue", "", null, undefined]) {
      expect(isProjectPaymentFilter(value)).toBe(false);
    }
  });

  it("know the documents filter (the dashboard's ?documents=pending)", () => {
    expect([...DOCUMENTS_FILTERS]).toEqual(["pending"]);
    expect(DOCUMENTS_FILTER_LABELS).toEqual({ pending: "Documents to hand over" });
    expect(isDocumentsFilter("pending")).toBe(true);
    for (const value of ["all", "handed_over", "", null, undefined]) {
      expect(isDocumentsFilter(value)).toBe(false);
    }
  });
});

describe("matchesProjectPayment", () => {
  const sale = { total_cost: 300000, advance_amount: 25000, payments_total: 100000 };

  it("outstanding: a live balance above zero, at any stage", () => {
    expect(matchesProjectPayment({ ...sale, cancellation: null }, "pending")).toBe(true);
    expect(matchesProjectPayment({ ...sale, cancellation: null }, "settled")).toBe(false);
  });

  it("a cancelled or refunded project owes nothing", () => {
    expect(matchesProjectPayment({ ...sale, cancellation: "cancelled" }, "pending")).toBe(false);
    expect(matchesProjectPayment({ ...sale, cancellation: "refunded" }, "pending")).toBe(false);
  });

  it("uses the app's balance: refunds raise it, write-offs lower it, KSEB fees never count", () => {
    const paid = { total_cost: 100000, advance_amount: 20000, payments_total: 80000 };
    expect(matchesProjectPayment({ ...paid, cancellation: null }, "settled")).toBe(true);
    expect(
      matchesProjectPayment({ ...paid, refunded_total: 1, cancellation: null }, "pending"),
    ).toBe(true);
    expect(
      matchesProjectPayment(
        { ...sale, written_off_total: 175000, cancellation: null },
        "settled",
      ),
    ).toBe(true);
  });

  it("an overpaid project is settled, never outstanding", () => {
    const over = { total_cost: 100000, advance_amount: 20000, payments_total: 90000 };
    expect(matchesProjectPayment({ ...over, cancellation: null }, "pending")).toBe(false);
    expect(matchesProjectPayment({ ...over, cancellation: null }, "settled")).toBe(true);
  });
});

describe("matchesDocumentsFilter", () => {
  it("is the view's documents_pending flag, a null read as no", () => {
    expect(matchesDocumentsFilter({ documents_pending: true }, "pending")).toBe(true);
    expect(matchesDocumentsFilter({ documents_pending: false }, "pending")).toBe(false);
    expect(matchesDocumentsFilter({ documents_pending: null }, "pending")).toBe(false);
  });

  it("leaves out a plant handed over before the app tracked handovers, as the view does", () => {
    // Commissioned and fully paid with no day recorded: the view says not pending.
    const flagged: Pick<
      ProjectListRow,
      "documents_pending" | "documents_handed_over_on" | "documents_handed_over_before_tracking"
    > = {
      documents_handed_over_on: null,
      documents_handed_over_before_tracking: true,
      documents_pending: false,
    };
    expect(matchesDocumentsFilter(flagged, "pending")).toBe(false);
    // Undone by the office: due again.
    const undone: typeof flagged = {
      ...flagged,
      documents_handed_over_before_tracking: false,
      documents_pending: true,
    };
    expect(matchesDocumentsFilter(undone, "pending")).toBe(true);
  });
});

describe("PROJECT_STATUS_FILTERS", () => {
  it("is every state a project can be filtered by, each with its label", () => {
    expect([...PROJECT_STATUS_FILTERS]).toEqual([
      "active",
      "completed",
      "payment_pending",
      "cancelled",
      "refunded",
      "closed",
    ]);
    expect(PROJECT_STATUS_FILTER_LABELS).toEqual({
      active: "Active",
      completed: "Commissioned",
      payment_pending: "Commissioned · payment pending",
      cancelled: "Cancelled",
      refunded: "Refunded",
      closed: "Cancelled or refunded",
    });
  });
});

describe("PROJECT_SORT_COLUMNS", () => {
  it("sorts by the sale's incentive total, not the old single-incentive column", () => {
    expect(PROJECT_SORT_COLUMNS).toContain("incentive_total");
    expect(PROJECT_SORT_COLUMNS).not.toContain("coordinator_incentive");
  });

  it("is the set the list's sortable columns send", () => {
    expect([...PROJECT_SORT_COLUMNS]).toEqual([
      "created_at",
      "client_name",
      "coordinator_name",
      "current_stage",
      "balance_due",
      "feasibility_days_left",
      "incentive_total",
      "days_in_stage",
    ]);
  });

  it("accepts only those columns from the URL", () => {
    for (const column of PROJECT_SORT_COLUMNS) expect(isProjectSortColumn(column)).toBe(true);
    for (const value of ["coordinator_incentive", "id; drop table", "", null, undefined]) {
      expect(isProjectSortColumn(value)).toBe(false);
    }
  });
});

describe("matchesProjectStatus", () => {
  type Row = Pick<ProjectListRow, "is_completed" | "payment_pending" | "cancellation">;
  const live: Row = { is_completed: false, payment_pending: false, cancellation: null };
  const commissioned: Row = { is_completed: true, payment_pending: false, cancellation: null };
  const unpaid: Row = { is_completed: true, payment_pending: true, cancellation: null };
  const cancelled: Row = { is_completed: false, payment_pending: false, cancellation: "cancelled" };
  const refunded: Row = { is_completed: false, payment_pending: false, cancellation: "refunded" };
  // Commissioned, then refunded: leaves both the commissioned count and pending payments.
  const commissionedThenRefunded: Row = {
    is_completed: true,
    payment_pending: false,
    cancellation: "refunded",
  };

  const selected = (row: Row) =>
    PROJECT_STATUS_FILTERS.filter((filter) => matchesProjectStatus(row, filter));

  it("puts each kind of project in exactly the filters it belongs to", () => {
    expect(selected(live)).toEqual(["active"]);
    expect(selected(commissioned)).toEqual(["completed"]);
    expect(selected(unpaid)).toEqual(["completed", "payment_pending"]);
    expect(selected(cancelled)).toEqual(["cancelled", "closed"]);
    expect(selected(refunded)).toEqual(["refunded", "closed"]);
    expect(selected(commissionedThenRefunded)).toEqual(["refunded", "closed"]);
  });

  it("keeps cancelled and refunded projects out of active and commissioned", () => {
    for (const row of [cancelled, refunded, commissionedThenRefunded]) {
      expect(matchesProjectStatus(row, "active")).toBe(false);
      expect(matchesProjectStatus(row, "completed")).toBe(false);
    }
  });

  it("never lists a cancelled project as payment pending, whatever the view said", () => {
    expect(
      matchesProjectStatus({ ...cancelled, payment_pending: true }, "payment_pending"),
    ).toBe(false);
  });

  it("treats a null payment_pending as not pending", () => {
    expect(matchesProjectStatus({ ...commissioned, payment_pending: null }, "payment_pending")).toBe(
      false,
    );
  });
});

describe("matchesCoordinator", () => {
  it("matches any member of the sale", () => {
    const row = { coordinator_ids: ["rahul", "priya"] };
    expect(matchesCoordinator(row, "rahul")).toBe(true);
    expect(matchesCoordinator(row, "priya")).toBe(true);
    expect(matchesCoordinator(row, "arun")).toBe(false);
  });

  it("matches nobody on a row with no team", () => {
    expect(matchesCoordinator({ coordinator_ids: [] }, "rahul")).toBe(false);
    expect(matchesCoordinator({ coordinator_ids: null }, "rahul")).toBe(false);
  });
});

describe("incentive states", () => {
  it("labels the partly paid state in blue between pending and paid", () => {
    expect(INCENTIVE_STATE.partly_paid).toEqual({
      label: "Partly paid",
      badgeClass: expect.stringContaining("blue"),
    });
    expect(Object.keys(INCENTIVE_STATE)).toEqual(["unset", "pending", "partly_paid", "paid"]);
  });

  it("says 'Nothing owed' for an incentive agreed at zero, and the state's label otherwise", () => {
    expect(incentiveStateLabel("paid", 0)).toBe("Nothing owed");
    expect(incentiveStateLabel("paid", "0.00")).toBe("Nothing owed");
    expect(incentiveStateLabel("paid", 6000)).toBe("Paid");
    expect(incentiveStateLabel("paid", null)).toBe("Paid");
    expect(incentiveStateLabel("pending", 0)).toBe("Pending");
    expect(incentiveStateLabel("unset", null)).toBe("Not set");
    expect(incentiveStateLabel("partly_paid", 6000)).toBe("Partly paid");
  });

  it("offers the three filters the dashboard and the list agree on", () => {
    expect([...INCENTIVE_FILTERS]).toEqual(["pending", "partly_paid", "paid"]);
    expect(Object.keys(INCENTIVE_FILTER_LABELS)).toEqual([...INCENTIVE_FILTERS]);
  });
});

describe("saleIncentiveState", () => {
  const state = (
    incentive_count: number,
    incentive_unpaid_count: number,
    incentive_paid: number,
  ) => saleIncentiveState({ incentive_count, incentive_unpaid_count, incentive_paid });

  it("is not set when nobody has an incentive", () => {
    expect(state(0, 0, 0)).toBe("unset");
  });

  it("is pending while no money has been paid, however many people are owed", () => {
    expect(state(1, 1, 0)).toBe("pending");
    expect(state(3, 3, 0)).toBe("pending");
  });

  it("is partly paid once any instalment is in and something is still to pay", () => {
    // One person, part of their incentive paid: the case the old per-person rule missed.
    expect(state(1, 1, 4000)).toBe("partly_paid");
    // Everyone still owed, but both have had instalments.
    expect(state(2, 2, 3000)).toBe("partly_paid");
    // One of two paid in full.
    expect(state(2, 1, 6000)).toBe("partly_paid");
    expect(state(3, 2, 100)).toBe("partly_paid");
  });

  it("is paid when nobody is owed anything", () => {
    expect(state(1, 0, 6000)).toBe("paid");
    expect(state(3, 0, 18000)).toBe("paid");
  });

  it("is paid for an incentive agreed at zero: there is nothing to pay", () => {
    expect(state(1, 0, 0)).toBe("paid");
  });

  it("coerces counts and money that arrive as strings or are missing", () => {
    const row = {
      incentive_count: "2",
      incentive_unpaid_count: "1",
      incentive_paid: "6000.00",
    } as unknown as Parameters<typeof saleIncentiveState>[0];
    expect(saleIncentiveState(row)).toBe("partly_paid");
    const blank = {} as Parameters<typeof saleIncentiveState>[0];
    expect(saleIncentiveState(blank)).toBe("unset");
  });
});

describe("matchesSaleIncentiveFilter", () => {
  type Row = Parameters<typeof matchesSaleIncentiveFilter>[0];
  const none: Row = {
    incentive_count: 0,
    incentive_unpaid_count: 0,
    incentive_paid: 0,
    incentive_unpaid_coordinator_ids: [],
    incentive_paid_coordinator_ids: [],
  };
  const allUnpaid: Row = {
    incentive_count: 2,
    incentive_unpaid_count: 2,
    incentive_paid: 0,
    incentive_unpaid_coordinator_ids: ["rahul", "priya"],
    incentive_paid_coordinator_ids: [],
  };
  // Rahul is paid in full, Priya not at all.
  const partly: Row = {
    incentive_count: 2,
    incentive_unpaid_count: 1,
    incentive_paid: 6000,
    incentive_unpaid_coordinator_ids: ["priya"],
    incentive_paid_coordinator_ids: ["rahul"],
  };
  // Both are owed the rest of what they agreed: instalments are in on each.
  const bothPart: Row = {
    incentive_count: 2,
    incentive_unpaid_count: 2,
    incentive_paid: 5000,
    incentive_unpaid_coordinator_ids: ["rahul", "priya"],
    incentive_paid_coordinator_ids: [],
  };
  const allPaid: Row = {
    incentive_count: 2,
    incentive_unpaid_count: 0,
    incentive_paid: 9000,
    incentive_unpaid_coordinator_ids: [],
    incentive_paid_coordinator_ids: ["rahul", "priya"],
  };

  describe("on the whole sale", () => {
    it("pending is any unpaid incentive — a partly paid sale still has one", () => {
      expect(matchesSaleIncentiveFilter(allUnpaid, "pending")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "pending")).toBe(true);
      expect(matchesSaleIncentiveFilter(bothPart, "pending")).toBe(true);
      expect(matchesSaleIncentiveFilter(allPaid, "pending")).toBe(false);
      expect(matchesSaleIncentiveFilter(none, "pending")).toBe(false);
    });

    it("partly paid needs money paid and something still to pay", () => {
      expect(matchesSaleIncentiveFilter(partly, "partly_paid")).toBe(true);
      expect(matchesSaleIncentiveFilter(bothPart, "partly_paid")).toBe(true);
      expect(matchesSaleIncentiveFilter(allUnpaid, "partly_paid")).toBe(false);
      expect(matchesSaleIncentiveFilter(allPaid, "partly_paid")).toBe(false);
      expect(matchesSaleIncentiveFilter(none, "partly_paid")).toBe(false);
    });

    it("paid needs an incentive set and none unpaid", () => {
      expect(matchesSaleIncentiveFilter(allPaid, "paid")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "paid")).toBe(false);
      expect(matchesSaleIncentiveFilter(bothPart, "paid")).toBe(false);
      expect(matchesSaleIncentiveFilter(allUnpaid, "paid")).toBe(false);
      expect(matchesSaleIncentiveFilter(none, "paid")).toBe(false);
    });

    it("treats a blank or null coordinator as the whole sale", () => {
      expect(matchesSaleIncentiveFilter(partly, "pending", null)).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "pending", "")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "paid", undefined)).toBe(false);
    });
  });

  describe("narrowed to one coordinator", () => {
    it("pending is that person's own unpaid incentive", () => {
      expect(matchesSaleIncentiveFilter(partly, "pending", "priya")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "pending", "rahul")).toBe(false);
      expect(matchesSaleIncentiveFilter(allUnpaid, "pending", "rahul")).toBe(true);
    });

    it("paid is that person's own paid incentive", () => {
      expect(matchesSaleIncentiveFilter(partly, "paid", "rahul")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "paid", "priya")).toBe(false);
      expect(matchesSaleIncentiveFilter(allPaid, "paid", "priya")).toBe(true);
    });

    it("partly paid is: that person is still owed, and money has been paid on the sale", () => {
      expect(matchesSaleIncentiveFilter(bothPart, "partly_paid", "rahul")).toBe(true);
      expect(matchesSaleIncentiveFilter(bothPart, "partly_paid", "priya")).toBe(true);
      // Priya is owed on the sale where Rahul was paid; Rahul is not owed.
      expect(matchesSaleIncentiveFilter(partly, "partly_paid", "priya")).toBe(true);
      expect(matchesSaleIncentiveFilter(partly, "partly_paid", "rahul")).toBe(false);
      // Nothing has been paid yet.
      expect(matchesSaleIncentiveFilter(allUnpaid, "partly_paid", "rahul")).toBe(false);
    });

    it("matches nothing for someone with no incentive on the sale", () => {
      for (const filter of INCENTIVE_FILTERS) {
        expect(matchesSaleIncentiveFilter(partly, filter, "arun")).toBe(false);
        expect(matchesSaleIncentiveFilter(none, filter, "rahul")).toBe(false);
      }
    });
  });

  it("agrees with saleIncentiveState for the whole-sale filters", () => {
    for (const row of [none, allUnpaid, partly, bothPart, allPaid]) {
      const s = saleIncentiveState(row);
      expect(matchesSaleIncentiveFilter(row, "pending")).toBe(s === "pending" || s === "partly_paid");
      expect(matchesSaleIncentiveFilter(row, "partly_paid")).toBe(s === "partly_paid");
      expect(matchesSaleIncentiveFilter(row, "paid")).toBe(s === "paid");
    }
  });
});

describe("listRowProgress", () => {
  it("uses the view's counts", () => {
    expect(listRowProgress({ milestones_done: 3, milestones_total: 9 })).toEqual({
      done: 3,
      total: 9,
      pct: 33,
    });
  });

  it("falls back to the eight standard stages when the count is missing", () => {
    expect(listRowProgress({ milestones_done: 0, milestones_total: 0 })).toEqual({
      done: 0,
      total: 8,
      pct: 0,
    });
  });

  it("coerces bigint counts that arrive as strings, and never exceeds 100%", () => {
    const row = { milestones_done: "12", milestones_total: "9" } as unknown as {
      milestones_done: number;
      milestones_total: number;
    };
    expect(listRowProgress(row)).toEqual({ done: 9, total: 9, pct: 100 });
  });
});

describe("BOARD_COLUMNS", () => {
  it("names each column once, every one of them a column of the view", () => {
    expect(new Set(BOARD_COLUMNS).size).toBe(BOARD_COLUMNS.length);
    const viewColumns = Object.keys(projectListRow());
    for (const column of BOARD_COLUMNS) expect(viewColumns).toContain(column);
    expect(BOARD_SELECT).toBe(BOARD_COLUMNS.join(", "));
  });

  it("holds what the search, the filters and the payment badge read", () => {
    const needed = [
      ...PROJECT_SEARCH.text,
      PROJECT_SEARCH.consumer,
      PROJECT_SEARCH.phone,
      // matchesProjectStatus, matchesCoordinator, FeasibilityColumns.
      "is_completed",
      "payment_pending",
      "cancellation",
      "coordinator_ids",
      "feasibility_date",
      "feasibility_valid_until",
      "feasibility_days_left",
      "plan_type",
      // PaymentSource: optional fields, so typecheck alone would not miss one.
      "total_cost",
      "advance_amount",
      "payments_total",
      "refunded_total",
      "written_off_total",
    ];
    for (const column of needed) expect(BOARD_COLUMNS).toContain(column);
  });

  it("leaves out what the board never shows", () => {
    for (const column of [
      "cancellation_remarks",
      "cancelled_on",
      "kseb_section",
      "balance_due",
      "documents_pending",
      "incentive_unpaid_coordinator_ids",
      "incentive_paid_coordinator_ids",
      "coordinator_incentive",
    ]) {
      expect(BOARD_COLUMNS).not.toContain(column);
    }
  });
});

describe("laneCards", () => {
  const lane = (n: number) => Array.from({ length: n }, (_, i) => i);

  it(`draws a lane of up to ${BOARD_LANE_CAP} whole`, () => {
    expect(laneCards(lane(3), false)).toEqual({ shown: lane(3), hidden: 0 });
    expect(laneCards(lane(BOARD_LANE_CAP), false)).toEqual({
      shown: lane(BOARD_LANE_CAP),
      hidden: 0,
    });
    expect(laneCards([], false)).toEqual({ shown: [], hidden: 0 });
  });

  it("draws the first cards of a longer lane, and says how many are left", () => {
    const { shown, hidden } = laneCards(lane(325), false);
    expect(shown).toEqual(lane(BOARD_LANE_CAP));
    expect(hidden).toBe(325 - BOARD_LANE_CAP);
    expect(laneCards(lane(BOARD_LANE_CAP + 1), false).hidden).toBe(1);
  });

  it("draws every card once asked to", () => {
    expect(laneCards(lane(325), true)).toEqual({ shown: lane(325), hidden: 0 });
  });

  it("takes another cap", () => {
    expect(laneCards(lane(5), false, 2)).toEqual({ shown: [0, 1], hidden: 3 });
  });
});

describe("the board's filters in the address", () => {
  const COORDINATORS = ["c1", "c2"];
  const from = (query: string, ids: readonly string[] = COORDINATORS) =>
    boardFiltersFrom(new URLSearchParams(query), ids);

  it("opens on active projects of everyone, with no search", () => {
    expect(from("")).toEqual(BOARD_DEFAULT_FILTERS);
    expect(BOARD_DEFAULT_FILTERS).toEqual({
      status: "active",
      feasibility: BOARD_ALL,
      coordinator: BOARD_ALL,
      q: "",
    });
    expect(boardFiltersFrom(null, COORDINATORS)).toEqual(BOARD_DEFAULT_FILTERS);
  });

  it("reads every status the board offers, all projects included", () => {
    for (const status of [...PROJECT_STATUS_FILTERS, BOARD_ALL]) {
      expect(from(`status=${status}`).status).toBe(status);
    }
  });

  it("reads the feasibility, coordinator and search", () => {
    expect(from("feasibility=expired&coordinator=c2&q=11456%207890")).toEqual({
      status: "active",
      feasibility: "expired",
      coordinator: "c2",
      q: "11456 7890",
    });
  });

  it("reads an unknown value as the default, like the list", () => {
    expect(from("status=extended&feasibility=extended&coordinator=someone-else")).toEqual(
      BOARD_DEFAULT_FILTERS,
    );
  });

  it("takes a coordinator only from the office's options: a coordinator's board is their own", () => {
    expect(from("coordinator=c1", []).coordinator).toBe(BOARD_ALL);
  });

  it("keeps the defaults out of the address", () => {
    expect(
      boardFilterParams({ status: "active", feasibility: BOARD_ALL, coordinator: BOARD_ALL, q: "  " }),
    ).toEqual({ status: null, feasibility: null, coordinator: null, q: null });
  });

  it("writes only what changed, under the list's names", () => {
    expect(boardFilterParams({ status: BOARD_ALL })).toEqual({ status: BOARD_ALL });
    expect(boardFilterParams({ status: "refunded" })).toEqual({ status: "refunded" });
    expect(boardFilterParams({ feasibility: "expiring" })).toEqual({ feasibility: "expiring" });
    expect(boardFilterParams({ coordinator: "c1" })).toEqual({ coordinator: "c1" });
    expect(boardFilterParams({ q: " Anand " })).toEqual({ q: "Anand" });
    for (const key of Object.keys(boardFilterParams({ status: "closed", q: "x" }))) {
      expect(PROJECT_LIST_FILTER_KEYS.includes(key) || key === "q").toBe(true);
    }
  });

  it("reads back what it wrote", () => {
    const filters = { status: "closed", feasibility: "not_set", coordinator: "c1", q: "Anand" } as const;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(boardFilterParams(filters))) {
      if (value) params.set(key, value);
    }
    expect(boardFiltersFrom(params, COORDINATORS)).toEqual(filters);
  });
});
