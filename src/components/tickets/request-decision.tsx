"use client";

import { useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import { approveRequest, rejectRequest } from "@/app/(app)/tickets/actions";
import { FormError, FormField } from "@/components/layout";
import { FormSelect } from "@/components/form-select";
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
import { Textarea } from "@/components/ui/textarea";
import { ticketAssigneeLabel, type TicketAssignee } from "@/lib/domain/role";
import { NO_ENGINEER_YET, REJECTION_REASON_MAX } from "@/lib/domain/ticket-approval";
import { cn } from "@/lib/utils";

/** 44px on a phone, the office's denser size on a PC. */
const TAP = "h-11 md:h-9";
const SELECT_TAP = "w-full data-[size=default]:h-11 md:data-[size=default]:h-9";

export interface RequestToDecide {
  id: string;
  ticketNo: string | null;
  clientName: string | null;
}

/**
 * Approve and Reject for a coordinator's request, side by side under the thumb
 * on a phone. Each opens a small dialog: approving may name the engineer and
 * the day in the same step (both can wait), rejecting asks for the reason the
 * coordinator will read. A refusal — someone else decided it first, no signal —
 * is said in the dialog, and what was typed stays.
 *
 * `rejected`: the request was turned down; only "Approve after all" is offered.
 */
export function RequestDecision({
  request,
  engineers,
  rejected = false,
  className,
}: {
  request: RequestToDecide;
  engineers: readonly TicketAssignee[];
  rejected?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex gap-2", className)}>
      <ApproveDialog request={request} engineers={engineers} rejected={rejected} />
      {!rejected && <RejectDialog request={request} />}
    </div>
  );
}

function subject(request: RequestToDecide): string {
  return request.ticketNo ?? "this request";
}

function ApproveDialog({
  request,
  engineers,
  rejected,
}: {
  request: RequestToDecide;
  engineers: readonly TicketAssignee[];
  rejected: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = rejected ? "Approve after all" : "Approve";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          className={cn(TAP, "flex-1 md:flex-none")}
          aria-label={`${label}: ${subject(request)}`}
        >
          <Check aria-hidden data-icon="inline-start" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Approve {subject(request)}?</DialogTitle>
          <DialogDescription>
            {request.clientName ? `${request.clientName}. ` : ""}It becomes a service ticket. You
            can choose who goes and when now, or later.
          </DialogDescription>
        </DialogHeader>
        <ApproveForm
          request={request}
          engineers={engineers}
          rejected={rejected}
          onSaved={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ApproveForm({
  request,
  engineers,
  rejected,
  onSaved,
}: {
  request: RequestToDecide;
  engineers: readonly TicketAssignee[];
  rejected: boolean;
  onSaved: () => void;
}) {
  const { error, pending, onSubmit } = useProjectAction(approveRequest, onSaved);
  const engineerId = `approve-engineer-${request.id}`;
  const dateId = `approve-date-${request.id}`;
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="id" value={request.id} />
      {rejected && <input type="hidden" name="was_rejected" value="1" />}
      <FormField label="Who will go" htmlFor={engineerId}>
        <FormSelect
          id={engineerId}
          name="assigned_to"
          defaultValue={NO_ENGINEER_YET}
          className={SELECT_TAP}
          options={[
            { value: NO_ENGINEER_YET, label: "Decide later" },
            ...engineers.map((e) => ({ value: e.id, label: ticketAssigneeLabel(e) })),
          ]}
        />
      </FormField>
      <FormField label="Visit date (optional)" htmlFor={dateId}>
        <Input id={dateId} name="scheduled_date" type="date" className={TAP} />
      </FormField>
      <Buttons pending={pending} label="Approve" loading="Approving…" />
    </form>
  );
}

function RejectDialog({ request }: { request: RequestToDecide }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(TAP, "flex-1 text-destructive hover:text-destructive md:flex-none")}
          aria-label={`Reject: ${subject(request)}`}
        >
          <X aria-hidden data-icon="inline-start" />
          Reject
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Reject {subject(request)}?</DialogTitle>
          <DialogDescription>
            {request.clientName ? `${request.clientName}. ` : ""}No engineer is sent. The request is
            kept, and you can approve it later.
          </DialogDescription>
        </DialogHeader>
        <RejectForm request={request} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RejectForm({ request, onSaved }: { request: RequestToDecide; onSaved: () => void }) {
  const { error, pending, onSubmit } = useProjectAction(rejectRequest, onSaved);
  const reasonId = `reject-reason-${request.id}`;
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="id" value={request.id} />
      <FormField
        label="Reason"
        htmlFor={reasonId}
        required
        hint="The coordinator gets this reason."
      >
        <Textarea
          id={reasonId}
          name="reason"
          rows={3}
          required
          maxLength={REJECTION_REASON_MAX}
          placeholder="For example: I called the client, the plant is working."
        />
      </FormField>
      <Buttons pending={pending} label="Reject request" loading="Rejecting…" destructive />
    </form>
  );
}

function Buttons({
  pending,
  label,
  loading,
  destructive = false,
}: {
  pending: boolean;
  label: string;
  loading: string;
  destructive?: boolean;
}) {
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline" className={TAP}>
          Cancel
        </Button>
      </DialogClose>
      <Button
        type="submit"
        variant={destructive ? "destructive" : "default"}
        className={TAP}
        disabled={pending}
      >
        {pending ? (
          <>
            <Loader2 className="animate-spin" data-icon="inline-start" />
            {loading}
          </>
        ) : (
          label
        )}
      </Button>
    </DialogFooter>
  );
}
