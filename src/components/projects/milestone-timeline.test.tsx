// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/app/(app)/projects/actions", () => ({
  updateMilestone: vi.fn(),
  setMeterInstallation: vi.fn(),
}));

import type { ProjectMilestone } from "@/lib/types";
import { MilestoneTimeline } from "./milestone-timeline";

const TODAY = "2026-12-18";

function milestone(over: Partial<ProjectMilestone>): ProjectMilestone {
  return {
    id: "m",
    project_id: "p1",
    stage: "kseb_portal_registration",
    sort_order: 1,
    status: "pending",
    notes: null,
    completed_at: null,
    ...over,
  };
}

const SOLAR = [
  milestone({
    id: "m1",
    stage: "kseb_portal_registration",
    sort_order: 1,
    status: "completed",
    completed_at: "2026-08-02T05:00:00Z",
    completed_on: "2026-08-02",
  }),
  milestone({ id: "m5", stage: "wcr_submitted", sort_order: 5, status: "completed", completed_on: "2026-12-10" }),
  milestone({ id: "m6", stage: "meter_installation", sort_order: 6 }),
  milestone({ id: "m7", stage: "kseb_inspection_meter", sort_order: 7 }),
  milestone({ id: "m8", stage: "plant_commissioning", sort_order: 8 }),
];

const HANDOVER = [milestone({ id: "h", stage: "plant_commissioning", sort_order: 8 })];

const base = { projectId: "p1", today: TODAY };

describe("MilestoneTimeline", () => {
  it("a solar plant's steps end with the meter, the inspection and Plant Commissioning", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} />);
    expect(screen.getByText("KSEB Portal Registration / PM Surya Ghar")).toBeInTheDocument();
    expect(screen.getByText("Meter Installation")).toBeInTheDocument();
    expect(screen.getByText("KSEB Inspection")).toBeInTheDocument();
    expect(screen.getByText("Plant Commissioning")).toBeInTheDocument();
    expect(screen.queryByText("Handover")).not.toBeInTheDocument();
    expect(screen.queryByText(/Site Feasibility Survey/)).not.toBeInTheDocument();
  });

  it("a custom plan has one step, Handover", () => {
    render(<MilestoneTimeline {...base} milestones={HANDOVER} plan="custom" canEdit={false} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Handover")).toBeInTheDocument();
    expect(screen.queryByText("Plant Commissioning")).not.toBeInTheDocument();
  });

  it("the office edits each step in place, labelled by the plan's name for it", () => {
    render(<MilestoneTimeline {...base} milestones={HANDOVER} plan="custom" canEdit />);
    expect(screen.getByLabelText("Status for Handover")).toBeInTheDocument();
    expect(screen.getByLabelText("Notes for Handover")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("read-only (everyone else, or a cancelled project) has no forms at all", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} />);
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("no longer says completing a step records the feasibility date", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit />);
    expect(screen.queryByText(/records today as the KSEB feasibility/i)).not.toBeInTheDocument();
  });
});

