"use client";

import { useState } from "react";
import { setLoanHandler } from "@/app/(app)/work-orders/actions";
import { FormError, FormField } from "@/components/layout";
import { useProjectAction } from "@/components/projects/use-project-action";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LOAN_HANDLER_MAX } from "@/lib/domain/loan-handler";

const NAMES_ID = "loan-handler-dialog-names";

/**
 * Name who looks after this sale's loan without opening the whole edit form:
 * the office's alone (`setLoanHandler`), on a loan sale. The names already in
 * use are suggested, so one person stays one name. Blank clears it.
 */
export function LoanHandlerDialog({
  workOrderId,
  handler,
  names,
}: {
  workOrderId: string;
  handler: string | null;
  names: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {handler ? "Change" : "Assign"} <span className="sr-only">loan handler</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Loan handled by</DialogTitle>
          <DialogDescription>Who in the office is looking after this loan.</DialogDescription>
        </DialogHeader>
        <HandlerForm
          workOrderId={workOrderId}
          handler={handler}
          names={names}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function HandlerForm({
  workOrderId,
  handler,
  names,
  onSaved,
}: {
  workOrderId: string;
  handler: string | null;
  names: readonly string[];
  onSaved: () => void;
}) {
  const { error, onSubmit } = useProjectAction(setLoanHandler, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <FormError message={error} />
      <input type="hidden" name="id" value={workOrderId} />
      <FormField
        label="Name"
        htmlFor="loan_handler_name"
        hint="Pick a name already used so each person's loan files stay together. Leave it blank for nobody."
      >
        <Input
          id="loan_handler_name"
          name="loan_handled_by"
          list={names.length > 0 ? NAMES_ID : undefined}
          defaultValue={handler ?? ""}
          maxLength={LOAN_HANDLER_MAX}
          autoComplete="off"
          autoCapitalize="words"
        />
        {names.length > 0 && (
          <datalist id={NAMES_ID}>
            {names.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        )}
      </FormField>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <SubmitButton loadingText="Saving…">Save</SubmitButton>
      </DialogFooter>
    </form>
  );
}
