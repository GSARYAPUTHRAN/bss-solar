import { describe, expect, it } from "vitest";
import {
  BRANDS_REQUIRED,
  installedByBss,
  installedByLabel,
  keptBrand,
  missingBrandsPrompt,
  missingSiteBrands,
  plantAge,
  siteMapLink,
  siteSummary,
  startedOnLabel,
  undatedStartLabel,
  type TicketSiteFacts,
} from "./ticket-site";

const PROJECT: TicketSiteFacts = {
  client_name: "Anand Kumar",
  client_phone: "98470 11111",
  address: "Kowdiar, Thiruvananthapuram",
  location_url: null,
  consumer_number: "1156 304 012",
  kseb_section: "Kowdiar",
  plant_capacity: "3kW",
  panel_brand: "Waaree",
  inverter_brand: "Growatt",
  site_kind: "project",
  installer: "BSS",
  commissioned_on: "2025-03-12",
  plan_type: "solar",
};

const PLANT: TicketSiteFacts = {
  ...PROJECT,
  client_name: "Babu Raj",
  site_kind: "service_plant",
  installer: "SunTech Installers",
  plan_type: null,
};

describe("who installed it", () => {
  it("a BSS project is BSS's", () => {
    expect(installedByBss(PROJECT)).toBe(true);
    expect(installedByLabel(PROJECT)).toBe("Installed by BSS");
  });

  it("a plant BSS installed before the app is BSS's too", () => {
    expect(installedByBss({ ...PLANT, installer: "BSS" })).toBe(true);
    expect(installedByLabel({ ...PLANT, installer: " BSS " })).toBe("Installed by BSS");
  });

  it("names another installer", () => {
    expect(installedByBss(PLANT)).toBe(false);
    expect(installedByLabel(PLANT)).toBe("Installed by SunTech Installers");
  });

  it("says when nobody recorded the installer", () => {
    expect(installedByLabel({ ...PLANT, installer: null })).toBe("Installer not known");
    expect(installedByLabel({ ...PLANT, installer: "  " })).toBe("Installer not known");
  });

  it("says nothing for a ticket with no site", () => {
    expect(installedByLabel({ site_kind: null, installer: null })).toBeNull();
    expect(installedByBss({ site_kind: null, installer: "BSS" })).toBe(false);
  });

  it("a project is commissioned, a plant installed", () => {
    expect(startedOnLabel(PROJECT)).toBe("Commissioned on");
    expect(startedOnLabel(PLANT)).toBe("Installed on");
    expect(startedOnLabel({ site_kind: null })).toBe("Commissioned on");
  });

  it("with no date on record, says not commissioned only for a project that is not", () => {
    expect(undatedStartLabel({ site_kind: "project", site_completed: false })).toBe("Not commissioned yet");
    expect(undatedStartLabel({ site_kind: "project", site_completed: true })).toBe(
      "Commissioned — date not recorded",
    );
    expect(undatedStartLabel({ site_kind: "project" })).toBe("Not recorded");
    expect(undatedStartLabel({ site_kind: "service_plant", site_completed: true })).toBeNull();
    expect(undatedStartLabel({ site_kind: null, site_completed: null })).toBeNull();
  });
});

describe("plantAge", () => {
  const TODAY = "2026-12-17";

  it("counts whole months, then whole years", () => {
    expect(plantAge("2026-12-01", TODAY)).toBe("under a month");
    expect(plantAge("2026-11-17", TODAY)).toBe("1 month");
    expect(plantAge("2026-11-18", TODAY)).toBe("under a month");
    expect(plantAge("2026-04-02", TODAY)).toBe("8 months");
    expect(plantAge("2025-12-17", TODAY)).toBe("1 year");
    expect(plantAge("2025-12-18", TODAY)).toBe("11 months");
    expect(plantAge("2023-03-12", TODAY)).toBe("3 years");
  });

  it("has no age without a date, for a bad one, or one still to come", () => {
    expect(plantAge(null, TODAY)).toBeNull();
    expect(plantAge(undefined, TODAY)).toBeNull();
    expect(plantAge("soon", TODAY)).toBeNull();
    expect(plantAge("2027-01-01", TODAY)).toBeNull();
  });

  it("reads a timestamp's date", () => {
    expect(plantAge("2024-12-17T10:00:00Z", TODAY)).toBe("2 years");
  });
});