describe("MilestoneTimeline — when it was done and who changed it", () => {
  it("a completed step says the day it was done", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} />);
    const stamps = screen.getAllByTestId("milestone-stamp").map((n) => n.textContent);
    expect(stamps).toContain("Done 02 Aug 2026");
    expect(stamps).toContain("Done 10 Dec 2026");
  });

  it("adds when it was last updated and by whom", () => {
    render(
      <MilestoneTimeline
        {...base}
        milestones={[
          milestone({
            id: "m5",
            stage: "wcr_submitted",
            sort_order: 5,
            status: "completed",
            completed_on: "2026-12-12",
            updated_at: "2026-12-18T06:00:00Z",
            updated_by: "u1",
            updated_by_name: "Anu",
          }),
        ]}
        plan="solar"
        canEdit={false}
      />,
    );
    expect(screen.getByTestId("milestone-stamp")).toHaveTextContent(
      "Done 12 Dec 2026 · updated 18 Dec 2026 by Anu",
    );
  });

  it("a coordinator who cannot read the person's profile reads 'by the office'", () => {
    render(
      <MilestoneTimeline
        {...base}
        milestones={[
          milestone({
            stage: "wcr_submitted",
            status: "completed",
            completed_on: "2026-12-12",
            updated_at: "2026-12-18T06:00:00Z",
            updated_by: "u1",
            updated_by_name: null,
          }),
        ]}
        plan="solar"
        canEdit={false}
      />,
    );
    expect(screen.getByTestId("milestone-stamp")).toHaveTextContent("updated 18 Dec 2026 by the office");
  });

  it("a completed step with no day on record says so", () => {
    render(
      <MilestoneTimeline
        {...base}
        milestones={[milestone({ stage: "plant_commissioning", sort_order: 8, status: "completed" })]}
        plan="solar"
        canEdit={false}
      />,
    );
    expect(screen.getByTestId("milestone-stamp")).toHaveTextContent("Done (day not recorded)");
  });

  it("a step nobody has touched says nothing", () => {
    render(<MilestoneTimeline {...base} milestones={HANDOVER} plan="custom" canEdit={false} />);
    expect(screen.queryByTestId("milestone-stamp")).not.toBeInTheDocument();
  });

  it("completing a step asks 'Done on' — today by default, never later than today", async () => {
    // Radix Select in jsdom.
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
    const { default: userEvent } = await import("@testing-library/user-event");
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit />);
    // The meter step is open: no day yet.
    const meter = screen.getByText("Meter Installation").closest("li") as HTMLElement;
    expect(meter.querySelector("input[name=completed_on]")).toBeNull();
    await userEvent.click(screen.getByLabelText("Status for Meter Installation"));
    await userEvent.click(await screen.findByRole("option", { name: "Completed" }));
    const day = screen.getByLabelText("Done on for Meter Installation") as HTMLInputElement;
    expect(day.type).toBe("date");
    expect(day.value).toBe(TODAY);
    expect(day.max).toBe(TODAY);
  });

  it("a completed step shows the day it was done, to correct", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit />);
    const day = screen.getByLabelText("Done on for WCR Submitted to KSEB") as HTMLInputElement;
    expect(day.value).toBe("2026-12-10");
    expect(day.max).toBe(TODAY);
  });
});

describe("MilestoneTimeline — a coordinator updates the Meter Installation step only", () => {
  it("shows the control on the meter step and nowhere else", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} meterEditable />);
    expect(screen.getByLabelText("Status for Meter Installation")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Status for/)).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    // Status and day only: no notes box, no step id to tamper with.
    expect(screen.queryByLabelText(/^Notes for/)).not.toBeInTheDocument();
    expect(document.querySelector("input[name=milestone_id]")).toBeNull();
  });

  it("a plan without the step (custom) gets nothing", () => {
    render(<MilestoneTimeline {...base} milestones={HANDOVER} plan="custom" canEdit={false} meterEditable />);
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("the office sees its own form on every step, not the coordinator's", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit meterEditable />);
    expect(screen.getAllByLabelText(/^Status for/)).toHaveLength(SOLAR.length);
    expect(screen.queryAllByTestId("milestone-form-meter")).toHaveLength(0);
  });
});

describe("MilestoneTimeline — days in stage", () => {
  it("the current step says how long the project has been in it, toned by how long", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} stageDays={15} />);
    const note = screen.getByText("In this stage for 15 days");
    // On the first open step (Meter Installation), not the last.
    expect(note.closest("li")).toHaveTextContent("Meter Installation");
    expect(note.className).toMatch(/red/);
    expect(screen.getAllByText(/in this stage/i)).toHaveLength(1);
  });

  it("a custom plan is waiting for its handover", () => {
    render(<MilestoneTimeline {...base} milestones={HANDOVER} plan="custom" canEdit={false} stageDays={0} />);
    expect(screen.getByText("Waiting for handover · since today")).toBeInTheDocument();
  });

  it("says nothing without a count (commissioned, cancelled)", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} />);
    expect(screen.queryByText(/in this stage/i)).not.toBeInTheDocument();
  });
});

describe("MilestoneTimeline — brands before commissioning", () => {
  const HINT = /record the panel and inverter brands under plant equipment/i;

  it("the office is told on the last open step while a brand is missing", () => {
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit brandsMissing />);
    const hint = screen.getByText(HINT);
    expect(hint.closest("li")).toHaveTextContent("Plant Commissioning");
    expect(screen.getAllByText(HINT)).toHaveLength(1);
  });

  it("not once they are recorded, nor where nothing can be edited", () => {
    const { unmount } = render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit />);
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    unmount();
    render(<MilestoneTimeline {...base} milestones={SOLAR} plan="solar" canEdit={false} brandsMissing />);
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});
