import Link from "next/link";
import { AlertTriangle, ChevronRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TicketStatusBadge } from "@/components/status-badges";
import { TICKET_TYPE_LABELS } from "@/lib/constants";
import type { TicketAssignee } from "@/lib/domain/role";
import {
  OWN_REQUEST,
  canDecideRequest,
  rejectedBeforeLabel,
  type WaitingRequest,
} from "@/lib/domain/ticket-approval";
import { formatDate, formatDateTime } from "@/lib/format";
import type { UserRole } from "@/lib/types";
import { PhoneLink } from "./contact-links";
import { RequestDecision } from "./request-decision";
import { TicketAge } from "./ticket-age";

/** The requests drawn before "Show all": more would push the tickets far down. */
export const WAITING_SHOWN = 5;

/** `/tickets?requests=all` draws every one; until then a phone is not sent the rest. */
export const SHOW_ALL_REQUESTS = "requests";

/**
 * "Needs approval": the coordinators' requests waiting for a supervisor or the
 * office, the longest wait first, at the top of Service Tickets. Each has what
 * is needed to judge it without opening it — the complaint, who raised it and
 * when, the client's number to call, what else was raised for the same plant,
 * and how many of that coordinator's requests were rejected before — and
 * Approve / Reject. `requests` null: they could not be read. Nothing is drawn
 * when none is waiting.
 */
