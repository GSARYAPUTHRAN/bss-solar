import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { describe, expect, it } from "vitest";
import {
  PLANT_INSTALLED_ON_FUTURE,
  PLANT_INSTALLED_ON_INVALID,
  PLANT_INSTALLER_REQUIRED,
  PLANT_MAP_LINK,
  PLANT_NAME_REQUIRED,
  PLANT_ONE_CONSUMER_NUMBER,
  PLANT_UNREACHABLE,
  parseServicePlant,
} from "./service-plant";

const OPTIONS = {
  known: { panel: ["Demo Panels A"], inverter: ["Demo Inverters"] },
  today: "2026-12-17",
};

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries({
    client_name: "Babu Raj",
    client_phone: "98470 98765",
    installer_choice: "unknown",
    ...fields,
  })) {
    fd.set(key, value);
  }
  return fd;
}

const parse = (fields: Record<string, string> = {}) => parseServicePlant(form(fields), OPTIONS);

describe("parseServicePlant", () => {
  it("reads every field, tidied", () => {
    expect(
      parse({
        client_name: "  Babu   Raj ",
        address: "TC 12/345, Pattom",
        location_url: "https://maps.app.goo.gl/abc123",
        consumer_number: " 11456 7890-1234 ",
        kseb_section: " Pattom ",
        plant_capacity: "5kW + battery",
        panel_brand: "demo panels a",
        inverter_brand: "Growatt",
        installer_choice: "other",
        installer_name: " SunTech  Installers ",
        installed_on: "2024-03-01",
        notes: "Gate code 1234",
      }),
    ).toEqual({
      ok: true,
      data: {
        client_name: "Babu Raj",
        client_phone: "98470 98765",
        address: "TC 12/345, Pattom",
        location_url: "https://maps.app.goo.gl/abc123",
        consumer_number: "11456 7890-1234",
        kseb_section: "Pattom",
        plant_capacity: "5kW + battery",
        // The spelling already on record.
        panel_brand: "Demo Panels A",
        inverter_brand: "Growatt",
        installer: "SunTech Installers",
        installed_on: "2024-03-01",
        notes: "Gate code 1234",
        ...NO_PLANT_DETAILS,
      },
    });
  });

  it("reads the plant's full details, battery included", () => {
    const parsed = parseServicePlant(
      form({
        client_name: "Babu Raj",
        client_phone: "9847098765",
        system_type: "off_grid",
        panel_count: "6",
        has_battery: "yes",
        battery_capacity: "5 kWh",
      }),
      OPTIONS,
    );
    expect(parsed.ok && parsed.data).toMatchObject({
      system_type: "off_grid",
      panel_count: 6,
      has_battery: true,
      battery_capacity: "5 kWh",
    });
    expect(parseServicePlant(form({ client_name: "Babu Raj", client_phone: "9847098765", panel_count: "-1" }), OPTIONS).ok).toBe(false);
  });

  it("stores empty fields as nothing", () => {
    const parsed = parse({ address: " ", consumer_number: "", panel_brand: "" });
    expect(parsed.ok && parsed.data).toMatchObject({
      address: null,
      consumer_number: null,
      panel_brand: null,
      installer: null,
      installed_on: null,
    });
  });

  it("records BSS as the installer of a plant from before the app", () => {
    const parsed = parse({ installer_choice: "bss", installer_name: "ignored" });
    expect(parsed.ok && parsed.data.installer).toBe("BSS");
  });

  it("needs a name, and a consumer number or a phone to find it by", () => {
    expect(parse({ client_name: "  " })).toEqual({ ok: false, error: PLANT_NAME_REQUIRED });
    expect(parse({ client_phone: "", consumer_number: "" })).toEqual({
      ok: false,
      error: PLANT_UNREACHABLE,
    });
    // A placeholder consumer number is not one.
    expect(parse({ client_phone: "", consumer_number: "NA" })).toEqual({
      ok: false,
      error: PLANT_UNREACHABLE,
    });
    expect(parse({ client_phone: "call the son" })).toEqual({ ok: false, error: PLANT_UNREACHABLE });
    expect(parse({ client_phone: "", consumer_number: "1145678901234" }).ok).toBe(true);
  });

  it("takes one consumer number: a pasted comma is dropped, a list refused", () => {
    const tidied = parse({ consumer_number: " 1145459024941,,, " });
    expect(tidied.ok && tidied.data.consumer_number).toBe("1145459024941");
    const led = parse({ consumer_number: ";1145459024941" });
    expect(led.ok && led.data.consumer_number).toBe("1145459024941");
    for (const list of ["1145459024941, 1145459024942", "1145459024941;1145459024942", "1145459024941 & 1145459024942"]) {
      expect(parse({ consumer_number: list }), list).toEqual({ ok: false, error: PLANT_ONE_CONSUMER_NUMBER });
    }
  });

  it("drops a placeholder consumer number when a phone is there", () => {
    const parsed = parse({ consumer_number: "0" });
    expect(parsed.ok && parsed.data.consumer_number).toBeNull();
  });

  it("takes a Google Maps link only as Maps shares it", () => {
    expect(parse({ location_url: "maps.app.goo.gl/abc" })).toEqual({
      ok: false,
      error: PLANT_MAP_LINK,
    });
    expect(parse({ location_url: "http://maps.app.goo.gl/abc" }).ok).toBe(false);
  });

  it("needs the installer named when it was another installer", () => {
    expect(parse({ installer_choice: "other", installer_name: " " })).toEqual({
      ok: false,
      error: PLANT_INSTALLER_REQUIRED,
    });
    expect(parse({ installer_choice: "someone" })).toEqual({
      ok: false,
      error: PLANT_INSTALLER_REQUIRED,
    });
  });

  it("takes an installation day that is a date, and not in the future", () => {
    expect(parse({ installed_on: "01/03/2024" })).toEqual({
      ok: false,
      error: PLANT_INSTALLED_ON_INVALID,
    });
    expect(parse({ installed_on: "2026-12-18" })).toEqual({
      ok: false,
      error: PLANT_INSTALLED_ON_FUTURE,
    });
    expect(parse({ installed_on: "2026-12-17" }).ok).toBe(true);
  });

  it("refuses what the database would, in words", () => {
    expect(parse({ client_name: "x".repeat(201) })).toEqual({
      ok: false,
      error: "The client's name is too long — 200 characters at most.",
    });
    expect(parse({ consumer_number: "1".repeat(51) })).toEqual({
      ok: false,
      error: "The consumer number is too long — 50 characters at most.",
    });
    expect(parse({ notes: "n".repeat(1001) })).toEqual({
      ok: false,
      error: "The notes are too long — 1000 characters at most.",
    });
    expect(parse({ installer_choice: "other", installer_name: "i".repeat(201) })).toEqual({
      ok: false,
      error: "The installer's name is too long — 200 characters at most.",
    });
  });
});
