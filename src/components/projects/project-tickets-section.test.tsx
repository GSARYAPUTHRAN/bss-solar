// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { formatCurrency } from "@/lib/format";
import { ProjectTicketsSection, type ProjectTicket } from "./project-tickets-section";

const NOW = Date.parse("2026-10-05T06:30:00Z");

const TICKETS: ProjectTicket[] = [
  {
    id: "t1",
    ticket_no: "BSS-2610-1001",
    ticket_type: "routine_6m",
    status: "completed",
    scheduled_date: "2026-10-02",
    service_date: "2026-10-02",
    total: 1500,
    created_at: "2026-10-01T04:30:00Z",
    closed_at: "2026-10-02T10:30:00Z",
  },
  {
    id: "t2",
    ticket_no: null,
    ticket_type: "adhoc",
    status: "open",
    scheduled_date: null,
    service_date: null,
    total: null,
    // Raised 2 days 2 hours before NOW: past the 24-hour mark.
    created_at: "2026-10-03T04:30:00Z",
    closed_at: null,
  },
];

afterEach(() => {
  vi.useRealTimers();
});

describe("ProjectTicketsSection — office", () => {
  it("links each ticket, shows what it cost and offers a new one", () => {
    render(<ProjectTicketsSection projectId="p1" tickets={TICKETS} now={NOW} />);

    expect(screen.getByText("Service Tickets")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /bss-2610-1001/i })).toHaveAttribute(
      "href",
      "/tickets/t1",
    );
    expect(screen.getByText(formatCurrency(1500))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveAttribute(
      "href",
      "/tickets/new?project_id=p1",
    );
  });

  it("shows how long each ticket has been open, or took to close", () => {
    // In the browser the age follows the device clock, not the server's.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    render(<ProjectTicketsSection projectId="p1" tickets={TICKETS} now={NOW} />);
    expect(screen.getByText("Closed in 1d 6h")).toBeInTheDocument();
    expect(screen.getByText("2d 2h")).toBeInTheDocument();
  });

  it("invites the first ticket when there are none", () => {
    render(<ProjectTicketsSection projectId="p1" tickets={[]} now={NOW} />);
    expect(screen.getByText("No service tickets yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new ticket/i })).toBeInTheDocument();
  });
});

describe("ProjectTicketsSection — the sale's coordinators", () => {
  it("opens each ticket and raises a request, with no charges", () => {
    render(
      <ProjectTicketsSection projectId="p1" tickets={TICKETS} viewer="coordinator" now={NOW} />,
    );

    expect(screen.getByText("Service Tickets")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /bss-2610-1001/i })).toHaveAttribute(
      "href",
      "/tickets/t1",
    );
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("Open")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /raise a ticket/i })).toHaveAttribute(
      "href",
      "/tickets/new?project_id=p1",
    );
    expect(screen.queryByRole("link", { name: /new ticket/i })).not.toBeInTheDocument();
    // The service charge is the office's business.
    expect(screen.queryByText(formatCurrency(1500))).not.toBeInTheDocument();
  });

  it("gives Raise a ticket a 40px tap target on a phone", () => {
    render(<ProjectTicketsSection projectId="p1" tickets={[]} viewer="coordinator" now={NOW} />);
    expect(screen.getByRole("link", { name: /raise a ticket/i })).toHaveClass("h-10", "md:h-7");
  });

  it("tells them how to ask for a visit when there are none", () => {
    render(<ProjectTicketsSection projectId="p1" tickets={[]} viewer="coordinator" now={NOW} />);
    expect(screen.getByText("No service tickets yet")).toBeInTheDocument();
    expect(screen.getByText(/raise a ticket and the service desk will send an engineer/i)).toBeInTheDocument();
  });
});
