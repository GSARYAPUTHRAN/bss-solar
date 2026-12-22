// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/tickets/actions", () => ({ updateTicket: vi.fn() }));
// The pickers are Radix selects with tests of their own.
vi.mock("@/components/form-select", () => ({ FormSelect: () => null }));
vi.mock("@/components/tickets/engineer-picker", () => ({ EngineerPicker: () => null }));

import { updateTicket } from "@/app/(app)/tickets/actions";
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

describe("ServiceTicketForm — filled at the site on a phone", () => {
  beforeEach(() => {
    vi.mocked(updateTicket).mockReset();
    Element.prototype.scrollIntoView = () => {};
  });
  const save = () => screen.getByRole("button", { name: "Save service sheet" });

  it("keeps every reading when the server refuses it, and takes the person to the message", async () => {
    vi.mocked(updateTicket).mockResolvedValue({ ok: false, error: "Every open ticket needs an engineer." });
    const user = userEvent.setup();
    render(<ServiceTicketForm ticket={sheet()} engineers={[]} />);
    await user.type(screen.getByLabelText("String 1 voltage (V)"), "231.5");
    await user.type(screen.getByLabelText("MPPT 2 Out ampere"), "7.2");
    await user.type(screen.getByLabelText("Battery voltage"), "49.5");
    await user.type(screen.getByLabelText("Service charge"), "750.50");
    await user.click(save());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Every open ticket needs an engineer.");
    await waitFor(() => expect(document.activeElement).toContainElement(alert));
    expect(screen.getByLabelText("String 1 voltage (V)")).toHaveValue("231.5");
    expect(screen.getByLabelText("MPPT 2 Out ampere")).toHaveValue("7.2");
    expect(screen.getByLabelText("Battery voltage")).toHaveValue("49.5");
    expect(screen.getByLabelText("Service charge")).toHaveValue(750.5);
    const sent = vi.mocked(updateTicket).mock.calls[0][0];
    expect(JSON.parse(String(sent.get("spv_string_readings")))[0]).toMatchObject({ voltage: "231.5" });
    expect(sent.get("service_charge")).toBe("750.5");
  });

  it("says so when the connection drops, keeping what was typed", async () => {
    vi.mocked(updateTicket).mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(<ServiceTicketForm ticket={sheet()} engineers={[]} />);
    await user.type(screen.getByLabelText("Defects found"), "Loose MC4");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn't reach the server/);
    expect(screen.getByLabelText("Defects found")).toHaveValue("Loose MC4");
  });

  it("is sent once however often it is tapped", async () => {
    vi.mocked(updateTicket).mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<ServiceTicketForm ticket={sheet()} engineers={[]} />);
    await user.dblClick(save());
    expect(updateTicket).toHaveBeenCalledTimes(1);
  });

  it("opens a number keyboard for figures, still accepts a unit, and names every reading", async () => {
    const user = userEvent.setup();
    render(<ServiceTicketForm ticket={sheet()} engineers={[]} />);
    for (let i = 1; i <= 5; i++) {
      expect(screen.getByLabelText(`String ${i} voltage (V)`)).toHaveAttribute("inputmode", "decimal");
      expect(screen.getByLabelText(`String ${i} ampere (A)`)).toHaveAttribute("inputmode", "decimal");
    }
    expect(screen.getByLabelText("Quantity")).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByLabelText("AMC charge")).toHaveAttribute("inputmode", "decimal");
    // Words are written here ("Good"), so it keeps the letters.
    expect(screen.getByLabelText("Battery water level")).not.toHaveAttribute("inputmode");
    await user.type(screen.getByLabelText("VOC"), "49.5 V");
    expect(screen.getByLabelText("VOC")).toHaveValue("49.5 V");
  });

  it("adds the charges up, and can be left without saving", async () => {
    const user = userEvent.setup();
    render(<ServiceTicketForm ticket={sheet({ service_charge: 500 })} engineers={[]} />);
    await user.type(screen.getByLabelText("Cost of spares"), "250");
    expect(screen.getByLabelText("Total charges")).toHaveTextContent("750");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/tickets/t1");
  });
});
