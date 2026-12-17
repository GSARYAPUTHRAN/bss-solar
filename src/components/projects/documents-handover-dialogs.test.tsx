// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({
  markDocumentsHandedOver: vi.fn(),
  undoDocumentsHandover: vi.fn(),
}));
vi.mock("@/app/(app)/projects/actions", () => actions);

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => router,
}));

import { formatCurrency } from "@/lib/format";
import type { DocumentsHandover } from "@/lib/domain/documents-handover";
import { MarkDocumentsDialog, UndoDocumentsDialog } from "./documents-handover-dialogs";
import { DocumentsHandoverSection } from "./documents-handover-section";

const TODAY = "2026-12-17";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("MarkDocumentsDialog", () => {
  it("records today unless changed, never later, with an optional note", async () => {
    const user = userEvent.setup();
    actions.markDocumentsHandedOver.mockResolvedValue({
      ok: true,
      data: { message: "Documents marked handed over.", clientUpdate: "documents" },
    });
    render(<MarkDocumentsDialog projectId="p1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /mark as handed over/i }));
    const dialog = await screen.findByRole("dialog", { name: "Invoices & certificates handed over" });
    const date = within(dialog).getByLabelText(/handed over on/i);
    expect(date).toHaveValue(TODAY);
    expect(date).toHaveAttribute("max", TODAY);
    const note = within(dialog).getByLabelText(/^note/i);
    expect(note).toHaveAttribute("maxLength", "500");

    await user.type(note, "Invoice and warranty cards");
    await user.click(within(dialog).getByRole("button", { name: "Mark handed over" }));

    await waitFor(() => expect(actions.markDocumentsHandedOver).toHaveBeenCalledTimes(1));
    const formData = actions.markDocumentsHandedOver.mock.calls[0][1] as FormData;
    expect(formData.get("project_id")).toBe("p1");
    expect(formData.get("documents_handed_over_on")).toBe(TODAY);
    expect(formData.get("documents_note")).toBe("Invoice and warranty cards");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Documents marked handed over.");
    // Then the page offers to tell the customer on WhatsApp.
    expect(router.replace).toHaveBeenCalledWith("/projects/p1?wa=documents");
  });

  it("keeps the dialog and the note when the server refuses", async () => {
    const user = userEvent.setup();
    actions.markDocumentsHandedOver.mockResolvedValue({
      ok: false,
      error: `${formatCurrency(500)} is still due — the documents are handed over after full payment.`,
    });
    render(<MarkDocumentsDialog projectId="p1" today={TODAY} />);

    await user.click(screen.getByRole("button", { name: /mark as handed over/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^note/i), "Invoice");
    await user.click(within(dialog).getByRole("button", { name: "Mark handed over" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/still due/);
    expect(within(dialog).getByLabelText(/^note/i)).toHaveValue("Invoice");
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("UndoDocumentsDialog", () => {
  it("says what is cleared and posts the project", async () => {
    const user = userEvent.setup();
    actions.undoDocumentsHandover.mockResolvedValue({
      ok: true,
      data: { message: "Handover undone — the documents are due again." },
    });
    render(<UndoDocumentsDialog projectId="p1" handedOverOn="2026-12-10" />);

    await user.click(screen.getByRole("button", { name: /undo/i }));
    const dialog = await screen.findByRole("dialog", { name: "Undo the handover?" });
    expect(dialog).toHaveTextContent("The handover recorded for 10 Dec 2026 and its note are cleared");
    await user.click(within(dialog).getByRole("button", { name: "Undo handover" }));

    await waitFor(() => expect(actions.undoDocumentsHandover).toHaveBeenCalledTimes(1));
    expect((actions.undoDocumentsHandover.mock.calls[0][1] as FormData).get("project_id")).toBe("p1");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("takes back a handover from before the app tracked handovers, which has no day", async () => {
    const user = userEvent.setup();
    actions.undoDocumentsHandover.mockResolvedValue({
      ok: true,
      data: { message: "Handover undone — the documents are due again." },
    });
    render(<UndoDocumentsDialog projectId="p1" handedOverOn={null} />);

    await user.click(screen.getByRole("button", { name: /undo/i }));
    const dialog = await screen.findByRole("dialog", { name: "Undo the handover?" });
    expect(dialog).toHaveTextContent(
      "This project was taken as handed over before the app tracked handovers. If the documents were not handed over, undo it and they show as still to hand over.",
    );
    expect(dialog).not.toHaveTextContent(/recorded for/);
    await user.click(within(dialog).getByRole("button", { name: "Undo handover" }));

    await waitFor(() => expect(actions.undoDocumentsHandover).toHaveBeenCalledTimes(1));
    expect((actions.undoDocumentsHandover.mock.calls[0][1] as FormData).get("project_id")).toBe("p1");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("DocumentsHandoverSection", () => {
  function renderSection(handover: DocumentsHandover, over: { canEdit?: boolean; plan?: "solar" | "custom" } = {}) {
    return render(
      <DocumentsHandoverSection
        projectId="p1"
        handover={handover}
        plan={over.plan ?? "solar"}
        handedOverByName="BSS Admin"
        note="Invoice and warranty cards"
        canEdit={over.canEdit ?? true}
        today={TODAY}
      />,
    );
  }

  it("is due after commissioning — a custom plan after its handover", () => {
    const { unmount } = renderSection({ state: "awaiting_completion" });
    expect(screen.getByText("After commissioning and full payment.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    unmount();
    renderSection({ state: "awaiting_completion" }, { plan: "custom" });
    expect(screen.getByText("After handover and full payment.")).toBeInTheDocument();
  });

  it("waits for the money, saying how much", () => {
    renderSection({ state: "awaiting_payment", balanceDue: 12500 });
    expect(
      screen.getByText(`Waiting for full payment — ${formatCurrency(12500)} due.`),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is ready: the office marks it, everyone else only reads it", () => {
    const { unmount } = renderSection({ state: "ready" });
    expect(screen.getByText("Ready to hand over")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mark as handed over/i })).toBeInTheDocument();
    unmount();
    renderSection({ state: "ready" }, { canEdit: false, plan: "custom" });
    expect(screen.getByText(/^Handed over and fully paid/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when and by whom, with the note, and the office may undo it", () => {
    renderSection({ state: "handed_over", on: "2026-12-10" });
    expect(screen.getByText("Handed over on 10 Dec 2026 by BSS Admin")).toBeInTheDocument();
    expect(screen.getByText("Invoice and warranty cards")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
  });

  it("handed over before the app tracked handovers: no day, nobody, no note — the office may undo it", async () => {
    const user = userEvent.setup();
    const { unmount } = renderSection({ state: "handed_over_before_tracking" });
    expect(screen.getByText("Handed over")).toBeInTheDocument();
    expect(screen.getByText("Handed over before the app tracked handovers")).toBeInTheDocument();
    expect(screen.queryByText(/BSS Admin/)).not.toBeInTheDocument();
    expect(screen.queryByText("Invoice and warranty cards")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark as handed over/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /undo/i }));
    expect(await screen.findByRole("dialog", { name: "Undo the handover?" })).toHaveTextContent(
      "taken as handed over before the app tracked handovers",
    );
    unmount();

    renderSection({ state: "handed_over_before_tracking" }, { canEdit: false });
    expect(screen.getByText("Handed over before the app tracked handovers")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is not due on a cancelled project", () => {
    renderSection({ state: "closed", cancellation: "cancelled" });
    expect(screen.getByText("Not due — this project was cancelled.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
