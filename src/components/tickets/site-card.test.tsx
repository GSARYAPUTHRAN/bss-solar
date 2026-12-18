// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// The brands form posts to a server action; its own test covers it.
vi.mock("./site-brands-form", () => ({
  SiteBrandsForm: ({ missing, ticketId }: { missing: string[]; ticketId: string }) => (
    <div data-testid="brands-form" data-ticket={ticketId}>
      {missing.join(",")}
    </div>
  ),
}));

import { SiteCard, type SiteDetails } from "./site-card";

const TODAY = "2026-12-17";

/** A BSS project's site, commissioned and with both brands on record. */
const SITE: SiteDetails = {
  client_name: "Anand Kumar",
  client_phone: "98470 11111",
  address: "Kochi",
  location_url: null,
  plant_capacity: "Inverter + panel",
  consumer_number: "1234567",
  kseb_section: "Edappally",
  panel_brand: "Demo Panels A",
  inverter_brand: "Demo Inverters X",
  site_kind: "project",
  installer: "BSS",
  commissioned_on: "2024-03-12",
  plan_type: "custom",
};

/** A service-only plant another installer put in. */
const PLANT: SiteDetails = {
  ...SITE,
  client_name: "Babu Raj",
  site_kind: "service_plant",
  installer: "SunTech Installers",
  commissioned_on: "2026-06-20",
  plan_type: null,
  plant_capacity: "5kW",
};

/** The value next to a label (each `dt` is followed by its `dd`). */
function value(label: string) {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling;
}

