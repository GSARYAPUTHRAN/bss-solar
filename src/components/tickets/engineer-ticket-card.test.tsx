// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

// The status buttons post to a server action; they have tests of their own.
vi.mock("./ticket-status-actions", () => ({
  TicketStatusActions: () => <div data-testid="status-actions" />,
}));

import { EngineerTicketCard } from "./engineer-ticket-card";
import type { EngineerTicketRow } from "@/lib/types";

const NOW = Date.parse("2026-12-17T06:30:00Z");

function job(overrides: Partial<EngineerTicketRow> = {}): EngineerTicketRow {
  return {
    ...NO_PLANT_DETAILS,
    id: "t9",
    ticket_no: "BSS-2606-1009",
    ticket_type: "adhoc",
    status: "scheduled",
    scheduled_date: "2026-12-18",
    service_date: null,
    nature_of_complaint: "No output since the rain",
    created_at: "2026-12-16T04:30:00Z",
    project_id: null,
    client_name: "Babu Raj",
    client_phone: "98470 98765",
    address: "Pattom, Thiruvananthapuram",
    plant_capacity: "5kW",
    consumer_number: "11456 7890-1234",
    kseb_section: "Pattom",
    panel_brand: "Demo Panels C",
    inverter_brand: "Demo Inverters X",
    commissioned_on: "2023-05-01",
    plan_type: null,
    site_kind: "service_plant",
    service_plant_id: "sp1",
    location_url: null,
    consumer_key: "1145678901234",
    client_phone_digits: "9847098765",
    site_completed: true,
    consumer_digits: "1145678901234",
    installer: "SunTech Installers",
    ...overrides,
  };
}

function renderCard(row: EngineerTicketRow) {
  return render(<EngineerTicketCard ticket={row} today="2026-12-17" now={NOW} />);
}

describe("EngineerTicketCard — the site in one line", () => {
  it("names the system, the brands, the consumer number and another installer", () => {
    renderCard(job());
    expect(
      screen.getByText(
        "5kW · Demo Panels C / Demo Inverters X · Cons. no. 11456 7890-1234 · Installed by SunTech Installers",
      ),
    ).toHaveClass("line-clamp-2");
  });

  it("leaves BSS out of a BSS project's line", () => {
    renderCard(
      job({ site_kind: "project", project_id: "p1", service_plant_id: null, installer: "BSS" }),
    );
    expect(
      screen.getByText("5kW · Demo Panels C / Demo Inverters X · Cons. no. 11456 7890-1234"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/installed by/i)).toBeNull();
  });

  it("says when the brands are not recorded", () => {
    renderCard(job({ panel_brand: null, inverter_brand: null, consumer_number: null }));
    expect(
      screen.getByText("5kW · Brands not recorded · Installed by SunTech Installers"),
    ).toBeInTheDocument();
  });

  it("opens the saved map pin rather than an address search", () => {
    renderCard(job({ location_url: "https://maps.google.com/?q=8.5,76.9" }));
    expect(screen.getByRole("link", { name: /in google maps/i })).toHaveAttribute(
      "href",
      "https://maps.google.com/?q=8.5,76.9",
    );
    expect(screen.getByText("Pattom, Thiruvananthapuram")).toBeInTheDocument();
  });

  it("searches the address when there is no pin, and still dials the client", () => {
    renderCard(job());
    expect(
      screen.getByRole("link", { name: "Open Pattom, Thiruvananthapuram in Google Maps" }),
    ).toHaveAttribute("href", expect.stringContaining("google.com/maps/search"));
    expect(screen.getByRole("link", { name: "Call 98470 98765" })).toBeInTheDocument();
  });

  it("keeps the earlier visits off the worklist", () => {
    renderCard(job());
    expect(screen.queryByText(/previous visits/i)).toBeNull();
  });
});
