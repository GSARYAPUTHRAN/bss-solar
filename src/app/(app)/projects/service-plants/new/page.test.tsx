// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketManager, siteOptions, knownBrands } = vi.hoisted(() => ({
  requireTicketManager: vi.fn(),
  siteOptions: vi.fn(),
  knownBrands: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("@/server/data", () => ({ ticketsRepository: { siteOptions } }));
vi.mock("@/server/service-plants", () => ({ knownBrands }));
vi.mock("../actions", () => ({ createServicePlant: vi.fn(), updateServicePlant: vi.fn() }));

import NewServicePlantPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketManager.mockResolvedValue({ id: "sup-1", role: "supervisor", full_name: "Shyam" });
  siteOptions.mockResolvedValue({ sites: [], truncated: false });
  knownBrands.mockResolvedValue({ panel: [], inverter: [] });
});

describe("recording a plant", () => {
  it("is the service desk's: nothing is read before the guard passes", async () => {
    requireTicketManager.mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(NewServicePlantPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      "REDIRECT:/work-orders",
    );
    expect(siteOptions).not.toHaveBeenCalled();
  });

  it("starts the form with what a search found nothing for", async () => {
    render(await NewServicePlantPage({ searchParams: Promise.resolve({ q: "11456 7890-1234" }) }));
    expect(screen.getByRole("heading", { name: "Record a plant" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /kseb consumer number/i })).toHaveValue(
      "11456 7890-1234",
    );
    expect(screen.getByRole("button", { name: "Record plant" })).toBeInTheDocument();
  });
});
