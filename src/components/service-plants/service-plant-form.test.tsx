// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/projects/service-plants/actions", () => ({
  createServicePlant: vi.fn(),
  updateServicePlant: vi.fn(),
}));

import {
  createServicePlant,
  updateServicePlant,
} from "@/app/(app)/projects/service-plants/actions";
import type { ServicePlant } from "@/lib/types";
import { ServicePlantForm } from "./service-plant-form";

const PLANT: ServicePlant = {
  ...NO_PLANT_DETAILS,
  id: "sp1",
  client_name: "Babu Raj",
  client_phone: "9847098765",
  address: null,
  location_url: null,
  consumer_number: "11456 7890-1234",
  kseb_section: null,
  plant_capacity: "5kW",
  panel_brand: null,
  inverter_brand: null,
  installer: null,
  installed_on: null,
  notes: null,
  created_by: "admin-1",
  created_at: "2026-06-01T04:30:00Z",
  updated_at: "2026-06-01T04:30:00Z",
};

const SUGGESTIONS = { panel: [], inverter: [] };

beforeEach(() => {
  vi.mocked(createServicePlant).mockReset();
  vi.mocked(updateServicePlant).mockReset();
});

describe("ServicePlantForm", () => {
  it("records a new plant, filled in from the search", async () => {
    vi.mocked(createServicePlant).mockResolvedValue(null);
    const user = userEvent.setup();
    render(
      <ServicePlantForm
        defaults={{ client_name: "Thomas Mathew" }}
        suggestions={SUGGESTIONS}
        sites={[]}
        today="2026-12-17"
      />,
    );
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveValue("Thomas Mathew");
    await user.type(screen.getByRole("textbox", { name: /^phone/i }), "9847011223");
    await user.click(screen.getByRole("button", { name: "Record plant" }));
    const sent = vi.mocked(createServicePlant).mock.calls[0][1];
    expect(sent.get("client_name")).toBe("Thomas Mathew");
    expect(sent.get("id")).toBeNull();
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/projects/service-plants",
    );
  });

  it("saves an edited plant by its id, and keeps what was typed when refused", async () => {
    vi.mocked(updateServicePlant).mockResolvedValue({ ok: false, error: "permission denied" });
    const user = userEvent.setup();
    render(<ServicePlantForm plant={PLANT} suggestions={SUGGESTIONS} sites={[]} today="2026-12-17" />);
    const capacity = screen.getByRole("textbox", { name: /capacity/i });
    await user.clear(capacity);
    await user.type(capacity, "6kW");
    await user.click(screen.getByRole("button", { name: "Save plant" }));
    expect(await screen.findByText("permission denied")).toBeInTheDocument();
    expect(capacity).toHaveValue("6kW");
    const sent = vi.mocked(updateServicePlant).mock.calls[0][1];
    expect(sent.get("id")).toBe("sp1");
    expect(sent.get("plant_capacity")).toBe("6kW");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute(
      "href",
      "/projects/service-plants/sp1",
    );
  });
});
