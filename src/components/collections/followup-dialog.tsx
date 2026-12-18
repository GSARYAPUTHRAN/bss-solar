"use client";

import { startTransition, useActionState, useRef, useState, type FormEvent } from "react";
import { unstable_rethrow } from "next/navigation";
import { Loader2, MessageSquarePlus } from "lucide-react";
import { toast } from "sonner";
import { logFollowup, type FollowupFormState } from "@/app/(app)/collections/actions";
import { FormError, FormField, FormGrid } from "@/components/layout";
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
import { Textarea } from "@/components/ui/textarea";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import {
  FOLLOWUP_NOTE_MAX,
  FOLLOWUP_OUTCOMES,
  type FollowupOutcome,
} from "@/lib/domain/collections";
import { addDays } from "@/lib/domain/dates";
import { REQUEST_ID_FIELD } from "@/lib/domain/request-id";
import { fail } from "@/lib/result";
import { useRequestId, type SendTracker } from "@/components/payments/use-request-id";

const FIELD =
  "h-11 w-full rounded-md border border-input bg-background px-3 text-base shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:text-sm";

/**
 * Log a follow-up on a sale: how the call went, a note, the day the client
 * promised to pay, and when to follow up next. The form only mounts while the
 * dialog is open, so each opening starts clean; a refusal keeps what was typed.
 */
export function FollowupDialog({
  workOrderId,
  clientName,
  today,
}: {
  workOrderId: string;
  clientName: string;
  /** IST date from the server — the earliest day allowed. */
  today: string;
}) {
  const [open, setOpen] = useState(false);
  // Held here, not in the form: it outlives a close while a send is unanswered,
  // so sending again after reopening logs the follow-up once.
  const request = useRequestId();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) request.closed();
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-11 md:h-8" aria-label={`Log a follow-up for ${clientName}`}>
          <MessageSquarePlus className="mr-2 h-4 w-4" aria-hidden />
          Follow-up
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Follow-up · {clientName}</DialogTitle>
          <DialogDescription>
            What happened when you chased the balance, and when to try again. The office sees the
            history; the client never does.
          </DialogDescription>
        </DialogHeader>
        <FollowupForm
          workOrderId={workOrderId}
          today={today}
          requestId={request.requestId}
          track={request.track}
          onSaved={() => {
            request.saved();
            setOpen(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function FollowupForm({
  workOrderId,
  today,
  requestId,
  track,
  onSaved,
}: {
  workOrderId: string;
  today: string;
  requestId: string;
  track: SendTracker;
  onSaved: () => void;
}) {
  const [outcome, setOutcome] = useState<FollowupOutcome>("called");
  const sending = useRef(false);
  const [state, dispatch, pending] = useActionState(
    async (prev: FollowupFormState, formData: FormData): Promise<FollowupFormState> => {
      let result: FollowupFormState;
      track.sent();
      try {
        result = await logFollowup(prev, formData);
        track.answered();
      } catch (error) {
        unstable_rethrow(error);
        return fail(SERVER_UNREACHABLE_MESSAGE);
      } finally {
        sending.current = false;
      }
      if (result?.ok) {
        toast.success(result.data.message);
        onSaved();
      }
      return result;
    },
    null,
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    const formData = new FormData(event.currentTarget);
    startTransition(() => dispatch(formData));
  }

  const latest = addDays(today, 366);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={state && !state.ok ? state.error : undefined} />
      <input type="hidden" name="work_order_id" value={workOrderId} />
      <input type="hidden" name={REQUEST_ID_FIELD} value={requestId} />

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">How did it go?</legend>
        <div className="flex flex-wrap gap-2">
          {FOLLOWUP_OUTCOMES.map((o) => (
            <label
              key={o.value}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 md:min-h-9"
            >
              <input
                type="radio"
                name="outcome"
                value={o.value}
                checked={outcome === o.value}
                onChange={() => setOutcome(o.value)}
                className="size-4 accent-primary"
              />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>

      <FormGrid>
        <FormField
          label="Promised to pay on"
          htmlFor={`promised-${workOrderId}`}
          required={outcome === "promised"}
        >
          <input
            id={`promised-${workOrderId}`}
            name="promised_on"
            type="date"
            min={today}
            max={latest}
            required={outcome === "promised"}
            className={FIELD}
          />
        </FormField>
        <FormField label="Follow up next on" htmlFor={`next-${workOrderId}`}>
          <input
            id={`next-${workOrderId}`}
            name="next_followup_on"
            type="date"
            min={today}
            max={latest}
            className={FIELD}
          />
        </FormField>
      </FormGrid>

      <FormField label="Note" htmlFor={`note-${workOrderId}`} required={outcome === "other"}>
        <Textarea
          id={`note-${workOrderId}`}
          name="note"
          rows={3}
          maxLength={FOLLOWUP_NOTE_MAX}
          required={outcome === "other"}
          className="text-base md:text-sm"
          placeholder="What the client said"
        />
      </FormField>

      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline" className="h-11 md:h-8">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" className="h-11 md:h-8" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="animate-spin" data-icon="inline-start" />
              Saving…
            </>
          ) : (
            "Save follow-up"
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}
