import { describe, expect, it } from "vitest";
import {
  BRAND_MAX_LENGTH,
  COMMISSIONING_BRANDS_ERROR,
  EQUIPMENT_BRAND_LABELS,
  EQUIPMENT_KINDS,
  INVERTER_BRANDS,
  KNOWN_BRANDS,
  PANEL_BRANDS,
  UNRECORDED_BRAND_LABEL,
  brandSuggestions,
  brandsOf,
  canonicalBrand,
  commissioningBrandsRefusal,
  isEquipmentKind,
  missingBrands,
  parsePlantEquipment,
  tidyBrand,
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

describe("the owner's brand lists", () => {
  it("are empty until the owner sends them, and are the known spellings of each kind", () => {
    expect(PANEL_BRANDS).toEqual([]);
    expect(INVERTER_BRANDS).toEqual([]);
    expect(KNOWN_BRANDS).toEqual({ panel: PANEL_BRANDS, inverter: INVERTER_BRANDS });
  });

  it("the commissioning refusal reads as the database's, word for word", () => {
    expect(COMMISSIONING_BRANDS_ERROR).toBe(
      "Record the panel and inverter brands before commissioning",
    );
    expect(BRAND_MAX_LENGTH).toBe(80);
  });
});

describe("tidyBrand", () => {
  it("trims and makes every run of whitespace one space", () => {
    expect(tidyBrand("  Adani \t  Solar\n")).toBe("Adani Solar");
    expect(tidyBrand("")).toBe("");
    expect(tidyBrand(null)).toBe("");
    expect(tidyBrand(undefined)).toBe("");
  });
});

describe("canonicalBrand", () => {
  const KNOWN = ["Waaree", "Adani Solar"];

  it("stores a brand in the spelling on record, whatever its case or spacing", () => {
    expect(canonicalBrand("waaree ", KNOWN)).toBe("Waaree");
    expect(canonicalBrand("ADANI   solar", KNOWN)).toBe("Adani Solar");
  });

  it("keeps a new brand as typed, tidied", () => {
    expect(canonicalBrand("  Vikram   Solar ", KNOWN)).toBe("Vikram Solar");
    expect(canonicalBrand("Waaree Energies", KNOWN)).toBe("Waaree Energies");
  });

  it("is none when nothing was typed", () => {
    expect(canonicalBrand("   ", KNOWN)).toBeNull();
    expect(canonicalBrand(null, KNOWN)).toBeNull();
  });

  it("ignores a blank entry in the known list", () => {
    expect(canonicalBrand("x", ["", "  "])).toBe("x");
  });
});

describe("brandSuggestions", () => {
  const STATS: BrandStat[] = [
    { kind: "panel", brand: "waaree", plants: 2 },
    { kind: "panel", brand: "Vikram Solar", plants: 9 },
    { kind: "inverter", brand: "Growatt", plants: 5 },
  ];

  it("offers the owner's list first, then the brands on plants, each once whatever its case", () => {
    expect(brandSuggestions("panel", STATS, ["Waaree", "Adani Solar"])).toEqual([
      "Waaree",
      "Adani Solar",
      "Vikram Solar",
    ]);
  });

  it("is the recorded brands alone, most plants first, until the owner's lists arrive", () => {
    expect(brandSuggestions("panel", STATS)).toEqual(["Vikram Solar", "waaree"]);
    expect(brandSuggestions("inverter", STATS)).toEqual(["Growatt"]);
    expect(brandSuggestions("inverter", [])).toEqual([]);
  });
});

describe("missingBrands and commissioningBrandsRefusal", () => {
  it("name the kinds with no brand on record", () => {
    expect(missingBrands({ panel_brand: null, inverter_brand: null })).toEqual([
      "panel",
      "inverter",
    ]);
    expect(missingBrands({ panel_brand: "Waaree", inverter_brand: "" })).toEqual(["inverter"]);
    expect(missingBrands({ panel_brand: "Waaree", inverter_brand: "Growatt" })).toEqual([]);
  });

  it("refuse to commission a solar plant without both, in the database's words", () => {
    expect(commissioningBrandsRefusal("solar", { panel_brand: "Waaree", inverter_brand: null })).toBe(
      COMMISSIONING_BRANDS_ERROR,
    );
    expect(
      commissioningBrandsRefusal("solar", { panel_brand: "Waaree", inverter_brand: "Growatt" }),
    ).toBeNull();
  });

  it("never hold up a custom plan", () => {
    expect(
      commissioningBrandsRefusal("custom", { panel_brand: null, inverter_brand: null }),
    ).toBeNull();
  });
});

describe("parsePlantEquipment", () => {
  const known = { panel: ["Waaree"], inverter: ["Growatt"] };

  it("tidies each brand and matches it to the spelling on record", () => {
    expect(parsePlantEquipment({ panel: " WAAREE ", inverter: "growatt" }, { known })).toEqual({
      ok: true,
      data: { panel_brand: "Waaree", inverter_brand: "Growatt" },
    });
  });

  it("lets either be blank unless both are required", () => {
    expect(parsePlantEquipment({ panel: "", inverter: null }, { known })).toEqual({
      ok: true,
      data: { panel_brand: null, inverter_brand: null },
    });
  });

  it("asks for what is missing when commissioning", () => {
    const required = { known, required: true };
    expect(parsePlantEquipment({ panel: " ", inverter: null }, required)).toEqual({
      ok: false,
      error: "Enter the panel and inverter brands.",
    });
    expect(parsePlantEquipment({ panel: "Waaree", inverter: "" }, required)).toEqual({
      ok: false,
      error: "Enter the inverter brand.",
    });
    expect(parsePlantEquipment({ panel: null, inverter: "Growatt" }, required)).toEqual({
      ok: false,
      error: "Enter the panel brand.",
    });
  });

  it("holds each brand to 80 characters", () => {
    expect(parsePlantEquipment({ panel: "x".repeat(80), inverter: null }, { known }).ok).toBe(true);
    expect(parsePlantEquipment({ panel: null, inverter: "x".repeat(81) }, { known })).toEqual({
      ok: false,
      error: "Inverter brand is too long — 80 characters at most.",
    });
  });

  it("lets a commissioned plant's brand be corrected but not cleared", () => {
    const keep = { panel_brand: "Waaree", inverter_brand: null };
    expect(parsePlantEquipment({ panel: "", inverter: "" }, { known, keep })).toEqual({
      ok: false,
      error: "A commissioned plant keeps its panel brand on record — correct it instead of clearing it.",
    });
    // A legacy plant with no inverter on record may stay blank.
    expect(parsePlantEquipment({ panel: "Vikram Solar", inverter: "" }, { known, keep })).toEqual({
      ok: true,
      data: { panel_brand: "Vikram Solar", inverter_brand: null },
    });
  });
});
