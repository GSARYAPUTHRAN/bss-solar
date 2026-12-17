import { describe, it, expect } from "vitest";
import { addDays } from "./dates";
import {
  FEASIBILITY_WARNING_DAYS,
  KSEB_FEES,
  classifyFeasibility,
  customerKsebFees,
  feasibilityDeadline,
  feasibilityStatus,
  registrationFee,
} from "./kseb";

const START = "2026-01-01";
/** The date `days` after the feasibility start. */
const day = (days: number) => addDays(START, days);

describe("KSEB_FEES", () => {
  it("encodes the charges agreed with BSS", () => {
    expect(KSEB_FEES).toEqual({
      feasibilityFee: 1000,
      feasibilityValidityDays: 30,
      registrationFeePerKw: 1000,
      gstRate: 0.18,
    });
    // Expiring = the last ten days before the deadline (SQL feasibility_warning_days()).
    expect(FEASIBILITY_WARNING_DAYS).toBe(10);
  });
});

describe("registrationFee", () => {
  it("charges ₹1,000 per kW plus 18% GST", () => {
    expect(registrationFee(3)).toEqual({ kw: 3, base: 3000, gst: 540, total: 3540 });
  });

  it("prices fractional capacities", () => {
    expect(registrationFee(3.5)).toEqual({ kw: 3.5, base: 3500, gst: 630, total: 4130 });
    expect(registrationFee(0.5)).toEqual({ kw: 0.5, base: 500, gst: 90, total: 590 });
  });

  it("absorbs binary noise to whole paise (2.07 × 1000 is 2069.9999… in floats)", () => {
    expect(registrationFee(2.07)).toEqual({ kw: 2.07, base: 2070, gst: 372.6, total: 2442.6 });
    expect(registrationFee(1.11)).toEqual({ kw: 1.11, base: 1110, gst: 199.8, total: 1309.8 });
    expect(registrationFee(0.33)).toEqual({ kw: 0.33, base: 330, gst: 59.4, total: 389.4 });
  });

  it("rounds GST to the paisa", () => {
    // 0.0025 kW → ₹2.50 base → GST ₹0.45.
    expect(registrationFee(0.0025)).toEqual({ kw: 0.0025, base: 2.5, gst: 0.45, total: 2.95 });
    // 1.23456 kW → ₹1,234.56 base → GST 222.2208 → ₹222.22.
    expect(registrationFee(1.23456)).toEqual({
      kw: 1.23456,
      base: 1234.56,
      gst: 222.22,
      total: 1456.78,
    });
  });

  it("accepts the numeric string PostgREST returns for plant_capacity_kw", () => {
    expect(registrationFee("5.00")).toEqual({ kw: 5, base: 5000, gst: 900, total: 5900 });
  });

  it.each([
    [0],
    [-3],
    ["0"],
    ["-3"],
    [""],
    ["   "],
    ["abc"],
    ["3kW"],
    [null],
    [undefined],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
  ])("is null when the capacity cannot be priced: %j", (kw) => {
    expect(registrationFee(kw)).toBeNull();
  });
});

describe("customerKsebFees", () => {
  it("adds the ₹1,000 feasibility fee to the registration", () => {
    expect(customerKsebFees(3)).toEqual({
      feasibility: 1000,
      registration: { kw: 3, base: 3000, gst: 540, total: 3540 },
      total: 4540,
    });
  });

  it("still states the feasibility fee when the capacity is unknown", () => {
    for (const kw of [null, undefined, 0, -1, "abc"]) {
      expect(customerKsebFees(kw)).toEqual({ feasibility: 1000, registration: null, total: null });
    }
  });

  it("keeps the total to the paisa", () => {
    expect(customerKsebFees(1.23456).total).toBe(2456.78);
    expect(customerKsebFees("2.07").total).toBe(3442.6);
  });
});

describe("feasibilityDeadline", () => {
  it("is the feasibility date + 30 days", () => {
    expect(feasibilityDeadline(START)).toBe("2026-01-31");
    expect(feasibilityDeadline("2026-12-20")).toBe("2027-01-19");
  });

  it("is calendar-aware across a leap February", () => {
    expect(feasibilityDeadline("2024-02-01")).toBe("2024-03-02");
    expect(feasibilityDeadline("2025-02-01")).toBe("2025-03-03");
  });

  it("throws on a malformed date", () => {
    expect(() => feasibilityDeadline("2026-02-30")).toThrow(RangeError);
  });
});

describe("feasibilityStatus — not set", () => {
  it.each([[null], [undefined], [""]])("is not_set for %j", (feasibilityDate) => {
    expect(feasibilityStatus({ feasibilityDate, today: "2026-10-10" })).toEqual({
      state: "not_set",
      validUntil: null,
      daysLeft: null,
    });
  });

  it("is not_set even for a commissioned project", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: null,
        completedAt: "2026-02-01T10:00:00Z",
        isCompleted: true,
        today: "2026-10-10",
      }).state,
    ).toBe("not_set");
  });
});

