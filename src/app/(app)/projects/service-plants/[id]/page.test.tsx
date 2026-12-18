// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketManager, byId, tickets, notFound } = vi.hoisted(() => ({
  requireTicketManager: vi.fn(),
  byId: vi.fn(),
  tickets: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound }));
vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("@/server/data", () => ({ servicePlantsRepository: { byId, tickets } }));
vi.mock("../actions", () => ({ deleteServicePlant: vi.fn() }));
vi.mock("@/components/confirm-submit", () => ({
  ConfirmSubmit: ({ triggerLabel }: { triggerLabel: string }) => <button>{triggerLabel}</button>,
}));

import { formatCurrency } from "@/lib/format";
import type { ServicePlantListRow } from "@/lib/types";
import ServicePlantPage from "./page";

function plant(overrides: Partial<ServicePlantListRow> = {}): ServicePlantListRow {
  return {
    ...NO_PLANT_DETAILS,
    id: "sp1",
    client_name: "Babu Raj",
    client_phone: "98470 98765",
    address: "TC 12/345, Pattom",
    location_url: "https://maps.app.goo.gl/abc123",
    consumer_number: "11456 7890-1234",
    kseb_section: "Pattom",
    plant_capacity: "5kW",
    panel_brand: "Demo Panels A",
    inverter_brand: "Demo Inverters",
    installer: "SunTech Installers",
    installed_on: "2024-03-01",
    notes: "Gate code 1234",
    created_by: "admin-1",
    created_at: "2026-06-01T04:30:00Z",
    updated_at: "2026-06-01T04:30:00Z",
    tickets_total: 0,
    open_tickets: 0,
    open_ticket_no: null,
    last_visit_on: null,
    last_ticket_at: null,
    ...overrides,
  };
}

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" };
const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam" };

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketManager.mockResolvedValue(ADMIN);
  byId.mockResolvedValue(plant());
  tickets.mockResolvedValue([]);
});

const renderPage = async (error?: string) =>
  render(
    await ServicePlantPage({
      params: Promise.resolve({ id: "sp1" }),
      searchParams: Promise.resolve(error ? { error } : {}),
    }),
  );

describe("a service-only plant's page", () => {
  it("is the service desk's: nothing is read before the guard passes", async () => {
    requireTicketManager.mockRejectedValue(new Error("REDIRECT:/tickets"));
    await expect(
      ServicePlantPage({ params: Promise.resolve({ id: "sp1" }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("REDIRECT:/tickets");
    expect(byId).not.toHaveBeenCalled();
  });

  it("shows who and where, what is in it and who installed it", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Babu Raj" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Call 98470 98765" }).getAttribute("href")).toMatch(
      /^tel:/,
    );
    expect(screen.getByText("11456 7890-1234")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open location/i })).toHaveAttribute(
      "href",
      "https://maps.app.goo.gl/abc123",
    );
    expect(screen.getByText("Demo Panels A")).toBeInTheDocument();
    expect(screen.getAllByText(/SunTech Installers/).length).toBeGreaterThan(0);
    expect(screen.getByText("Gate code 1234")).toBeInTheDocument();
  });

  it("raises a ticket with the plant picked, and edits the plant", async () => {
    await renderPage();
    for (const link of screen.getAllByRole("link", { name: /raise a ticket/i })) {
      expect(link).toHaveAttribute("href", "/tickets/new?service_plant_id=sp1");
    }
    expect(screen.getByRole("link", { name: /edit plant/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/sp1/edit",
    );
  });

  it("lists its tickets with their history", async () => {
    tickets.mockResolvedValue([
      {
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
        action_taken: "Reset",
      },
    ]);
    await renderPage();
    expect(screen.getByRole("link", { name: /BSS-2606-1006/ })).toHaveAttribute("href", "/tickets/t1");
    expect(screen.getByText("Tripped MCB")).toBeInTheDocument();
  });

  it("lets the office delete a plant with no tickets", async () => {
    await renderPage();
    expect(screen.getByRole("button", { name: "Delete plant" })).toBeInTheDocument();
  });

  it("keeps a plant with tickets, and says how to remove a second record", async () => {
    byId.mockResolvedValue(plant({ tickets_total: 2 }));
    await renderPage();
    expect(screen.queryByRole("button", { name: "Delete plant" })).not.toBeInTheDocument();
    expect(screen.getByText(/This plant has 2 service tickets, so it cannot be deleted/)).toBeInTheDocument();
  });

  it("gives a supervisor no delete, but the charges, as on the desk's ticket list", async () => {
    requireTicketManager.mockResolvedValue(SUPERVISOR);
    tickets.mockResolvedValue([
      {
        id: "t1",
        ticket_no: "BSS-2606-1006",
        ticket_type: "adhoc",
        status: "completed",
        scheduled_date: null,
        service_date: "2026-06-02",
        total: 1500,
        created_at: "2026-06-01T04:30:00Z",
        closed_at: "2026-06-02T10:00:00Z",
        assignee_name: "Anil",
        nature_of_complaint: null,
        defects_found: null,
        action_taken: null,
      },
    ]);
    await renderPage();
    expect(screen.queryByRole("button", { name: "Delete plant" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit plant/i })).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(1500))).toBeInTheDocument();
  });

  it("offers no link for a map link the database would not take", async () => {
    byId.mockResolvedValue(plant({ location_url: "javascript:alert(1)" }));
    await renderPage();
    expect(screen.queryByRole("link", { name: /open location/i })).not.toBeInTheDocument();
  });

  it("shows a refusal carried back in the URL", async () => {
    await renderPage("permission denied");
    expect(screen.getByText("permission denied")).toBeInTheDocument();
  });

  it("is not found when the plant is gone", async () => {
    byId.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NOT_FOUND");
  });
});
