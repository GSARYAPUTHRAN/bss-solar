// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ServiceTicket } from "@/lib/types";
import { ServiceSheetView } from "./service-sheet-view";

const ticket = (over: Partial<ServiceTicket> = {}) =>
  ({
    nature_of_complaint: "No generation",
    spv_string_readings: [{ string: 1, voltage: "", ampere: "" }],
    mppt_readings: [],
    service_charge: 0,
    cost_of_spares: 0,
    amc_charge: 0,
    total: 0,
    ...over,
  }) as unknown as ServiceTicket;

const headings = () =>
  [...document.querySelectorAll(`[data-slot="card-title"]`)].map((title) => title.textContent);

describe("ServiceSheetView", () => {
  it("shows a new ticket's complaint, and names the blank parts in one line", () => {
    render(<ServiceSheetView ticket={ticket()} />);
    expect(headings()).toEqual(["Complaint"]);
    expect(screen.getByText("No generation")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Not filled in on the service sheet yet: system, battery, SPV, readings, findings, charges.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps every part that holds something, a lone reading or charge included", () => {
    render(
      <ServiceSheetView
        ticket={ticket({
          bat_qty: 4,
          spv_string_readings: [{ string: 1, voltage: "310", ampere: "" }],
          amc_charge: 500,
          total: 500,
        })}
      />,
    );
    expect(headings()).toEqual(["Complaint", "Battery", "Readings after service", "Charges"]);
    expect(screen.getByText(/yet: system, SPV, findings\./)).toBeInTheDocument();
  });

  it("says nothing is missing on a full sheet, and leaves the complaint to the page when asked", () => {
    render(
      <ServiceSheetView
        hideComplaint
        ticket={ticket({
          sys_make: "Luminous",
          bat_make: "Exide",
          spv_make: "Waaree",
          battery_voltage: "52",
          action_taken: "Cleaned",
          service_charge: 300,
          total: 300,
        })}
      />,
    );
    expect(screen.queryByText("No generation")).not.toBeInTheDocument();
    expect(screen.getByText("Cleaned")).toBeInTheDocument();
    expect(screen.queryByText(/not filled in/i)).not.toBeInTheDocument();
  });
});
