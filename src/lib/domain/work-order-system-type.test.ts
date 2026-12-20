import { describe, expect, it } from "vitest";
import {
  SYSTEM_TYPE_LOCKED_ERROR,
  SYSTEM_TYPE_REQUIRED_ERROR,
  parseSystemType,
  projectSystemTypeAfterSaleEdit,
  systemTypeChoices,
  systemTypeLocked,
} from "./work-order-system-type";

describe("parseSystemType", () => {
  it("requires a choice on a new solar order", () => {
    expect(parseSystemType(null, "solar", { required: true })).toEqual({
      ok: false,
      error: SYSTEM_TYPE_REQUIRED_ERROR,
    });
    expect(parseSystemType("hybrid", "solar", { required: true })).toEqual({ ok: true, data: "hybrid" });
  });

  it("is null for a custom plan, whatever was posted", () => {
    expect(parseSystemType("on_grid", "custom", { required: true })).toEqual({ ok: true, data: null });
  });

  it("keeps the stored type when nothing is posted", () => {
    expect(parseSystemType(null, "solar", { previous: "on_grid" })).toEqual({ ok: true, data: "on_grid" });
    expect(parseSystemType(null, "solar")).toEqual({ ok: true, data: null });
  });

  it("refuses a change once locked", () => {
    const locked = { previous: "on_grid" as const, locked: true };
    expect(parseSystemType("hybrid", "solar", locked)).toEqual({ ok: false, error: SYSTEM_TYPE_LOCKED_ERROR });
    expect(parseSystemType("on_grid", "solar", locked)).toEqual({ ok: true, data: "on_grid" });
  });
});

describe("systemTypeLocked — the feasibility date's rule", () => {
  it("locks a coordinator out of a recorded type once the office has reviewed the order", () => {
    expect(systemTypeLocked("coordinator", { status: "approved", system_type: "hybrid" })).toBe(true);
    expect(systemTypeLocked("coordinator", { status: "rejected", system_type: "hybrid" })).toBe(true);
  });

  it("lets a coordinator choose while pending, or add a missing one later", () => {
    expect(systemTypeLocked("coordinator", { status: "pending", system_type: "hybrid" })).toBe(false);
    expect(systemTypeLocked("coordinator", { status: "approved", system_type: null })).toBe(false);
  });

  it("never locks the office", () => {
    expect(systemTypeLocked("admin", { status: "approved", system_type: "hybrid" })).toBe(false);
    expect(systemTypeLocked("superadmin", { status: "approved", system_type: "hybrid" })).toBe(false);
  });
});

describe("systemTypeChoices", () => {
  it("offers On-grid and Hybrid, and keeps a stored Off-grid", () => {
    expect(systemTypeChoices(null)).toEqual(["on_grid", "hybrid"]);
    expect(systemTypeChoices("hybrid")).toEqual(["on_grid", "hybrid"]);
    expect(systemTypeChoices("off_grid")).toEqual(["on_grid", "hybrid", "off_grid"]);
  });
});

describe("projectSystemTypeAfterSaleEdit — the database's sync rule", () => {
  it("fills a project that had none", () => {
    expect(projectSystemTypeAfterSaleEdit(null, null, "hybrid")).toBe("hybrid");
    expect(projectSystemTypeAfterSaleEdit(null, "on_grid", "hybrid")).toBe("hybrid");
  });

  it("follows the sale while the project still had the sale's old type", () => {
    expect(projectSystemTypeAfterSaleEdit("on_grid", "on_grid", "hybrid")).toBe("hybrid");
  });

  it("never overwrites a type the office set differently on the project", () => {
    expect(projectSystemTypeAfterSaleEdit("off_grid", "on_grid", "hybrid")).toBe("off_grid");
    expect(projectSystemTypeAfterSaleEdit("off_grid", null, "hybrid")).toBe("off_grid");
  });

  it("leaves the project alone when the sale's is cleared or unchanged", () => {
    expect(projectSystemTypeAfterSaleEdit("on_grid", "on_grid", null)).toBe("on_grid");
    expect(projectSystemTypeAfterSaleEdit("off_grid", "hybrid", "hybrid")).toBe("off_grid");
  });
});
