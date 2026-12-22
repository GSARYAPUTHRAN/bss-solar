// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatCurrency } from "@/lib/format";
import type { TicketListRow } from "@/lib/types";
import { TicketsTable, engineerOptions } from "./tickets-table";

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn<(url: string) => void>(),
  search: { current: "" },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace }),
  usePathname: () => "/tickets",
  useSearchParams: () => new URLSearchParams(search.current),
}));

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
  search.current = "";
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
const WIDE_ONLY_COLUMNS = ["Client", "Engineer", "Type", "Visit date", "Age", "Status"];

describe("TicketsTable — the service desk", () => {
  function renderDesk() {
    return render(
      <TicketsTable
        tickets={[ticket()]}
        engineers={[{ id: "eng-1", full_name: "Suresh", supervisor: false }]}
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

  it("makes New ticket a full-size tap target on a phone when the list is empty", () => {
    render(<TicketsTable tickets={[]} now={NOW} server={{ ...SERVER, total: 0 }} />);
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveClass("h-11", "md:h-8");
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

describe("TicketsTable — the desk's quick filters", () => {
  const SHYAM = { id: "sup-1", full_name: "Shyam Prakash", supervisor: true };
  const show = (viewerId?: string) =>
    render(
      <TicketsTable tickets={[ticket()]} engineers={[SHYAM]} viewerId={viewerId} now={NOW} server={SERVER} />,
    );
  const quick = (name: string) => screen.queryByRole("button", { name });

  it("sets the list's own filter in one tap, from the first page and without the status", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    search.current = "q=anand&page=3&status=completed";
    show("sup-1");
    expect(quick("Assigned to me")).toHaveAttribute("aria-pressed", "false");
    await user.click(quick("Assigned to me")!);
    expect(replace).toHaveBeenLastCalledWith("/tickets?q=anand&engineer=sup-1", { scroll: false });
    await user.click(quick("Unassigned")!);
    expect(replace).toHaveBeenLastCalledWith("/tickets?q=anand&engineer=unassigned", { scroll: false });
  });

  it("shows which is on, and a second tap clears it", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    search.current = "engineer=unassigned";
    show("sup-1");
    expect(quick("Unassigned")).toHaveAttribute("aria-pressed", "true");
    expect(quick("Assigned to me")).toHaveAttribute("aria-pressed", "false");
    await user.click(quick("Unassigned")!);
    expect(replace).toHaveBeenLastCalledWith("/tickets", { scroll: false });
  });

  it("offers \"Assigned to me\" only to someone tickets can be assigned to, and neither to a coordinator", () => {
    const { unmount } = show("admin-1");
    expect(quick("Assigned to me")).toBeNull();
    expect(quick("Unassigned")).toBeInTheDocument();
    unmount();
    render(<TicketsTable tickets={[ticket()]} viewer="coordinator" now={NOW} server={SERVER} />);
    expect(quick("Unassigned")).toBeNull();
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
    expect(raise).toHaveClass("h-11", "md:h-8");
  });
});

describe("TicketsTable — search by consumer number and phone", () => {
  it("says what it searches", () => {
    render(<TicketsTable tickets={[ticket()]} now={NOW} server={SERVER} />);
    expect(
      screen.getByPlaceholderText("Search ticket no., client, phone, consumer no.…"),
    ).toBeInTheDocument();
  });

  it("shows the consumer number under the client, so a number search shows why a row matched", () => {
    render(
      <TicketsTable
        tickets={[ticket({ consumer_number: "11456 7890-1234", client_phone: "98470 11111" })]}
        now={NOW}
        server={SERVER}
      />,
    );
    expect(cellUnder("BSS-2612-1001", "Client")).toHaveTextContent("11456 7890-1234");
    expect(phoneSummary("BSS-2612-1001")).toHaveTextContent("11456 7890-1234");
  });

  it("shows the phone when there is no consumer number", () => {
    render(
      <TicketsTable tickets={[ticket({ client_phone: "98470 11111" })]} now={NOW} server={SERVER} />,
    );
    expect(cellUnder("BSS-2612-1001", "Client")).toHaveTextContent("98470 11111");
  });

  it("offers the desk to raise a ticket for a caller it cannot find", () => {
    search.current = "q=11456 7890-1234";
    render(<TicketsTable tickets={[]} now={NOW} server={{ ...SERVER, total: 0 }} />);
    expect(screen.getByText("No tickets match “11456 7890-1234”")).toBeInTheDocument();
    expect(screen.queryByText("No service tickets yet")).toBeNull();
    const raise = screen.getByRole("link", { name: "Raise a ticket for “11456 7890-1234”" });
    expect(raise).toHaveAttribute("href", "/tickets/new?q=11456+7890-1234");
    expect(raise).toHaveClass("h-11", "md:h-8");
  });

  it("offers a coordinator the same, for their client", () => {
    search.current = "q=Meera";
    render(
      <TicketsTable tickets={[]} viewer="coordinator" now={NOW} server={{ ...SERVER, total: 0 }} />,
    );
    expect(screen.getByText(/a new problem for your client/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Raise a ticket for “Meera”" })).toHaveAttribute(
      "href",
      "/tickets/new?q=Meera",
    );
  });

  it("in the browser, finds a ticket by its client's phone typed with +91", async () => {
    render(
      <TicketsTable
        tickets={[
          ticket({ id: "t1", client_phone: "98470 11111" }),
          ticket({ id: "t2", ticket_no: "BSS-2612-1002", client_name: "Meera Nair", client_phone: "94470 22222" }),
        ]}
        now={NOW}
      />,
    );
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByPlaceholderText(/consumer no\./i), "+91 94470 22222");
    expect(screen.queryByText("BSS-2612-1001")).toBeNull();
    expect(screen.getByText("BSS-2612-1002")).toBeInTheDocument();
  });

  it("in the browser, offers to raise a ticket when nothing matches", async () => {
    render(<TicketsTable tickets={[ticket()]} now={NOW} />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByPlaceholderText(/consumer no\./i), "Rafi");
    expect(screen.getByRole("link", { name: "Raise a ticket for “Rafi”" })).toHaveAttribute(
      "href",
      "/tickets/new?q=Rafi",
    );
  });
});

describe("engineerOptions — the desk's engineer filter", () => {
  const people = [
    { id: "a", full_name: "Anil", supervisor: false },
    { id: "s", full_name: "Sobha", supervisor: true },
    { id: "v", full_name: "Vineeth", supervisor: false },
  ];

  it("names a supervisor who is not an engineer as one", () => {
    expect(engineerOptions(people)).toEqual([
      { value: "a", label: "Anil" },
      { value: "s", label: "Sobha (Supervisor)" },
      { value: "v", label: "Vineeth" },
    ]);
  });

  it("puts the viewer first as \"Assigned to me\" when tickets may be assigned to them", () => {
    expect(engineerOptions(people, "s")).toEqual([
      { value: "s", label: "Assigned to me" },
      { value: "a", label: "Anil" },
      { value: "v", label: "Vineeth" },
    ]);
  });

  it("offers no \"Assigned to me\" to a viewer who cannot hold tickets (the office)", () => {
    expect(engineerOptions(people, "office-1").map((o) => o.label)).not.toContain("Assigned to me");
  });
});