export function WaitingRequests({
  requests,
  engineers,
  viewer,
  now,
  showAll = false,
}: {
  requests: WaitingRequest[] | null;
  engineers: readonly TicketAssignee[];
  viewer: { id: string; role: UserRole };
  now: number;
  showAll?: boolean;
}) {
  if (requests === null) {
    return (
      <p role="alert" className="rounded-md border px-3 py-2 text-sm">
        The requests waiting for approval could not be loaded. Reload the page to try again.
      </p>
    );
  }
  if (requests.length === 0) return null;
  const many = requests.length > WAITING_SHOWN;
  const shown = showAll ? requests : requests.slice(0, WAITING_SHOWN);

  return (
    <section aria-labelledby="needs-approval" className="space-y-3">
      <h2 id="needs-approval" className="flex items-center gap-2 text-lg font-semibold">
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden />
        Needs approval
        <Badge className="tabular-nums" aria-label={`${requests.length} waiting`}>
          {requests.length}
        </Badge>
      </h2>
      <ul className="space-y-3">
        {shown.map((request) => (
          <li key={request.id}>
            <RequestCard request={request} engineers={engineers} viewer={viewer} now={now} />
          </li>
        ))}
      </ul>
      {many && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button variant="outline" className="h-11 md:h-8" asChild>
            <Link
              href={showAll ? "/tickets" : `/tickets?${SHOW_ALL_REQUESTS}=all`}
              scroll={false}
              prefetch={false}
            >
              {showAll ? "Show fewer" : `Show all ${requests.length} requests`}
            </Link>
          </Button>
          {!showAll && (
            <p className="text-sm text-muted-foreground">
              These {shown.length} have waited longest.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function RequestCard({
  request: r,
  engineers,
  viewer,
  now,
}: {
  request: WaitingRequest;
  engineers: readonly TicketAssignee[];
  viewer: { id: string; role: UserRole };
  now: number;
}) {
  const no = r.ticket_no ?? "Service request";
  return (
    <article
      aria-label={`${no}, ${r.client_name ?? "no client"}`}
      className="grid gap-3 rounded-xl border bg-card p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:gap-6"
    >
      <div className="min-w-0 space-y-2">
        <Link
          href={`/tickets/${r.id}`}
          className="-m-1 flex min-h-11 items-start justify-between gap-2 rounded-md p-1 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0"
        >
          <span className="min-w-0">
            <span className="block text-xs text-muted-foreground">
              {no} · {TICKET_TYPE_LABELS[r.ticket_type]}
            </span>
            <span className="block break-words font-semibold">
              {r.client_name ?? "Project deleted"}
            </span>
          </span>
          <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground lg:hidden" aria-hidden />
        </Link>
        <p className="line-clamp-4 break-words whitespace-pre-line text-sm">
          {r.nature_of_complaint ?? "No complaint written."}
        </p>
        {/* One row: the link's 44px would otherwise stand empty around it. */}
        <div className="-my-2 flex flex-wrap items-center justify-between gap-x-4 lg:my-0 lg:justify-start">
          <PhoneLink phone={r.client_phone} className="min-h-11 lg:min-h-0" />
          <TicketAge
            ticket={{ status: "open", approval: "pending", createdAt: r.created_at }}
            now={now}
            verbose
          />
        </div>
      </div>

      <div className="min-w-0 space-y-2 text-sm">
        <RaisedBy
          name={r.created_by_name}
          at={r.created_at}
          rejectedBefore={r.rejected_before}
        />
        <SiteRepeats count={r.site_ticket_count} tickets={r.site_tickets} />
      </div>

      {canDecideRequest(viewer, r.created_by) ? (
        <RequestDecision
          request={{ id: r.id, ticketNo: r.ticket_no, clientName: r.client_name }}
          engineers={engineers}
          className="lg:flex-col lg:self-center"
        />
      ) : (
        <p className="text-sm text-muted-foreground lg:max-w-48 lg:self-center">{OWN_REQUEST}</p>
      )}
    </article>
  );
}

/** Who raised the request and when, and how many of theirs were rejected before. */
export function RaisedBy({
  name,
  at,
  rejectedBefore,
}: {
  name: string | null;
  at: string;
  rejectedBefore: number;
}) {
  const before = rejectedBeforeLabel(rejectedBefore, name);
  return (
    <div className="space-y-1 text-sm">
      <p>
        Raised by <span className="font-medium">{name ?? "a former member"}</span>
        <span className="text-muted-foreground"> · {formatDateTime(at)}</span>
      </p>
      {before && (
        <p className="flex items-start gap-1.5 text-amber-800 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {before}
        </p>
      )}
    </div>
  );
}

/** What else was raised for the same plant, so a repeat is seen. */
function SiteRepeats({
  count,
  tickets,
}: {
  count: number;
  tickets: WaitingRequest["site_tickets"];
}) {
  if (tickets.length === 0) {
    return <p className="text-muted-foreground">Nothing else was raised for this plant.</p>;
  }
  return (
    <div className="space-y-1.5">
      <p className="text-muted-foreground">
        {count === 1 ? "1 other ticket" : `${count} other tickets`} for this plant
        {count > tickets.length ? `, latest ${tickets.length}` : ""}
      </p>
      <ul className="space-y-1.5">
        {tickets.map((t) => (
          <li key={t.id} className="flex items-start justify-between gap-2">
            <span className="min-w-0">
              <span className="block break-words text-xs">
                {t.ticket_no ?? "Ticket"} · {formatDate(t.service_date ?? t.created_at)}
              </span>
              {t.nature_of_complaint && (
                <span className="line-clamp-1 break-words text-xs text-muted-foreground">
                  {t.nature_of_complaint}
                </span>
              )}
            </span>
            <TicketStatusBadge status={t.status} approval={t.approval} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A decided request's outcome, on its own page: approved, or rejected and why. */
export function DecisionNote({
  approval,
  by,
  at,
  reason,
}: {
  approval: "pending" | "rejected";
  by?: string | null;
  at?: string | null;
  reason?: string | null;
}) {
  if (approval === "pending") {
    return (
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
        <p className="font-medium">Waiting for approval</p>
        <p className="mt-1 text-sm">
          A supervisor or the office checks this request first. No engineer is sent until it is
          approved. You are notified either way.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
      <p className="font-medium">Rejected</p>
      <p className="mt-1 break-words whitespace-pre-line text-sm">Reason: {reason ?? "not given"}</p>
      {(by || at) && (
        <p className="mt-1 text-sm opacity-80">
          {[by ? `By ${by}` : null, at ? formatDateTime(at) : null].filter(Boolean).join(", ")}
        </p>
      )}
    </div>
  );
}
