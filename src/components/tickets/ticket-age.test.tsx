// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { TicketAge } from "./ticket-age";

const RAISED = "2026-12-10T04:30:00Z";
const raised = new Date(RAISED).getTime();
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("TicketAge", () => {
  it("shows how long an open ticket has waited, and keeps counting every minute", () => {
    vi.setSystemTime(raised + 59 * MINUTE);
    render(<TicketAge ticket={{ status: "open", createdAt: RAISED }} now={raised} />);
    expect(screen.getByText("59m")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(screen.getByText("1h")).toBeInTheDocument();
    expect(screen.queryByText("59m")).not.toBeInTheDocument();
  });

  it("turns amber after a day and red after three", () => {
    vi.setSystemTime(raised + 25 * 60 * MINUTE);
    const { unmount } = render(
      <TicketAge ticket={{ status: "scheduled", createdAt: RAISED }} now={raised} />,
    );
    expect(screen.getByText("1d 1h")).toHaveClass("text-amber-700");
    unmount();

    vi.setSystemTime(raised + 80 * 60 * MINUTE);
    render(<TicketAge ticket={{ status: "in_progress", createdAt: RAISED }} now={raised} />);
    expect(screen.getByText("3d 8h")).toHaveClass("text-red-700");
  });

  it("spells it out for a page header", () => {
    vi.setSystemTime(raised + 2 * 60 * MINUTE + 5 * MINUTE);
    render(<TicketAge ticket={{ status: "open", createdAt: RAISED }} now={raised} verbose />);
    expect(screen.getByText("Open for 2h 5m")).toBeInTheDocument();
  });

  it("says just now in the first minute, never \"for <1m\"", () => {
    vi.setSystemTime(raised + 20_000);
    const { unmount } = render(
      <TicketAge ticket={{ status: "open", approval: "pending", createdAt: RAISED }} now={raised} verbose />,
    );
    expect(screen.getByText("Raised just now")).toBeInTheDocument();
    unmount();
    render(<TicketAge ticket={{ status: "open", createdAt: RAISED }} now={raised} />);
    expect(screen.getByText("Just now")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(screen.getByText("1m")).toBeInTheDocument();
  });

  it("says how long a closed ticket took — and stops counting", () => {
    vi.setSystemTime(raised + 90 * 24 * 60 * MINUTE);
    render(
      <TicketAge
        ticket={{
          status: "completed",
          createdAt: RAISED,
          closedAt: new Date(raised + (3 * 24 + 2) * 60 * MINUTE).toISOString(),
        }}
        now={raised}
      />,
    );
    expect(screen.getByText("Closed in 3d 2h")).toHaveClass("text-muted-foreground");
  });

  it("renders nothing when there is no honest figure", () => {
    const { container } = render(
      <TicketAge ticket={{ status: "cancelled", createdAt: RAISED }} now={raised} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
