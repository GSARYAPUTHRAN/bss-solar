// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { formatCurrency } from "@/lib/format";
import type { ToCollect } from "@/lib/domain/to-collect";
import { StillToCollectSection } from "./still-to-collect";

const TO_COLLECT: ToCollect = {
  asOf: "2026-12-18",
  total: { count: 3, amount: 350000.5 },
  commissioned: { count: 1, amount: 50000.5 },
  inProgress: { count: 2, amount: 300000 },
  inProgressFirstStage: { count: 1, amount: 100000 },
  awaitingApproval: { count: 2, amount: 31000 },
  overpaid: { count: 1, amount: 840 },
  coordinators: {
    rows: [
      {
        id: "c-rahul",
        name: "Rahul Menon",
        projects: 2,
        shared: 1,
        dueNow: 25000.25,
        inProgress: 200000,
        total: 225000.25,
      },
      {
        id: "c-priya",
        name: "Priya Suresh",
        projects: 1,
        shared: 1,
        dueNow: 25000.25,
        inProgress: 0,
        total: 25000.25,
      },
      {
        id: null,
        name: "No coordinator",
        projects: 1,
        shared: 0,
        dueNow: 0,
        inProgress: 100000,
        total: 100000,
      },
    ],
    totals: { projects: 3, shared: 1, dueNow: 50000.5, inProgress: 300000, total: 350000.5 },
  },
  byStage: {
    rows: [
      { key: "kseb_portal_registration", label: "KSEB Portal Registration / PM Surya Ghar", projects: 1, contractValue: 200000, received: 100000, toCollect: 100000 },
      { key: "meter_installation", label: "Meter Installation", projects: 1, contractValue: 250000, received: 50000, toCollect: 200000 },
      { key: "commissioned", label: "Commissioned", projects: 1, contractValue: 150000, received: 99999.5, toCollect: 50000.5 },
    ],
    totals: { projects: 3, contractValue: 600000, received: 249999.5, toCollect: 350000.5 },
  },
  largest: [
    {
      workOrderId: "wo-1",
      projectId: "p-1",
      clientName: "Anil Kumar",
      clientPhone: "98765 43210",
      coordinatorNames: ["Rahul Menon", "Priya Suresh"],
      balanceDue: 50000.5,
      lastPaymentOn: null,
    },
  ],
};

function renderSection(t: ToCollect = TO_COLLECT, isCurrentMonth = true) {
  return render(
    <StillToCollectSection
      toCollect={t}
      monthLabel="November 2026"
      isCurrentMonth={isCurrentMonth}
    />,
  );
}

describe("by-stage table", () => {
  it("lists each stage with its projects, value, received and still to collect, and totals", () => {
    renderSection();
    const table = screen.getByTestId("to-collect-by-stage");
    expect(screen.getByText(/Live projects by stage · as of/)).toBeInTheDocument();
    const meter = within(table).getByTestId("by-stage-meter_installation");
    expect(meter).toHaveTextContent("Meter Installation");
    expect(meter).toHaveTextContent(formatCurrency(200000));
    const total = within(table).getByTestId("by-stage-total");
    expect(total).toHaveTextContent(formatCurrency(350000.5));
  });
});

