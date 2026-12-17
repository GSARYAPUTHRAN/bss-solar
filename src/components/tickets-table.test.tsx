// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatCurrency } from "@/lib/format";
import type { TicketListRow } from "@/lib/types";
import { TicketsTable } from "./tickets-table";

const { replace } = vi.hoisted(() => ({ replace: vi.fn<(url: string) => void>() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
  usePathname: () => "/tickets",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/loading/loading-context", () => ({ useLoading: () => ({ trackStart: vi.fn() }) }));

// jsdom lacks what Radix Select needs to open its list.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const NOW = Date.parse("2026-12-17T06:30:00Z");

beforeEach(() => {
  replace.mockClear();
  // In the browser the age follows the device clock.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

function ticket(overrides: Partial<TicketListRow> = {}): TicketListRow {
  return {
    id: "t1",
    ticket_no: "BSS-2612-1001",
    ticket_type: "adhoc",
    status: "open",
    scheduled_date: null,
    service_date: null,
    total: 1500,
    // Four days before NOW: past the 72-hour mark.
    created_at: "2026-12-13T06:30:00Z",
    project_id: "p1",
    client_name: "Anand Kumar",
    assigned_to: null,
    assignee_name: null,
    updated_at: "2026-12-13T06:30:00Z",
    closed_at: null,
    created_by: "coord-1",
    created_by_name: "Rahul",
    client_phone: null,
    address: null,
    plant_capacity: "3kW",
    consumer_number: null,
    kseb_section: null,
    panel_brand: "Demo Panels A",
    inverter_brand: null,
    ...overrides,
  };
}

const SERVER = { total: 1, page: 1, pageSize: 10 };

describe("TicketsTable — the service desk", () => {
  function renderDesk() {
    return render(
      <TicketsTable
        tickets={[ticket()]}
        engineers={[{ id: "eng-1", full_name: "Suresh" }]}
        brands={{ panel: ["Demo Panels A", "Demo Panels B"], inverter: ["Demo Inverters X"] }}
        now={NOW}
        server={SERVER}
      />,
    );
  }

  it("shows each ticket's age and its charges", () => {
    renderDesk();
    expect(screen.getByRole("columnheader", { name: /age/i })).toBeInTheDocument();
    expect(screen.getByText("4d")).toHaveClass("text-red-700");
    expect(screen.getByRole("columnheader", { name: /total/i })).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(1500))).toBeInTheDocument();
  });

  it("sorts by age through the list's own key", async () => {
    renderDesk();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Sort by Age" }));
    const [url] = replace.mock.calls.at(-1) ?? [];
    expect(new URL(url!, "http://bss.test").searchParams.get("sort")).toBe("age");
  });

  it.each([
    ["Panel brand", "Demo Panels B", "panel_brand", "Demo Panels B"],
    ["Panel brand", "Not recorded", "panel_brand", "not_recorded"],
    ["Inverter brand", "Demo Inverters X", "inverter_brand", "Demo Inverters X"],
  ])("filters by %s: %s", async (filter, option, key, value) => {
    renderDesk();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("combobox", { name: filter }));
    await user.click(await screen.findByRole("option", { name: option }));
    const [url] = replace.mock.calls.at(-1) ?? [];
    expect(new URL(url!, "http://bss.test").searchParams.get(key)).toBe(value);
  });

  it("offers the engineer filter", () => {
    renderDesk();
    expect(screen.getByRole("combobox", { name: "Engineer" })).toBeInTheDocument();
  });
});

describe("TicketsTable — a coordinator's clients", () => {
  it("leaves out the charges and the desk's filters", () => {
    render(
      <TicketsTable tickets={[ticket()]} viewer="coordinator" now={NOW} server={SERVER} />,
    );
    expect(screen.getByText("Anand Kumar")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /age/i })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /total/i })).not.toBeInTheDocument();
    expect(screen.queryByText(formatCurrency(1500))).not.toBeInTheDocument();
    for (const filter of ["Engineer", "Panel brand", "Inverter brand"]) {
      expect(screen.queryByRole("combobox", { name: filter })).not.toBeInTheDocument();
    }
  });

  it("invites them to raise the first ticket", () => {
    render(<TicketsTable tickets={[]} viewer="coordinator" now={NOW} server={{ ...SERVER, total: 0 }} />);
    expect(screen.getByRole("link", { name: /raise a ticket/i })).toHaveAttribute(
      "href",
      "/tickets/new",
    );
  });
});
