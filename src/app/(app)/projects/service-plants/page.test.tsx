// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketManager, page } = vi.hoisted(() => ({
  requireTicketManager: vi.fn(),
  page: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("@/server/data", () => ({ servicePlantsRepository: { page } }));
// The table has tests of its own.
vi.mock("@/components/service-plants/service-plants-table", () => ({
  ServicePlantsTable: ({ plants }: { plants: { client_name: string }[] }) => (
    <ul data-testid="plants">
      {plants.map((p) => (
        <li key={p.client_name}>{p.client_name}</li>
      ))}
    </ul>
  ),
}));

import ServicePlantsPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketManager.mockResolvedValue({ id: "admin-1", role: "admin", full_name: "BSS Office" });
  page.mockResolvedValue({
    rows: [{ id: "sp1", client_name: "Babu Raj" }],
    total: 1,
    page: 1,
    pageSize: 25,
  });
});

const renderPage = async (sp: Record<string, string> = {}) =>
  render(await ServicePlantsPage({ searchParams: Promise.resolve(sp) }));

describe("the service-only plants list", () => {
  it("is the service desk's: coordinators and engineers are sent away before anything is read", async () => {
    requireTicketManager.mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(ServicePlantsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "REDIRECT:/work-orders",
    );
    expect(page).not.toHaveBeenCalled();
  });

  it("lists the plants, searched, filtered and sorted as the URL says", async () => {
    await renderPage({ q: "Babu", tickets: "open", sort: "client_name", dir: "asc" });
    expect(page).toHaveBeenCalledWith(
      expect.objectContaining({
        q: "Babu",
        filters: { tickets: "open" },
        sort: "client_name",
        dir: "asc",
      }),
    );
    expect(screen.getByRole("heading", { name: "Service-only plants" })).toBeInTheDocument();
    expect(screen.getByText("Babu Raj")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /record a plant/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/new",
    );
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveAttribute("href", "/tickets/new");
  });

  it("gives the office the tab back to its BSS projects", async () => {
    await renderPage();
    expect(screen.getByRole("link", { name: "BSS projects" })).toHaveAttribute("href", "/projects");
    expect(screen.getByRole("link", { name: "Service-only plants" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("shows a supervisor no Projects tab: Projects are not theirs", async () => {
    requireTicketManager.mockResolvedValue({ id: "sup-1", role: "supervisor", full_name: "Shyam" });
    await renderPage();
    expect(screen.queryByRole("link", { name: "BSS projects" })).not.toBeInTheDocument();
    expect(screen.getByText("Babu Raj")).toBeInTheDocument();
  });
});
