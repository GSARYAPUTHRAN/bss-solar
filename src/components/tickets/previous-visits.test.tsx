// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PreviousVisits, visitDateLabel, visitEquipment } from "./previous-visits";
import type { SiteVisit } from "@/lib/types";

function visit(overrides: Partial<SiteVisit> = {}): SiteVisit {
  return {
    id: "t10",
    ticket_no: "BSS-2606-1010",
    ticket_type: "routine_6m",
    status: "completed",
    created_at: "2026-06-10T04:30:00Z",
    scheduled_date: "2026-06-12",
    service_date: "2026-06-12",
    closed_at: "2026-06-12T10:00:00Z",
    nature_of_complaint: "Six-monthly check",
    defects_found: "Dust on the panels",
    action_taken: "Cleaned the panels",
    engineer_name: "Vineeth Nair",
    sys_make: "Growatt",
    sys_model: null,
    sys_serial_no: "GW123",
    spv_make: "Waaree",
    ...overrides,
  };
}

describe("visitDateLabel", () => {
  it("is the visit's date, or when it was raised while there is none", () => {
    expect(visitDateLabel(visit())).toBe("Visited 12 Jun 2026");
    expect(visitDateLabel(visit({ service_date: null }))).toBe("Raised 10 Jun 2026");
  });
});

describe("visitEquipment", () => {
  it("puts the sheet's inverter, serial and panels in a line", () => {
    expect(visitEquipment(visit({ sys_model: "MIN 3000" }))).toBe(
      "Inverter: Growatt MIN 3000 · Sl. no. GW123 · Panels: Waaree",
    );
    expect(visitEquipment(visit({ sys_make: null, sys_serial_no: null }))).toBe("Panels: Waaree");
  });

  it("is null when the sheet recorded none", () => {
    expect(
      visitEquipment(visit({ sys_make: " ", sys_model: null, sys_serial_no: null, spv_make: null })),
    ).toBeNull();
  });
});

describe("PreviousVisits", () => {
  it("shows what each visit found and did, by whom — and no money", () => {
    render(<PreviousVisits visits={[visit()]} linkable />);
    expect(screen.getByText("Dust on the panels")).toBeInTheDocument();
    expect(screen.getByText("Cleaned the panels")).toBeInTheDocument();
    expect(screen.getByText("Visited 12 Jun 2026 · Vineeth Nair")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.queryByText(/₹/)).toBeNull();
  });

  it("links each visit to its ticket for a viewer who may open them", () => {
    render(<PreviousVisits visits={[visit()]} linkable />);
    expect(screen.getByRole("link", { name: "BSS-2606-1010" })).toHaveAttribute(
      "href",
      "/tickets/t10",
    );
  });

  it("keeps them as text for an engineer, who may open only their own", () => {
    render(<PreviousVisits visits={[visit()]} linkable={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("BSS-2606-1010")).toBeInTheDocument();
  });

  it("leaves out what a visit did not record", () => {
    render(
      <PreviousVisits
        visits={[
          visit({
            defects_found: null,
            action_taken: " ",
            sys_make: null,
            sys_serial_no: null,
            spv_make: null,
            engineer_name: null,
          }),
        ]}
        linkable
      />,
    );
    expect(screen.queryByText("Found")).toBeNull();
    expect(screen.queryByText("Done")).toBeNull();
    expect(screen.queryByText("Equipment")).toBeNull();
    expect(screen.getByText("Visited 12 Jun 2026")).toBeInTheDocument();
  });

  it("says when this is the first ticket at the site", () => {
    render(<PreviousVisits visits={[]} linkable />);
    expect(
      screen.getByText("No earlier visits — this is the first ticket at this site."),
    ).toBeInTheDocument();
  });

  it("never calls a ticket with no site the first ticket at this site", () => {
    // Its project was deleted: no site, so no history to read.
    render(<PreviousVisits visits={[]} linkable hasSite={false} />);
    expect(
      screen.getByText(
        "This ticket is not linked to a project or plant, so there are no earlier visits to show.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/first ticket at this site/)).toBeNull();
  });

  it("says when the visits could not be read", () => {
    render(<PreviousVisits visits={null} linkable />);
    expect(
      screen.getByText("The earlier visits could not be loaded. Reload the page to try again."),
    ).toBeInTheDocument();
  });
});
