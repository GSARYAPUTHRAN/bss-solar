// @vitest-environment jsdom
// Amounts are compared through formatCurrency so the assertions do not depend on
// the ICU build's rupee formatting.
import type { ComponentProps } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { formatCurrency } from "@/lib/format";
import type { ProjectListRow } from "@/lib/types";
import { ProjectBoardCard } from "./project-board-card";
import {
  PAID_INCENTIVE,
  PART_PAID_INCENTIVE,
  PENDING_INCENTIVE,
  PRIYA,
  RAHUL,
  projectListRow,
  sharedSale,
  toBoardRow,
} from "./project-list-row.fixture";
import type { ProjectBoardRow } from "@/lib/domain/project-list";

/** The card as the office sees it unless a test says otherwise. */
function card(project: ProjectBoardRow, props: Partial<ComponentProps<typeof ProjectBoardCard>> = {}) {
  return <ProjectBoardCard project={project} showCoordinator viewerId={RAHUL} {...props} />;
}

describe("ProjectBoardCard — incentive", () => {
  it("shows the incentive total and whether it is paid", () => {
    render(card(projectListRow({ ...PENDING_INCENTIVE })));
    const line = screen.getByText("Incentive").parentElement;
    expect(line).toHaveTextContent(formatCurrency(5000));
    expect(line).toHaveTextContent("Pending");
  });

  it("words it as the coordinator's own for a coordinator", () => {
    render(card(projectListRow({ ...PENDING_INCENTIVE }), { showCoordinator: false }));
    expect(screen.getByText("Your incentive").parentElement).toHaveTextContent(
      formatCurrency(5000),
    );
    expect(screen.queryByText("Incentive")).toBeNull();
  });

  it("says Partly paid on a shared sale where only some have been paid", () => {
    render(
      card(
        sharedSale({
          incentive_total: 12000,
          incentive_paid: 6000,
          incentive_unpaid: 6000,
          incentive_count: 2,
          incentive_unpaid_count: 1,
        }),
      ),
    );
    const line = screen.getByText("Incentive").parentElement;
    expect(line).toHaveTextContent(formatCurrency(12000));
    expect(line).toHaveTextContent("Partly paid");
  });

  it("shows what instalments have paid of one person's incentive, and Partly paid", () => {
    render(card(projectListRow({ ...PART_PAID_INCENTIVE })));
    const line = screen.getByText("Incentive").parentElement;
    expect(line).toHaveTextContent(formatCurrency(6000));
    expect(line).toHaveTextContent(`${formatCurrency(4000)} paid`);
    expect(line).toHaveTextContent("Partly paid");
  });

  it("says Paid once it is all paid", () => {
    render(card(projectListRow({ ...PAID_INCENTIVE })));
    expect(screen.getByText("Incentive").parentElement).toHaveTextContent("Paid");
  });

  it("reads the paid total as the database's numeric string", () => {
    render(
      card(
        projectListRow({
          ...PART_PAID_INCENTIVE,
          incentive_paid: "4000.00" as unknown as number,
        }),
      ),
    );
    expect(screen.getByText("Incentive").parentElement).toHaveTextContent("Partly paid");
  });

  it("leaves the incentive out when none is set", () => {
    render(card(projectListRow()));
    expect(screen.queryByText("Incentive")).toBeNull();
    expect(screen.queryByText("Your incentive")).toBeNull();
  });

  it("does not read the deprecated single-incentive columns", () => {
    render(card(projectListRow({ coordinator_incentive: 7000, incentive_paid_on: "2026-05-20" })));
    expect(screen.queryByText("Incentive")).toBeNull();
  });
});

describe("ProjectBoardCard — who is on the sale", () => {
  it("names everyone for the office", () => {
    render(card(sharedSale()));
    expect(screen.getByText("Rahul Menon & Priya Suresh")).toBeInTheDocument();
  });

  it("names the partners for a coordinator", () => {
    render(card(sharedSale(), { showCoordinator: false, viewerId: PRIYA }));
    expect(screen.getByText("with Rahul Menon")).toBeInTheDocument();
    expect(screen.queryByText(/Priya/)).toBeNull();
  });

  it("says nothing to a coordinator about a sale of their own", () => {
    render(card(projectListRow(), { showCoordinator: false }));
    expect(screen.queryByText(/Rahul/)).toBeNull();
    expect(screen.queryByText(/^with /)).toBeNull();
  });
});

