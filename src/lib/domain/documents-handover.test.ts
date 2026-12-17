import { describe, expect, it } from "vitest";
import { formatCurrency } from "@/lib/format";
import {
  DOCUMENTS_NOTE_MAX,
  becameDocumentsReady,
  documentsHandover,
  documentsHandoverRefusal,
  documentsReadyEvent,
  isDocumentsReady,
  parseDocumentsHandover,
  type DocumentsFacts,
} from "./documents-handover";

/** Commissioned, live and fully paid: ready. */
const READY: DocumentsFacts = {
  isCompleted: true,
  cancellation: null,
  balanceDue: 0,
  handedOverOn: null,
  handedOverBeforeTracking: false,
};

/** Taken as handed over before the app tracked handovers (2026-12-17). */
const BEFORE_TRACKING: DocumentsFacts = { ...READY, handedOverBeforeTracking: true };

describe("documentsHandover", () => {
  it("is ready once commissioned and fully paid", () => {
    expect(documentsHandover(READY)).toEqual({ state: "ready" });
    // Overpaid (refund still to go) is settled too.
    expect(documentsHandover({ ...READY, balanceDue: -500 })).toEqual({ state: "ready" });
  });

  it("waits for commissioning first, then for the money", () => {
    expect(documentsHandover({ ...READY, isCompleted: false, balanceDue: 5000 })).toEqual({
      state: "awaiting_completion",
    });
    expect(documentsHandover({ ...READY, balanceDue: 5000 })).toEqual({
      state: "awaiting_payment",
      balanceDue: 5000,
    });
  });

  it("is not due on a cancelled or refunded project", () => {
    expect(documentsHandover({ ...READY, cancellation: "refunded" })).toEqual({
      state: "closed",
      cancellation: "refunded",
    });
    expect(documentsHandover({ ...READY, isCompleted: false, cancellation: "cancelled" })).toEqual({
      state: "closed",
      cancellation: "cancelled",
    });
  });

  it("a recorded handover stands, whatever happened since", () => {
    for (const facts of [
      READY,
      { ...READY, balanceDue: 1000 },
      { ...READY, isCompleted: false },
      { ...READY, cancellation: "refunded" as const },
    ]) {
      expect(documentsHandover({ ...facts, handedOverOn: "2026-12-10" })).toEqual({
        state: "handed_over",
        on: "2026-12-10",
      });
    }
  });

  it("a plant handed over before the app tracked handovers: no day, whatever happened since", () => {
    for (const facts of [
      BEFORE_TRACKING,
      { ...BEFORE_TRACKING, balanceDue: 1000 },
      { ...BEFORE_TRACKING, isCompleted: false },
      { ...BEFORE_TRACKING, cancellation: "refunded" as const },
    ]) {
      expect(documentsHandover(facts)).toEqual({ state: "handed_over_before_tracking" });
    }
    // A recorded day is the handover (the database clears the flag with it).
    expect(documentsHandover({ ...BEFORE_TRACKING, handedOverOn: "2026-12-18" })).toEqual({
      state: "handed_over",
      on: "2026-12-18",
    });
  });

  it("isDocumentsReady is documents_pending: ready and not handed over", () => {
    expect(isDocumentsReady(READY)).toBe(true);
    expect(isDocumentsReady({ ...READY, handedOverOn: "2026-12-10" })).toBe(false);
    expect(isDocumentsReady(BEFORE_TRACKING)).toBe(false);
    expect(isDocumentsReady({ ...READY, balanceDue: 0.01 })).toBe(false);
    expect(isDocumentsReady({ ...READY, isCompleted: false })).toBe(false);
    expect(isDocumentsReady({ ...READY, cancellation: "cancelled" })).toBe(false);
  });
});

describe("becameDocumentsReady", () => {
  it("is the change that makes them due: the last payment, or commissioning a paid-up plant", () => {
    expect(becameDocumentsReady({ ...READY, balanceDue: 800 }, READY)).toBe(true);
    expect(becameDocumentsReady({ ...READY, isCompleted: false }, READY)).toBe(true);
  });

  it("is not a change that leaves them as they were", () => {
    expect(becameDocumentsReady(READY, READY)).toBe(false);
    expect(becameDocumentsReady({ ...READY, balanceDue: 800 }, { ...READY, balanceDue: 300 })).toBe(
      false,
    );
    expect(becameDocumentsReady(READY, { ...READY, balanceDue: 800 })).toBe(false);
  });

  it("is never true of a plant handed over before the app tracked handovers", () => {
    // Its last payment, a reinstatement, commissioning again after a reopened step.
    expect(becameDocumentsReady({ ...BEFORE_TRACKING, balanceDue: 800 }, BEFORE_TRACKING)).toBe(
      false,
    );
    expect(
      becameDocumentsReady({ ...BEFORE_TRACKING, cancellation: "cancelled" }, BEFORE_TRACKING),
    ).toBe(false);
    expect(becameDocumentsReady({ ...BEFORE_TRACKING, isCompleted: false }, BEFORE_TRACKING)).toBe(
      false,
    );
  });
});