describe("feasibilityStatus — live project", () => {
  const at = (elapsed: number) =>
    feasibilityStatus({ feasibilityDate: START, today: day(elapsed) });

  it("is on_track on the feasibility day itself, with the full 30 days left", () => {
    expect(at(0)).toEqual({ state: "on_track", validUntil: "2026-01-31", daysLeft: 30 });
  });

  it("stays on_track while more than 10 days are left", () => {
    expect(at(19)).toEqual({ state: "on_track", validUntil: "2026-01-31", daysLeft: 11 });
  });

  it("is expiring with exactly 10 days left", () => {
    expect(at(20)).toEqual({
      state: "expiring",
      validUntil: "2026-01-31",
      daysLeft: FEASIBILITY_WARNING_DAYS,
    });
  });

  it("is expiring on the deadline day itself, with 0 days left", () => {
    expect(at(30)).toEqual({ state: "expiring", validUntil: "2026-01-31", daysLeft: 0 });
  });

  it("is expired the day after the deadline — KSEB does not renew it", () => {
    expect(at(31)).toEqual({ state: "expired", validUntil: "2026-01-31", daysLeft: -1 });
  });

  it("keeps the same deadline however long it runs, counting the days since it passed", () => {
    expect(at(61)).toEqual({ state: "expired", validUntil: "2026-01-31", daysLeft: -31 });
    expect(at(365)).toEqual({ state: "expired", validUntil: "2026-01-31", daysLeft: -335 });
  });

  it("keeps validUntil = date + 30 and daysLeft = deadline − today on every day", () => {
    for (let elapsed = -45; elapsed <= 400; elapsed++) {
      const s = at(elapsed);
      expect(s.validUntil).toBe(addDays(START, KSEB_FEES.feasibilityValidityDays));
      expect(s.daysLeft).toBe(KSEB_FEES.feasibilityValidityDays - elapsed);
      expect(s.state).toBe(
        s.daysLeft! < 0
          ? "expired"
          : s.daysLeft! <= FEASIBILITY_WARNING_DAYS
            ? "expiring"
            : "on_track",
      );
    }
  });

  it("treats a future feasibility date as on_track, counting to its own deadline", () => {
    // Dated 31 days after today: the deadline is 61 days away.
    expect(feasibilityStatus({ feasibilityDate: day(31), today: START })).toEqual({
      state: "on_track",
      validUntil: day(61),
      daysLeft: 61,
    });
  });

  it("does not treat an explicit isCompleted=false as closed", () => {
    expect(
      feasibilityStatus({ feasibilityDate: START, isCompleted: false, completedAt: null, today: day(5) })
        .state,
    ).toBe("on_track");
  });
});

describe("feasibilityStatus — commissioned", () => {
  it("is closed, with the deadline kept and no days left", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: START,
        completedAt: "2026-01-20T06:00:00Z",
        isCompleted: true,
        today: "2026-10-10",
      }),
    ).toEqual({ state: "closed", validUntil: "2026-01-31", daysLeft: null });
  });

  it("is closed rather than expiring inside the warning window", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: START,
        completedAt: "2026-01-29T06:00:00Z",
        isCompleted: true,
        today: day(29),
      }),
    ).toMatchObject({ state: "closed", daysLeft: null });
  });

  it("is closed rather than expired when commissioned after the deadline", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: START,
        completedAt: `${day(45)}T06:00:00Z`,
        isCompleted: true,
        today: day(60),
      }),
    ).toEqual({ state: "closed", validUntil: "2026-01-31", daysLeft: null });
  });

  it("closes on isCompleted alone, or on completedAt alone", () => {
    expect(
      feasibilityStatus({ feasibilityDate: START, isCompleted: true, today: day(45) }),
    ).toMatchObject({ state: "closed", daysLeft: null });
    expect(
      feasibilityStatus({ feasibilityDate: START, completedAt: `${day(10)}T06:00:00Z`, today: day(45) }),
    ).toMatchObject({ state: "closed", daysLeft: null });
  });
});

describe("feasibilityStatus — cancelled or refunded", () => {
  it("is closed, with the deadline kept and no days left", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: START,
        cancelledOn: day(20),
        isCancelled: true,
        today: "2026-10-10",
      }),
    ).toEqual({ state: "closed", validUntil: day(30), daysLeft: null });
  });

  it("is closed rather than expiring or expired", () => {
    for (const today of [day(25), day(29), day(45)]) {
      expect(
        feasibilityStatus({ feasibilityDate: START, cancelledOn: day(20), isCancelled: true, today }),
      ).toMatchObject({ state: "closed", daysLeft: null });
    }
  });

  it("closes on the date alone, or on the flag alone", () => {
    expect(
      feasibilityStatus({ feasibilityDate: START, cancelledOn: day(10), today: day(45) }),
    ).toMatchObject({ state: "closed", daysLeft: null });
    expect(
      feasibilityStatus({ feasibilityDate: START, isCancelled: true, today: day(45) }),
    ).toMatchObject({ state: "closed", daysLeft: null });
  });

  it("does not treat isCancelled=false or a null date as cancelled", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: START,
        cancelledOn: null,
        isCancelled: false,
        today: day(5),
      }),
    ).toMatchObject({ state: "on_track", daysLeft: 25 });
  });

  it("is still not_set without a feasibility date", () => {
    expect(
      feasibilityStatus({
        feasibilityDate: null,
        cancelledOn: day(5),
        isCancelled: true,
        today: day(30),
      }).state,
    ).toBe("not_set");
  });
});

describe("classifyFeasibility", () => {
  it("orders the states not_set → closed → expired → expiring → on_track", () => {
    expect(classifyFeasibility({ hasDate: false, closed: true, daysLeft: -5 })).toBe("not_set");
    expect(classifyFeasibility({ hasDate: true, closed: true, daysLeft: -5 })).toBe("closed");
    expect(classifyFeasibility({ hasDate: true, closed: false, daysLeft: -1 })).toBe("expired");
    expect(classifyFeasibility({ hasDate: true, closed: false, daysLeft: 0 })).toBe("expiring");
    expect(classifyFeasibility({ hasDate: true, closed: false, daysLeft: 10 })).toBe("expiring");
    expect(classifyFeasibility({ hasDate: true, closed: false, daysLeft: 11 })).toBe("on_track");
  });

  it("is on_track for a live date whose days left are unknown", () => {
    expect(classifyFeasibility({ hasDate: true, closed: false, daysLeft: null })).toBe("on_track");
  });
});
