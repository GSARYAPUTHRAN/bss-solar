import { describe, expect, it } from "vitest";
import { sheetPrefill, sheetPrintFacts, type SheetSite } from "./service-sheet";

const PROJECT: SheetSite = {
  site_kind: "project",
  installer: "BSS",
  consumer_number: "1156 304 012",
  panel_brand: "Waaree",
  inverter_brand: "Growatt",
  plant_capacity: "5kW",
  plan_type: "solar",
};

const PLANT: SheetSite = {
  ...PROJECT,
  site_kind: "service_plant",
  installer: "SunTech Installers",
  plan_type: null,
};

const BLANK = { sys_make: null, spv_make: null, sys_capacity: null };

describe("sheetPrefill — the edit form's make and capacity", () => {
  it("starts an empty sheet from the site: inverter → System make, panels → SPV make", () => {
    expect(sheetPrefill(BLANK, PROJECT)).toEqual({
      sys_make: "Growatt",
      spv_make: "Waaree",
      sys_capacity: "5kW",
      prefilled: ["sys_make", "spv_make", "sys_capacity"],
    });
  });

  it("keeps what the sheet already holds", () => {
    expect(
      sheetPrefill({ sys_make: "Luminous", spv_make: " ", sys_capacity: "6kW" }, PROJECT),
    ).toEqual({
      sys_make: "Luminous",
      spv_make: "Waaree",
      sys_capacity: "6kW",
      prefilled: ["spv_make"],
    });
  });

  it("never copies a custom plan's details as a capacity", () => {
    const custom = { ...PROJECT, plan_type: "custom" as const, plant_capacity: "Inverter + panel" };
    expect(sheetPrefill(BLANK, custom)).toMatchObject({
      sys_capacity: null,
      prefilled: ["sys_make", "spv_make"],
    });
  });

  it("fills a plant's too (it has no plan)", () => {
    expect(sheetPrefill(BLANK, PLANT).sys_capacity).toBe("5kW");
  });

  it("fills nothing without a site or its brands", () => {
    expect(sheetPrefill(BLANK, null)).toEqual({ ...BLANK, prefilled: [] });
    expect(
      sheetPrefill(BLANK, { ...PROJECT, panel_brand: null, inverter_brand: null, plant_capacity: null }),
    ).toEqual({ ...BLANK, prefilled: [] });
  });
});

describe("sheetPrintFacts — the printed sheet's site boxes", () => {
  const ROUTINE = { ticket_type: "routine_6m" as const, sys_make: null, spv_make: null };
  const ADHOC = { ...ROUTINE, ticket_type: "adhoc" as const };

  it("a BSS project: Installed by BSS, supplied by BSS, its consumer number, a free check-up", () => {
    expect(sheetPrintFacts(ROUTINE, PROJECT)).toEqual({
      customerId: "1156 304 012",
      suppliedBy: "BSS",
      installedBy: "BSS",
      freeCheckUp: true,
      sysMake: "Growatt",
      spvMake: "Waaree",
      sysModel: "",
      batMake: "",
      batModel: "",
      batCapacity: "",
      batQty: "",
      spvModule: "",
      spvTotalNos: "",
    });
  });

  it("fills the model, battery and panel boxes from the site's details where the sheet has none", () => {
    const site = {
      ...PLANT,
      inverter_model: "5 kW 1-ph",
      panel_model: "540 Wp",
      panel_count: 10,
      has_battery: true,
      battery_brand: "Exide",
      battery_capacity: "150Ah",
      battery_count: 4,
    };
    expect(sheetPrintFacts(ROUTINE, site)).toMatchObject({
      sysModel: "5 kW 1-ph",
      spvModule: "540 Wp",
      spvTotalNos: "10",
      batMake: "Exide",
      batCapacity: "150Ah",
      batQty: "4",
    });
    // What the visit recorded wins.
    expect(sheetPrintFacts({ ...ROUTINE, bat_make: "Amaron", spv_total_nos: 12 }, site)).toMatchObject({
      batMake: "Amaron",
      spvTotalNos: "12",
    });
    // A plant with no battery prints no battery details.
    expect(sheetPrintFacts(ROUTINE, { ...site, has_battery: false })).toMatchObject({
      batMake: "",
      batQty: "",
    });
  });

  it("a plant another installer put in: OTH, supplied by them, never a free check-up", () => {
    expect(sheetPrintFacts(ROUTINE, PLANT)).toMatchObject({
      installedBy: "OTH",
      suppliedBy: "SunTech Installers",
      freeCheckUp: false,
    });
  });

  it("a plant BSS installed before the app: BSS, but still no free check-up", () => {
    expect(sheetPrintFacts(ROUTINE, { ...PLANT, installer: "BSS" })).toMatchObject({
      installedBy: "BSS",
      suppliedBy: "BSS",
      freeCheckUp: false,
    });
  });

  it("a plant whose installer is not known ticks neither and supplies nobody", () => {
    expect(sheetPrintFacts(ADHOC, { ...PLANT, installer: null })).toMatchObject({
      installedBy: null,
      suppliedBy: "",
    });
  });

  it("a ticket with no site keeps the sheet's old BSS, with nothing else filled in", () => {
    for (const site of [null, undefined, { ...PROJECT, site_kind: null, consumer_number: null }]) {
      expect(sheetPrintFacts(ROUTINE, site)).toMatchObject({
        installedBy: "BSS",
        suppliedBy: "",
        freeCheckUp: true,
      });
    }
    expect(sheetPrintFacts(ROUTINE, null)).toMatchObject({ customerId: "", sysMake: "", spvMake: "" });
  });

  it("only a six-monthly check is a free check-up", () => {
    expect(sheetPrintFacts(ADHOC, PROJECT).freeCheckUp).toBe(false);
  });

  it("prints the sheet's own makes before the site's brands", () => {
    expect(
      sheetPrintFacts({ ...ADHOC, sys_make: "Luminous", spv_make: "Adani" }, PROJECT),
    ).toMatchObject({ sysMake: "Luminous", spvMake: "Adani" });
  });
});