describe("ProjectBoardCard — status", () => {
  it("badges a cancelled or refunded project", () => {
    const { rerender } = render(card(projectListRow({ cancellation: "cancelled" })));
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    rerender(card(projectListRow({ cancellation: "refunded" })));
    expect(screen.getByText("Refunded")).toBeInTheDocument();
  });

  it("badges nothing for a live solar project", () => {
    render(card(projectListRow()));
    expect(screen.queryByText("Cancelled")).toBeNull();
    expect(screen.queryByText("Refunded")).toBeNull();
    expect(screen.queryByText("Custom plan")).toBeNull();
  });

  it("badges a custom plan and shows what was sold", () => {
    render(
      card(
        projectListRow({
          plan_type: "custom",
          plant_capacity: "Inverter + panel",
          milestones_done: 0,
          milestones_total: 1,
        }),
      ),
    );
    expect(screen.getByText("Custom plan")).toBeInTheDocument();
    expect(screen.getByText(/Inverter \+ panel/)).toBeInTheDocument();
    expect(screen.getByText("0/1 milestone")).toBeInTheDocument();
  });

  it("marks a commissioned plant, and a custom plan as handed over", () => {
    const { rerender } = render(card(projectListRow({ is_completed: true })));
    expect(screen.getByLabelText("Commissioned")).toBeInTheDocument();
    rerender(card(projectListRow({ is_completed: true, plan_type: "custom" })));
    expect(screen.getByLabelText("Handed over")).toBeInTheDocument();
  });

  it("does not tick a commissioned project that was then refunded", () => {
    render(card(projectListRow({ is_completed: true, cancellation: "refunded" })));
    expect(screen.queryByLabelText("Commissioned")).toBeNull();
    expect(screen.getByText("Refunded")).toBeInTheDocument();
  });

  it("flags a payment pending on a commissioned plant", () => {
    render(card(projectListRow({ is_completed: true, payment_pending: true })));
    expect(screen.getByText(/Payment pending/)).toBeInTheDocument();
  });

  it("never flags a payment pending on a refunded project", () => {
    render(
      card(
        projectListRow({ is_completed: true, payment_pending: true, cancellation: "refunded" }),
      ),
    );
    expect(screen.queryByText(/Payment pending/)).toBeNull();
  });

  it("links to the project", () => {
    render(card(projectListRow()));
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/projects/20000000-0000-0000-0000-000000000001",
    );
  });
});

describe("ProjectBoardCard — days in stage", () => {
  it("shows how long the project has been in its stage", () => {
    render(card(projectListRow({ days_in_stage: 3 })));
    expect(screen.getByText("3 days in stage")).toBeInTheDocument();
  });

  it("turns amber from a week and red from two", () => {
    render(card(projectListRow({ days_in_stage: 8 })));
    expect(screen.getByText("8 days in stage").closest("[data-slot=badge]")!.className).toMatch(
      /amber/,
    );
  });

  it("is red at two weeks", () => {
    render(card(projectListRow({ days_in_stage: 14 })));
    expect(screen.getByText("14 days in stage").closest("[data-slot=badge]")!.className).toMatch(
      /red/,
    );
  });

  it("says nothing on a commissioned or closed project (the view gives no count)", () => {
    render(card(projectListRow({ days_in_stage: null, is_completed: true })));
    expect(screen.queryByText(/in stage/i)).not.toBeInTheDocument();
  });
});

describe("ProjectBoardCard — the board's columns", () => {
  // The board is sent only BOARD_COLUMNS; the card must say the same from them
  // as from a whole row — every badge, the team, the incentive and progress.
  const rows: [string, ProjectListRow][] = [
    ["a live sale", projectListRow({ feasibility_date: "2026-09-01", feasibility_valid_until: "2026-10-01", feasibility_days_left: 3 })],
    ["an expired feasibility on a loan", projectListRow({ financing_type: "loan", loan_bank_name: "SBI", feasibility_date: "2026-08-01", feasibility_valid_until: "2026-08-31", feasibility_days_left: -4, days_in_stage: 20 })],
    ["a commissioned plant still owed money", projectListRow({ is_completed: true, payment_pending: true, total_cost: 200000, advance_amount: 20000, payments_total: 100000, written_off_total: 5000, refunded_total: 1000, days_in_stage: null })],
    ["a shared sale part paid", sharedSale({ ...PART_PAID_INCENTIVE })],
    ["a refunded custom plan", projectListRow({ plan_type: "custom", cancellation: "refunded", plant_capacity: "Inverter" })],
  ];

  for (const [name, row] of rows) {
    it(`shows ${name} the same`, () => {
      const whole = render(card(row)).container.innerHTML;
      const cut = render(card(toBoardRow(row))).container.innerHTML;
      expect(cut).toBe(whole);
    });
  }
});
