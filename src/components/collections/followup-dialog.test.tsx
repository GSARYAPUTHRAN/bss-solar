// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({ logFollowup: vi.fn() }));
vi.mock("@/app/(app)/collections/actions", () => actions);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { FollowupDialog } from "./followup-dialog";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FollowupDialog request ids", () => {
  it("sends one id per opening: the same on a retry, a new one the next time", async () => {
    const user = userEvent.setup();
    actions.logFollowup
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ ok: true, data: { message: "Follow-up saved." } });
    render(<FollowupDialog workOrderId="wo-1" clientName="Anil" today="2026-12-18" />);

    await user.click(screen.getByRole("button", { name: /log a follow-up for anil/i }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /save follow-up/i }));
    await screen.findByRole("alert");
    // The first send may have landed: the retry carries the same id.
    await user.click(within(dialog).getByRole("button", { name: /save follow-up/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /log a follow-up for anil/i }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /save follow-up/i }));
    await waitFor(() => expect(actions.logFollowup).toHaveBeenCalledTimes(3));

    const ids = actions.logFollowup.mock.calls.map(([, fd]) => (fd as FormData).get("request_id"));
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });
});
