import { fail, ok, type ActionResult } from "@/lib/result";
import type { FinancingType, UserRole } from "@/lib/types";
import { isOfficeRole } from "./role";

/**
 * Who in the office looks after a sale's loan (2026-12-23): a name, typed —
 * proper staff profiles come later. Only the office sets or changes it, and
 * only a loan sale has one: switching a sale to self-financed clears it (the
 * database clears it too, so a write that does not name the column still
 * saves). The database's twins: `work_orders.loan_handled_by` (trimmed, 1..100
 * characters, loan sales only) and `guard_work_order_update` (42501 for anyone
 * but the office).
 */

export const LOAN_HANDLER_MAX = 100;

export const LOAN_HANDLER_OFFICE_ONLY_ERROR = "Only the office can choose who handles the loan.";
export const LOAN_HANDLER_TOO_LONG_ERROR = `The name of the person handling the loan must be ${LOAN_HANDLER_MAX} characters or fewer.`;

/** The list filter's value for a loan sale nobody has been named for. */
export const LOAN_HANDLER_NONE = "(none)";

/** The office (admin / Super Admin) — the database's `is_admin()`. */
export function canSetLoanHandler(role: UserRole): boolean {
  return isOfficeRole(role);
}

/** One line: whitespace runs made one space, trimmed; null when empty. */
export function normalizeLoanHandler(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return text === "" ? null : text;
}

/**
 * A posted name, as it will be stored: one line, at most `LOAN_HANDLER_MAX`
 * characters (counted as the database counts them), or null for none.
 */
export function parseLoanHandler(raw: unknown): ActionResult<string | null> {
  const name = normalizeLoanHandler(raw);
  if (name !== null && [...name].length > LOAN_HANDLER_MAX) return fail(LOAN_HANDLER_TOO_LONG_ERROR);
  return ok(name);
}

export interface LoanHandlerFormOptions {
  /** The submitter may set it (`canSetLoanHandler`). */
  canSet: boolean;
  /** The stored name (an edit). */
  previous?: string | null;
}

/**
 * The work-order form's loan handler, as the patch carries it: `undefined`
 * leaves the stored name alone (a coordinator, or a form without the field).
 * Not a loan: null — it is cleared. The office posts a name or a blank one
 * (none). Anyone else who posts a different name is refused.
 */
export function readLoanHandler(
  formData: FormData,
  financing: FinancingType,
  { canSet, previous = null }: LoanHandlerFormOptions,
): ActionResult<string | null | undefined> {
  if (financing !== "loan") return ok(null);
  if (!formData.has("loan_handled_by")) return ok(undefined);
  const posted = parseLoanHandler(formData.get("loan_handled_by"));
  if (!canSet) {
    return posted.ok && posted.data === (previous ?? null)
      ? ok(undefined)
      : fail(LOAN_HANDLER_OFFICE_ONLY_ERROR);
  }
  return posted;
}

/** The list filter: a name, the loans nobody has been named for, or nothing. */
export type LoanHandlerFilter = { kind: "none" } | { kind: "name"; name: string } | null;

export function parseLoanHandlerFilter(value: string | null | undefined): LoanHandlerFilter {
  if (!value || value === "all") return null;
  if (value === LOAN_HANDLER_NONE) return { kind: "none" };
  const name = normalizeLoanHandler(value);
  return name && [...name].length <= LOAN_HANDLER_MAX ? { kind: "name", name } : null;
}

/** The filter's options: any, not assigned, then the names in use. */
export function loanHandlerFilterOptions(names: readonly string[]): { value: string; label: string }[] {
  return [
    { value: "all", label: "Any loan handler" },
    { value: LOAN_HANDLER_NONE, label: "Loan · not assigned" },
    ...names.map((name) => ({ value: name, label: name })),
  ];
}

/** The client-side twin of the repository's filter. */
export function matchesLoanHandler(
  row: { financing_type: FinancingType; loan_handled_by?: string | null },
  value: string,
): boolean {
  const filter = parseLoanHandlerFilter(value);
  if (filter === null) return true;
  if (filter.kind === "none") return row.financing_type === "loan" && !row.loan_handled_by;
  return row.loan_handled_by === filter.name;
}

/** What the pages show under "Loan handled by": null when it is not a loan. */
export function loanHandlerLabel(row: {
  financing_type: FinancingType;
  loan_handled_by?: string | null;
}): string | null {
  if (row.financing_type !== "loan") return null;
  return row.loan_handled_by ?? "Not assigned yet";
}
