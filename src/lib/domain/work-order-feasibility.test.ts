import { describe, expect, it } from "vitest";
import { addDays } from "./dates";
import { feasibilityStatus } from "./kseb";
import {
  FEASIBILITY_LOCKED_ERROR,
  approvalBlockedMessage,
  approvalMessage,
  approvalMissing,
  siteSurveyLocked,
  feasibilityDateLocked,
  workOrderFeasibility,
  workOrderListFeasibility,
} from "./work-order-feasibility";
import type { UserRole, WorkOrderStatus } from "@/lib/types";

const TODAY = "2026-12-17";
const LIVE = { is_completed: false, cancellation: null };

describe("feasibilityDateLocked", () => {
  const order = (status: WorkOrderStatus, feasibility_date: string | null = "2026-12-01") => ({
    status,
    feasibility_date,
  });

  it("locks a coordinator out of a date the office has reviewed", () => {
    expect(feasibilityDateLocked("coordinator", order("approved"))).toBe(true);
    expect(feasibilityDateLocked("coordinator", order("rejected"))).toBe(true);
  });

  it("leaves it open while the order is pending, or when no date is set yet", () => {
    expect(feasibilityDateLocked("coordinator", order("pending"))).toBe(false);
    expect(feasibilityDateLocked("coordinator", order("approved", null))).toBe(false);
  });

  it.each<UserRole>(["admin", "superadmin"])("never locks the office (%s)", (role) => {
    for (const status of ["pending", "approved", "rejected"] as const) {
      expect(feasibilityDateLocked(role, order(status))).toBe(false);
    }
  });

  it("tells the coordinator who can change it", () => {
    expect(FEASIBILITY_LOCKED_ERROR).toBe("Ask the office to correct the feasibility date.");
  });
});

describe("workOrderFeasibility", () => {
  const date = addDays(TODAY, -25); // deadline in 5 days

  it("runs before approval: a pending order counts down like a project", () => {
    expect(workOrderFeasibility({ status: "pending", feasibility_date: date }, TODAY)).toEqual(
      feasibilityStatus({ feasibilityDate: date, today: TODAY }),
    );
    expect(
      workOrderFeasibility({ status: "pending", feasibility_date: date }, TODAY),
    ).toMatchObject({ state: "expiring", daysLeft: 5, validUntil: addDays(TODAY, 5) });
  });

  it("goes negative once a pending order is past its deadline", () => {
    expect(
      workOrderFeasibility({ status: "pending", feasibility_date: addDays(TODAY, -32) }, TODAY),
    ).toMatchObject({ state: "expired", daysLeft: -2 });
  });

  it("runs for an approved order while its project is live", () => {
    expect(
      workOrderFeasibility({ status: "approved", feasibility_date: date, project: LIVE }, TODAY),
    ).toMatchObject({ state: "expiring", daysLeft: 5 });
  });

  it("stops once the plant is commissioned or the project cancelled or refunded", () => {
    for (const project of [
      { is_completed: true, cancellation: null },
      { is_completed: false, cancellation: "cancelled" as const },
      { is_completed: false, cancellation: "refunded" as const },
    ]) {
      expect(
        workOrderFeasibility({ status: "approved", feasibility_date: date, project }, TODAY),
      ).toEqual({ state: "closed", validUntil: addDays(date, 30), daysLeft: null });
    }
  });

  it("has no running clock on a rejected order", () => {
    expect(
      workOrderFeasibility({ status: "rejected", feasibility_date: date }, TODAY),
    ).toMatchObject({ state: "closed", daysLeft: null });
  });

  it("is not set without a date", () => {
    expect(workOrderFeasibility({ status: "pending", feasibility_date: null }, TODAY)).toEqual({
      state: "not_set",
      validUntil: null,
      daysLeft: null,
    });
  });
});

describe("workOrderListFeasibility", () => {
  it("classifies the view's days left, the deadline from the date", () => {
    expect(
      workOrderListFeasibility({ feasibility_date: "2026-12-01", feasibility_days_left: 14 }),
    ).toEqual({ state: "on_track", validUntil: "2026-12-31", daysLeft: 14 });
    expect(
      workOrderListFeasibility({ feasibility_date: "2026-11-20", feasibility_days_left: 3 }),
    ).toMatchObject({ state: "expiring", daysLeft: 3 });
    expect(
      workOrderListFeasibility({ feasibility_date: "2026-11-01", feasibility_days_left: -16 }),
    ).toMatchObject({ state: "expired", daysLeft: -16 });
  });

  it("is closed when the view says the clock does not run", () => {
    expect(
      workOrderListFeasibility({ feasibility_date: "2026-11-01", feasibility_days_left: null }),
    ).toEqual({ state: "closed", validUntil: "2026-12-01", daysLeft: null });
  });

  it("is not set without a date", () => {
    expect(
      workOrderListFeasibility({ feasibility_date: null, feasibility_days_left: null }),
    ).toEqual({ state: "not_set", validUntil: null, daysLeft: null });
  });
});

describe("approvalMessage", () => {
  it("says only what is certain: approval creates the project, and no step is auto-completed", () => {
    expect(approvalMessage()).toBe("Work order approved — project created.");
  });
});

describe("approvalMissing — a solar sale needs both dates before approval", () => {
  const solar = { plan_type: "solar", site_survey_on: "2026-12-01", feasibility_date: "2026-12-05" } as const;

  it("nothing is missing when both are recorded", () => {
    expect(approvalMissing(solar)).toEqual([]);
    expect(approvalBlockedMessage(approvalMissing(solar))).toBeNull();
  });

  it("names exactly what is missing", () => {
    expect(approvalMissing({ ...solar, site_survey_on: null })).toEqual(["site_survey"]);
    expect(approvalMissing({ ...solar, feasibility_date: null })).toEqual(["feasibility"]);
    expect(approvalMissing({ ...solar, site_survey_on: undefined, feasibility_date: null })).toEqual([
      "site_survey",
      "feasibility",
    ]);
  });

  it("explains it in the office's words", () => {
    expect(approvalBlockedMessage(["site_survey", "feasibility"])).toBe(
      "Record the site survey date and the KSEB feasibility date before approving this work order.",
    );
    expect(approvalBlockedMessage(["feasibility"])).toBe(
      "Record the KSEB feasibility date before approving this work order.",
    );
  });

  it("a custom plan needs neither", () => {
    expect(approvalMissing({ plan_type: "custom", site_survey_on: null, feasibility_date: null })).toEqual([]);
  });
});

describe("siteSurveyLocked — after approval only the office may correct the survey date", () => {
  it.each([
    ["coordinator", "pending", false],
    ["coordinator", "approved", true],
    ["coordinator", "rejected", true],
    ["admin", "approved", false],
    ["superadmin", "approved", false],
  ] as const)("%s on a %s order: locked is %s", (role, status, locked) => {
    expect(siteSurveyLocked(role, { status })).toBe(locked);
  });
});
