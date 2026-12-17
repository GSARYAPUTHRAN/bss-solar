import { FileCheck2 } from "lucide-react";
import { Section } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import type { DocumentsHandover } from "@/lib/domain/documents-handover";
import { TONES } from "@/lib/domain/status";
import { formatCurrency, formatDate } from "@/lib/format";
import type { PlanType } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MarkDocumentsDialog, UndoDocumentsDialog } from "./documents-handover-dialogs";

/**
 * The invoices and certificates handover. Everyone on the sale sees where it
 * stands; the office marks it done once the plant is commissioned (a custom
 * plan handed over) and fully paid, and can undo a mistaken record — including
 * one taken as done before the app tracked handovers (no day, nobody).
 *
 * `handover` is worked out on the page (`documentsHandover`) from the live
 * project and ledger.
 */
export function DocumentsHandoverSection({
  projectId,
  handover,
  plan,
  handedOverByName,
  note,
  canEdit,
  today,
  className,
}: {
  projectId: string;
  handover: DocumentsHandover;
  plan: PlanType;
  /** Who recorded it, as far as the viewer may read profiles. */
  handedOverByName: string | null;
  note: string | null;
  /** The office. */
  canEdit: boolean;
  /** IST date from the server: the default and latest day. */
  today: string;
  className?: string;
}) {
  return (
    <Section
      title="Invoices & certificates"
      icon={FileCheck2}
      className={className}
      contentClassName="space-y-3 text-sm"
    >
      <HandoverState handover={handover} plan={plan} byName={handedOverByName} />
      {handover.state === "handed_over" && note && (
        <p className="whitespace-pre-wrap text-muted-foreground">{note}</p>
      )}
      {canEdit && handover.state === "ready" && (
        <MarkDocumentsDialog projectId={projectId} today={today} />
      )}
      {canEdit && handover.state === "handed_over" && (
        <UndoDocumentsDialog projectId={projectId} handedOverOn={handover.on} />
      )}
      {canEdit && handover.state === "handed_over_before_tracking" && (
        <UndoDocumentsDialog projectId={projectId} handedOverOn={null} />
      )}
    </Section>
  );
}

function StateBadge({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <Badge className={cn("border-transparent", tone)}>{children}</Badge>;
}

function HandoverState({
  handover,
  plan,
  byName,
}: {
  handover: DocumentsHandover;
  plan: PlanType;
  byName: string | null;
}) {
  switch (handover.state) {
    case "handed_over":
      return (
        <p className="flex flex-wrap items-center gap-2">
          <StateBadge tone={TONES.emerald}>Handed over</StateBadge>
          <span>
            Handed over on {formatDate(handover.on)}
            {byName ? ` by ${byName}` : ""}
          </span>
        </p>
      );
    case "handed_over_before_tracking":
      return (
        <p className="flex flex-wrap items-center gap-2">
          <StateBadge tone={TONES.emerald}>Handed over</StateBadge>
          <span>Handed over before the app tracked handovers</span>
        </p>
      );
    case "ready":
      return (
        <p className="flex flex-wrap items-center gap-2">
          <StateBadge tone={TONES.amber}>Ready to hand over</StateBadge>
          <span className="text-muted-foreground">
            {plan === "custom" ? "Handed over" : "Commissioned"} and fully paid — hand every
            invoice and certificate to the customer.
          </span>
        </p>
      );
    case "awaiting_payment":
      return (
        <p className="text-muted-foreground">
          Waiting for full payment — {formatCurrency(handover.balanceDue)} due.
        </p>
      );
    case "awaiting_completion":
      return (
        <p className="text-muted-foreground">
          {plan === "custom"
            ? "After handover and full payment."
            : "After commissioning and full payment."}
        </p>
      );
    case "closed":
      return (
        <p className="text-muted-foreground">
          Not due — this project was {handover.cancellation}.
        </p>
      );
  }
}
