// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { requireTicketManager, summary, siteOptions, notFound } = vi.hoisted(() => ({
  requireTicketManager: vi.fn(),
  summary: vi.fn(),
  siteOptions: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  notFound,
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("@/server/data", () => ({ ticketsRepository: { summary, siteOptions } }));
vi.mock("../../actions", () => ({ moveTicket: vi.fn() }));

import type { SiteOption } from "@/lib/types";
import MoveTicketPage from "./page";

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: null,
    address: null,
    consumer_number: null,
    kseb_section: null,
    plant_capacity: "3kW",
    cancellation: null,
    open_tickets: 1,
    open_ticket_no: "BSS-2612-1001",
    ...overrides,
  };
}

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketManager.mockResolvedValue({ id: "sup-1", role: "supervisor", full_name: "Shyam" });
  summary.mockResolvedValue({
    id: "t1",
    ticket_no: "BSS-2612-1001",
    status: "open",
    scheduled_date: null,
    client_name: "Anand Kumar",
    assigned_to: null,
    assignee_name: null,
    project_id: "p1",
    service_plant_id: null,
  });
  siteOptions.mockResolvedValue({
    sites: [site(), site({ kind: "service_plant", id: "sp1", client_name: "Babu Raj", plant_capacity: "5kW", open_tickets: 0, open_ticket_no: null })],
    truncated: false,
  });
});

const renderPage = async (error?: string) =>
  render(
    await MoveTicketPage({
      params: Promise.resolve({ id: "t1" }),
      searchParams: Promise.resolve(error ? { error } : {}),
    }),
  );

describe("moving a ticket to another site", () => {
  it.each(["pending", "rejected"])("sends a %s request back to its page", async (approval) => {
    summary.mockResolvedValue({ id: "t1", approval, status: "open", project_id: "p1" });
    await expect(renderPage()).rejects.toThrow(/^REDIRECT:\/tickets\/t1\?/);
  });

  it("is the service desk's: nothing is read before the guard passes", async () => {
    requireTicketManager.mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(
      MoveTicketPage({ params: Promise.resolve({ id: "t1" }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow("REDIRECT:/work-orders");
    expect(summary).not.toHaveBeenCalled();
  });

  it("says where the ticket is now and offers every other site", async () => {
    const user = userEvent.setup();
    await renderPage();
    expect(
      screen.getByRole("heading", { name: "Move BSS-2612-1001 to another site" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Anand Kumar")).toBeInTheDocument();
    expect(document.querySelector('input[name="id"]')).toHaveValue("t1");
    expect(screen.getByRole("button", { name: "Move ticket" })).toHaveClass("h-10");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/tickets/t1");
    await user.click(screen.getByRole("combobox", { name: /move to/i }));
    expect(screen.getByRole("option", { name: "Babu Raj — 5kW" })).toBeInTheDocument();
    // Not the site it is already on.
    expect(screen.queryByRole("option", { name: "Anand Kumar — 3kW" })).toBeNull();
  });

  it("shows a refusal carried back in the URL", async () => {
    await renderPage("The ticket is already on that site — choose another.");
    expect(
      screen.getByText("The ticket is already on that site — choose another."),
    ).toBeInTheDocument();
  });

  it("is not found for a ticket that is gone", async () => {
    summary.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow("NOT_FOUND");
  });
});
