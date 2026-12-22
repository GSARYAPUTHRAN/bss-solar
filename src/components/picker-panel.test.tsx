// @vitest-environment jsdom
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PickerPanel } from "./picker-panel";

const media = vi.hoisted(() => ({ desktop: false }));
vi.mock("@/components/work-orders/use-desktop", () => ({ useIsDesktop: () => media.desktop }));

function Picker() {
  const [open, setOpen] = useState(false);
  return (
    <PickerPanel
      open={open}
      onOpenChange={setOpen}
      trigger={<button type="button">Choose</button>}
      title="Choose the client"
      description="Search by name."
    >
      <p>The list</p>
    </PickerPanel>
  );
}

const button = () => screen.getByRole("button", { name: "Choose", hidden: true });

describe("PickerPanel", () => {
  beforeEach(() => {
    media.desktop = false;
  });

  it("keeps the same button when the page learns it is on a wide screen", () => {
    const { rerender } = render(<Picker />);
    const before = button();
    media.desktop = true;
    rerender(<Picker />);
    expect(button()).toBe(before);
    fireEvent.click(before);
    expect(screen.getByText("The list")).toBeInTheDocument();
  });

  it("stays open when the layout changes under it", () => {
    const { rerender } = render(<Picker />);
    fireEvent.click(button());
    expect(screen.getByText("Choose the client")).toBeInTheDocument();
    media.desktop = true;
    rerender(<Picker />);
    expect(screen.getByText("The list")).toBeInTheDocument();
    expect(screen.queryByText("Choose the client")).not.toBeInTheDocument();
  });

  it.each([false, true])("hands focus back to the button on Escape (desktop: %s)", async (desktop) => {
    media.desktop = desktop;
    render(<Picker />);
    fireEvent.click(button());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("The list")).not.toBeInTheDocument());
    await waitFor(() => expect(button()).toHaveFocus());
  });
});
