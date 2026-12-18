// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  useHoldDialog,
} from "./dialog";

/** A form in a dialog whose save is "on its way" until the test says. */
function Saving({ saving }: { saving: boolean }) {
  useHoldDialog(saving);
  return <p>{saving ? "Saving…" : "Ready"}</p>;
}

function Harness({ controlled }: { controlled: boolean }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const control = controlled ? { open, onOpenChange: setOpen } : {};
  return (
    <>
      <button type="button" onClick={() => setSaving((s) => !s)}>
        toggle saving
      </button>
      <Dialog {...control}>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Record payment</DialogTitle>
          <DialogDescription>Money in.</DialogDescription>
          <Saving saving={saving} />
          <DialogClose>Cancel</DialogClose>
        </DialogContent>
      </Dialog>
    </>
  );
}

async function openDialog(controlled: boolean) {
  const user = userEvent.setup();
  render(<Harness controlled={controlled} />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  return user;
}

/** Toggle the save from outside the dialog without an outside "click". */
function toggleSaving() {
  act(() => {
    screen.getByRole("button", { name: "toggle saving", hidden: true }).click();
  });
}

describe.each([
  ["controlled", true],
  ["uncontrolled", false],
])("Dialog (%s) while a save is on its way", (_, controlled) => {
  it("stays open on Escape, an outside tap, × and Cancel", async () => {
    const user = await openDialog(controlled);
    toggleSaving();
    expect(screen.getByText("Saving…")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const close = screen.getByRole("button", { name: "Close" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(close).toBeDisabled();
    expect(cancel).toBeDisabled();
    await user.click(close);
    await user.click(cancel);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes as usual once the save is answered", async () => {
    const user = await openDialog(controlled);
    toggleSaving();
    toggleSaving();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("useHoldDialog", () => {
  it("does nothing outside a dialog", () => {
    render(<Saving saving />);
    expect(screen.getByText("Saving…")).toBeInTheDocument();
  });
});
