import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/data", () => ({
  equipmentRepository: { brands: vi.fn() },
  ticketsRepository: { sitesWithConsumerKey: vi.fn() },
}));

import { equipmentRepository, ticketsRepository } from "@/server/data";
import type { SiteOption } from "@/lib/types";
import { knownBrands, plantFromForm } from "./service-plants";

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: null,
    address: null,
    consumer_number: "11456 7890-1234",
    kseb_section: null,
    plant_capacity: "3kW",
    cancellation: null,
    is_completed: true,
    open_tickets: 0,
    open_ticket_no: null,
    ...overrides,
  };
}

function form(fields: Record<string, string> = {}): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries({
    client_name: "Babu Raj",
    consumer_number: "11456 7890-1234",
    installer_choice: "unknown",
    ...fields,
  })) {
    fd.set(key, value);
  }
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(equipmentRepository.brands).mockResolvedValue([]);
  vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([]);
});

describe("knownBrands", () => {
  it("offers the brands on record with the owner's lists", async () => {
    vi.mocked(equipmentRepository.brands).mockResolvedValue([{ kind: "panel", brand: "Odd Make" }]);
    expect((await knownBrands()).panel).toContain("Odd Make");
  });

  it("still offers the owner's lists when the brands cannot be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(equipmentRepository.brands).mockRejectedValue(new Error("down"));
    const brands = await knownBrands();
    expect(Array.isArray(brands.panel)).toBe(true);
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe("plantFromForm", () => {
  it("checks the consumer number as compared — spaces and dashes do not matter", async () => {
    expect((await plantFromForm(form())).ok).toBe(true);
    expect(ticketsRepository.sitesWithConsumerKey).toHaveBeenCalledWith("1145678901234");
  });

  it("refuses a live BSS project's number, naming the client", async () => {
    vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([site()]);
    expect(await plantFromForm(form())).toEqual({
      ok: false,
      error:
        "This consumer number belongs to Anand Kumar, a BSS project — raise the ticket on that project instead.",
    });
  });

  it("lets a cancelled sale's number be recorded", async () => {
    vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([
      site({ cancellation: "refunded" }),
    ]);
    expect((await plantFromForm(form())).ok).toBe(true);
  });

  it("refuses another plant's number, but not the plant's own", async () => {
    const babu = site({ kind: "service_plant", id: "sp1", client_name: "Babu Raj" });
    vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([babu]);
    expect(await plantFromForm(form())).toMatchObject({ ok: false, error: /pick that plant/ });
    expect((await plantFromForm(form(), { exceptId: "sp1" })).ok).toBe(true);
  });

  it("does not check a number the plant already had", async () => {
    expect((await plantFromForm(form(), { keepKey: "1145678901234" })).ok).toBe(true);
    expect(ticketsRepository.sitesWithConsumerKey).not.toHaveBeenCalled();
  });

  it("does not look anything up for a form it refuses, or with no consumer number", async () => {
    expect(await plantFromForm(form({ client_name: "" }))).toEqual({
      ok: false,
      error: "Enter the client's name.",
    });
    expect((await plantFromForm(form({ consumer_number: "", client_phone: "9847098765" }))).ok).toBe(
      true,
    );
    expect(ticketsRepository.sitesWithConsumerKey).not.toHaveBeenCalled();
  });

  it("leaves the check to the database when the lookup fails", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(ticketsRepository.sitesWithConsumerKey).mockRejectedValue(new Error("down"));
    expect((await plantFromForm(form())).ok).toBe(true);
    quiet.mockRestore();
  });
});
