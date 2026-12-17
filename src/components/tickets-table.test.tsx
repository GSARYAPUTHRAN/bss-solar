// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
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

/** The row for a ticket number. */
function rowFor(ticketNo: string): HTMLElement {
  const row = screen.getAllByRole("row").find((r) => r.textContent?.includes(ticketNo));
  if (!row) throw new Error(`no row for ${ticketNo}`);
  return row;
}

/** A row's cell under the column header named `header`. */
function cellUnder(ticketNo: string, header: string): HTMLElement {
  const headers = screen.getAllByRole("columnheader").map((h) => h.textContent?.trim());
  const at = headers.indexOf(header);
  if (at < 0) throw new Error(`no "${header}" column in ${headers.join(", ")}`);
  return within(rowFor(ticketNo)).getAllByRole("cell")[at];
}

/** The ticket cell's phone summary (hidden from `md` up). */
function phoneSummary(ticketNo: string): HTMLElement {
  const summary = cellUnder(ticketNo, "Ticket No.").querySelector<HTMLElement>(".md\\:hidden");
  if (!summary) throw new Error(`no phone summary for ${ticketNo}`);
  return summary;
}

/** The columns a phone does not show (the ticket cell's summary stands in). */
const WIDE_ONLY_COLUMNS = ["Client", "Engineer", "Type", "Scheduled", "Age", "Status"];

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
    expect(within(cellUnder("BSS-2612-1001", "Age")).getByText("4d")).toHaveClass("text-red-700");
    expect(screen.getByRole("columnheader", { name: /total/i })).toBeInTheDocument();
    expect(screen.getByText(formatCurrency(1500))).toBeInTheDocument();
  });

  it("on a phone, keeps to the ticket cell: the client, type, engineer, status and age in one summary", () => {
    renderDesk();
    // Every other column, the charges included, steps aside below md.
    for (const header of [...WIDE_ONLY_COLUMNS, "Total"]) {
      const th = screen.getAllByRole("columnheader").find((h) => h.textContent?.trim() === header);
      expect(th, header).toHaveClass("hidden", "md:table-cell");
      expect(cellUnder("BSS-2612-1001", header), header).toHaveClass("hidden", "md:table-cell");
    }
    const ticketCell = cellUnder("BSS-2612-1001", "Ticket No.");
    expect(ticketCell).not.toHaveClass("hidden");

    const summary = phoneSummary("BSS-2612-1001");
    expect(summary).toHaveClass("md:hidden");
    expect(within(summary).getByText("Anand Kumar")).toBeInTheDocument();
    expect(summary).toHaveTextContent("Ad-hoc Issue");
    // Open with nobody on it: the desk's cue to act.
    expect(within(summary).getByText("Unassigned")).toHaveClass("text-amber-700");
    expect(within(summary).getByText("Open")).toBeInTheDocument();
    expect(within(summary).getByText("4d")).toHaveClass("text-red-700");
    // The charges stay on the wider screen.
    expect(summary).not.toHaveTextContent(formatCurrency(1500));
  });

  it("names the engineer on a phone, and says how long a closed ticket took", () => {
    render(
      <TicketsTable
        tickets={[
          ticket({
            ticket_type: "routine_6m",
            status: "completed",
            assigned_to: "eng-1",
            assignee_name: "Suresh",
            service_date: "2026-12-14",
            closed_at: "2026-12-14T10:30:00Z",
          }),
        ]}
        now={NOW}
        server={SERVER}
      />,
    );
    const summary = phoneSummary("BSS-2612-1001");
    expect(summary).toHaveTextContent("Routine (6-Month Check)");
    expect(within(summary).getByText(/Suresh/)).toBeInTheDocument();
    expect(within(summary).getByText("Completed")).toBeInTheDocument();
    expect(within(summary).getByText("Closed in 1d 4h")).toBeInTheDocument();
  });

  it("makes New Ticket a full-size tap target on a phone when the list is empty", () => {
    render(<TicketsTable tickets={[]} now={NOW} server={{ ...SERVER, total: 0 }} />);
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveClass("h-10", "md:h-8");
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
    expect(cellUnder("BSS-2612-1001", "Client")).toHaveTextContent("Anand Kumar");
    expect(screen.getByRole("columnheader", { name: /age/i })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /total/i })).not.toBeInTheDocument();
    expect(screen.queryByText(formatCurrency(1500))).not.toBeInTheDocument();
    for (const filter of ["Engineer", "Panel brand", "Inverter brand"]) {
      expect(screen.queryByRole("combobox", { name: filter })).not.toBeInTheDocument();
    }
  });

  it("on a phone, shows the client, status and age in the ticket cell — never the charges", () => {
    render(
      <TicketsTable tickets={[ticket()]} viewer="coordinator" now={NOW} server={SERVER} />,
    );
    for (const header of WIDE_ONLY_COLUMNS) {
      expect(cellUnder("BSS-2612-1001", header), header).toHaveClass("hidden", "md:table-cell");
    }
    const summary = phoneSummary("BSS-2612-1001");
    expect(within(summary).getByText("Anand Kumar")).toBeInTheDocument();
    expect(summary).toHaveTextContent("Ad-hoc Issue");
    expect(within(summary).getByText("Open")).toBeInTheDocument();
    expect(within(summary).getByText("4d")).toBeInTheDocument();
    expect(summary).not.toHaveTextContent(formatCurrency(1500));
  });

  it("invites them to raise the first ticket, with a full-size tap target on a phone", () => {
    render(<TicketsTable tickets={[]} viewer="coordinator" now={NOW} server={{ ...SERVER, total: 0 }} />);
    const raise = screen.getByRole("link", { name: /raise a ticket/i });
    expect(raise).toHaveAttribute("href", "/tickets/new");
    expect(raise).toHaveClass("h-10", "md:h-8");
  });
});
