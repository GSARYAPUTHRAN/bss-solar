"use client";

import { useState } from "react";
import { Loader2, UserPen } from "lucide-react";
import { assignTicket } from "@/app/(app)/tickets/actions";
import { FormError, FormField } from "@/components/layout";
import { useProjectAction } from "@/components/projects/use-project-action";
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
import type { TicketAssignee } from "@/lib/domain/role";
import type { ServiceTicket } from "@/lib/types";
import { EngineerPicker } from "./engineer-picker";

type Assignable = Pick<
  ServiceTicket,
  "id" | "ticket_no" | "assigned_to" | "scheduled_date" | "assignee"
>;

/**
 * Who goes and when, from the ticket's page: the desk's most frequent change,
 * without opening the service sheet. A refusal or a lost connection is said in
 * the dialog, and what was chosen stays.
 */
export function AssignDialog({
  ticket,
  engineers,
  canAddEngineer,
}: {
  ticket: Assignable;
  engineers: TicketAssignee[];
  /** The office: it is pointed to the team page when there is no engineer. */
  canAddEngineer: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = ticket.assigned_to ? "Change engineer or date" : "Assign engineer";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={ticket.assigned_to ? "outline" : "default"}
          className="h-11 w-full sm:w-auto md:h-8"
        >
          <UserPen aria-hidden data-icon="inline-start" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {ticket.ticket_no ? `${ticket.ticket_no}. ` : ""}The engineer is notified.
          </DialogDescription>
        </DialogHeader>
        <AssignForm
          ticket={ticket}
          engineers={engineers}
          canAddEngineer={canAddEngineer}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function AssignForm({
  ticket,
  engineers,
  canAddEngineer,
  onSaved,
}: {
  ticket: Assignable;
  engineers: TicketAssignee[];
  canAddEngineer: boolean;
  onSaved: () => void;
}) {
  const { error, pending, onSubmit } = useProjectAction(assignTicket, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="id" value={ticket.id} />
      <FormField label="Service engineer" htmlFor="assign-engineer" required>
        <EngineerPicker
          id="assign-engineer"
          engineers={engineers}
          defaultValue={ticket.assigned_to}
          current={ticket.assignee}
          required
          canAddEngineer={canAddEngineer}
        />
      </FormField>
      <FormField label="Visit date (optional)" htmlFor="assign-date">
        <Input
          id="assign-date"
          name="scheduled_date"
          type="date"
          defaultValue={ticket.scheduled_date ?? ""}
        />
      </FormField>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          disabled={pending || (engineers.length === 0 && !ticket.assigned_to)}
        >
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" />
              Saving…
            </>
          ) : (
            "Save"
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
