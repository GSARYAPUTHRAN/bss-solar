// @vitest-environment jsdom
// The tickets list page: the desk's and the coordinators' headers. The table
// is a client component with its own tests.
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

const { requireTicketRole, page, waitingRequests, ticketAssignees, brandStats } = vi.hoisted(() => ({
  requireTicketRole: vi.fn(),
  page: vi.fn(),
  waitingRequests: vi.fn(),
  ticketAssignees: vi.fn(),
  brandStats: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireTicketRole }));
vi.mock("@/server/data", () => ({
  ticketsRepository: { page, waitingRequests, pageForEngineer: vi.fn() },
  profilesRepository: { ticketAssignees },
  equipmentRepository: { brandStats },
}));
vi.mock("./actions", () => ({ approveRequest: vi.fn(), rejectRequest: vi.fn() }));
vi.mock("@/components/tickets-table", () => ({
  TicketsTable: (props: { viewer?: string }) => (
    <div data-testid="tickets" data-viewer={props.viewer ?? "manager"} />
  ),
}));
vi.mock("@/components/tickets/engineer-ticket-list", () => ({
  EngineerTicketList: () => <div data-testid="engineer-tickets" />,
}));

import type { WaitingRequest } from "@/lib/domain/ticket-approval";
import type { Profile } from "@/lib/types";
import TicketsPage from "./page";

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Admin" } as Profile;
const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam Prakash" } as Profile;
const RAHUL = { id: "c1", role: "coordinator", full_name: "Rahul Menon" } as Profile;

const REQUEST: WaitingRequest = {
  id: "t1",
  ticket_no: "BSS-2612-1001",
  ticket_type: "adhoc",
  created_at: "2026-12-26T04:30:00Z",
  nature_of_complaint: "Inverter shows a grid fault",
  client_name: "Anand Kumar",
  client_phone: "9847011111",
  address: "Kowdiar",
  plant_capacity: "3kW",
  created_by: "c1",
  created_by_name: "Rahul Menon",
  rejected_before: 3,
  site_ticket_count: 4,
  site_tickets: [
    {
      id: "t0",
      ticket_no: "BSS-2611-1001",
      ticket_type: "adhoc",
      status: "cancelled",
      approval: "rejected",
      created_at: "2026-11-20T04:30:00Z",
      service_date: null,
      nature_of_complaint: "Grid fault",
    },
  ],
};

/** The page hands each role to an async server component; jsdom needs it resolved. */
async function resolveServer(node: ReactElement): Promise<ReactElement> {
  const { type, props } = node as ReactElement<object>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return (type as (props: object) => Promise<ReactElement>)(props);
  }
  return node;
}

async function renderPage(profile: Profile, searchParams: Record<string, string> = {}) {
  requireTicketRole.mockResolvedValue(profile);
  return render(await resolveServer(await TicketsPage({ searchParams: Promise.resolve(searchParams) })));
}

beforeEach(() => {
  vi.clearAllMocks();
  page.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 10 });
  waitingRequests.mockResolvedValue([]);
  ticketAssignees.mockResolvedValue([]);
  brandStats.mockResolvedValue([]);
});

