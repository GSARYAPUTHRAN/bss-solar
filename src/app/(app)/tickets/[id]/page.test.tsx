// @vitest-environment jsdom
// The engineer's job page. The service desk — the office and supervisors —
// keeps the sheet and reopens closed work, so that is who the copy names.
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { requireTicketRole, engineerTicket, byId } = vi.hoisted(() => ({
  requireTicketRole: vi.fn(),
  engineerTicket: vi.fn(),
  byId: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireTicketRole }));
vi.mock("@/server/data", () => ({ ticketsRepository: { engineerTicket, byId } }));
vi.mock("../actions", () => ({ deleteTicket: vi.fn() }));
// Client pieces with tests of their own.
vi.mock("@/components/tickets/ticket-status-actions", () => ({
  TicketStatusActions: () => <div data-testid="status-actions" />,
}));
vi.mock("@/components/tickets/service-report-button", () => ({
  ServiceReportButton: () => null,
}));
vi.mock("@/components/tickets/service-sheet-view", () => ({ ServiceSheetView: () => null }));
vi.mock("@/components/tickets/site-card", () => ({ SiteCard: () => null }));

import type { EngineerTicketRow, Profile, ServiceTicket, TicketStatus } from "@/lib/types";
import TicketDetailPage from "./page";

const ENGINEER = { id: "eng-1", role: "service_engineer", full_name: "Anil Kumar" } as Profile;

/** The page hands each role to an async server component; jsdom needs it resolved. */
async function resolveServer(node: ReactElement): Promise<ReactElement> {
  const { type, props } = node as ReactElement<object>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return (type as (props: object) => Promise<ReactElement>)(props);
  }
  return node;
}

function job(status: TicketStatus): EngineerTicketRow {
  return {
    id: "t1",
    ticket_no: "BSS-2612-1001",
    ticket_type: "adhoc",
    status,
    scheduled_date: "2026-12-16",
    service_date: status === "completed" ? "2026-12-16" : null,
    nature_of_complaint: "Inverter shows a grid fault",
    created_at: "2026-12-15T04:30:00Z",
    project_id: "p1",
    client_name: "Anand Kumar",
    client_phone: "98470 11111",
    address: "Kowdiar",
    plant_capacity: "3kW",
    consumer_number: null,
    kseb_section: null,
    panel_brand: null,
    inverter_brand: null,
    commissioned_on: null,
    plan_type: "solar",
    site_kind: "project",
    service_plant_id: null,
    location_url: null,
    consumer_key: null,
    client_phone_digits: "9847011111",
    installer: "BSS",
  };
}

function ticket(status: TicketStatus): ServiceTicket {
  return {
    id: "t1",
    ticket_no: "BSS-2612-1001",
    ticket_type: "adhoc",
    status,
    created_at: "2026-12-15T04:30:00Z",
    closed_at: status === "completed" ? "2026-12-16T10:30:00Z" : null,
    service_date: status === "completed" ? "2026-12-16" : null,
    site: null,
  } as unknown as ServiceTicket;
}

async function renderJob(status: TicketStatus) {
  engineerTicket.mockResolvedValue(job(status));
  byId.mockResolvedValue(ticket(status));
  return render(
    await resolveServer(
      await TicketDetailPage({
        params: Promise.resolve({ id: "t1" }),
        searchParams: Promise.resolve({}),
      }),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketRole.mockResolvedValue(ENGINEER);
});

describe("the engineer's job page", () => {
  it("says the service desk records the sheet", async () => {
    await renderJob("in_progress");
    expect(screen.getByTestId("status-actions")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Recorded by the service desk — share your readings and findings with them to update it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/the office/i)).not.toBeInTheDocument();
  });

  it("sends them to the service desk when a closed ticket needs more work", async () => {
    await renderJob("completed");
    expect(screen.queryByTestId("status-actions")).not.toBeInTheDocument();
    expect(
      screen.getByText("This ticket is closed. Contact the service desk if it needs more work."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/the office/i)).not.toBeInTheDocument();
  });
});
