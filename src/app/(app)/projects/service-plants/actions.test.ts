import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeEach, describe, expect, it, vi } from "vitest";

// redirect() throws in Next; emulate that so the target can be asserted.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireTicketManager: vi.fn(), requireDeleter: vi.fn() }));
vi.mock("@/server/data", () => ({
  equipmentRepository: { brands: vi.fn() },
  servicePlantsRepository: { byId: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  ticketsRepository: { sitesWithConsumerKey: vi.fn() },
}));

import { revalidatePath } from "next/cache";
import { requireDeleter, requireTicketManager } from "@/lib/auth";
import { equipmentRepository, servicePlantsRepository, ticketsRepository } from "@/server/data";
import type { Profile, ServicePlantListRow } from "@/lib/types";
import { createServicePlant, deleteServicePlant, updateServicePlant } from "./actions";

const plants = vi.mocked(servicePlantsRepository);
const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" } as Profile;

function plant(overrides: Partial<ServicePlantListRow> = {}): ServicePlantListRow {
  return {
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
    installer: "SunTech Installers",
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
    ...overrides,
  };
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

const PLANT_FORM = {
  client_name: "Babu Raj",
  client_phone: "9847098765",
  consumer_number: "11456 7890-1234",
  installer_choice: "other",
  installer_name: "SunTech Installers",
};

const revalidated = () => vi.mocked(revalidatePath).mock.calls.map(([path]) => path);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireTicketManager).mockResolvedValue(ADMIN);
  vi.mocked(requireDeleter).mockResolvedValue(ADMIN);
  vi.mocked(equipmentRepository.brands).mockResolvedValue([]);
  vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([]);
  plants.byId.mockResolvedValue(plant());
  plants.create.mockResolvedValue({ id: "sp9", error: null });
  plants.update.mockResolvedValue({ error: null });
  plants.remove.mockResolvedValue({ error: null });
});

describe("createServicePlant", () => {
  it("records the plant and opens it", async () => {
    await expect(createServicePlant(null, form(PLANT_FORM))).rejects.toThrow(
      "REDIRECT:/projects/service-plants/sp9?flash=Plant%20recorded.",
    );
    expect(plants.create).toHaveBeenCalledWith(
      expect.objectContaining({ client_name: "Babu Raj", installer: "SunTech Installers" }),
    );
    expect(revalidated()).toContain("/projects/service-plants");
  });

  it("is the service desk's: a refused guard records nothing", async () => {
    vi.mocked(requireTicketManager).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(createServicePlant(null, form(PLANT_FORM))).rejects.toThrow("REDIRECT:/work-orders");
    expect(plants.create).not.toHaveBeenCalled();
  });

  it("answers a refusal to the form, which keeps what was typed", async () => {
    await expect(createServicePlant(null, form({ ...PLANT_FORM, client_name: "" }))).resolves.toEqual({
      ok: false,
      error: "Enter the client's name.",
    });
    plants.create.mockResolvedValue({ id: null, error: "permission denied" });
    await expect(createServicePlant(null, form(PLANT_FORM))).resolves.toEqual({
      ok: false,
      error: "permission denied",
    });
  });

  it("refuses a BSS project's consumer number, naming it", async () => {
    vi.mocked(ticketsRepository.sitesWithConsumerKey).mockResolvedValue([
      {
        kind: "project",
        id: "p1",
        client_name: "Anand Kumar",
        client_phone: null,
        address: null,
        consumer_number: "11456 7890-1234",
        kseb_section: null,
        plant_capacity: "3kW",
        cancellation: null,
        open_tickets: 0,
        open_ticket_no: null,
      },
    ]);
    await expect(createServicePlant(null, form(PLANT_FORM))).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("belongs to Anand Kumar, a BSS project"),
    });
    expect(plants.create).not.toHaveBeenCalled();
  });
});

describe("updateServicePlant", () => {
  it("saves the plant and refreshes its page and the tickets", async () => {
    await expect(
      updateServicePlant(null, form({ id: "sp1", ...PLANT_FORM, plant_capacity: "6kW" })),
    ).rejects.toThrow("REDIRECT:/projects/service-plants/sp1?flash=Plant%20details%20saved.");
    expect(plants.update).toHaveBeenCalledWith(
      "sp1",
      expect.objectContaining({ plant_capacity: "6kW" }),
    );
    expect(revalidated()).toEqual(
      expect.arrayContaining(["/projects/service-plants", "/projects/service-plants/sp1", "/tickets"]),
    );
  });

  it("does not re-check the consumer number it already had", async () => {
    await expect(updateServicePlant(null, form({ id: "sp1", ...PLANT_FORM }))).rejects.toThrow(
      /flash=/,
    );
    expect(ticketsRepository.sitesWithConsumerKey).not.toHaveBeenCalled();
  });

  it("checks a changed one", async () => {
    await expect(
      updateServicePlant(null, form({ id: "sp1", ...PLANT_FORM, consumer_number: "1155 0000 1111" })),
    ).rejects.toThrow(/flash=/);
    expect(ticketsRepository.sitesWithConsumerKey).toHaveBeenCalledWith("115500001111");
  });

  it("says so when the plant is gone", async () => {
    plants.byId.mockResolvedValue(null);
    await expect(updateServicePlant(null, form({ id: "sp1", ...PLANT_FORM }))).resolves.toEqual({
      ok: false,
      error: "This plant no longer exists, or you cannot change it.",
    });
    expect(plants.update).not.toHaveBeenCalled();
  });
});

describe("deleteServicePlant", () => {
  it("deletes a plant recorded by mistake", async () => {
    await expect(deleteServicePlant(form({ id: "sp1" }))).rejects.toThrow(
      "REDIRECT:/projects/service-plants?flash=Plant%20of%20Babu%20Raj%20deleted.",
    );
    expect(plants.remove).toHaveBeenCalledWith("sp1");
  });

  it("is DELETE_ROLES': a refused guard deletes nothing", async () => {
    vi.mocked(requireDeleter).mockRejectedValue(new Error("REDIRECT:/tickets"));
    await expect(deleteServicePlant(form({ id: "sp1" }))).rejects.toThrow("REDIRECT:/tickets");
    expect(plants.remove).not.toHaveBeenCalled();
  });

  it("keeps a plant with tickets — its history", async () => {
    plants.byId.mockResolvedValue(plant({ tickets_total: 2 }));
    await expect(deleteServicePlant(form({ id: "sp1" }))).rejects.toThrow(
      "REDIRECT:/projects/service-plants/sp1?error=",
    );
    expect(plants.remove).not.toHaveBeenCalled();
  });

  it("says so on the list when it was already deleted", async () => {
    plants.byId.mockResolvedValue(null);
    await expect(deleteServicePlant(form({ id: "sp1" }))).rejects.toThrow(
      "REDIRECT:/projects/service-plants?flash=That%20plant%20was%20already%20deleted.&flashType=error",
    );
  });

  it("shows the database's refusal on the plant's page", async () => {
    plants.remove.mockResolvedValue({ error: "permission denied" });
    await expect(deleteServicePlant(form({ id: "sp1" }))).rejects.toThrow(
      "REDIRECT:/projects/service-plants/sp1?error=permission%20denied",
    );
  });
});
