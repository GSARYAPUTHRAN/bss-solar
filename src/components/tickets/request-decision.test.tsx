// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/tickets/actions", () => ({ approveRequest: vi.fn(), rejectRequest: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { approveRequest, rejectRequest } from "@/app/(app)/tickets/actions";
import type { TicketAssignee } from "@/lib/domain/role";
import { RequestDecision } from "./request-decision";

const REQUEST = { id: "t1", ticketNo: "BSS-2612-1001", clientName: "Anand Kumar" };
const ENGINEERS = [
  { id: "e1", full_name: "Anil Kumar", role: "service_engineer", roles: ["service_engineer"] },
] as unknown as TicketAssignee[];

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => vi.clearAllMocks());

describe("RequestDecision", () => {
  it("approves with the engineer left for later unless one is chosen", async () => {
    vi.mocked(approveRequest).mockResolvedValue({ ok: true, data: { message: "Approved." } });
    const user = userEvent.setup();
    render(<RequestDecision request={REQUEST} engineers={ENGINEERS} />);
    await user.click(screen.getByRole("button", { name: /^approve/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Anand Kumar/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const sent = vi.mocked(approveRequest).mock.calls[0][1];
    expect(Object.fromEntries(sent)).toEqual({ id: "t1", assigned_to: "later", scheduled_date: "" });
    expect(toast.success).toHaveBeenCalledWith("Approved.");
  });

  it("keeps the reason typed when the answer is a refusal", async () => {
    vi.mocked(rejectRequest).mockResolvedValue({
      ok: false,
      error: "This request was already approved by Sobha.",
    });
    const user = userEvent.setup();
    render(<RequestDecision request={REQUEST} engineers={ENGINEERS} />);
    await user.click(screen.getByRole("button", { name: /^reject/i }));
    const reason = await screen.findByRole("textbox", { name: /reason/i });
    expect(reason).toBeRequired();
    await user.type(reason, "The plant is working");
    await user.click(screen.getByRole("button", { name: "Reject request" }));
    expect(await screen.findByText("This request was already approved by Sobha.")).toBeInTheDocument();
    expect(reason).toHaveValue("The plant is working");
  });

  it("offers only to approve a rejected one, and says it was rejected", async () => {
    vi.mocked(approveRequest).mockResolvedValue({ ok: true, data: { message: "Approved." } });
    const user = userEvent.setup();
    render(<RequestDecision request={REQUEST} engineers={ENGINEERS} rejected />);
    expect(screen.queryByRole("button", { name: /^reject/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /approve after all/i }));
    await user.click(await screen.findByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approveRequest).toHaveBeenCalled());
    expect(vi.mocked(approveRequest).mock.calls[0][1].get("was_rejected")).toBe("1");
  });
});
