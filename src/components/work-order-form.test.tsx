// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatDate, todayISO } from "@/lib/format";
import type { WorkOrder } from "@/lib/types";

vi.mock("@/components/work-orders/use-desktop", () => ({ useIsDesktop: () => false }));

import { WorkOrderForm } from "./work-order-form";

// jsdom lacks what Radix Select needs to render its hidden form control.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const DIRECTORY = [
  { id: "admin-id", full_name: "BSS Admin", role: "admin" as const },
  { id: "rahul-id", full_name: "Rahul Menon", role: "coordinator" as const },
  { id: "priya-id", full_name: "Priya Suresh", role: "coordinator" as const },
];

const RAHUL = { id: "rahul-id", full_name: "Rahul Menon", role: "coordinator" as const };
const ADMIN = { id: "admin-id", full_name: "BSS Admin", role: "admin" as const };

const SOLAR = {
  id: "wo-1",
  client_name: "Anand Kumar",
  plan_type: "solar",
  plant_capacity: "3kW",
  order_date: "2026-09-01",
  total_cost: 195000,
  advance_amount: 20000,
  financing_type: "self",
  coordinators: [{ id: "rahul-id", full_name: "Rahul Menon", sort_order: 1, incentive: null }],
  project: null,
} as unknown as WorkOrder;

function renderForm(props: Partial<React.ComponentProps<typeof WorkOrderForm>> = {}) {
  return render(
    <WorkOrderForm
      action={async () => {}}
      cancelHref="/work-orders"
      submitLabel="Create Work Order"
      loadingText="Creating…"
      {...props}
    />,
  );
}

describe("WorkOrderForm — a new work order", () => {
  it("lets a coordinator add partners, starting as themself", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    expect(screen.getByRole("group", { name: "Coordinators" })).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add partner" })).toBeInTheDocument();
    expect(screen.getByText(/Sold together\? Add your partners/)).toBeInTheDocument();
    expect(
      document.querySelector('input[name="coordinator_ids"]'),
    ).toHaveAttribute("value", "rahul-id");
  });

  it("lets the office log it for anyone, starting as itself", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: ADMIN } });
    expect(screen.getByText("BSS Admin (me)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add coordinator" })).toBeInTheDocument();
    expect(screen.getByText(/the first is the coordinator who logged it/)).toBeInTheDocument();
  });

  it("starts as a solar plant, with a plan to choose", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    expect(screen.getByRole("radio", { name: "Solar plant" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Custom plan" })).not.toBeChecked();
    expect(screen.getByLabelText(/plant capacity/i)).toHaveAttribute("name", "plant_capacity");
    expect(screen.getByLabelText(/client name/i)).toBeRequired();
    expect(screen.getByLabelText(/total cost/i)).toBeRequired();
    expect(screen.getByLabelText(/order date/i)).toBeInTheDocument();
  });
});

describe("WorkOrderForm — the advance's details", () => {
  it("asks for how, when and the reference of the advance on a new order, all optional", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    expect(screen.getByRole("combobox", { name: /advance method/i })).toHaveTextContent(
      "Not recorded",
    );
    expect(screen.getByLabelText(/advance received on/i)).toHaveAttribute("name", "advance_paid_on");
    expect(screen.getByLabelText(/advance received on/i)).not.toBeRequired();
    expect(screen.getByLabelText(/advance reference/i)).toHaveAttribute("name", "advance_reference");
    expect(screen.getByLabelText(/advance reference/i)).not.toBeRequired();
  });

  it("starts an edit from what is stored", () => {
    renderForm({
      workOrder: {
        ...SOLAR,
        advance_method: "upi",
        advance_paid_on: "2025-02-04",
        advance_reference: "UPI 4410021199",
      },
    });
    expect(screen.getByRole("combobox", { name: /advance method/i })).toHaveTextContent("UPI");
    expect(screen.getByLabelText(/advance received on/i)).toHaveValue("2025-02-04");
    expect(screen.getByLabelText(/advance reference/i)).toHaveValue("UPI 4410021199");
  });

  it("follows the advance's lock: read-only to a coordinator once the office has reviewed the order", () => {
    renderForm({
      workOrder: { ...SOLAR, advance_method: "cheque", advance_reference: "CHQ 3003" },
      contractTermsLocked: true,
    });
    expect(screen.getByLabelText(/advance method/i)).toHaveValue("Cheque");
    expect(screen.getByLabelText(/advance method/i)).toHaveAttribute("readonly");
    expect(screen.getByLabelText(/advance reference/i)).toHaveAttribute("readonly");
    expect(document.querySelector('[name="advance_method"]')).toBeNull();
    expect(document.querySelector('[name="advance_paid_on"]')).toBeNull();
    expect(document.querySelector('[name="advance_reference"]')).toBeNull();
  });

  it("is open to the office on any order", () => {
    renderForm({
      workOrder: { ...SOLAR, advance_method: "cheque" },
      contractTermsLocked: false,
    });
    expect(screen.getByRole("combobox", { name: /advance method/i })).toBeInTheDocument();
    expect(document.querySelector('[name="advance_reference"]')).not.toBeNull();
  });
});

