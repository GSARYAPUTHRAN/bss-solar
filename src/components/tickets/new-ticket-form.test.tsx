// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/tickets/actions", () => ({ submitTicket: vi.fn(), loadPickedSite: vi.fn() }));

import { loadPickedSite, submitTicket } from "@/app/(app)/tickets/actions";
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import type { SiteOption } from "@/lib/types";
import { NewTicketForm } from "./new-ticket-form";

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
  client_phone: "9847098765",
  consumer_number: "11456 7890-1234",
  plant_capacity: "5kW",
});

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.mocked(submitTicket).mockReset();
  vi.mocked(loadPickedSite)
    .mockReset()
    .mockResolvedValue({ ok: false, error: "Could not load the site's details." });
});

function renderForm(props: Partial<React.ComponentProps<typeof NewTicketForm>> = {}) {
  return render(
    <NewTicketForm
      sites={[ANAND, BABU]}
      truncated={false}
      initialSite={null}
      initialQuery=""
      engineers={[{ id: "e1", full_name: "Anil Kumar" } as never]}
      canAddEngineer
      suggestions={{ panel: ["Demo Panels A"], inverter: [] }}
      today="2026-12-17"
      {...props}
    />,
  );
}

const typeSelect = () => screen.getByRole("combobox", { name: /ticket type/i });
const sitePicker = () => screen.getByRole("combobox", { name: /project \/ site/i });

async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(sitePicker());
  await user.click(await screen.findByRole("option", { name }));
}

/** The engineer is required: the browser will not submit without one. */
async function chooseEngineer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("combobox", { name: /service engineer/i }));
  await user.click(await screen.findByRole("option", { name: "Anil Kumar" }));
}

