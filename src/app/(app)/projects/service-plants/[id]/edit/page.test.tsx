// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketManager, byId, siteOptions, knownBrands, notFound } = vi.hoisted(() => ({
  requireTicketManager: vi.fn(),
  byId: vi.fn(),
  siteOptions: vi.fn(),
  knownBrands: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound, unstable_rethrow: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("@/server/data", () => ({
  servicePlantsRepository: { byId },
  ticketsRepository: { siteOptions },
}));
vi.mock("@/server/service-plants", () => ({ knownBrands }));
vi.mock("../../actions", () => ({ createServicePlant: vi.fn(), updateServicePlant: vi.fn() }));

import EditServicePlantPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketManager.mockResolvedValue({ id: "admin-1", role: "admin", full_name: "BSS Office" });
  byId.mockResolvedValue({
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
    installer: "BSS",
    installed_on: null,
    notes: null,
    created_by: "admin-1",
    created_at: "2026-06-01T04:30:00Z",
    updated_at: "2026-06-01T04:30:00Z",
    tickets_total: 0,
    open_tickets: 0,
    open_ticket_no: null,
    last_visit_on: null,
    last_ticket_at: null,
  });
  siteOptions.mockResolvedValue({ sites: [], truncated: false });
  knownBrands.mockResolvedValue({ panel: [], inverter: [] });
});

const renderPage = async () =>
  render(await EditServicePlantPage({ params: Promise.resolve({ id: "sp1" }) }));

describe("editing a plant", () => {
  it("is the service desk's: nothing is read before the guard passes", async () => {
    requireTicketManager.mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(renderPage()).rejects.toThrow("REDIRECT:/work-orders");
    expect(byId).not.toHaveBeenCalled();
  });

  it("starts with the plant's details", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Edit plant — Babu Raj" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveValue("Babu Raj");
    expect(screen.getByRole("radio", { name: "BSS, before the app" })).toBeChecked();
    expect(document.querySelector('input[name="id"]')).toHaveValue("sp1");
    expect(screen.getByRole("button", { name: "Save plant" })).toBeInTheDocument();
  });

  it("is not found when the plant is gone", async () => {
    byId.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NOT_FOUND");
  });
});
