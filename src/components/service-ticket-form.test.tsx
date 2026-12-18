// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/app/(app)/tickets/actions", () => ({ updateTicket: vi.fn() }));
// The pickers are Radix selects with tests of their own.
vi.mock("@/components/form-select", () => ({ FormSelect: () => null }));
vi.mock("@/components/tickets/engineer-picker", () => ({ EngineerPicker: () => null }));

import { ServiceTicketForm } from "./service-ticket-form";
import type { ServiceTicket, TicketSite } from "@/lib/types";

const SITE: TicketSite = {
  ...NO_PLANT_DETAILS,
  client_name: "Babu Raj",
  client_phone: null,
  address: null,
  plant_capacity: "5kW",
  consumer_number: null,
  kseb_section: null,
  panel_brand: "Demo Panels C",
  inverter_brand: "Demo Inverters X",
  assignee_name: null,
  created_by_name: null,
  service_plant_id: "sp1",
  site_kind: "service_plant",
  plan_type: null,
  installer: "SunTech Installers",
  commissioned_on: null,
  location_url: null,
  site_completed: true,
};

function sheet(overrides: Partial<ServiceTicket> = {}): ServiceTicket {
  return {
    id: "t1",
    ticket_type: "adhoc",
    status: "in_progress",
    assigned_to: null,
    sys_capacity: null,
    sys_make: null,
    spv_make: null,
    spv_string_readings: [],
    mppt_readings: [],
    service_charge: 0,
    cost_of_spares: 0,
    amc_charge: 0,
    site: SITE,
    ...overrides,
  } as unknown as ServiceTicket;
}

/** The "Make" inputs: System Details first, then SPV Details. */
function makes() {
  return [document.getElementById("sys_make"), document.getElementById("spv_make")];
}

describe("ServiceTicketForm — make and capacity from the site", () => {
  it("starts an empty sheet from the plant's record, and says so", () => {
    render(<ServiceTicketForm ticket={sheet()} engineers={[]} />);
    const [sys, spv] = makes();
    expect(sys).toHaveValue("Demo Inverters X");
    expect(spv).toHaveValue("Demo Panels C");
    expect(document.getElementById("sys_capacity")).toHaveValue("5kW");
    expect(screen.getByText(/filled in from the plant's record/)).toBeInTheDocument();
  });

  it("keeps what the sheet already holds, and says nothing", () => {
    render(
      <ServiceTicketForm
        ticket={sheet({ sys_make: "Luminous", spv_make: "Adani", sys_capacity: "3kW" })}
        engineers={[]}
      />,
    );
    const [sys, spv] = makes();
    expect(sys).toHaveValue("Luminous");
    expect(spv).toHaveValue("Adani");
    expect(document.getElementById("sys_capacity")).toHaveValue("3kW");
    expect(screen.queryByText(/filled in from the plant's record/)).toBeNull();
  });

  it("leaves a ticket with no site's sheet empty", () => {
    render(<ServiceTicketForm ticket={sheet({ site: null })} engineers={[]} />);
    const [sys, spv] = makes();
    expect(sys).toHaveValue("");
    expect(spv).toHaveValue("");
    expect(screen.queryByText(/filled in from the plant's record/)).toBeNull();
  });
});