describe("the service desk's tickets list", () => {
  it.each([
    ["the office", ADMIN],
    ["a supervisor", SUPERVISOR],
  ])("tells %s that coordinators' requests need approval", async (_who, profile) => {
    await renderPage(profile);
    expect(screen.getByTestId("tickets")).toHaveAttribute("data-viewer", "manager");
    expect(
      screen.getByText(
        "Maintenance, 6-month checks and ad-hoc service visits. A coordinator's request needs your approval before an engineer is sent.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveClass("h-11", "md:h-8");
    // Nothing waits: no empty list on top.
    expect(screen.queryByRole("heading", { name: /needs approval/i })).not.toBeInTheDocument();
  });

  it("puts the requests waiting for approval on top, counted, with Approve and Reject", async () => {
    waitingRequests.mockResolvedValue([REQUEST, { ...REQUEST, id: "t2", ticket_no: "BSS-2612-1002" }]);
    await renderPage(SUPERVISOR);
    const list = screen.getByRole("region", { name: /needs approval/i });
    expect(within(list).getByText("2")).toBeInTheDocument();
    const card = within(list).getByRole("article", { name: /BSS-2612-1001/ });
    expect(within(card).getByText("Inverter shows a grid fault")).toBeInTheDocument();
    expect(within(card).getByText("Rahul Menon")).toBeInTheDocument();
    expect(within(card).getByText("3 earlier requests by Rahul Menon were rejected")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: /98470/ })).toHaveAttribute(
      "href",
      expect.stringMatching(/^tel:/),
    );
    expect(within(card).getByText(/4 other tickets for this plant, latest 1/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Approve: BSS-2612-1001" })).toHaveClass("h-11");
    expect(within(card).getByRole("button", { name: "Reject: BSS-2612-1001" })).toHaveClass("h-11");
  });

  it("draws the first five of many, with a link to them all", async () => {
    waitingRequests.mockResolvedValue(
      Array.from({ length: 7 }, (_, i) => ({ ...REQUEST, id: `t${i}`, ticket_no: `BSS-2612-100${i}` })),
    );
    const { unmount } = await renderPage(SUPERVISOR);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.getByLabelText("7 waiting")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all 7 requests" })).toHaveAttribute(
      "href",
      "/tickets?requests=all",
    );
    unmount();
    await renderPage(SUPERVISOR, { requests: "all" });
    expect(screen.getAllByRole("article")).toHaveLength(7);
    expect(screen.getByRole("link", { name: "Show fewer" })).toHaveAttribute("href", "/tickets");
  });

  it("offers no Show all for five", async () => {
    waitingRequests.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ ...REQUEST, id: `t${i}`, ticket_no: `BSS-2612-100${i}` })),
    );
    await renderPage(SUPERVISOR);
    expect(screen.getAllByRole("article")).toHaveLength(5);
    expect(screen.queryByRole("link", { name: /show all/i })).toBeNull();
  });

  it("does not offer a supervisor their own request; the office decides it", async () => {
    waitingRequests.mockResolvedValue([{ ...REQUEST, created_by: "sup-1" }]);
    const { unmount } = await renderPage(SUPERVISOR);
    expect(screen.queryByRole("button", { name: /approve|reject/i })).not.toBeInTheDocument();
    expect(screen.getByText(/another supervisor or the office must decide it/)).toBeInTheDocument();
    unmount();
    await renderPage(ADMIN);
    expect(screen.getByRole("button", { name: /^approve/i })).toBeInTheDocument();
  });

  it("someone looking for a ticket gets one line about the requests, not the cards", async () => {
    waitingRequests.mockResolvedValue([REQUEST]);
    await renderPage(ADMIN, { q: "Anand" });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "1 request needs approval" })).toHaveAttribute("href", "/tickets");
  });

  it("says so when the requests cannot be read, and still lists the tickets", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    waitingRequests.mockRejectedValue(new Error("down"));
    await renderPage(ADMIN);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not be loaded/);
    expect(screen.getByTestId("tickets")).toBeInTheDocument();
    logged.mockRestore();
  });
});

describe("a coordinator's tickets list", () => {
  it("offers Raise a ticket as a 44px tap target on a phone", async () => {
    await renderPage(RAHUL);
    expect(screen.getByTestId("tickets")).toHaveAttribute("data-viewer", "coordinator");
    const raise = screen.getByRole("link", { name: /raise a ticket/i });
    expect(raise).toHaveAttribute("href", "/tickets/new");
    expect(raise).toHaveClass("h-11", "md:h-8");
    // Their list leaves the charges out.
    expect(page).toHaveBeenCalledWith(expect.anything(), {
      withCharges: false,
      withRequests: true,
    });
    // How others' requests fared is the approvers'.
    expect(waitingRequests).not.toHaveBeenCalled();
  });
});
