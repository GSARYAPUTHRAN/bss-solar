"use client";

import { useState } from "react";
import { FormField, FormGrid } from "@/components/layout";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LOAN_HANDLER_MAX } from "@/lib/domain/loan-handler";
import { isFinancingType } from "@/lib/domain/payment";
import { FINANCING, statusOptions } from "@/lib/domain/status";
import type { FinancingType } from "@/lib/types";
import { TOUCH_INPUT, TOUCH_SELECT } from "./touch";

const OPTIONS = statusOptions(FINANCING);
const NAMES_LIST_ID = "loan-handler-names";
const LOCKED_INPUT = `${TOUCH_INPUT} bg-muted/50`;

/** Who in the office looks after the loan, as the form offers it. */
export interface LoanHandlerProps {
  /** The office may set it; anyone else sees it read-only (when there is one). */
  canSet: boolean;
  defaultValue?: string | null;
  /** The names already in use, offered as suggestions so one person is one name. */
  names?: readonly string[];
}

/**
 * How the customer funds the plant. The bank name and who in the office handles
 * the loan only exist for a loan, so they appear when "Bank loan" is chosen
 * (the server drops both for a self-financed order, so a switch never leaves a
 * stale bank or handler behind). The handler is the office's to name; a
 * coordinator sees it read-only.
 */
export function FinancingFields({
  defaultFinancing = "self",
  defaultBank,
  loanHandler,
}: {
  defaultFinancing?: FinancingType;
  defaultBank?: string | null;
  loanHandler?: LoanHandlerProps;
}) {
  const [financing, setFinancing] = useState<FinancingType>(defaultFinancing);
  const names = loanHandler?.names ?? [];

  return (
    <FormGrid>
      <FormField label="Financing" htmlFor="financing_type" required>
        <Select
          name="financing_type"
          value={financing}
          onValueChange={(v) => {
            if (isFinancingType(v)) setFinancing(v);
          }}
        >
          <SelectTrigger id="financing_type" className={TOUCH_SELECT}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>

      {financing === "loan" && (
        <FormField
          label="Loan bank name"
          htmlFor="loan_bank_name"
          hint="Optional — add it once the loan is sanctioned."
        >
          <Input
            id="loan_bank_name"
            name="loan_bank_name"
            placeholder="e.g. State Bank of India"
            defaultValue={defaultBank ?? ""}
            className={TOUCH_INPUT}
          />
        </FormField>
      )}

      {financing === "loan" && loanHandler?.canSet && (
        <FormField
          label="Loan handled by"
          htmlFor="loan_handled_by"
          hint="Who in the office is looking after this loan. Pick a name already used so each person's loan files stay together."
        >
          <Input
            id="loan_handled_by"
            name="loan_handled_by"
            list={names.length > 0 ? NAMES_LIST_ID : undefined}
            placeholder="Name of the person"
            defaultValue={loanHandler.defaultValue ?? ""}
            maxLength={LOAN_HANDLER_MAX}
            autoComplete="off"
            className={TOUCH_INPUT}
          />
          {names.length > 0 && (
            <datalist id={NAMES_LIST_ID}>
              {names.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </FormField>
      )}

      {financing === "loan" && loanHandler && !loanHandler.canSet && loanHandler.defaultValue && (
        <FormField
          label="Loan handled by"
          htmlFor="loan_handled_by"
          hint="Set by the office."
        >
          <Input
            id="loan_handled_by"
            value={loanHandler.defaultValue}
            readOnly
            className={LOCKED_INPUT}
          />
        </FormField>
      )}
    </FormGrid>
  );
}