describe("NewTicketForm", () => {
  it("defaults to a routine check for a BSS project and an ad-hoc visit for a plant BSS did not install", async () => {
    const user = userEvent.setup();
    renderForm();
    expect(typeSelect()).toHaveTextContent("Routine (6-Month Check)");
    await pick(user, "Babu Raj — 5kW");
    expect(typeSelect()).toHaveTextContent("Ad-hoc Issue");
    await pick(user, "Anand Kumar — 3kW");
    expect(typeSelect()).toHaveTextContent("Routine (6-Month Check)");
  });

  it("starts ad-hoc for a plant it was opened with", () => {
    renderForm({ initialSite: BABU });
    expect(typeSelect()).toHaveTextContent("Ad-hoc Issue");
    expect(sitePicker()).toHaveTextContent("Babu Raj — 5kW");
  });

  it("keeps the type the desk chose when the site changes", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(typeSelect());
    await user.click(await screen.findByRole("option", { name: "Ad-hoc Issue" }));
    await pick(user, "Anand Kumar — 3kW");
    expect(typeSelect()).toHaveTextContent("Ad-hoc Issue");
  });

  it("records a plant not installed by BSS in the same form", async () => {
    const user = userEvent.setup();
    renderForm({ initialQuery: "98470 11223" });
    await user.click(screen.getByRole("button", { name: /plant not installed by bss — record it/i }));
    expect(screen.getByRole("group", { name: "Plant not installed by BSS" })).toBeInTheDocument();
    // What was searched for fills in what it can.
    expect(screen.getByRole("textbox", { name: /^phone/i })).toHaveValue("98470 11223");
    expect(document.querySelector('input[name="new_plant"]')).toHaveValue("1");
    expect(typeSelect()).toHaveTextContent("Ad-hoc Issue");
    // The labels the ticket's own fields are found by stay unique.
    expect(screen.getAllByLabelText(/service engineer/i)).toHaveLength(1);
    expect(screen.getAllByLabelText(/visit date/i)).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Pick a client on the list instead" }));
    expect(screen.queryByRole("group", { name: "Plant not installed by BSS" })).toBeNull();
    expect(document.querySelector('input[name="new_plant"]')).toBeNull();
  });

  it("starts the plant from the number typed into the picker's search", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(sitePicker());
    await user.type(screen.getByRole("searchbox", { name: "Search clients and plants" }), "1145 4590 24941");
    expect(screen.getByText("No client or plant matches “1145 4590 24941”.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /record it/i }));
    expect(screen.getByRole("textbox", { name: /kseb consumer number/i })).toHaveValue("1145 4590 24941");
  });

  it("keeps what was typed for the plant when the desk looks at the list and comes back", async () => {
    const user = userEvent.setup();
    renderForm({ initialQuery: "98470 11223" });
    await user.click(screen.getByRole("button", { name: /plant not installed by bss — record it/i }));
    await user.type(screen.getByRole("textbox", { name: /client name/i }), "Mohammed Rafi");
    await user.click(screen.getByRole("button", { name: "Pick a client on the list instead" }));
    // Hidden and disabled meanwhile: nothing of the plant would be posted.
    const name = document.querySelector('input[name="client_name"]') as HTMLInputElement;
    expect(name).toBeDisabled();
    await user.click(sitePicker());
    await user.click(screen.getByRole("button", { name: /record it/i }));
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveValue("Mohammed Rafi");
    expect(screen.getByRole("textbox", { name: /^phone/i })).toHaveValue("98470 11223");
    expect(screen.getByRole("textbox", { name: /client name/i })).toBeEnabled();
  });

  it("flags a consumer number already on record and offers to pick that site", async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(sitePicker());
    await user.click(screen.getByRole("button", { name: /record it/i }));
    await user.type(screen.getByRole("textbox", { name: /kseb consumer number/i }), "114567890 1234");
    expect(
      screen.getByText("Babu Raj is already recorded with this consumer number — pick that plant instead."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pick Babu Raj" }));
    expect(screen.queryByRole("group", { name: "Plant not installed by BSS" })).toBeNull();
    expect(sitePicker()).toHaveTextContent("Babu Raj — 5kW");
  });

  it("keeps what was typed when the server refuses it, and shows why", async () => {
    vi.mocked(submitTicket).mockResolvedValue({ ok: false, error: "Enter the client's name." });
    const user = userEvent.setup();
    renderForm();
    await user.click(sitePicker());
    await user.click(screen.getByRole("button", { name: /record it/i }));
    await user.type(screen.getByRole("textbox", { name: /client name/i }), "Mohammed Rafi");
    await user.type(screen.getByRole("textbox", { name: /^phone/i }), "9847011223");
    await user.type(screen.getByRole("textbox", { name: /^complaint/i }), "No output");
    await chooseEngineer(user);
    await user.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(await screen.findByText("Enter the client's name.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /^phone/i })).toHaveValue("9847011223");
    expect(screen.getByRole("textbox", { name: /^complaint/i })).toHaveValue("No output");
    const sent = vi.mocked(submitTicket).mock.calls[0][1];
    expect(sent.get("new_plant")).toBe("1");
    expect(sent.get("client_phone")).toBe("9847011223");
  });

  it("picks the plant it recorded when the ticket itself was refused, so a retry does not record it twice", async () => {
    const recorded = site({
      kind: "service_plant",
      id: "sp9",
      client_name: "Mohammed Rafi",
      plant_capacity: null,
    });
    vi.mocked(submitTicket).mockResolvedValue({
      ok: false,
      error: "The plant was recorded, but the ticket was not created: permission denied. The plant is now picked — try again.",
      recordedPlant: recorded,
    });
    const user = userEvent.setup();
    renderForm();
    await user.click(sitePicker());
    await user.click(screen.getByRole("button", { name: /record it/i }));
    await user.type(screen.getByRole("textbox", { name: /client name/i }), "Mohammed Rafi");
    await user.type(screen.getByRole("textbox", { name: /^phone/i }), "9847011223");
    await chooseEngineer(user);
    await user.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(await screen.findByText(/The plant was recorded, but the ticket was not created/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Plant not installed by BSS" })).toBeNull();
    expect(sitePicker()).toHaveTextContent("Mohammed Rafi");
    expect((document.querySelector('input[name="service_plant_id"]') as HTMLInputElement).value).toBe(
      "sp9",
    );
  });

  it("says when the server could not be reached", async () => {
    vi.mocked(submitTicket).mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    renderForm({ initialSite: ANAND });
    await chooseEngineer(user);
    await user.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(
      await screen.findByText(/Couldn't reach the server\. What you typed is still here\. Check Service Tickets/),
    ).toBeInTheDocument();
    expect(sitePicker()).toHaveTextContent("Anand Kumar");
  });

  it("shows a refusal carried in the URL", () => {
    renderForm({ error: "That client or plant is no longer on the list. Choose it again." });
    expect(
      screen.getByText("That client or plant is no longer on the list. Choose it again."),
    ).toBeInTheDocument();
  });

  it("shows the picked site in full, with its earlier tickets, read from the server", async () => {
    vi.mocked(loadPickedSite).mockResolvedValue({
      ok: true,
      data: {
        site: {
          client_name: "Anand Kumar",
          client_phone: "9847012345",
          address: "Kowdiar",
          location_url: null,
          consumer_number: "1145600012345",
          kseb_section: "Kowdiar",
          plant_capacity: "3kW",
          panel_brand: "Waaree",
          inverter_brand: "Growatt",
          site_kind: "project",
          installer: "BSS",
          commissioned_on: "2025-03-01",
          ...NO_PLANT_DETAILS,
          system_type: "hybrid",
          has_battery: true,
          battery_brand: "Exide",
          battery_count: 2,
        },
        tickets: [
          {
            id: "t1",
            ticket_no: "BSS-2611-1001",
            ticket_type: "adhoc",
            status: "completed",
            created_at: "2026-11-02T05:00:00Z",
            scheduled_date: null,
            service_date: "2026-11-03",
            nature_of_complaint: "Inverter tripping",
          },
        ],
      },
    });
    renderForm({ initialSite: ANAND });
    const card = await screen.findByTestId("picked-site");
    expect(loadPickedSite).toHaveBeenCalledWith("project", ANAND.id);
    expect(card).toHaveTextContent("Hybrid");
    expect(card).toHaveTextContent("Exide · 2 batteries");
    expect(card).toHaveTextContent("BSS-2611-1001");
    expect(card).toHaveTextContent("Inverter tripping");
  });
});
