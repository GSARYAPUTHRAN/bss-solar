// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StageDaysCell, StageDaysChip, StageDaysSuffix } from "./stage-days";

describe("stage day badges", () => {
  it("the chip reads the days in stage, toned by how long", () => {
    render(<StageDaysChip days={9} />);
    const chip = screen.getByText("9 days in stage");
    expect(chip.closest("[data-slot=badge]")!.className).toMatch(/amber/);
  });

  it("the cell reads Today on the first day, and a dash with no count", () => {
    const { unmount } = render(<StageDaysCell days={0} />);
    expect(screen.getByText("Today")).toBeInTheDocument();
    unmount();
    render(<StageDaysCell days={null} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("the suffix is red from two weeks, and nothing without a count", () => {
    const { container, unmount } = render(<StageDaysSuffix days={20} />);
    expect(screen.getByText("· 20 days").className).toMatch(/red/);
    unmount();
    const empty = render(<StageDaysSuffix days={null} />);
    expect(empty.container).toBeEmptyDOMElement();
    expect(container).toBeEmptyDOMElement();
    const chip = render(<StageDaysChip days={undefined} />);
    expect(chip.container).toBeEmptyDOMElement();
  });
});
