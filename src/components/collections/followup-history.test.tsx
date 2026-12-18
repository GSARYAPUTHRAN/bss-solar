// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({ followupHistory: vi.fn() }));
vi.mock("@/app/(app)/collections/actions", () => actions);

import type { Followup } from "@/lib/domain/collections";
import { FollowupHistory } from "./followup-history";

const WO = "00000000-0000-4000-8000-000000000001";

function entry(id: string, note: string): Followup {
  return {
    id,
    workOrderId: WO,
    outcome: "called",
    note,
    promisedOn: null,
    nextFollowupOn: null,
    createdByName: "BSS Admin",
    createdAt: "2026-12-18T05:00:00.000Z",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FollowupHistory", () => {
  it("reads the list when first opened, and not before", async () => {
    const user = userEvent.setup();
    actions.followupHistory.mockResolvedValue({ ok: true, data: [entry("f-1", "first call")] });
    render(<FollowupHistory workOrderId={WO} count={1} latestId="f-1" />);
    expect(actions.followupHistory).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /history \(1\)/i }));
    expect(await screen.findByText("first call")).toBeInTheDocument();
    expect(actions.followupHistory).toHaveBeenCalledTimes(1);
  });

  it("reads an open list again when a new follow-up is logged in the same visit", async () => {
    const user = userEvent.setup();
    actions.followupHistory.mockResolvedValueOnce({ ok: true, data: [entry("f-1", "first call")] });
    const { rerender } = render(<FollowupHistory workOrderId={WO} count={1} latestId="f-1" />);
    await user.click(screen.getByRole("button", { name: /history \(1\)/i }));
    await screen.findByText("first call");

    // The desk refreshed after a follow-up was saved: a new latest id and count.
    actions.followupHistory.mockResolvedValueOnce({
      ok: true,
      data: [entry("f-2", "second call"), entry("f-1", "first call")],
    });
    rerender(<FollowupHistory workOrderId={WO} count={2} latestId="f-2" />);
    expect(await screen.findByText("second call")).toBeInTheDocument();
    expect(screen.getByText("first call")).toBeInTheDocument();
    expect(actions.followupHistory).toHaveBeenCalledTimes(2);
  });

  it("does not read a closed list again, and reads it fresh when opened after a change", async () => {
    const user = userEvent.setup();
    actions.followupHistory.mockResolvedValue({ ok: true, data: [entry("f-1", "first call")] });
    const { rerender } = render(<FollowupHistory workOrderId={WO} count={1} latestId="f-1" />);
    rerender(<FollowupHistory workOrderId={WO} count={2} latestId="f-2" />);
    expect(actions.followupHistory).not.toHaveBeenCalled();
    actions.followupHistory.mockResolvedValue({ ok: true, data: [entry("f-2", "second call")] });
    await user.click(screen.getByRole("button", { name: /history \(2\)/i }));
    await waitFor(() => expect(screen.getByText("second call")).toBeInTheDocument());
    expect(actions.followupHistory).toHaveBeenCalledTimes(1);
    // Closing and opening again with nothing new does not read it twice.
    await user.click(screen.getByRole("button", { name: /history \(2\)/i }));
    await user.click(screen.getByRole("button", { name: /history \(2\)/i }));
    expect(actions.followupHistory).toHaveBeenCalledTimes(1);
  });
});
