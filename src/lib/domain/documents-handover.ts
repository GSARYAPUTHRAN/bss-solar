import { formatCurrency, formatDate } from "@/lib/format";
import { fail, ok, type ActionResult } from "@/lib/result";
import type { PlanType, ProjectCancellation } from "@/lib/types";
import { isIsoDate } from "./dates";
import type { NotificationEvent } from "./notifications";

/**
 * The invoices and certificates handover: once a plant is commissioned (a
 * custom plan handed over) AND fully paid, the office hands the customer every
 * invoice and certificate, and records the day it did.
 *
 * Readiness is worked out live — commissioning and settlement can both be
 * undone (a milestone reopened, a refund, a raised total) — and only the
 * handover itself is stored (`projects.documents_handed_over_on`, who did it
 * stamped by the database, an optional note). `projects_list.documents_pending`
 * is the SQL twin of "ready and not handed over" (balance due ≤ 0, as
 * `paymentSummary().isSettled`); tests/integration pins the two together.
 *
 * Handovers were only recorded from 2026-12-17: the plants commissioned and
 * fully paid before then are taken as handed over, with no day and nobody
 * (`projects.documents_handed_over_before_tracking`). The office undoes that
 * on any project where they were not.
 */

/** The longest note on a handover (`projects_documents_note_length`). */
export const DOCUMENTS_NOTE_MAX = 500;

/** What decides the section. `balanceDue` is after write-offs (≤ 0: settled). */
export interface DocumentsFacts {
  isCompleted: boolean;
  cancellation: ProjectCancellation | null;
  balanceDue: number;
  handedOverOn: string | null;
  /** Handed over before the app tracked handovers (no day, nobody). */
  handedOverBeforeTracking: boolean;
}

/**
 * Where the handover stands:
 *   - `handed_over`: recorded (whatever has happened since — it did happen);
 *   - `handed_over_before_tracking`: taken as handed over before the app
 *     tracked handovers — no day, nobody (likewise whatever has happened since);
 *   - `closed`: the project was cancelled or refunded, nothing is due;
 *   - `awaiting_completion`: not commissioned (handed over) yet;
 *   - `awaiting_payment`: commissioned, money still due;
 *   - `ready`: commissioned and fully paid — hand them over.
 */
export type DocumentsHandover =
  | { state: "handed_over"; on: string }
  | { state: "handed_over_before_tracking" }
  | { state: "closed"; cancellation: ProjectCancellation }
  | { state: "awaiting_completion" }
  | { state: "awaiting_payment"; balanceDue: number }
  | { state: "ready" };

export function documentsHandover(facts: DocumentsFacts): DocumentsHandover {
  if (facts.handedOverOn) return { state: "handed_over", on: facts.handedOverOn };
  if (facts.handedOverBeforeTracking) return { state: "handed_over_before_tracking" };
  if (facts.cancellation) return { state: "closed", cancellation: facts.cancellation };
  if (!facts.isCompleted) return { state: "awaiting_completion" };
  if (facts.balanceDue > 0) return { state: "awaiting_payment", balanceDue: facts.balanceDue };
  return { state: "ready" };
}

/** Commissioned, live, fully paid and not handed over: `documents_pending`. */
export function isDocumentsReady(facts: DocumentsFacts): boolean {
  return documentsHandover(facts).state === "ready";
}

/**
 * Whether a change (a milestone, a payment) has just made the documents due:
 * not ready before it, ready after it. Never on a project taken as handed over
 * before the app tracked handovers.
 */
export function becameDocumentsReady(before: DocumentsFacts, after: DocumentsFacts): boolean {
  return !isDocumentsReady(before) && isDocumentsReady(after);
}

/** Why the office cannot mark the documents handed over now, or null. */
export function documentsHandoverRefusal(
  facts: DocumentsFacts,
  plan: PlanType | null | undefined,
): string | null {
  const now = documentsHandover(facts);
  switch (now.state) {
    case "ready":
      return null;
    case "handed_over":
      return `The documents were already marked handed over on ${formatDate(now.on)} — undo that first to change it.`;
    case "handed_over_before_tracking":
      return "The documents are marked handed over before the app tracked handovers — undo that first to record a day.";
    case "closed":
      return `This project was ${now.cancellation} — there are no documents to hand over.`;
    case "awaiting_completion":
      return plan === "custom"
        ? "The documents are handed over after the handover and full payment."
        : "The documents are handed over after commissioning and full payment.";
    case "awaiting_payment":
      return `${formatCurrency(now.balanceDue)} is still due — the documents are handed over after full payment.`;
  }
}

export interface DocumentsHandoverInput {
  documents_handed_over_on: string;
  documents_note: string | null;
}

/**
 * The handover the office records: the day (a real date, never in the future;
 * `today` is the IST date from the server) and an optional note of up to 500
 * characters (what was handed over, to whom).
 */
export function parseDocumentsHandover(
  input: { date: string | null; note: string | null },
  today: string,
): ActionResult<DocumentsHandoverInput> {
  const date = input.date?.trim() ?? "";
  if (date === "") return fail("Enter the day the documents were handed over.");
  if (!isIsoDate(date)) return fail("Handover date must be a valid date.");
  if (date > today) return fail("Handover date cannot be in the future.");

  const note = input.note?.trim() ?? "";
  if ([...note].length > DOCUMENTS_NOTE_MAX) {
    return fail(`Keep the note to ${DOCUMENTS_NOTE_MAX} characters.`);
  }
  return ok({ documents_handed_over_on: date, documents_note: note === "" ? null : note });
}

/**
 * "Documents ready to hand over" — to the office and everyone on the sale. Its
 * dedupe key is the project's, so it is sent once per project, however often
 * settlement comes and goes.
 */
export function documentsReadyEvent(input: {
  actorId: string | null;
  projectId: string;
  coordinatorIds: readonly string[];
  clientName: string;
  planType: PlanType;
}): NotificationEvent {
  return {
    type: "project.documents_ready",
    actorId: input.actorId,
    coordinatorIds: input.coordinatorIds,
    projectId: input.projectId,
    clientName: input.clientName,
    planType: input.planType,
  };
}