describe("SiteCard", () => {
  it("calls the capacity the 'System' — a custom plan has details, not kW", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(value("System")).toHaveTextContent("Inverter + panel");
    expect(screen.queryByText("Plant capacity")).not.toBeInTheDocument();
  });

  it("names the plant's panel and inverter brands, for the spares to carry", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(value("Panel brand")).toHaveTextContent("Demo Panels A");
    expect(value("Inverter brand")).toHaveTextContent("Demo Inverters X");
  });

  it("gives the KSEB references to quote on arrival", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(value("Consumer no.")).toHaveTextContent("1234567");
    expect(value("KSEB section")).toHaveTextContent("Edappally");
  });

  it("puts the client one tap away: a call and a WhatsApp chat", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(screen.getByRole("link", { name: "Call 98470 11111" })).toHaveAttribute(
      "href",
      "tel:9847011111",
    );
    const chat = screen.getByRole("link", { name: "WhatsApp 98470 11111" });
    expect(chat).toHaveAttribute("href", "https://wa.me/919847011111");
    expect(chat).toHaveAttribute("target", "_blank");
    // One call link — the WhatsApp one is not named as a call.
    expect(screen.getAllByRole("link", { name: /^call /i })).toHaveLength(1);
  });

  it("offers no WhatsApp for a landline", () => {
    render(<SiteCard site={{ ...SITE, client_phone: "0471-2439322" }} today={TODAY} />);
    expect(screen.getByRole("link", { name: /^call /i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /whatsapp/i })).toBeNull();
  });

  it("opens the address as a Maps search when no pin is saved", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    const maps = screen.getAllByRole("link", { name: /in google maps/i });
    expect(maps).toHaveLength(1);
    expect(maps[0]).toHaveAccessibleName("Open Kochi in Google Maps");
    expect(maps[0]).toHaveAttribute("href", expect.stringContaining("google.com/maps/search"));
  });

  it("opens the saved pin first — the address written above it, one Maps link", () => {
    const pin = "https://maps.app.goo.gl/AbC123";
    render(<SiteCard site={{ ...SITE, location_url: pin }} today={TODAY} />);
    const maps = screen.getAllByRole("link", { name: /in google maps/i });
    expect(maps).toHaveLength(1);
    expect(maps[0]).toHaveAttribute("href", pin);
    expect(maps[0]).toHaveTextContent("Open location");
    expect(value("Address")).toHaveTextContent("Kochi");
  });

  it("never opens a saved link that is not https", () => {
    render(<SiteCard site={{ ...SITE, location_url: "javascript:alert(1)" }} today={TODAY} />);
    expect(screen.getByRole("link", { name: /in google maps/i })).toHaveAttribute(
      "href",
      expect.stringContaining("google.com/maps/search"),
    );
  });

  it("says a BSS project was installed by BSS, and when it was commissioned", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(screen.getByText("BSS project")).toBeInTheDocument();
    expect(screen.getByText("Installed by BSS")).toBeInTheDocument();
    expect(value("Commissioned on")).toHaveTextContent("12 Mar 2024 · 2 years");
  });

  it("says a project is not commissioned yet — only when it is not", () => {
    render(<SiteCard site={{ ...SITE, commissioned_on: null, site_completed: false }} today={TODAY} />);
    expect(value("Commissioned on")).toHaveTextContent("Not commissioned yet");
  });

  it("never calls a commissioned project with no date on record not commissioned", () => {
    // An imported plant marked completed, its commissioning date not given.
    render(<SiteCard site={{ ...SITE, commissioned_on: null, site_completed: true }} today={TODAY} />);
    expect(value("Commissioned on")).toHaveTextContent("Commissioned — date not recorded");
    expect(screen.queryByText("Not commissioned yet")).toBeNull();
  });

  it("claims nothing when it is not known whether a project is commissioned", () => {
    render(<SiteCard site={{ ...SITE, commissioned_on: null }} today={TODAY} />);
    expect(value("Commissioned on")).toHaveTextContent("Not recorded");
  });

  it("names another installer of a service-only plant, and when it was installed", () => {
    render(<SiteCard site={PLANT} today={TODAY} />);
    expect(screen.getByText("Service-only plant")).toBeInTheDocument();
    expect(screen.getByText("Installed by SunTech Installers")).toBeInTheDocument();
    expect(screen.queryByText("Installed by BSS")).toBeNull();
    expect(value("Installed on")).toHaveTextContent("20 Jun 2026 · 5 months");
    expect(screen.queryByText("Commissioned on")).toBeNull();
  });

  it("a plant BSS installed before the app reads as installed by BSS", () => {
    render(<SiteCard site={{ ...PLANT, installer: "BSS" }} today={TODAY} />);
    expect(screen.getByText("Installed by BSS")).toBeInTheDocument();
  });

  it("a plant whose installer nobody recorded says so", () => {
    render(<SiteCard site={{ ...PLANT, installer: null, commissioned_on: null }} today={TODAY} />);
    expect(screen.getByText("Installer not known")).toBeInTheDocument();
    expect(value("Installed on")).toHaveTextContent("—");
  });

  it("a ticket with no site shows no badges", () => {
    render(
      <SiteCard
        site={{ ...SITE, site_kind: null, installer: null, commissioned_on: null }}
        today={TODAY}
      />,
    );
    expect(screen.queryByText(/installed by|installer not known/i)).toBeNull();
    expect(screen.queryByText("BSS project")).toBeNull();
  });

  it("says a brand is not recorded", () => {
    render(<SiteCard site={{ ...SITE, panel_brand: null, inverter_brand: null }} today={TODAY} />);
    expect(value("Panel brand")).toHaveTextContent("Not recorded");
    expect(value("Inverter brand")).toHaveTextContent("Not recorded");
    // A viewer who may not fill them gets no form.
    expect(screen.queryByTestId("brands-form")).toBeNull();
  });

  it("asks a viewer who may fill them for the missing brands only", () => {
    render(
      <SiteCard
        site={{ ...SITE, inverter_brand: null }}
        today={TODAY}
        recordBrands={{ ticketId: "t1", suggestions: { panel: [], inverter: [] } }}
      />,
    );
    const form = screen.getByTestId("brands-form");
    expect(form).toHaveTextContent("inverter");
    expect(form).not.toHaveTextContent("panel");
    expect(form).toHaveAttribute("data-ticket", "t1");
  });

  it("asks nothing when both brands are on record, or there is no site", () => {
    const recordBrands = { ticketId: "t1", suggestions: { panel: [], inverter: [] } };
    const { unmount } = render(
      <SiteCard site={SITE} today={TODAY} recordBrands={recordBrands} />,
    );
    expect(screen.queryByTestId("brands-form")).toBeNull();
    unmount();
    render(
      <SiteCard
        site={{ ...SITE, site_kind: null, panel_brand: null, inverter_brand: null }}
        today={TODAY}
        recordBrands={recordBrands}
      />,
    );
    expect(screen.queryByTestId("brands-form")).toBeNull();
  });

  it("shows dashes for what is not on record", () => {
    render(
      <SiteCard
        site={{
          ...SITE,
          client_phone: null,
          address: null,
          consumer_number: null,
          kseb_section: null,
        }}
        today={TODAY}
      />,
    );
    expect(value("Phone")).toHaveTextContent("—");
    expect(value("Address")).toHaveTextContent("—");
    expect(value("Consumer no.")).toHaveTextContent("—");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows the plant's full details when they are on record, and nothing for those that are not", () => {
    render(
      <SiteCard
        site={{
          ...SITE,
          system_type: "off_grid",
          panel_model: "540 Wp",
          panel_count: 6,
          inverter_model: "3 kW",
          has_battery: true,
          battery_brand: "Exide",
          battery_capacity: "150Ah",
          battery_count: 4,
          notes: "Gate behind the temple",
        }}
        today={TODAY}
      />,
    );
    expect(value("System type")).toHaveTextContent("Off-grid");
    expect(value("Panels")).toHaveTextContent("540 Wp · 6 panels");
    expect(value("Inverter model")).toHaveTextContent("3 kW");
    expect(value("Battery")).toHaveTextContent("Exide · 150Ah · 4 batteries");
    expect(value("Notes and directions")).toHaveTextContent("Gate behind the temple");
  });

  it("leaves the details out when nothing is known", () => {
    render(<SiteCard site={SITE} today={TODAY} />);
    expect(screen.queryByText("System type")).toBeNull();
    expect(screen.queryByText("Battery")).toBeNull();
  });
});
