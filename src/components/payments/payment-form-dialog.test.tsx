// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({
  recordPayment: vi.fn(),
  updatePayment: vi.fn(),
}));
vi.mock("@/app/(app)/payments/actions", () => actions);

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { PaymentFormDialog } from "./payment-form-dialog";
import { MONEY_NO_ANSWER_MESSAGE, SAVE_NO_ANSWER_MS } from "@/components/use-no-answer";

const TODAY = "2026-10-10";

// jsdom lacks what Radix Select needs to open its list.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
});

/** Pick an option of the "What is this for?" select. */
async function chooseKind(user: ReturnType<typeof userEvent.setup>, option: string) {
  await user.click(screen.getByRole("combobox", { name: /what is this for/i }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("PaymentFormDialog — record", () => {
  it("opens with today's date and posts the work order's entry", async () => {
    const user = userEvent.setup();
    actions.recordPayment.mockResolvedValue({
      ok: true,
      data: { message: "Payment of ₹25,000.00 recorded." },
    });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByLabelText(/received on/i)).toHaveValue(TODAY);
    expect(screen.getByLabelText(/received on/i)).toHaveAttribute("max", TODAY);

    await user.type(screen.getByLabelText(/amount/i), "25000");
    await user.type(screen.getByLabelText(/reference/i), "UTR 1001");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));

    await waitFor(() => expect(actions.recordPayment).toHaveBeenCalledTimes(1));
    const formData = actions.recordPayment.mock.calls[0][1] as FormData;
    expect(formData.get("work_order_id")).toBe("wo-1");
    expect(formData.get("amount")).toBe("25000");
    expect(formData.get("paid_on")).toBe(TODAY);
    expect(formData.get("reference")).toBe("UTR 1001");
    expect(formData.get("kind")).toBe("contract");
    expect(formData.get("method")).toBe("bank_transfer");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Payment of ₹25,000.00 recorded.");
  });

  it("keeps the dialog and what was typed when the server refuses", async () => {
    const user = userEvent.setup();
    actions.recordPayment.mockResolvedValue({
      ok: false,
      error: "₹60,000.00 is more than the ₹50,000.00 balance due on this contract.",
    });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "60000");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/balance due/);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText(/amount/i)).toHaveValue(60000);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the dialog and what was typed when the request never reaches the server", async () => {
    const user = userEvent.setup();
    actions.recordPayment
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ ok: true, data: { message: "Payment of ₹25,000.00 recorded." } });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "25000");
    await user.type(screen.getByLabelText(/reference/i), "UTR 1001");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't reach the server — check your connection and try again.",
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText(/amount/i)).toHaveValue(25000);
    expect(screen.getByLabelText(/reference/i)).toHaveValue("UTR 1001");
    expect(toast.success).not.toHaveBeenCalled();

    // Back online, the same entry goes through on a second tap.
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(actions.recordPayment).toHaveBeenCalledTimes(2);
  });

  it("sends one request id per opening: the same on a retry, a new one the next time", async () => {
    const user = userEvent.setup();
    actions.recordPayment
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ ok: true, data: { message: "Payment of ₹25,000.00 recorded." } });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    let dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "25000");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await screen.findByRole("alert");
    // The first send may have landed before the connection dropped: the retry
    // carries the same id, so the server records the payment once.
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "1000");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await waitFor(() => expect(actions.recordPayment).toHaveBeenCalledTimes(3));

    const ids = actions.recordPayment.mock.calls.map(([, fd]) => (fd as FormData).get("request_id"));
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("cannot be closed or sent again while it saves", async () => {
    const user = userEvent.setup();
    let answer!: (result: unknown) => void;
    actions.recordPayment.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "25000");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await waitFor(() => expect(actions.recordPayment).toHaveBeenCalledTimes(1));

    // A second send before the first is answered (a double tap that beat
    // the button's disabling) is dropped, not queued behind the first.
    fireEvent.submit(within(dialog).getByRole("button", { name: /saving/i }).closest("form")!);
    await user.keyboard("{Escape}");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Close" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /saving/i })).toBeDisabled();

    await act(async () => answer({ ok: true, data: { message: "Payment of ₹25,000.00 recorded." } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(actions.recordPayment).toHaveBeenCalledTimes(1);
  });

  it("a send left unanswered lets go after a while, and a resend after reopening carries the same id", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // React entangles async actions: the stalled one is settled at the end so
    // it does not hold later tests' sends pending.
    let settleStalled = () => {};
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      // The first send stalls on a weak signal and is not answered in time.
      actions.recordPayment
        .mockImplementationOnce(
          () => new Promise((resolve) => (settleStalled = () => resolve({ ok: false, error: "late" }))),
        )
        .mockResolvedValue({ ok: true, data: { message: "Payment of ₹25,000.00 recorded." } });
      render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

      await user.click(screen.getByRole("button", { name: /record payment/i }));
      let dialog = await screen.findByRole("dialog");
      await user.type(screen.getByLabelText(/amount/i), "25000");
      await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
      await waitFor(() => expect(actions.recordPayment).toHaveBeenCalledTimes(1));
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();

      await act(async () => {
        vi.advanceTimersByTime(SAVE_NO_ANSWER_MS);
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(MONEY_NO_ANSWER_MESSAGE);
      // Never a spinner the person cannot get away from.
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      // Reopened and sent again: the same id, so the server records it once.
      await user.click(screen.getByRole("button", { name: /record payment/i }));
      dialog = await screen.findByRole("dialog");
      await user.type(screen.getByLabelText(/amount/i), "25000");
      await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      const ids = actions.recordPayment.mock.calls.map(([, fd]) => (fd as FormData).get("request_id"));
      expect(ids).toHaveLength(2);
      expect(ids[1]).toBe(ids[0]);
    } finally {
      await act(async () => settleStalled());
      vi.useRealTimers();
    }
  });

  it("a dialog closed after the server answered opens next time with a new id", async () => {
    const user = userEvent.setup();
    actions.recordPayment.mockResolvedValue({ ok: false, error: "Nothing is due on this contract." });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    for (let i = 0; i < 2; i++) {
      await user.click(screen.getByRole("button", { name: /record payment/i }));
      const dialog = await screen.findByRole("dialog");
      await user.type(screen.getByLabelText(/amount/i), "100");
      await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
      await screen.findByRole("alert");
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
    const ids = actions.recordPayment.mock.calls.map(([, fd]) => (fd as FormData).get("request_id"));
    expect(ids[1]).not.toBe(ids[0]);
  });

  it("can be closed again once the server has answered", async () => {
    const user = userEvent.setup();
    actions.recordPayment.mockResolvedValue({ ok: false, error: "Nothing is due on this contract." });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(screen.getByLabelText(/amount/i), "100");
    await user.click(within(dialog).getByRole("button", { name: /^record payment$/i }));
    await screen.findByRole("alert");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("asks what the entry is for in plain choices — no raw purposes, no write-off", async () => {
    const user = userEvent.setup();
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);
    await user.click(screen.getByRole("button", { name: /record payment/i }));
    await screen.findByRole("dialog");

    const kind = screen.getByRole("combobox", { name: /what is this for/i });
    expect(kind).toHaveTextContent("Contract payment");
    await user.click(kind);
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Contract payment",
      "KSEB fee collected from the customer",
      "KSEB fee paid by the office",
      "Refund",
    ]);
    // The old purpose select listed the enum entries; neither it nor a tick is left.
    expect(screen.queryByRole("option", { name: "KSEB fees" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /write-off/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it.each([
    ["KSEB fee collected from the customer", "kseb_customer", /received on/i, /^record payment$/i],
    ["KSEB fee paid by the office", "kseb_office", /paid on/i, /^record payment$/i],
    ["Refund", "refund", /paid on/i, /^record refund$/i],
  ])("records %s as kind %s", async (option, value, dateLabel, submit) => {
    const user = userEvent.setup();
    actions.recordPayment.mockResolvedValue({ ok: true, data: { message: "Recorded." } });
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);
    await user.click(screen.getByRole("button", { name: /record payment/i }));
    const dialog = await screen.findByRole("dialog");

    await chooseKind(user, option);
    expect(screen.getByLabelText(dateLabel)).toHaveValue(TODAY);
    await user.type(screen.getByLabelText(/amount/i), "5720");
    await user.click(within(dialog).getByRole("button", { name: submit }));

    await waitFor(() => expect(actions.recordPayment).toHaveBeenCalledTimes(1));
    const formData = actions.recordPayment.mock.calls[0][1] as FormData;
    expect(formData.get("kind")).toBe(value);
    expect(formData.get("amount")).toBe("5720");
    // The tick is part of the choice: nothing else is posted for it.
    expect(formData.has("paid_by_office")).toBe(false);
    expect(formData.has("purpose")).toBe(false);
  });

  it("explains what each choice does to the books", async () => {
    const user = userEvent.setup();
    render(<PaymentFormDialog workOrderId="wo-1" today={TODAY} />);
    await user.click(screen.getByRole("button", { name: /record payment/i }));
    await screen.findByRole("dialog");

    expect(screen.getByText(/lowers the balance due/i)).toBeInTheDocument();
    await chooseKind(user, "Refund");
    expect(screen.getByText(/money returned to the customer/i)).toBeInTheDocument();
    expect(screen.queryByText(/lowers the balance due/i)).not.toBeInTheDocument();
    await chooseKind(user, "KSEB fee paid by the office");
    expect(screen.getByText(/paid KSEB on the customer's behalf/i)).toBeInTheDocument();
  });

  it("says how much the choice can be, from what the ledger holds", async () => {
    const user = userEvent.setup();
    render(
      <PaymentFormDialog
        workOrderId="wo-1"
        today={TODAY}
        limits={{ contract: 95000, refund: 100000 }}
      />,
    );
    await user.click(screen.getByRole("button", { name: /record payment/i }));
    await screen.findByRole("dialog");

    expect(screen.getByText("Up to ₹95,000.00 — the balance due.")).toBeInTheDocument();
    await chooseKind(user, "Refund");
    expect(
      screen.getByText("Up to ₹1,00,000.00 — what was collected, less refunds already made."),
    ).toBeInTheDocument();
    await chooseKind(user, "KSEB fee paid by the office");
    expect(screen.queryByText(/^Up to/)).not.toBeInTheDocument();
  });

  it("says plainly when there is nothing to collect or to refund", async () => {
    const user = userEvent.setup();
    render(
      <PaymentFormDialog workOrderId="wo-1" today={TODAY} limits={{ contract: 0, refund: 0 }} />,
    );
    await user.click(screen.getByRole("button", { name: /record payment/i }));
    await screen.findByRole("dialog");

    expect(screen.getByText("Nothing is due on this contract.")).toBeInTheDocument();
    await chooseKind(user, "Refund");
    expect(screen.getByText("Nothing has been collected to refund.")).toBeInTheDocument();
  });
});

describe("PaymentFormDialog — edit", () => {
  it("prefills the entry and posts its id", async () => {
    const user = userEvent.setup();
    actions.updatePayment.mockResolvedValue({ ok: true, data: { message: "Payment updated." } });
    render(
      <PaymentFormDialog
        workOrderId="wo-1"
        today={TODAY}
        editLabel="Edit stage 2 payment"
        payment={{
          id: "pay-2",
          amount: 60000,
          paid_on: "2026-09-10",
          method: "cheque",
          purpose: "contract",
          paid_by_office: false,
          reference: "CHQ 3003",
          notes: "Subsidy credit",
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit stage 2 payment" }));
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByLabelText(/amount/i)).toHaveValue(60000);
    expect(screen.getByLabelText(/received on/i)).toHaveValue("2026-09-10");
    expect(screen.getByLabelText(/reference/i)).toHaveValue("CHQ 3003");
    expect(screen.getByLabelText(/notes/i)).toHaveValue("Subsidy credit");
    expect(screen.getByRole("combobox", { name: /what is this for/i })).toHaveTextContent(
      "Contract payment",
    );

    await user.click(within(dialog).getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(actions.updatePayment).toHaveBeenCalledTimes(1));
    const formData = actions.updatePayment.mock.calls[0][1] as FormData;
    expect(formData.get("id")).toBe("pay-2");
    expect(formData.get("kind")).toBe("contract");
    expect(formData.get("work_order_id")).toBeNull();
    // A correction rewrites one row: nothing to record twice.
    expect(formData.get("request_id")).toBeNull();
    expect(actions.recordPayment).not.toHaveBeenCalled();
  });

  it.each([
    ["kseb_fees", true, "KSEB fee paid by the office", "kseb_office"],
    ["kseb_fees", false, "KSEB fee collected from the customer", "kseb_customer"],
    ["refund", false, "Refund", "refund"],
  ] as const)(
    "starts a %s entry (paid by the office: %s) on %s",
    async (purpose, paidByOffice, label, kind) => {
      const user = userEvent.setup();
      actions.updatePayment.mockResolvedValue({ ok: true, data: { message: "Payment updated." } });
      render(
        <PaymentFormDialog
          workOrderId="wo-1"
          today={TODAY}
          payment={{
            id: "pay-9",
            amount: 5720,
            paid_on: "2026-09-10",
            method: "cash",
            purpose,
            paid_by_office: paidByOffice,
            reference: null,
            notes: null,
          }}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Edit payment" }));
      const dialog = await screen.findByRole("dialog");
      expect(screen.getByRole("combobox", { name: /what is this for/i })).toHaveTextContent(label);

      await user.click(within(dialog).getByRole("button", { name: /save changes/i }));
      await waitFor(() => expect(actions.updatePayment).toHaveBeenCalledTimes(1));
      expect((actions.updatePayment.mock.calls[0][1] as FormData).get("kind")).toBe(kind);
    },
  );
});
