import { describe, expect, it } from "vitest";
import {
  EQUIPMENT_BRAND_LABELS,
  EQUIPMENT_KINDS,
  UNRECORDED_BRAND_LABEL,
  brandsOf,
  isEquipmentKind,
  toBrandStats,
  type BrandStat,
} from "./equipment";

describe("equipment kinds", () => {
  it("are panels and inverters, labelled as the filters say", () => {
    expect(EQUIPMENT_KINDS).toEqual(["panel", "inverter"]);
    expect(EQUIPMENT_BRAND_LABELS).toEqual({ panel: "Panel brand", inverter: "Inverter brand" });
    expect(UNRECORDED_BRAND_LABEL).toBe("Not recorded");
  });

  it.each([
    ["panel", true],
    ["inverter", true],
    ["Panel", false],
    ["battery", false],
    ["", false],
    [null, false],
  ])("isEquipmentKind(%j) is %s", (value, expected) => {
    expect(isEquipmentKind(value)).toBe(expected);
  });
});

describe("toBrandStats", () => {
  it("types the function's rows, reading a bigint sent as text", () => {
    expect(
      toBrandStats([
        { kind: "inverter", brand: "Demo Inverters X", plants: 3 },
        { kind: "panel", brand: "Demo Panels A", plants: "2" },
      ]),
    ).toEqual([
      { kind: "inverter", brand: "Demo Inverters X", plants: 3 },
      { kind: "panel", brand: "Demo Panels A", plants: 2 },
    ]);
  });

  it("drops what it cannot trust: an unknown kind, a blank brand, a bad count", () => {
    expect(
      toBrandStats([
        { kind: "battery", brand: "Exide", plants: 1 },
        { kind: "panel", brand: "  ", plants: 1 },
        { kind: "panel", brand: null, plants: 1 },
        { kind: "panel", brand: "A", plants: "x" },
        { kind: "panel", brand: "B", plants: -1 },
        { kind: "panel", brand: "C", plants: 1.5 },
        { kind: "panel", brand: "D", plants: null },
      ]),
    ).toEqual([{ kind: "panel", brand: "D", plants: 0 }]);
  });
});

describe("brandsOf", () => {
  const STATS: BrandStat[] = [
    { kind: "panel", brand: "Waaree", plants: 2 },
    { kind: "inverter", brand: "Growatt", plants: 5 },
    { kind: "panel", brand: "Adani", plants: 2 },
    { kind: "panel", brand: "Vikram", plants: 7 },
  ];

  it("lists one kind's brands, most plants first, then by name", () => {
    expect(brandsOf(STATS, "panel")).toEqual(["Vikram", "Adani", "Waaree"]);
    expect(brandsOf(STATS, "inverter")).toEqual(["Growatt"]);
  });

  it("is empty when nothing is recorded", () => {
    expect(brandsOf([], "panel")).toEqual([]);
  });
});
