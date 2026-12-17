"use client";

import { useState } from "react";
import { FileCheck2, Loader2, Undo2 } from "lucide-react";
import {
  markDocumentsHandedOver,
  undoDocumentsHandover,
} from "@/app/(app)/projects/actions";
import { FormError, FormField } from "@/components/layout";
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
import { useClientUpdateNudge } from "@/components/whatsapp/use-client-update-nudge";
import { DOCUMENTS_NOTE_MAX } from "@/lib/domain/documents-handover";
import { formatDate } from "@/lib/format";
import { useProjectAction, type ProjectActionSaved } from "./use-project-action";

function Footer({ pending, label, loading }: { pending: boolean; label: string; loading: string }) {
  return (
    <DialogFooter>
      <DialogClose asChild>
        <Button type="button" variant="outline" className="h-10 md:h-8">
          Cancel
        </Button>
      </DialogClose>
      <Button type="submit" className="h-10 md:h-8" disabled={pending}>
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

/**
 * Office: record that every invoice and certificate was handed to the customer
 * — the day (today unless changed, never later) and an optional note. The
 * sale's coordinators and the office are told, and the page offers to tell the
 * customer on WhatsApp.
 */
export function MarkDocumentsDialog({ projectId, today }: { projectId: string; today: string }) {
  const [open, setOpen] = useState(false);
  const nudge = useClientUpdateNudge(`/projects/${projectId}`);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" className="h-10 md:h-8">
          <FileCheck2 className="mr-2 h-4 w-4" aria-hidden /> Mark as handed over
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invoices &amp; certificates handed over</DialogTitle>
          <DialogDescription>
            Record the day the customer received every invoice and certificate. Everyone on
            the sale is told.
          </DialogDescription>
        </DialogHeader>
        <MarkForm
          projectId={projectId}
          today={today}
          onSaved={(saved) => {
            setOpen(false);
            nudge(saved.clientUpdate);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function MarkForm({
  projectId,
  today,
  onSaved,
}: {
  projectId: string;
  today: string;
  onSaved: (saved: ProjectActionSaved) => void;
}) {
  const { error, pending, onSubmit } = useProjectAction(markDocumentsHandedOver, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="project_id" value={projectId} />
      <FormField label="Handed over on" htmlFor="documents_handed_over_on" required>
        <Input
          id="documents_handed_over_on"
          name="documents_handed_over_on"
          type="date"
          max={today}
          defaultValue={today}
          required
          className="h-10"
        />
      </FormField>
      <FormField
        label="Note"
        htmlFor="documents_note"
        hint="Optional — what was handed over, and to whom."
      >
        <Textarea
          id="documents_note"
          name="documents_note"
          rows={3}
          maxLength={DOCUMENTS_NOTE_MAX}
          placeholder="e.g. Invoice, warranty cards and the KSEB certificate, to the customer's son"
        />
      </FormField>
      <Footer pending={pending} label="Mark handed over" loading="Saving…" />
    </form>
  );
}

/**
 * Office: take back a handover recorded by mistake (the documents are due
 * again) — or one taken as done before the app tracked handovers
 * (`handedOverOn` null), where the documents were not in fact handed over.
 */
export function UndoDocumentsDialog({
  projectId,
  handedOverOn,
}: {
  projectId: string;
  /** The day recorded; null when taken as handed over before the app tracked handovers. */
  handedOverOn: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-10 md:h-8">
          <Undo2 className="mr-2 h-4 w-4" aria-hidden /> Undo
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Undo the handover?</DialogTitle>
          <DialogDescription>
            {handedOverOn
              ? `The handover recorded for ${formatDate(handedOverOn)} and its note are cleared, and the documents show as still to hand over.`
              : "This project was taken as handed over before the app tracked handovers. If the documents were not handed over, undo it and they show as still to hand over."}
          </DialogDescription>
        </DialogHeader>
        <UndoForm projectId={projectId} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function UndoForm({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  const { error, pending, onSubmit } = useProjectAction(undoDocumentsHandover, onSaved);
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-busy={pending}>
      <FormError message={error} />
      <input type="hidden" name="project_id" value={projectId} />
      <Footer pending={pending} label="Undo handover" loading="Undoing…" />
    </form>
  );
}
