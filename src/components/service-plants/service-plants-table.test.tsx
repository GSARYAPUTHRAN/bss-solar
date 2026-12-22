// @vitest-environment jsdom
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ServicePlantListRow } from "@/lib/types";
import { ServicePlantsTable } from "./service-plants-table";

const { push, replace, search } = vi.hoisted(() => ({
  push: vi.fn<(url: string) => void>(),
  replace: vi.fn<(url: string) => void>(),
  search: { current: "" },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  usePathname: () => "/projects/service-plants",
  useSearchParams: () => new URLSearchParams(search.current),
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  push.mockClear();
  replace.mockClear();
  search.current = "";
});

function plant(overrides: Partial<ServicePlantListRow> = {}): ServicePlantListRow {
  return {
    ...NO_PLANT_DETAILS,
    id: "sp1",
    client_name: "Babu Raj",
    client_phone: "9847098765",
    address: "Pattom",
    location_url: null,
    consumer_number: "11456 7890-1234",
    kseb_section: "Pattom",
    plant_capacity: "5kW",
    panel_brand: null,
    inverter_brand: null,
    installer: "SunTech Installers",
    installed_on: null,
    notes: null,
    created_by: "admin-1",
    created_at: "2026-06-01T04:30:00Z",
    updated_at: "2026-06-01T04:30:00Z",
    tickets_total: 3,
    open_tickets: 1,
    open_ticket_no: "BSS-2606-1007",
    last_visit_on: "2026-06-02",
    last_ticket_at: "2026-06-10T04:30:00Z",
    ...overrides,
  };
}

const SERVER = { total: 2, page: 1, pageSize: 25 };

describe("ServicePlantsTable", () => {
  it("lists each plant by client, with how to find them, who installed it and its tickets", () => {
    render(
      <ServicePlantsTable
        plants={[plant(), plant({ id: "sp2", client_name: "Mohammed Rafi", consumer_number: null, installer: "BSS", tickets_total: 0, open_tickets: 0 })]}
        server={SERVER}
      />,
    );
    const babu = screen.getByText("Babu Raj").closest("tr") as HTMLElement;
    expect(within(babu).getByText("11456 7890-1234")).toBeInTheDocument();
    expect(within(babu).getByText("SunTech Installers")).toBeInTheDocument();
    expect(within(babu).getAllByText("1 open").length).toBeGreaterThan(0);
    const rafi = screen.getByText("Mohammed Rafi").closest("tr") as HTMLElement;
    // No consumer number: the phone tells them apart.
    expect(within(rafi).getByText("9847098765")).toBeInTheDocument();
    expect(within(rafi).getByText("BSS, before the app")).toBeInTheDocument();
    expect(within(rafi).getAllByText("None yet").length).toBeGreaterThan(0);
  });

  it("opens a plant from its row", async () => {
    const user = userEvent.setup();
    render(<ServicePlantsTable plants={[plant()]} server={SERVER} />);
    const row = screen.getByRole("link", { name: "Babu Raj" });
    expect(row).toHaveAttribute("href", "/projects/service-plants/sp1");
    await user.click(row.closest("tr")!.lastElementChild!);
    expect(push).toHaveBeenCalledWith("/projects/service-plants/sp1");
  });

  it("filters to plants with an open ticket, or with none yet", async () => {
    const user = userEvent.setup();
    render(<ServicePlantsTable plants={[plant()]} server={SERVER} />);
    await user.click(screen.getByRole("combobox", { name: "Tickets" }));
    expect(screen.getByRole("option", { name: "With an open ticket" })).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "No tickets yet" }));
    expect(replace).toHaveBeenCalledWith(expect.stringContaining("tickets=none"), {
      scroll: false,
    });
  });

  it("offers to record a plant a search did not find", () => {
    search.current = "q=Thomas";
    render(<ServicePlantsTable plants={[]} server={{ total: 0, page: 1, pageSize: 25 }} />);
    expect(screen.getByText("No plants match “Thomas”")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /record a plant for “Thomas”/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/new?q=Thomas",
    );
  });

  it("says what the list is for when it is empty", () => {
    render(<ServicePlantsTable plants={[]} server={{ total: 0, page: 1, pageSize: 25 }} />);
    expect(screen.getByText("No service-only plants yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /record a plant/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/new",
    );
  });
});
