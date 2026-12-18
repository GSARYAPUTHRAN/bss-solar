import { describe, expect, it } from "vitest";
import type { SiteOption } from "@/lib/types";
import {
  INSTALLER_BSS,
  SERVICE_PLANTS_PATH,
  consumerNumberClash,
  installerChoiceOf,
  installerLabel,
  isInstallerChoice,
  isMapLink,
  newTicketHref,
  openTicketsLabel,
  plantPrefill,
  servicePlantPath,
  siteDetails,
  siteForQuery,
  holdsConsumerKey,
  siteLabel,
  sitesMatching,
  sitesOnRecord,
} from "./service-plant";

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: "9847012345",
    address: "Kowdiar",
    consumer_number: "1145600012345",
    kseb_section: "Kowdiar",
    plant_capacity: "3kW",
    cancellation: null,
    is_completed: true,
    open_tickets: 0,
    open_ticket_no: null,
    ...overrides,
  };
}

const ANAND = site();
const BABU = site({
  kind: "service_plant",
  id: "sp1",
  client_name: "Babu Raj",
  client_phone: "+91 98470 98765",
  consumer_number: "11456 7890-1234",
  plant_capacity: "5kW",
  kseb_section: null,
});

describe("paths", () => {
  it("puts the plants under Projects", () => {
    expect(SERVICE_PLANTS_PATH).toBe("/projects/service-plants");
    expect(servicePlantPath("sp1")).toBe("/projects/service-plants/sp1");
  });

  it("raises a ticket with the site already picked", () => {
    expect(newTicketHref({ kind: "project", id: "p1" })).toBe("/tickets/new?project_id=p1");
    expect(newTicketHref({ kind: "service_plant", id: "sp 1" })).toBe(
      "/tickets/new?service_plant_id=sp%201",
    );
  });
});

describe("who installed it", () => {
  it("reads a stored installer back as the form's choice", () => {
    expect(installerChoiceOf(null)).toBe("unknown");
    expect(installerChoiceOf("  ")).toBe("unknown");
    expect(installerChoiceOf(INSTALLER_BSS)).toBe("bss");
    expect(installerChoiceOf("SunTech Installers")).toBe("other");
  });

  it("says it in words", () => {
    expect(installerLabel(null)).toBe("Not known");
    expect(installerLabel("BSS")).toBe("BSS, before the app");
    expect(installerLabel(" SunTech Installers ")).toBe("SunTech Installers");
  });

  it("knows the three choices only", () => {
    expect(["other", "bss", "unknown"].every(isInstallerChoice)).toBe(true);
    expect(isInstallerChoice("someone")).toBe(false);
  });
});

describe("isMapLink", () => {
  it("takes an https link as Maps shares it", () => {
    expect(isMapLink("https://maps.app.goo.gl/abc123")).toBe(true);
  });

  it.each([null, "", "http://maps.app.goo.gl/abc", "https://maps.app.goo.gl/a b", `https://${"a".repeat(2000)}`])(
    "refuses %j",
    (value) => {
      expect(isMapLink(value)).toBe(false);
    },
  );
});

describe("plantPrefill — what a search that found nothing tells about the plant", () => {
  it("a name", () => {
    expect(plantPrefill("  Thomas   Mathew ")).toEqual({ client_name: "Thomas Mathew" });
  });

  it("a phone, with or without +91 or a 0", () => {
    expect(plantPrefill("98470 11223")).toEqual({ client_phone: "98470 11223" });
    expect(plantPrefill("+91 98470 11223")).toEqual({ client_phone: "+91 98470 11223" });
    expect(plantPrefill("09847011223")).toEqual({ client_phone: "09847011223" });
  });

  it("any other number is a consumer number", () => {
    expect(plantPrefill("11456 7890-1234")).toEqual({ consumer_number: "11456 7890-1234" });
  });

  it("nothing from nothing", () => {
    expect(plantPrefill("")).toEqual({});
    expect(plantPrefill(null)).toEqual({});
    expect(plantPrefill("0000")).toEqual({});
    expect(plantPrefill("--")).toEqual({});
  });
});

describe("a site in the picker", () => {
  it("is named by client and capacity, a closed sale saying so", () => {
    expect(siteLabel(ANAND)).toBe("Anand Kumar — 3kW");
    expect(siteLabel(site({ cancellation: "refunded" }))).toBe("Anand Kumar — 3kW (Refunded)");
    expect(siteLabel(site({ plant_capacity: " " }))).toBe("Anand Kumar");
  });

  it("says what else tells it apart", () => {
    expect(siteDetails(ANAND)).toEqual(["Cons. no. 1145600012345", "9847012345", "Kowdiar"]);
    expect(siteDetails(BABU)).toEqual([
      "Service-only plant",
      "Cons. no. 11456 7890-1234",
      "+91 98470 98765",
    ]);
    expect(siteDetails(site({ consumer_number: null, client_phone: null, kseb_section: null }))).toEqual([]);
  });

  it("warns of open tickets, naming the newest", () => {
    expect(openTicketsLabel(ANAND)).toBeNull();
    expect(openTicketsLabel({ open_tickets: 1, open_ticket_no: "BSS-2606-1007" })).toBe(
      "1 open ticket (BSS-2606-1007)",
    );
    expect(openTicketsLabel({ open_tickets: 2, open_ticket_no: "BSS-2606-1011" })).toBe(
      "2 open tickets (newest BSS-2606-1011)",
    );
    expect(openTicketsLabel({ open_tickets: 3, open_ticket_no: null })).toBe("3 open tickets");
  });
});