describe("siteMapLink", () => {
  it("opens the saved pin first", () => {
    expect(siteMapLink({ ...PROJECT, location_url: "https://maps.app.goo.gl/x1" })).toEqual({
      href: "https://maps.app.goo.gl/x1",
      pinned: true,
    });
  });

  it("else searches for the address", () => {
    expect(siteMapLink(PROJECT)).toEqual({
      href: "https://www.google.com/maps/search/?api=1&query=Kowdiar%2C%20Thiruvananthapuram",
      pinned: false,
    });
  });

  it("never opens a link that is not https", () => {
    for (const bad of ["http://maps.google.com/?q=1", "javascript:alert(1)", "https://a b"]) {
      expect(siteMapLink({ ...PROJECT, location_url: bad })?.pinned).toBe(false);
    }
  });

  it("is a pin with no address, nothing with neither", () => {
    expect(siteMapLink({ address: null, location_url: "https://maps.app.goo.gl/x1" })?.pinned).toBe(
      true,
    );
    expect(siteMapLink({ address: "  ", location_url: null })).toBeNull();
  });
});

describe("the missing brands", () => {
  it("are the kinds not on record", () => {
    expect(missingSiteBrands(PROJECT)).toEqual([]);
    expect(missingSiteBrands({ ...PROJECT, inverter_brand: null })).toEqual(["inverter"]);
    expect(missingSiteBrands({ ...PLANT, panel_brand: null, inverter_brand: null })).toEqual([
      "panel",
      "inverter",
    ]);
  });

  it("are none for a ticket with no site — there is nowhere to record them", () => {
    expect(missingSiteBrands({ site_kind: null, panel_brand: null, inverter_brand: null })).toEqual(
      [],
    );
  });

  it("are asked for in words", () => {
    expect(missingBrandsPrompt(["panel", "inverter"])).toBe("Brands not recorded — add them");
    expect(missingBrandsPrompt(["inverter"])).toBe("Inverter brand not recorded — add it");
    expect(missingBrandsPrompt(["panel"])).toBe("Panel brand not recorded — add it");
    expect(missingBrandsPrompt([])).toBeNull();
  });
});

describe("keptBrand", () => {
  it("is nothing when the site now holds what was typed, whatever its case", () => {
    expect(
      keptBrand(
        { panel: "waaree", inverter: null },
        { panel_brand: "Waaree", inverter_brand: null },
      ),
    ).toBeNull();
  });

  it("names a brand someone recorded first, which was kept", () => {
    expect(
      keptBrand(
        { panel: null, inverter: "Growatt" },
        { panel_brand: "Waaree", inverter_brand: "Solis" },
      ),
    ).toEqual({ kind: "inverter", brand: "Solis" });
  });

  it("is nothing without the site's brands", () => {
    expect(keptBrand({ panel: "Waaree", inverter: null }, null)).toBeNull();
  });

  it("has a plain message for an empty form", () => {
    expect(BRANDS_REQUIRED).toBe("Type the panel brand, the inverter brand or both.");
  });
});

describe("siteSummary — the worklist card's line", () => {
  it("system, brands, consumer number for a BSS project", () => {
    expect(siteSummary(PROJECT)).toEqual(["3kW", "Waaree / Growatt", "Cons. no. 1156 304 012"]);
  });

  it("adds who installed a plant BSS did not", () => {
    expect(siteSummary(PLANT)).toEqual([
      "3kW",
      "Waaree / Growatt",
      "Cons. no. 1156 304 012",
      "Installed by SunTech Installers",
    ]);
    expect(siteSummary({ ...PLANT, installer: "BSS" })).not.toContain(
      "Installed by BSS",
    );
  });

  it("adds the system type and the battery when they are on record", () => {
    expect(
      siteSummary({
        ...PROJECT,
        system_type: "hybrid",
        has_battery: true,
        battery_brand: "Exide",
        battery_capacity: "150Ah",
        battery_count: 4,
      }),
    ).toEqual(["3kW Hybrid", "Waaree / Growatt", "Battery 4 × Exide 150Ah", "Cons. no. 1156 304 012"]);
    expect(siteSummary({ ...PROJECT, has_battery: false })).not.toContain("Battery");
  });

  it("names one brand by its kind, and says when neither is recorded", () => {
    expect(siteSummary({ ...PROJECT, inverter_brand: null })).toContain("Waaree panels");
    expect(siteSummary({ ...PROJECT, panel_brand: null })).toContain("Growatt inverter");
    expect(siteSummary({ ...PROJECT, panel_brand: null, inverter_brand: null })).toContain(
      "Brands not recorded",
    );
  });

  it("is empty for a ticket with no site and nothing known", () => {
    expect(
      siteSummary({
        ...PROJECT,
        site_kind: null,
        plant_capacity: null,
        panel_brand: null,
        inverter_brand: null,
        consumer_number: null,
      }),
    ).toEqual([]);
  });
});