describe("WorkOrderForm — editing", () => {
  it("has no coordinators to pick: changing the team is its own action", () => {
    renderForm({ workOrder: SOLAR, submitLabel: "Save Changes" });
    expect(screen.queryByRole("group", { name: "Coordinators" })).not.toBeInTheDocument();
    expect(document.querySelector('input[name="coordinator_ids"]')).toBeNull();
    expect(document.querySelector('input[name="id"]')).toHaveAttribute("value", "wo-1");
  });

  it("lets the plan change while the order has no project", () => {
    renderForm({ workOrder: SOLAR });
    expect(screen.getByRole("radio", { name: "Solar plant" })).toBeChecked();
    expect(screen.getByLabelText(/plant capacity/i)).toHaveValue("3kW");
  });

  it("fixes the plan once a project exists, and says so", () => {
    renderForm({
      workOrder: {
        ...SOLAR,
        plan_type: "custom",
        plant_capacity: "Inverter + panel",
        project: {
          id: "proj-1",
          current_stage: "plant_commissioning",
          is_completed: false,
          cancellation: null,
        },
      },
    });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(
      screen.getByText(/Custom plan — fixed once the project has started\./),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/what was sold/i)).toHaveValue("Inverter + panel");
    expect(document.querySelector('input[name="plan_type"]')).toHaveAttribute("value", "custom");
  });

  it("shows the money read-only to a coordinator once the office has reviewed the order", () => {
    renderForm({ workOrder: SOLAR, contractTermsLocked: true });
    expect(screen.getByLabelText(/total cost/i)).toHaveAttribute("readonly");
    expect(document.querySelector('input[name="total_cost"]')).toBeNull();
  });
});

describe("WorkOrderForm — the KSEB feasibility date", () => {
  const field = () => screen.getByLabelText(/kseb feasibility date/i);

  it("asks for it when a solar plant is logged: required, never in the future", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    expect(field()).toHaveAttribute("name", "feasibility_date");
    expect(field()).toHaveAttribute("type", "date");
    expect(field()).toBeRequired();
    expect(field()).toHaveAttribute("max", todayISO());
    expect(screen.getByText(/Valid 30 days from this date and never renewed/)).toBeInTheDocument();
  });

  it("is required for the office too", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: ADMIN } });
    expect(field()).toBeRequired();
  });

  it("steps aside for a custom plan, and keeps what was typed for the way back", async () => {
    const user = userEvent.setup();
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    await user.type(field(), "2026-12-01");

    await user.click(screen.getByRole("radio", { name: "Custom plan" }));
    const hidden = document.querySelector('input[name="feasibility_date"]') as HTMLInputElement;
    // Neither shown, posted nor required.
    expect(hidden).toBeDisabled();
    expect(hidden.closest(".hidden")).not.toBeNull();
    expect(new FormData(hidden.form!).has("feasibility_date")).toBe(false);

    await user.click(screen.getByRole("radio", { name: "Solar plant" }));
    expect(field()).toBeEnabled();
    expect(field()).toHaveValue("2026-12-01");
  });

  it("is optional on an edit and starts from what is stored", () => {
    renderForm({ workOrder: { ...SOLAR, feasibility_date: "2026-12-01" } as WorkOrder });
    expect(field()).not.toBeRequired();
    expect(field()).toHaveValue("2026-12-01");
    expect(screen.getByText(/Leave blank if KSEB has not issued it yet/)).toBeInTheDocument();
  });

  it("is not shown for a custom plan's edit", () => {
    renderForm({
      workOrder: { ...SOLAR, plan_type: "custom", plant_capacity: "1 panel" } as WorkOrder,
    });
    expect(document.querySelector('input[name="feasibility_date"]')).toBeDisabled();
  });

  it("becomes required when a pending custom plan is switched to a solar plant", async () => {
    const user = userEvent.setup();
    renderForm({
      workOrder: {
        ...SOLAR,
        plan_type: "custom",
        plant_capacity: "1 panel",
        feasibility_date: null,
      } as WorkOrder,
    });
    await user.click(screen.getByRole("radio", { name: "Solar plant" }));
    expect(field()).toBeEnabled();
    expect(field()).toBeRequired();
    expect(screen.getByText(/Valid 30 days from this date and never renewed/)).toBeInTheDocument();
    expect(screen.queryByText(/Leave blank if KSEB has not issued it yet/)).not.toBeInTheDocument();
  });

  it("is read-only to a coordinator once the office has reviewed it — ask the office", () => {
    renderForm({
      workOrder: { ...SOLAR, status: "approved", feasibility_date: "2026-12-01" } as WorkOrder,
      feasibilityLocked: true,
    });
    expect(field()).toHaveAttribute("readonly");
    expect(field()).toHaveValue(formatDate("2026-12-01"));
    expect(document.querySelector('input[name="feasibility_date"]')).toBeNull();
    expect(screen.getByText("Ask the office to correct the feasibility date.")).toBeInTheDocument();
  });
});

describe("WorkOrderForm — the site's Google Maps link", () => {
  it("asks for an optional https link, with how to get one", () => {
    renderForm({ team: { directory: DIRECTORY, viewer: RAHUL } });
    const link = screen.getByLabelText(/google maps link/i);
    expect(link).not.toBeRequired();
    expect(link).toHaveAttribute("type", "url");
    expect(link).toHaveAttribute("name", "location_url");
    expect(link).toHaveAttribute("pattern", "https://\\S+");
    expect(link).toHaveAttribute("maxLength", "2000");
    expect(link).toHaveClass("h-11");
    expect(screen.getByText(/drop a pin on the house, tap Share and paste the link/)).toBeInTheDocument();
  });

  it("starts an edit from the stored pin", () => {
    renderForm({
      workOrder: { ...SOLAR, location_url: "https://maps.app.goo.gl/AbC123" },
      submitLabel: "Save",
    });
    expect(screen.getByLabelText(/google maps link/i)).toHaveValue("https://maps.app.goo.gl/AbC123");
  });
});