describe("searching the sites", () => {
  const SITES = [ANAND, BABU, site({ id: "p2", client_name: "Anand Raj", consumer_number: null })];

  it("matches a name, a phone or a consumer number typed any which way", () => {
    expect(sitesMatching(SITES, "anand").map((s) => s.id)).toEqual(["p1", "p2"]);
    expect(sitesMatching(SITES, "1145678901234").map((s) => s.id)).toEqual(["sp1"]);
    expect(sitesMatching(SITES, "98470 98765").map((s) => s.id)).toEqual(["sp1"]);
  });

  it("picks the one site a search names — none when several or none match", () => {
    expect(siteForQuery(SITES, "Babu")).toBe(BABU);
    expect(siteForQuery(SITES, "Anand")).toBeNull();
    expect(siteForQuery(SITES, "Thomas")).toBeNull();
    expect(siteForQuery(SITES, "  ")).toBeNull();
    expect(siteForQuery(SITES, undefined)).toBeNull();
  });
});

describe("sitesOnRecord — before a second record of one customer is made", () => {
  const SITES = [ANAND, BABU];

  it("finds a live project or a plant with the consumer number, however it was typed", () => {
    expect(sitesOnRecord(SITES, { consumer: "11456-78901234" }).consumer).toBe(BABU);
    expect(sitesOnRecord(SITES, { consumer: "1145 6000 12345" }).consumer).toBe(ANAND);
    expect(sitesOnRecord(SITES, { consumer: "999" }).consumer).toBeNull();
    expect(sitesOnRecord(SITES, { consumer: "NA" }).consumer).toBeNull();
  });

  it("finds a sale whose imported field holds the number among others or trails commas", () => {
    const padded = site({ id: "p2", consumer_number: "1145459024941,,,,," });
    const pair = site({ id: "p3", consumer_number: "1145459024940, 1145459024942" });
    expect(sitesOnRecord([padded, pair], { consumer: "1145 4590 24941" }).consumer).toBe(padded);
    expect(sitesOnRecord([padded, pair], { consumer: "1145459024942" }).consumer).toBe(pair);
    // Inside a longer number is not the number.
    expect(
      sitesOnRecord([site({ consumer_number: "91145459024941" })], { consumer: "1145459024941" })
        .consumer,
    ).toBeNull();
  });

  it("lets a cancelled or refunded sale's number go to a plant", () => {
    expect(
      sitesOnRecord([site({ cancellation: "cancelled" })], { consumer: "1145600012345" }).consumer,
    ).toBeNull();
  });

  it("does not flag the plant being edited", () => {
    expect(sitesOnRecord(SITES, { consumer: "11456 7890-1234" }, "sp1").consumer).toBeNull();
  });

  it("points out a phone already on record, in any format, among several numbers", () => {
    expect(sitesOnRecord(SITES, { phone: "9847098765" }).phone).toEqual([BABU]);
    expect(sitesOnRecord(SITES, { phone: "0471 2439322 / 98470 12345" }).phone).toEqual([ANAND]);
    // Too short to be sure it is one number.
    expect(sitesOnRecord(SITES, { phone: "98765" }).phone).toEqual([]);
    expect(sitesOnRecord(SITES, { phone: "" }).phone).toEqual([]);
  });
});

describe("consumerNumberClash", () => {
  it("names the project or plant that has the number", () => {
    expect(consumerNumberClash(null)).toBeNull();
    expect(consumerNumberClash(ANAND)).toBe(
      "This consumer number belongs to Anand Kumar, a BSS project — raise the ticket on that project instead.",
    );
    expect(consumerNumberClash(BABU)).toBe(
      "Babu Raj is already recorded with this consumer number — pick that plant instead.",
    );
  });
});

describe("holdsConsumerKey", () => {
  it("says whether any number of a field is this one, as compared", () => {
    expect(holdsConsumerKey("1145459024941,,,,,", "1145459024941")).toBe(true);
    expect(holdsConsumerKey("1145 459024940; 1145-459024941", "1145459024941")).toBe(true);
    expect(holdsConsumerKey("1145459024941-2", "1145459024941")).toBe(false);
    expect(holdsConsumerKey(null, "1145459024941")).toBe(false);
  });
});
