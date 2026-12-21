// @vitest-environment jsdom
// The tickets list page: the desk's and the coordinators' headers. The table
// is a client component with its own tests.
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketRole, page, ticketAssignees, brandStats } = vi.hoisted(() => ({
  requireTicketRole: vi.fn(),
  page: vi.fn(),
  ticketAssignees: vi.fn(),
  brandStats: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireTicketRole }));
vi.mock("@/server/data", () => ({
  ticketsRepository: { page, pageForEngineer: vi.fn() },
  profilesRepository: { ticketAssignees },
  equipmentRepository: { brandStats },
}));
vi.mock("@/components/tickets-table", () => ({
  TicketsTable: (props: { viewer?: string }) => (
    <div data-testid="tickets" data-viewer={props.viewer ?? "manager"} />
  ),
}));
vi.mock("@/components/tickets/engineer-ticket-list", () => ({
  EngineerTicketList: () => <div data-testid="engineer-tickets" />,
}));

import type { Profile } from "@/lib/types";
import TicketsPage from "./page";

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Admin" } as Profile;
const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam Prakash" } as Profile;
const RAHUL = { id: "c1", role: "coordinator", full_name: "Rahul Menon" } as Profile;

/** The page hands each role to an async server component; jsdom needs it resolved. */
async function resolveServer(node: ReactElement): Promise<ReactElement> {
  const { type, props } = node as ReactElement<object>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return (type as (props: object) => Promise<ReactElement>)(props);
  }
  return node;
}

async function renderPage(profile: Profile) {
  requireTicketRole.mockResolvedValue(profile);
  return render(await resolveServer(await TicketsPage({ searchParams: Promise.resolve({}) })));
}

beforeEach(() => {
  vi.clearAllMocks();
  page.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: 10 });
  ticketAssignees.mockResolvedValue([]);
  brandStats.mockResolvedValue([]);
});

describe("the service desk's tickets list", () => {
  it.each([
    ["the office", ADMIN],
    ["a supervisor", SUPERVISOR],
  ])("tells %s that coordinators' requests arrive unassigned", async (_who, profile) => {
    await renderPage(profile);
    expect(screen.getByTestId("tickets")).toHaveAttribute("data-viewer", "manager");
    expect(
      screen.getByText(
        "Maintenance, 6-month checks and ad-hoc service requests. Requests raised by coordinators arrive unassigned, for you to assign a service engineer or a supervisor.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveClass("h-10", "md:h-8");
  });
});

describe("a coordinator's tickets list", () => {
  it("offers Raise a ticket as a 40px tap target on a phone", async () => {
    await renderPage(RAHUL);
    expect(screen.getByTestId("tickets")).toHaveAttribute("data-viewer", "coordinator");
    const raise = screen.getByRole("link", { name: /raise a ticket/i });
    expect(raise).toHaveAttribute("href", "/tickets/new");
    expect(raise).toHaveClass("h-10", "md:h-8");
    // Their list leaves the charges out.
    expect(page).toHaveBeenCalledWith(expect.anything(), { withCharges: false });
  });
});
