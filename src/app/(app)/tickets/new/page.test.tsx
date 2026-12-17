// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/auth", () => ({ requireTicketRaiser: vi.fn() }));
vi.mock("@/server/data", () => ({
  projectsRepository: { options: vi.fn() },
  profilesRepository: { serviceEngineers: vi.fn() },
  ticketsRepository: { projectOptions: vi.fn() },
}));
vi.mock("../actions", () => ({ createTicket: vi.fn() }));

import { requireTicketRaiser } from "@/lib/auth";
import { projectsRepository, profilesRepository, ticketsRepository } from "@/server/data";
import type { Profile } from "@/lib/types";
import NewTicketPage from "./page";

const as = (role: Profile["role"]) =>
  vi.mocked(requireTicketRaiser).mockResolvedValue({ id: "u1", role, full_name: "U" } as Profile);

// jsdom lacks what Radix Select needs to open its list.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  as("admin");
  vi.mocked(ticketsRepository.projectOptions).mockResolvedValue([
    { id: "p1", client_name: "Anand Kumar", plant_capacity: "3kW", cancellation: null },
  ]);
  vi.mocked(profilesRepository.serviceEngineers).mockResolvedValue([
    { id: "e1", full_name: "Anil Kumar" },
  ] as Awaited<ReturnType<typeof profilesRepository.serviceEngineers>>);
});

describe("the project picker on the new-ticket page", () => {
  it("says what each sale is — a capacity or a custom plan's details — and which are closed", async () => {
    vi.mocked(projectsRepository.options).mockResolvedValue([
      { id: "p1", client_name: "Anand Kumar", plant_capacity: "3kW", cancellation: null },
      {
        id: "p2",
        client_name: "Meera Nair",
        plant_capacity: "Inverter + panel",
        cancellation: null,
      },
      { id: "p3", client_name: "Sanu Raj", plant_capacity: "5kW", cancellation: "refunded" },
      { id: "p4", client_name: "Haneefa KK", plant_capacity: "Not recorded", cancellation: "cancelled" },
    ]);
    const user = userEvent.setup();
    render(
      await NewTicketPage({ searchParams: Promise.resolve({}) }),
    );

    await user.click(screen.getByRole("combobox", { name: /project \/ site/i }));
    expect(await screen.findByRole("option", { name: "Anand Kumar — 3kW" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Meera Nair — Inverter + panel" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Sanu Raj — 5kW (Refunded)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Haneefa KK — Not recorded (Cancelled)" })).toBeInTheDocument();
  });
});

describe("who raises what", () => {
  it("the office picks from every project and assigns an engineer", async () => {
    vi.mocked(projectsRepository.options).mockResolvedValue([]);
    render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(projectsRepository.options).toHaveBeenCalled();
    expect(ticketsRepository.projectOptions).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "New Service Ticket" })).toBeInTheDocument();
    expect(screen.getByText("Service engineer")).toBeInTheDocument();
  });

  it("a supervisor picks from the service desk's projects and assigns an engineer", async () => {
    as("supervisor");
    const user = userEvent.setup();
    render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(projectsRepository.options).not.toHaveBeenCalled();
    expect(screen.getByText("Service engineer")).toBeInTheDocument();
    expect(screen.getByLabelText(/scheduled date/i)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: /project \/ site/i }));
    expect(await screen.findByRole("option", { name: "Anand Kumar — 3kW" })).toBeInTheDocument();
  });

  it("with no engineer on the team, points the office to add one — and tells a supervisor to ask the office", async () => {
    vi.mocked(profilesRepository.serviceEngineers).mockResolvedValue([]);
    vi.mocked(projectsRepository.options).mockResolvedValue([]);
    const { unmount } = render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: /add engineer/i })).toHaveAttribute("href", "/team/new");
    unmount();

    // /team/new is the office's: a supervisor would be bounced back to the tickets.
    as("supervisor");
    render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByRole("link", { name: /add engineer/i })).not.toBeInTheDocument();
    expect(
      screen.getByText("No service engineers yet. Ask the office to add one to the team."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create ticket/i })).toBeDisabled();
  });

  it("a coordinator raises a request for their client: no engineer, no date, a complaint required", async () => {
    as("coordinator");
    render(await NewTicketPage({ searchParams: Promise.resolve({ project_id: "p1" }) }));
    expect(ticketsRepository.projectOptions).toHaveBeenCalled();
    expect(projectsRepository.options).not.toHaveBeenCalled();
    expect(profilesRepository.serviceEngineers).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Raise a service ticket" })).toBeInTheDocument();
    expect(screen.queryByText("Service engineer")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/scheduled date/i)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /what does the client need/i })).toBeRequired();
    expect(screen.getByRole("button", { name: "Raise ticket" })).toBeEnabled();
    // Back to the client's project it was raised from.
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/projects/p1");
  });

  it("a coordinator's form is sized for a phone: 40px pickers and buttons", async () => {
    as("coordinator");
    render(await NewTicketPage({ searchParams: Promise.resolve({ project_id: "p1" }) }));
    for (const picker of [/project \/ site/i, /ticket type/i]) {
      expect(screen.getByRole("combobox", { name: picker })).toHaveClass(
        "data-[size=default]:h-10",
        "md:data-[size=default]:h-8",
      );
    }
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveClass("h-10", "md:h-8");
    expect(screen.getByRole("button", { name: "Raise ticket" })).toHaveClass("h-10", "md:h-8");
  });

  it("with no projects, points the office to approve a work order — and tells a supervisor the office will", async () => {
    vi.mocked(projectsRepository.options).mockResolvedValue([]);
    const { unmount } = render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("No projects yet. Approve a work order first.")).toBeInTheDocument();
    unmount();

    // Work orders are the office's: a supervisor cannot approve one.
    as("supervisor");
    vi.mocked(ticketsRepository.projectOptions).mockResolvedValue([]);
    render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByText("No projects yet. They appear here once the office approves a sale."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/approve a work order/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create ticket/i })).toBeDisabled();
  });

  it("a coordinator with no clients yet cannot raise one", async () => {
    as("coordinator");
    vi.mocked(ticketsRepository.projectOptions).mockResolvedValue([]);
    render(await NewTicketPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("None of your clients has a project yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Raise ticket" })).toBeDisabled();
  });
});
