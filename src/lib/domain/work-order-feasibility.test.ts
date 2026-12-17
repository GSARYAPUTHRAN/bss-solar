import { describe, expect, it } from "vitest";
import { formatDate } from "@/lib/format";
import { addDays } from "./dates";
import { feasibilityStatus } from "./kseb";
import {
  FEASIBILITY_LOCKED_ERROR,
  approvalMessage,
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
  const BASE = "Work order approved — project created.";

  it("says the feasibility steps are done when the plant starts at material dispatch", () => {
    const message = approvalMessage({
      planType: "solar",
      feasibilityDate: "2026-12-01",
      stage: "material_dispatch",
    });
    expect(message).toBe(
      `${BASE} The survey, KSEB registration and feasibility steps are marked done (${formatDate("2026-12-01")}); it starts at material dispatch.`,
    );
  });

  it("claims nothing it cannot see happened", () => {
    // No date; a custom plan; the project not at material dispatch (the app's
    // fallback insert, or a repeated press).
    expect(approvalMessage({ planType: "solar", feasibilityDate: null, stage: "site_feasibility_survey" })).toBe(BASE);
    expect(approvalMessage({ planType: "custom", feasibilityDate: null, stage: "plant_commissioning" })).toBe(BASE);
    expect(
      approvalMessage({ planType: "solar", feasibilityDate: "2026-12-01", stage: "site_feasibility_survey" }),
    ).toBe(BASE);
    expect(approvalMessage({ planType: "solar", feasibilityDate: "2026-12-01", stage: null })).toBe(BASE);
  });
});
