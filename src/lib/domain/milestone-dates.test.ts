import { describe, expect, it } from "vitest";
import { milestoneDoneLine, milestoneStamp, milestoneUpdatedLine } from "./milestone-dates";

const done = { status: "completed", completed_at: "2026-12-12T05:00:00Z", completed_on: "2026-12-12" } as const;

describe("milestoneDoneLine", () => {
  it("says the day it was done", () => {
    expect(milestoneDoneLine(done)).toBe("Done 12 Dec 2026");
  });
  it("says so when a completed step has no day, and nothing for an open step", () => {
    expect(milestoneDoneLine({ status: "completed", completed_at: null })).toBe("Done (day not recorded)");
    expect(milestoneDoneLine({ status: "in_progress", completed_at: null })).toBeNull();
    expect(milestoneDoneLine({ status: "pending", completed_at: null, completed_on: "2026-12-12" })).toBeNull();
  });
});

describe("milestoneUpdatedLine", () => {
  it("names who updated it, when the viewer can read the name", () => {
    expect(milestoneUpdatedLine({ ...done, updated_at: "2026-12-18T06:00:00Z", updated_by: "u1", updated_by_name: "Anu" })).toBe(
      "updated 18 Dec 2026 by Anu",
    );
  });
  it("says 'the office' when someone updated it but the viewer cannot read the name", () => {
    expect(milestoneUpdatedLine({ ...done, updated_at: "2026-12-18T06:00:00Z", updated_by: "u1", updated_by_name: null })).toBe(
      "updated 18 Dec 2026 by the office",
    );
  });
  it("names nobody when there is no updater (a server write)", () => {
    expect(milestoneUpdatedLine({ ...done, updated_at: "2026-12-18T06:00:00Z" })).toBe("updated 18 Dec 2026");
  });
  it("is null for a step nobody has touched", () => {
    expect(milestoneUpdatedLine({ ...done, updated_at: null })).toBeNull();
  });
});

describe("milestoneStamp", () => {
  it("joins the two", () => {
    expect(
      milestoneStamp({ ...done, completed_on: "2026-12-12", updated_at: "2026-12-18T06:00:00Z", updated_by: "u1", updated_by_name: "Anu" }),
    ).toBe("Done 12 Dec 2026 · updated 18 Dec 2026 by Anu");
  });
  it("capitalises the update of an open step", () => {
    expect(
      milestoneStamp({ status: "in_progress", completed_at: null, updated_at: "2026-12-18T06:00:00Z", updated_by: "u1", updated_by_name: "Anu" }),
    ).toBe("Updated 18 Dec 2026 by Anu");
  });
  it("is null when there is nothing to say", () => {
    expect(milestoneStamp({ status: "pending", completed_at: null })).toBeNull();
  });
});
