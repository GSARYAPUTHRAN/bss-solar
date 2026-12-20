// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { FinancingFields } from "./financing-fields";

function renderFields(props: React.ComponentProps<typeof FinancingFields>) {
  return render(
    <form data-testid="form">
      <FinancingFields {...props} />
    </form>,
  );
}

const posted = () => new FormData(screen.getByTestId("form") as HTMLFormElement);

describe("FinancingFields — who handles the loan", () => {
  it("lets the office name the person on a loan, suggesting the names in use", () => {
    renderFields({
      defaultFinancing: "loan",
      loanHandler: { canSet: true, defaultValue: "Anu", names: ["Anu", "Ravi"] },
    });
    const input = screen.getByLabelText("Loan handled by");
    expect(input).toHaveValue("Anu");
    expect(input).toHaveAttribute("maxlength", "100");
    expect(input).toHaveAttribute("list", "loan-handler-names");
    const options = [...document.querySelectorAll("#loan-handler-names option")].map((o) =>
      o.getAttribute("value"),
    );
    expect(options).toEqual(["Anu", "Ravi"]);
    expect(posted().get("loan_handled_by")).toBe("Anu");
  });

  it("is not asked on a self-financed sale", () => {
    renderFields({ defaultFinancing: "self", loanHandler: { canSet: true, names: [] } });
    expect(screen.queryByLabelText("Loan handled by")).not.toBeInTheDocument();
    expect(posted().has("loan_handled_by")).toBe(false);
  });

  it("shows a coordinator the office's choice, read-only and never posted", () => {
    renderFields({ defaultFinancing: "loan", loanHandler: { canSet: false, defaultValue: "Anu" } });
    const input = screen.getByLabelText("Loan handled by");
    expect(input).toHaveValue("Anu");
    expect(input).toHaveAttribute("readonly");
    expect(posted().has("loan_handled_by")).toBe(false);
  });

  it("shows a coordinator nothing while nobody is named", () => {
    renderFields({ defaultFinancing: "loan", loanHandler: { canSet: false, defaultValue: null } });
    expect(screen.queryByLabelText("Loan handled by")).not.toBeInTheDocument();
  });
});
