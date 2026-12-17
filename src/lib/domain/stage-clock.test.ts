import { describe, expect, it } from "vitest";
import { TONES } from "./status";
import {
  STAGE_DAYS_ALERT,
  STAGE_DAYS_TONE_CLASS,
  STAGE_DAYS_WARN,
  currentStageNote,
  daysInStage,
  formatStageDays,
  stageDaysChipLabel,
  stageDaysSuffix,
  stageDaysTone,
} from "./stage-clock";

describe("stage day thresholds", () => {
  it("flag a project from a week in one stage, and call it stuck from two", () => {
    expect(STAGE_DAYS_WARN).toBe(7);
    expect(STAGE_DAYS_ALERT).toBe(14);
  });

  it.each([
    [0, "neutral"],
    [6, "neutral"],
    [7, "warn"],
    [13, "warn"],
    [14, "alert"],
    [90, "alert"],
    [-1, "neutral"],
  ] as const)("%i days is %s", (days, tone) => {
    expect(stageDaysTone(days)).toBe(tone);
  });

  it("colour the badge gray, amber, red", () => {
    expect(STAGE_DAYS_TONE_CLASS).toEqual({
      neutral: TONES.gray,
      warn: TONES.amber,
      alert: TONES.red,
    });
  });
});

describe("daysInStage", () => {
  const live = { isCompleted: false, cancelled: false, today: "2026-12-17" };

  it("counts IST calendar days since the stage was entered", () => {
    // 2 Dec 2026, 11:30 IST.
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-02T06:00:00Z" })).toBe(15);
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-16T06:00:00Z" })).toBe(1);
  });

  it("is 0 on the day it was entered", () => {
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-17T03:00:00Z" })).toBe(0);
  });

  it("reads the instant in IST: 16 Dec 20:00 UTC is already 17 Dec in India", () => {
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-16T20:00:00Z" })).toBe(0);
    // …and 18:00 UTC is still 16 Dec (23:30 IST).
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-16T18:00:00Z" })).toBe(1);
  });

  it("is none once the project is commissioned, cancelled or refunded", () => {
    const stageEnteredAt = "2026-12-02T06:00:00Z";
    expect(daysInStage({ ...live, stageEnteredAt, isCompleted: true })).toBeNull();
    expect(daysInStage({ ...live, stageEnteredAt, cancelled: true })).toBeNull();
  });

  it("is none when the instant or today cannot be read", () => {
    expect(daysInStage({ ...live, stageEnteredAt: null })).toBeNull();
    expect(daysInStage({ ...live, stageEnteredAt: undefined })).toBeNull();
    expect(daysInStage({ ...live, stageEnteredAt: "not a date" })).toBeNull();
    expect(
      daysInStage({ ...live, stageEnteredAt: "2026-12-02T06:00:00Z", today: "17/12/2026" }),
    ).toBeNull();
  });

  it("does not clamp a stamp in the future (clock skew), like the view", () => {
    expect(daysInStage({ ...live, stageEnteredAt: "2026-12-19T06:00:00Z" })).toBe(-2);
  });
});

describe("stage day labels", () => {
  it.each([
    [-2, "today"],
    [0, "today"],
    [1, "1 day"],
    [12, "12 days"],
  ])("formatStageDays(%i) is %s", (days, label) => {
    expect(formatStageDays(days)).toBe(label);
  });

  it("the board's chip", () => {
    expect(stageDaysChipLabel(0)).toBe("In stage since today");
    expect(stageDaysChipLabel(1)).toBe("1 day in stage");
    expect(stageDaysChipLabel(12)).toBe("12 days in stage");
  });

  it("the list's stage cell suffix", () => {
    expect(stageDaysSuffix(0)).toBe("· today");
    expect(stageDaysSuffix(12)).toBe("· 12 days");
  });

  it("the project page's current milestone", () => {
    expect(currentStageNote(0, "solar")).toBe("In this stage since today");
    expect(currentStageNote(1, "solar")).toBe("In this stage for 1 day");
    expect(currentStageNote(12, null)).toBe("In this stage for 12 days");
  });

  it("a custom plan is waiting for its handover", () => {
    expect(currentStageNote(0, "custom")).toBe("Waiting for handover · since today");
    expect(currentStageNote(3, "custom")).toBe("Waiting for handover · 3 days");
  });
});
