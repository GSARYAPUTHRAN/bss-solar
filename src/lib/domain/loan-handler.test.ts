import { describe, expect, it } from "vitest";
import {
  LOAN_HANDLER_MAX,
  LOAN_HANDLER_NONE,
  canSetLoanHandler,
  loanHandlerFilterOptions,
  loanHandlerLabel,
  matchesLoanHandler,
  normalizeLoanHandler,
  parseLoanHandler,
  parseLoanHandlerFilter,
} from "./loan-handler";

describe("who may name the loan handler", () => {
  it("is the office only", () => {
    expect(canSetLoanHandler("admin")).toBe(true);
    expect(canSetLoanHandler("superadmin")).toBe(true);
    expect(canSetLoanHandler("coordinator")).toBe(false);
    expect(canSetLoanHandler("supervisor")).toBe(false);
    expect(canSetLoanHandler("service_engineer")).toBe(false);
  });
});

describe("parseLoanHandler", () => {
  it("stores one trimmed line, or nothing", () => {
    expect(normalizeLoanHandler("  Anu \n Thomas ")).toBe("Anu Thomas");
    expect(normalizeLoanHandler("   ")).toBeNull();
    expect(normalizeLoanHandler(null)).toBeNull();
  });

  it("counts characters as the database does", () => {
    expect(parseLoanHandler("ക".repeat(LOAN_HANDLER_MAX)).ok).toBe(true);
    expect(parseLoanHandler("A".repeat(LOAN_HANDLER_MAX + 1)).ok).toBe(false);
  });
});

describe("the list filter", () => {
  const loan = (name: string | null) => ({ financing_type: "loan" as const, loan_handled_by: name });

  it("reads a name, the not-assigned choice, or nothing", () => {
    expect(parseLoanHandlerFilter(undefined)).toBeNull();
    expect(parseLoanHandlerFilter("all")).toBeNull();
    expect(parseLoanHandlerFilter(LOAN_HANDLER_NONE)).toEqual({ kind: "none" });
    expect(parseLoanHandlerFilter(" Anu ")).toEqual({ kind: "name", name: "Anu" });
    expect(parseLoanHandlerFilter("A".repeat(LOAN_HANDLER_MAX + 1))).toBeNull();
  });

  it("matches one person's loans, or the loans nobody has been named for", () => {
    expect(matchesLoanHandler(loan("Anu"), "Anu")).toBe(true);
    expect(matchesLoanHandler(loan("Ravi"), "Anu")).toBe(false);
    expect(matchesLoanHandler(loan(null), LOAN_HANDLER_NONE)).toBe(true);
    expect(matchesLoanHandler(loan("Anu"), LOAN_HANDLER_NONE)).toBe(false);
    // A self-financed sale has no loan to assign.
    expect(
      matchesLoanHandler({ financing_type: "self", loan_handled_by: null }, LOAN_HANDLER_NONE),
    ).toBe(false);
  });

  it("offers any, not assigned, then the names in use", () => {
    expect(loanHandlerFilterOptions(["Anu", "Ravi"]).map((o) => o.value)).toEqual([
      "all",
      LOAN_HANDLER_NONE,
      "Anu",
      "Ravi",
    ]);
  });
});

describe("loanHandlerLabel", () => {
  it("shows the name on a loan, says when nobody is named, and nothing otherwise", () => {
    expect(loanHandlerLabel({ financing_type: "loan", loan_handled_by: "Anu" })).toBe("Anu");
    expect(loanHandlerLabel({ financing_type: "loan", loan_handled_by: null })).toBe("Not assigned yet");
    expect(loanHandlerLabel({ financing_type: "self", loan_handled_by: null })).toBeNull();
  });
});
