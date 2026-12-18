import { AlertTriangle, MessageCircle, Phone } from "lucide-react";
import { IntentLink } from "@/components/intent-link";
import { Badge } from "@/components/ui/badge";
import { PaymentFormDialog } from "@/components/payments/payment-form-dialog";
import { FollowupDialog } from "./followup-dialog";
import { FollowupHistory } from "./followup-history";
import {
  FOLLOWUP_OUTCOME_LABELS,
  paymentReminderText,
  type CollectionRow,
} from "@/lib/domain/collections";
import { telHref, whatsappHref } from "@/lib/domain/contact-links";
import { formatCurrency, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

const ACTION =
  "inline-flex h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8";

const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);

/**
 * One sale on the collection desk, laid out for a phone: who owes how much and
 * where the project stands, when money last came in, the latest follow-up,
 * why the figures may be wrong — and the actions: call, a WhatsApp reminder,
 * log a follow-up, record a payment (the ledger's own dialog and action, with
 * its request id), and the project itself (the name).
 */
export function CollectionCard({ row, today }: { row: CollectionRow; today: string }) {
  const tel = telHref(row.clientPhone);
  const wa = whatsappHref(row.clientPhone, paymentReminderText(row));
  const f = row.followup;
  const lastPayment = row.lastPaymentOn
    ? `${formatDate(row.lastPaymentOn)}${row.lastPaymentIsAdvance ? " (advance)" : ""}${
        row.daysSincePayment !== null ? ` · ${days(row.daysSincePayment)} ago` : ""
      }`
    : "Nothing paid yet";

  return (
    <article
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 shadow-xs"
      data-testid="collection-card"
      aria-label={row.clientName}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <IntentLink
            href={`/projects/${row.projectId}`}
            className="inline-flex min-h-11 items-center text-base font-semibold break-words text-primary underline-offset-4 hover:underline md:min-h-0"
          >
            {row.clientName}
          </IntentLink>
          <p className="text-xs break-words text-muted-foreground">
            {row.coordinatorNames.join(" + ") || "No coordinator"}
            {row.plan ? ` · ${row.plan}` : ""}
          </p>
          <Badge
            variant="outline"
            className={cn(
              "h-auto max-w-full whitespace-normal",
              row.dueNow
                ? "border-red-300 text-red-700 dark:text-red-300"
                : "border-amber-300 text-amber-800 dark:text-amber-200",
            )}
          >
            {row.dueNow ? "Due now" : row.stageLabel}
          </Badge>
        </div>
        <p className="shrink-0 text-right text-lg font-bold tabular-nums" data-testid="collection-balance">
          {formatCurrency(row.balance)}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Contract</dt>
          <dd className="tabular-nums">{formatCurrency(row.contractValue)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Received</dt>
          <dd className="tabular-nums">{formatCurrency(row.received)}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs text-muted-foreground">Last payment</dt>
          <dd className={cn((row.daysSincePayment ?? 999) >= 90 && "text-red-700 dark:text-red-300")}>
            {lastPayment}
          </dd>
        </div>
      </dl>

      <div className="text-sm" data-testid="collection-followup">
        {f ? (
          <p>
            <span className="font-medium">{FOLLOWUP_OUTCOME_LABELS[f.outcome]}</span>
            <span className="text-muted-foreground">
              {" "}
              · {formatDate(f.createdAt)}
              {f.createdByName ? ` · ${f.createdByName}` : ""}
            </span>
            {f.promisedOn && <> · promised {formatDate(f.promisedOn)}</>}
            {f.nextFollowupOn && (
              <>
                {" "}
                ·{" "}
                <span
                  className={cn(
                    row.followupState === "overdue" && "font-medium text-red-700 dark:text-red-300",
                    row.followupState === "due_today" && "font-medium text-amber-800 dark:text-amber-200",
                  )}
                >
                  {row.followupState === "overdue"
                    ? `follow-up overdue since ${formatDate(f.nextFollowupOn)}`
                    : row.followupState === "due_today"
                      ? "follow up today"
                      : `next ${formatDate(f.nextFollowupOn)}`}
                </span>
              </>
            )}
            {f.note && <span className="mt-0.5 block break-words text-muted-foreground">“{f.note}”</span>}
          </p>
        ) : (
          <p className="text-muted-foreground">No follow-up yet.</p>
        )}
      </div>

      {row.flags.length > 0 && (
        <div
          role="note"
          className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
          data-testid="check-data"
        >
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> Check data before chasing
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {row.flags.map((flag) => (
              <li key={flag.code}>{flag.text}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {tel && (
          <a href={tel} className={ACTION} aria-label={`Call ${row.clientName}`}>
            <Phone className="h-4 w-4" aria-hidden /> Call
          </a>
        )}
        {wa && (
          <a
            href={wa}
            target="_blank"
            rel="noopener noreferrer"
            className={ACTION}
            aria-label={`WhatsApp a payment reminder to ${row.clientName}`}
          >
            <MessageCircle className="h-4 w-4" aria-hidden /> Remind
          </a>
        )}
        <FollowupDialog workOrderId={row.workOrderId} clientName={row.clientName} today={today} />
        <PaymentFormDialog
          workOrderId={row.workOrderId}
          today={today}
          limits={{ contract: row.balance, refund: Math.max(0, row.received) }}
          triggerClassName="h-11 md:h-8"
          triggerLabel={`Record a payment for ${row.clientName}`}
        />
        {f && <FollowupHistory workOrderId={row.workOrderId} count={f.count} latestId={f.id} />}
      </div>
      {!tel && <p className="text-xs text-muted-foreground">No client phone number on file.</p>}
    </article>
  );
}
