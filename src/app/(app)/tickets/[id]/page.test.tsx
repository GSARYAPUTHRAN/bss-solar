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

describe("the service desk's ticket page", () => {
  const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" } as Profile;
  const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam" } as Profile;
  const COORDINATOR = { id: "coord-1", role: "coordinator", full_name: "Rahul" } as Profile;

  function deskTicket(site: "project" | "plant"): ServiceTicket {
    return {
      ...ticket("open"),
      project_id: site === "project" ? "p1" : null,
      service_plant_id: site === "plant" ? "sp1" : null,
      assigned_to: null,
      scheduled_date: null,
      project:
        site === "project"
          ? { id: "p1", work_order: { client_name: "Anand Kumar", address: "Kowdiar", client_phone: "98470 11111" } }
          : null,
      assignee: null,
      site: {
        client_name: site === "project" ? "Anand Kumar" : "Babu Raj",
        client_phone: site === "project" ? "98470 11111" : "98470 98765",
        address: site === "project" ? "Kowdiar" : "Pattom",
        plant_capacity: "5kW",
        consumer_number: null,
        kseb_section: null,
        panel_brand: null,
        inverter_brand: null,
        assignee_name: null,
        created_by_name: "BSS Office",
      },
    } as unknown as ServiceTicket;
  }

  async function renderDesk(profile: Profile, site: "project" | "plant") {
    requireTicketRole.mockResolvedValue(profile);
    byId.mockResolvedValue(deskTicket(site));
    return render(
      await resolveServer(
        await TicketDetailPage({
          params: Promise.resolve({ id: "t1" }),
          searchParams: Promise.resolve({}),
        }),
      ),
    );
  }

  it("takes the office to the ticket's project, and offers to move the ticket", async () => {
    await renderDesk(ADMIN, "project");
    expect(screen.getByRole("link", { name: /open project/i })).toHaveAttribute("href", "/projects/p1");
    expect(screen.queryByRole("link", { name: /open plant/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /move to another site/i })).toHaveAttribute(
      "href",
      "/tickets/t1/move",
    );
    expect(screen.getByRole("link", { name: /^edit$/i })).toHaveAttribute("href", "/tickets/t1/edit");
  });

  it("does not offer a supervisor the project, which they cannot open", async () => {
    await renderDesk(SUPERVISOR, "project");
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /move to another site/i })).toBeInTheDocument();
  });

  it("shows a service-only plant's client and takes the desk to the plant", async () => {
    await renderDesk(SUPERVISOR, "plant");
    expect(screen.getByRole("link", { name: /open plant/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/sp1",
    );
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/No project linked/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Babu Raj/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Call 98470 98765" })).toBeInTheDocument();
  });

  it("gives a coordinator none of the desk's links", async () => {
    await renderDesk(COORDINATOR, "project");
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /move to another site/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^edit$/i })).not.toBeInTheDocument();
  });
});
