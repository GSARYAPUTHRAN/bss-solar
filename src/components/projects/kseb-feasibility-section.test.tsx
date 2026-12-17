// @vitest-environment jsdom
// Amounts are compared through formatCurrency so the assertions do not depend on
// the ICU build's rupee formatting (Node prints paise, some browsers do not).
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { feasibilityStatus } from "@/lib/domain/kseb";
import { formatCurrency, formatDate } from "@/lib/format";
import { KsebFeasibilitySection } from "./kseb-feasibility-section";
import { IncentiveAmount } from "./incentive-badge";

const TODAY = "2026-10-10";

/** The <dd> paired with a <dt> label. */
function valueOf(label: string | RegExp): string | null {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent ?? null;
}

describe("KsebFeasibilitySection", () => {
  it("prices the customer's KSEB fees from the plant's kW", () => {
    render(
      <KsebFeasibilitySection
        feasibility={feasibilityStatus({ feasibilityDate: null, today: TODAY })}
        feasibilityDate={null}
        capacityKw={5}
        capacityLabel="5kW"
        ksebCollected={1000}
      />,
    );
    expect(valueOf("Feasibility fee")).toBe(formatCurrency(1000));
    expect(valueOf(/^Registration · 5 kW × /)).toBe(formatCurrency(5000));
    expect(valueOf(/GST 18%/)).toBe(formatCurrency(900));
    expect(valueOf("Total payable by customer")).toBe(formatCurrency(6900));
    expect(valueOf("Collected through BSS")).toBe(formatCurrency(1000));
    expect(valueOf("Feasibility date")).toBe("Not captured yet");
  });

  it("explains, rather than guesses, when the capacity has no kW figure", () => {
    render(
      <KsebFeasibilitySection
        feasibility={feasibilityStatus({ feasibilityDate: null, today: TODAY })}
        feasibilityDate={null}
        capacityKw={null}
        capacityLabel="Hybrid"
        ksebCollected={0}
      />,
    );
    expect(valueOf("Registration")).toBe("Capacity not in kW");
    expect(valueOf("Total payable by customer")).toBe("—");
    expect(screen.getByText(/“Hybrid” has no kW figure/)).toBeInTheDocument();
  });

  it("shows the deadline and the days left, and no renewal cost", () => {
    // Dated 25 days ago: the deadline is 5 days away.
    const status = feasibilityStatus({ feasibilityDate: "2026-09-15", today: TODAY });
    render(
      <KsebFeasibilitySection
        feasibility={status}
        feasibilityDate="2026-09-15"
        capacityKw={3}
        capacityLabel="3kW"
        ksebCollected={0}
      />,
    );
    expect(valueOf("Deadline")).toBe(formatDate("2026-10-15"));
    expect(valueOf("Days left")).toBe("5 days");
    expect(screen.getByText("Expiring · 5 days left")).toBeInTheDocument();
    expect(screen.queryByText("Renewals")).not.toBeInTheDocument();
    expect(screen.queryByText(/extension cost/i)).not.toBeInTheDocument();
    expect(screen.getByText(/is not renewed — commission the plant before the deadline/)).toBeInTheDocument();
    expect(screen.getByText(/the date comes with the work order/i)).toBeInTheDocument();
  });

  it("says how long ago a live project's feasibility expired", () => {
    // Dated 40 days ago: the deadline passed 10 days ago.
    const status = feasibilityStatus({ feasibilityDate: "2026-08-31", today: TODAY });
    render(
      <KsebFeasibilitySection
        feasibility={status}
        feasibilityDate="2026-08-31"
        capacityKw={3}
        capacityLabel="3kW"
        ksebCollected={0}
      />,
    );
    expect(valueOf("Deadline")).toBe(formatDate("2026-09-30"));
    expect(valueOf("Days left")).toBe("Expired 10 days ago");
    expect(screen.getByText("Expired 10 days ago", { selector: "span, div" })).toBeInTheDocument();
  });

  it("reads 'closed' once the plant is commissioned", () => {
    const status = feasibilityStatus({
      feasibilityDate: "2026-08-01",
      completedAt: "2026-09-15T06:00:00Z",
      isCompleted: true,
      today: TODAY,
    });
    render(
      <KsebFeasibilitySection
        feasibility={status}
        feasibilityDate="2026-08-01"
        capacityKw={3}
        capacityLabel="3kW"
        ksebCollected={0}
      />,
    );
    expect(valueOf("Days left")).toBe("Closed at commissioning");
  });
});

