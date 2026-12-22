// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/tickets/actions", () => ({ assignTicket: vi.fn() }));

import { assignTicket } from "@/app/(app)/tickets/actions";
import { AssignDialog } from "./assign-dialog";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => vi.mocked(assignTicket).mockReset());

const TICKET = {
  id: "t1",
  ticket_no: "BSS-2612-1001",
  assigned_to: null,
  scheduled_date: null,
  assignee: null,
};
const ANIL = { id: "eng-1", full_name: "Anil Kumar", supervisor: false };

async function openAndChoose(user: ReturnType<typeof userEvent.setup>) {
  render(<AssignDialog ticket={TICKET} engineers={[ANIL]} canAddEngineer={false} />);
  await user.click(screen.getByRole("button", { name: "Assign engineer" }));
  await user.click(screen.getByRole("combobox", { name: /service engineer/i }));
  await user.click(await screen.findByRole("option", { name: "Anil Kumar" }));
  await user.type(screen.getByLabelText(/visit date/i), "2026-12-28");
  await user.click(screen.getByRole("button", { name: "Save" }));
}

describe("AssignDialog", () => {
  it("sends who goes and when, and closes", async () => {
    vi.mocked(assignTicket).mockResolvedValue({ ok: true, data: { message: "Assigned." } });
    await openAndChoose(userEvent.setup());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sent = vi.mocked(assignTicket).mock.calls[0][1];
    expect(Object.fromEntries(sent)).toEqual({
      id: "t1",
      assigned_to: "eng-1",
      scheduled_date: "2026-12-28",
    });
  });

  it("stays open with what was chosen when it is refused", async () => {
    vi.mocked(assignTicket).mockResolvedValue({ ok: false, error: "This ticket is closed." });
    await openAndChoose(userEvent.setup());
    expect(await screen.findByRole("alert")).toHaveTextContent("This ticket is closed.");
    expect(screen.getByRole("combobox", { name: /service engineer/i })).toHaveTextContent("Anil Kumar");
    expect(screen.getByLabelText(/visit date/i)).toHaveValue("2026-12-28");
  });

  it("starts from who holds it now", async () => {
    const user = userEvent.setup();
    render(
      <AssignDialog
        ticket={{ ...TICKET, assigned_to: "eng-1", scheduled_date: "2026-12-24" }}
        engineers={[ANIL]}
        canAddEngineer={false}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Change engineer or date" }));
    expect(screen.getByRole("combobox", { name: /service engineer/i })).toHaveTextContent("Anil Kumar");
    expect(screen.getByLabelText(/visit date/i)).toHaveValue("2026-12-24");
  });
});