describe("documentsHandoverRefusal", () => {
  it("lets the office mark them when they are ready", () => {
    expect(documentsHandoverRefusal(READY, "solar")).toBeNull();
  });

  it("says what is missing", () => {
    expect(documentsHandoverRefusal({ ...READY, isCompleted: false }, "solar")).toBe(
      "The documents are handed over after commissioning and full payment.",
    );
    expect(documentsHandoverRefusal({ ...READY, isCompleted: false }, "custom")).toBe(
      "The documents are handed over after the handover and full payment.",
    );
    expect(documentsHandoverRefusal({ ...READY, balanceDue: 12500 }, "solar")).toBe(
      `${formatCurrency(12500)} is still due — the documents are handed over after full payment.`,
    );
    expect(documentsHandoverRefusal({ ...READY, cancellation: "cancelled" }, "solar")).toBe(
      "This project was cancelled — there are no documents to hand over.",
    );
  });

  it("will not record a second handover over the first", () => {
    expect(documentsHandoverRefusal({ ...READY, handedOverOn: "2026-12-10" }, "solar")).toBe(
      "The documents were already marked handed over on 10 Dec 2026 — undo that first to change it.",
    );
  });

  it("will not record a day over a handover from before the app tracked handovers", () => {
    expect(documentsHandoverRefusal(BEFORE_TRACKING, "solar")).toBe(
      "The documents are marked handed over before the app tracked handovers — undo that first to record a day.",
    );
  });
});

describe("parseDocumentsHandover", () => {
  const TODAY = "2026-12-17";

  it("takes the day and a trimmed note", () => {
    expect(
      parseDocumentsHandover({ date: "2026-12-15", note: "  Invoice and warranty cards " }, TODAY),
    ).toEqual({
      ok: true,
      data: { documents_handed_over_on: "2026-12-15", documents_note: "Invoice and warranty cards" },
    });
  });

  it("today is fine; a blank note is none", () => {
    expect(parseDocumentsHandover({ date: TODAY, note: "   " }, TODAY)).toEqual({
      ok: true,
      data: { documents_handed_over_on: TODAY, documents_note: null },
    });
    expect(parseDocumentsHandover({ date: TODAY, note: null }, TODAY)).toMatchObject({
      ok: true,
      data: { documents_note: null },
    });
  });

  it.each([
    [null, "Enter the day the documents were handed over."],
    ["  ", "Enter the day the documents were handed over."],
    ["2026-02-30", "Handover date must be a valid date."],
    ["15/12/2026", "Handover date must be a valid date."],
    ["2026-12-18", "Handover date cannot be in the future."],
  ])("refuses the day %j", (date, error) => {
    expect(parseDocumentsHandover({ date, note: null }, TODAY)).toEqual({ ok: false, error });
  });

  it("holds the note to 500 characters, counted as characters", () => {
    expect(DOCUMENTS_NOTE_MAX).toBe(500);
    expect(
      parseDocumentsHandover({ date: TODAY, note: "₹".repeat(500) }, TODAY).ok,
    ).toBe(true);
    expect(parseDocumentsHandover({ date: TODAY, note: "x".repeat(501) }, TODAY)).toEqual({
      ok: false,
      error: "Keep the note to 500 characters.",
    });
  });
});

describe("documentsReadyEvent", () => {
  it("is the project.documents_ready event for the office and the sale", () => {
    expect(
      documentsReadyEvent({
        actorId: "admin-1",
        projectId: "p1",
        coordinatorIds: ["c1", "c2"],
        clientName: "Anand Kumar",
        planType: "custom",
      }),
    ).toEqual({
      type: "project.documents_ready",
      actorId: "admin-1",
      coordinatorIds: ["c1", "c2"],
      projectId: "p1",
      clientName: "Anand Kumar",
      planType: "custom",
    });
  });
});
