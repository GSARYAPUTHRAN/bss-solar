import { describe, expect, it } from "vitest";
import {
  NO_PLANT_DETAILS,
  batteryLine,
  inverterLine,
  panelsLine,
  parsePlantDetails,
  plantDetailsOf,
} from "./plant-details";

const from = (fields: Record<string, string>) => (name: string) => fields[name] ?? null;

describe("parsePlantDetails", () => {
  it("takes nothing as nothing known", () => {
    expect(parsePlantDetails(from({}))).toEqual({ ok: true, data: NO_PLANT_DETAILS });
  });

  it("takes a full hybrid plant with a battery", () => {
    expect(
      parsePlantDetails(
        from({
          system_type: "hybrid",
          panel_model: "  540   Wp ",
          panel_count: "10",
          inverter_model: "5 kW",
          has_battery: "yes",
          battery_brand: "Exide",
          battery_model: "Solar Tubular",
          battery_capacity: "150Ah",
          battery_count: "4",
        }),
      ),
    ).toEqual({
      ok: true,
      data: {
        system_type: "hybrid",
        panel_model: "540 Wp",
        panel_count: 10,
        inverter_model: "5 kW",
        has_battery: true,
        battery_brand: "Exide",
        battery_model: "Solar Tubular",
        battery_capacity: "150Ah",
        battery_count: 4,
      },
    });
  });

  it("drops battery details when the plant has no battery (as the database requires)", () => {
    const parsed = parsePlantDetails(from({ has_battery: "no", battery_brand: "Exide", battery_count: "x" }));
    expect(parsed).toEqual({ ok: true, data: { ...NO_PLANT_DETAILS, has_battery: false } });
  });

  it("refuses an unknown system type, a bad count, too long a model", () => {
    expect(parsePlantDetails(from({ system_type: "grid" })).ok).toBe(false);
    expect(parsePlantDetails(from({ panel_count: "0" })).ok).toBe(false);
    expect(parsePlantDetails(from({ panel_count: "2.5" })).ok).toBe(false);
    expect(parsePlantDetails(from({ panel_count: "10001" })).ok).toBe(false);
    expect(parsePlantDetails(from({ has_battery: "yes", battery_count: "1001" })).ok).toBe(false);
    expect(parsePlantDetails(from({ panel_model: "x".repeat(101) })).ok).toBe(false);
    expect(parsePlantDetails(from({ has_battery: "maybe" })).ok).toBe(false);
  });
});

describe("the lines the cards show", () => {
  const details = plantDetailsOf({
    panel_model: "540 Wp",
    panel_count: 10,
    inverter_model: "5 kW",
    has_battery: true,
    battery_brand: "Exide",
    battery_capacity: "150Ah",
    battery_count: 4,
  });

  it("joins what is known", () => {
    expect(panelsLine("Waaree", details)).toBe("Waaree · 540 Wp · 10 panels");
    expect(inverterLine("Growatt", details)).toBe("Growatt · 5 kW");
    expect(batteryLine(details)).toBe("Exide · 150Ah · 4 batteries");
  });

  it("says nothing when nothing is known, and 'No battery' when there is none", () => {
    expect(panelsLine(null, NO_PLANT_DETAILS)).toBeNull();
    expect(inverterLine(null, NO_PLANT_DETAILS)).toBeNull();
    expect(batteryLine(NO_PLANT_DETAILS)).toBeNull();
    expect(batteryLine({ ...NO_PLANT_DETAILS, has_battery: false })).toBe("No battery");
    expect(batteryLine({ ...NO_PLANT_DETAILS, has_battery: true })).toBe("Yes");
  });

  it("reads a row defensively", () => {
    expect(plantDetailsOf({ system_type: "solar" as never, panel_count: "3" as never })).toEqual(NO_PLANT_DETAILS);
    expect(plantDetailsOf(null)).toEqual(NO_PLANT_DETAILS);
  });
});