describe("KsebFeasibilitySection — custom plan and cancellation", () => {
  it("is just a note for a custom plan: no registration, no clock, no fees", () => {
    render(
      <KsebFeasibilitySection
        feasibility={feasibilityStatus({ feasibilityDate: null, today: TODAY })}
        feasibilityDate={null}
        capacityKw={null}
        capacityLabel="Inverter + panel"
        ksebCollected={0}
        plan="custom"
      />,
    );
    expect(
      screen.getByText("Custom plan — no KSEB registration or feasibility."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Feasibility validity")).not.toBeInTheDocument();
    expect(screen.queryByText("Customer KSEB fees")).not.toBeInTheDocument();
    expect(screen.queryByText("Feasibility not set")).not.toBeInTheDocument();
    // Nothing to flag as "capacity not in kW" either.
    expect(screen.queryByText(/has no kW figure/)).not.toBeInTheDocument();
  });

  it("a solar plant keeps its full breakdown", () => {
    render(
      <KsebFeasibilitySection
        feasibility={feasibilityStatus({ feasibilityDate: null, today: TODAY })}
        feasibilityDate={null}
        capacityKw={3}
        capacityLabel="3kW"
        ksebCollected={0}
        plan="solar"
      />,
    );
    expect(screen.getByText("Feasibility validity")).toBeInTheDocument();
    expect(screen.getByText("Customer KSEB fees")).toBeInTheDocument();
  });

  it.each(["cancelled", "refunded"] as const)(
    "says the clock stopped on a %s project, with no renewal cost",
    (cancellation) => {
      const status = feasibilityStatus({
        feasibilityDate: "2026-08-01",
        cancelledOn: "2026-09-15",
        isCancelled: true,
        today: TODAY,
      });
      render(
        <KsebFeasibilitySection
          feasibility={status}
          feasibilityDate="2026-08-01"
          capacityKw={3}
          capacityLabel="3kW"
          ksebCollected={0}
          cancellation={cancellation}
        />,
      );
      expect(valueOf("Days left")).toBe(`Stopped — project ${cancellation}`);
      expect(valueOf("Deadline")).toBe(formatDate("2026-08-31"));
      expect(screen.queryByText("Renewals")).not.toBeInTheDocument();
    },
  );

  it("a project commissioned before it was cancelled still reads as closed at commissioning", () => {
    const status = feasibilityStatus({
      feasibilityDate: "2026-08-01",
      completedAt: "2026-08-20T06:00:00Z",
      isCompleted: true,
      cancelledOn: "2026-09-15",
      isCancelled: true,
      today: TODAY,
    });
    render(
      <KsebFeasibilitySection
        feasibility={status}
        feasibilityDate="2026-08-01"
        capacityKw={3}
        capacityLabel="3kW"
        ksebCollected={0}
        cancellation="refunded"
        isCompleted
      />,
    );
    expect(valueOf("Days left")).toBe("Closed at commissioning");
  });
});

describe("IncentiveAmount", () => {
  it("shows an em dash when no incentive is set", () => {
    const { container } = render(<IncentiveAmount amount={null} paid={0} />);
    expect(container).toHaveTextContent("—");
  });

  it("shows the amount with its pending state", () => {
    render(<IncentiveAmount amount={2750} paid={0} />);
    expect(screen.getByText(formatCurrency(2750))).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
  });

  it("shows that it is paid once the instalments reach it", () => {
    render(<IncentiveAmount amount={2750} paid={2750} />);
    expect(screen.getByText("Paid")).toBeInTheDocument();
  });
});