describe("StillToCollectSection", () => {
  it("says it is as of today, and for a past month that it is not as at its end", () => {
    const { unmount } = renderSection();
    expect(
      screen.getByRole("heading", { name: "Still to collect · as of 18 Dec 2026" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not as at the end/)).not.toBeInTheDocument();
    unmount();
    renderSection(TO_COLLECT, false);
    expect(screen.getByText(/not as at the end of November 2026/)).toBeInTheDocument();
  });

  it("shows the three tiles, each opening exactly the rows it counts", () => {
    renderSection();
    const tile = (name: RegExp) => screen.getByRole("link", { name });
    expect(tile(/^still to collect/i)).toHaveAttribute(
      "href",
      "/projects?view=list&payment=pending&sort=balance_due&dir=desc",
    );
    expect(tile(/^still to collect/i)).toHaveTextContent(formatCurrency(350000.5));
    expect(tile(/^still to collect/i)).toHaveTextContent("3 live projects");
    expect(tile(/commissioned · due now/i)).toHaveAttribute(
      "href",
      "/projects?view=list&status=payment_pending&sort=balance_due&dir=desc",
    );
    expect(tile(/commissioned · due now/i)).toHaveTextContent(
      "1 plant · Outstanding Collections",
    );
    expect(tile(/^in progress/i)).toHaveAttribute(
      "href",
      "/projects?view=list&status=active&payment=pending&sort=balance_due&dir=desc",
    );
    expect(tile(/^in progress/i)).toHaveTextContent("2 projects · 1 at the first stage");
  });

  it("keeps awaiting approval and overpaid outside the total, each a link", () => {
    renderSection();
    expect(screen.getByText("Not in the total:")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /2 sales awaiting approval/ })).toHaveAttribute(
      "href",
      "/work-orders?status=pending&payment=pending",
    );
    expect(screen.getByRole("link", { name: /1 project overpaid by/ })).toHaveTextContent(
      formatCurrency(840),
    );
  });

  it("hides each part of the muted line at zero, and the line when both are", () => {
    renderSection({
      ...TO_COLLECT,
      awaitingApproval: { count: 0, amount: 0 },
      overpaid: { count: 0, amount: 0 },
    });
    expect(screen.queryByText("Not in the total:")).not.toBeInTheDocument();
  });

  it("lists coordinators with links, the No coordinator row without one, and the total", () => {
    renderSection();
    const table = screen.getByRole("table", { name: "Still to collect per coordinator" });
    expect(within(table).getByRole("link", { name: "Rahul Menon" })).toHaveAttribute(
      "href",
      "/projects?view=list&payment=pending&coordinator=c-rahul&sort=balance_due&dir=desc",
    );
    expect(within(table).queryByRole("link", { name: "No coordinator" })).not.toBeInTheDocument();
    const footer = within(table).getAllByRole("row").at(-1)!;
    expect(footer).toHaveTextContent("Total");
    expect(footer).toHaveTextContent(formatCurrency(350000.5));
  });

  it("lists the largest balances with a 40 px call button and no last payment as 'None since the advance'", () => {
    renderSection();
    const table = screen.getByRole("table", { name: "Largest balances on commissioned plants" });
    expect(within(table).getByRole("link", { name: "Anil Kumar" })).toHaveAttribute(
      "href",
      "/projects/p-1",
    );
    const call = within(table).getByRole("link", { name: "Call Anil Kumar" });
    expect(call).toHaveAttribute("href", "tel:9876543210");
    expect(call).toHaveClass("h-10", "w-10");
    expect(within(table).getAllByText(/None since the advance/).length).toBeGreaterThan(0);
    expect(table).toHaveTextContent("Rahul Menon + Priya Suresh");
    expect(
      screen.getByText("Every commissioned plant with a balance, largest first."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /See all 1 commissioned plant with a balance/ }),
    ).toHaveAttribute(
      "href",
      "/projects?view=list&status=payment_pending&sort=balance_due&dir=desc",
    );
  });

  it("says there is nothing to collect when every live project is paid up", () => {
    renderSection({
      ...TO_COLLECT,
      total: { count: 0, amount: 0 },
      commissioned: { count: 0, amount: 0 },
      inProgress: { count: 0, amount: 0 },
      inProgressFirstStage: { count: 0, amount: 0 },
      coordinators: {
        rows: [],
        totals: { projects: 0, shared: 0, dueNow: 0, inProgress: 0, total: 0 },
      },
      largest: [],
      byStage: {
        rows: [],
        totals: { projects: 0, contractValue: 0, received: 0, toCollect: 0 },
      },
    });
    expect(
      screen.getByText(/Nothing to collect: every live project is paid up/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^in progress/i })).toHaveTextContent("0 projects");
  });
});
