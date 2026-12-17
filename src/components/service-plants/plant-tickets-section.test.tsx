// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { formatCurrency } from "@/lib/format";
import type { PlantTicket } from "@/server/data";
import { PlantTicketsSection } from "./plant-tickets-section";

const NOW = Date.parse("2026-12-17T06:30:00Z");

function ticket(overrides: Partial<PlantTicket> = {}): PlantTicket {
  return {
    id: "t1",
    ticket_no: "BSS-2606-1006",
    ticket_type: "adhoc",
    status: "completed",
    scheduled_date: "2026-06-02",
    service_date: "2026-06-02",
    total: 1500,
    created_at: "2026-06-01T04:30:00Z",
    closed_at: "2026-06-02T10:00:00Z",
    assignee_name: "Anil",
    nature_of_complaint: "No output",
    defects_found: "Tripped MCB",
    action_taken: "Reset and tested",
    ...overrides,
  };
}

describe("PlantTicketsSection", () => {
  it("lists each ticket with what was reported, found and done, linking into it", () => {
    render(
      <PlantTicketsSection plantId="sp1" tickets={[ticket()]} showCharges now={NOW} />,
    );
    const link = screen.getByRole("link", { name: /BSS-2606-1006/ });
    expect(link).toHaveAttribute("href", "/tickets/t1");
    expect(within(link).getByText("No output")).toBeInTheDocument();
    expect(within(link).getByText("Tripped MCB")).toBeInTheDocument();
    expect(within(link).getByText("Reset and tested")).toBeInTheDocument();
    expect(within(link).getByText(formatCurrency(1500))).toBeInTheDocument();
  });

  it("hides the charges from a supervisor", () => {
    render(
      <PlantTicketsSection plantId="sp1" tickets={[ticket()]} showCharges={false} now={NOW} />,
    );
    expect(screen.queryByText(formatCurrency(1500))).toBeNull();
  });

  it("raises a ticket with the plant picked, and says when there are none yet", () => {
    render(<PlantTicketsSection plantId="sp1" tickets={[]} showCharges now={NOW} />);
    expect(screen.getByRole("link", { name: /raise a ticket/i })).toHaveAttribute(
      "href",
      "/tickets/new?service_plant_id=sp1",
    );
    expect(screen.getByText("No service tickets yet")).toBeInTheDocument();
  });

  it("leaves out notes nobody wrote", () => {
    render(
      <PlantTicketsSection
        plantId="sp1"
        tickets={[ticket({ nature_of_complaint: null, defects_found: null, action_taken: null })]}
        showCharges
        now={NOW}
      />,
    );
    expect(screen.queryByText("Complaint")).toBeNull();
  });
});
