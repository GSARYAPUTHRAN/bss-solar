// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SiteOption } from "@/lib/types";
import { PlantFields } from "./plant-fields";

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: "9847012345",
    address: null,
    consumer_number: "1145600012345",
    kseb_section: null,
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
  client_phone: "9847098765",
  consumer_number: "11456 7890-1234",
});

const SUGGESTIONS = { panel: ["Demo Panels A"], inverter: ["Demo Inverters"] };

function renderFields(props: Partial<React.ComponentProps<typeof PlantFields>> = {}) {
  return render(
    <form>
      <PlantFields suggestions={SUGGESTIONS} sites={[ANAND, BABU]} today="2026-12-17" {...props} />
    </form>,
  );
}

describe("PlantFields", () => {
  it("asks for the client, how to reach and find them, the plant and who installed it", () => {
    renderFields();
    for (const label of [
      /client name/i,
      /^phone/i,
      /kseb consumer number/i,
      /kseb section/i,
      /address/i,
      /google maps link/i,
      /capacity/i,
      /notes or directions/i,
    ]) {
      expect(screen.getByRole("textbox", { name: label })).toBeInTheDocument();
    }
    // The brands suggest the spellings on record (a list: a combobox).
    expect(screen.getByRole("combobox", { name: /panel brand/i })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /inverter brand/i })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /client name/i })).toBeRequired();
    expect(screen.getByLabelText(/installed on/i)).toHaveAttribute("max", "2026-12-17");
    // 40px on a phone.
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveClass("h-10", "md:h-8");
    expect(screen.getByRole("combobox", { name: /panel brand/i })).toHaveClass("h-10", "md:h-8");
  });

  it("names the other installer only when it was another installer", async () => {
    const user = userEvent.setup();
    renderFields();
    expect(screen.getByRole("radio", { name: "Not known" })).toBeChecked();
    expect(screen.queryByRole("textbox", { name: "Installer's name" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Another installer" }));
    expect(screen.getByRole("textbox", { name: "Installer's name" })).toBeRequired();
    await user.click(screen.getByRole("radio", { name: "BSS, before the app" }));
    expect(screen.queryByRole("textbox", { name: "Installer's name" })).toBeNull();
  });

  it("starts with a plant's details when editing it", () => {
    renderFields({
      defaults: {
        client_name: "Babu Raj",
        consumer_number: "11456 7890-1234",
        installer: "SunTech Installers",
        panel_brand: "Demo Panels A",
      },
      exceptId: "sp1",
    });
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveValue("Babu Raj");
    expect(screen.getByRole("radio", { name: "Another installer" })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Installer's name" })).toHaveValue("SunTech Installers");
    expect(screen.getByRole("combobox", { name: /panel brand/i })).toHaveValue("Demo Panels A");
    // Its own consumer number is no clash.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("flags a BSS project's consumer number at once, however it is typed", async () => {
    const user = userEvent.setup();
    renderFields();
    await user.type(screen.getByRole("textbox", { name: /kseb consumer number/i }), "1145 6000 12345");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This consumer number belongs to Anand Kumar, a BSS project — raise the ticket on that project instead.",
    );
    expect(screen.getByRole("textbox", { name: /kseb consumer number/i })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("points out a phone on record, and offers to pick that site in the ticket form", async () => {
    const onPickSite = vi.fn();
    const user = userEvent.setup();
    renderFields({ onPickSite });
    await user.type(screen.getByRole("textbox", { name: /^phone/i }), "+91 98470 98765");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Babu Raj has this phone number too. One client can own several plants",
    );
    await user.click(screen.getByRole("button", { name: "Pick Babu Raj" }));
    expect(onPickSite).toHaveBeenCalledWith(BABU);
  });

  it("offers nothing to pick on the plant's own form", async () => {
    const user = userEvent.setup();
    renderFields();
    await user.type(screen.getByRole("textbox", { name: /^phone/i }), "9847098765");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pick/i })).toBeNull();
  });
});
