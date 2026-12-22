import { fail, ok, type ActionResult } from "@/lib/result";
import type { TicketApproval, TicketStatus, UserRole } from "@/lib/types";
import { isOfficeRole } from "./role";
import { TONES, type StatusRegistry } from "./status";

/**
 * A coordinator's ticket is a request (2026-12-26): it names a client, the kind
 * of visit and the complaint, and waits for a supervisor or the office.
 *
 *   pending ──approve──► approved   an ordinary ticket from then on
 *      └─────reject────► rejected   kept, with the reason the coordinator reads
 *                          └──approve──► approved   (turned down by mistake)
 *
 * A ticket the service desk raises never waits. While a request waits or is
 * rejected it is not a service job: nobody is assigned, nothing on it is
 * edited and no figure counts it. The database holds all of this
 * (guard_ticket_approval(), approve_ticket_request(), reject_ticket_request()
 * and a CHECK); these rules decide what the app offers and says.
 *
 * `approval` may be missing on a row read without it: that is an approved ticket.
 */

type WithApproval = { approval?: TicketApproval | null };

export function isWaitingRequest(ticket: WithApproval): boolean {
  return ticket.approval === "pending";
}

export function isRejectedRequest(ticket: WithApproval): boolean {
  return ticket.approval === "rejected";
}

/** A service job: raised by the desk, or a request that was approved. */
export function isApprovedTicket(ticket: WithApproval): boolean {
  return !isWaitingRequest(ticket) && !isRejectedRequest(ticket);
}

/** The badge of a request that is not a service job; it stands in for the status. */
export const REQUEST_STATE: StatusRegistry<Exclude<TicketApproval, "approved">> = {
  pending: { label: "Awaiting approval", badgeClass: TONES.amber },
  rejected: { label: "Rejected", badgeClass: TONES.red },
};

/** Why nothing on the ticket may be changed yet; null for an approved ticket. */
export function requestLockedReason(ticket: WithApproval): string | null {
  if (isWaitingRequest(ticket)) {
    return "This request is waiting for approval. Approve or reject it first.";
  }
  if (isRejectedRequest(ticket)) {
    return "This request was rejected. Approve it first to work on it.";
  }
  return null;
}

/** Said to a supervisor who raised the request while working as a coordinator. */
export const OWN_REQUEST =
  "You raised this request, so another supervisor or the office must decide it.";

/** May this approver decide a request raised by `raisedBy`? Not their own, unless they are the office. */
export function canDecideRequest(
  viewer: { id: string; role: UserRole },
  raisedBy: string | null | undefined,
): boolean {
  return isOfficeRole(viewer.role) || raisedBy !== viewer.id;
}

/** The approve form's "decide later" choice for who will go. */
export const NO_ENGINEER_YET = "later";

export const REJECTION_REASON_MAX = 500;

/** The reason a rejection must carry. */
export function parseRejectionReason(value: FormDataEntryValue | null): ActionResult<string> {
  const reason = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  if (!reason) return fail("Write the reason, so the coordinator knows why.");
  if ([...reason].length > REJECTION_REASON_MAX) {
    return fail(`Keep the reason to ${REJECTION_REASON_MAX} characters or fewer.`);
  }
  return ok(reason);
}

/** "2 earlier requests by Rahul Menon were rejected", or null when none was. */
export function rejectedBeforeLabel(count: number, name: string | null): string | null {
  if (count < 1) return null;
  const by = name ? ` by ${name}` : "";
  return count === 1
    ? `1 earlier request${by} was rejected`
    : `${count} earlier requests${by} were rejected`;
}

/** The list's Status filter values for requests, beside the ticket statuses. */
export const WAITING_FILTER = "awaiting_approval";
export const REJECTED_FILTER = "rejected";
export const REQUEST_FILTER_OPTIONS = [
  { value: WAITING_FILTER, label: REQUEST_STATE.pending.label },
  { value: REJECTED_FILTER, label: REQUEST_STATE.rejected.label },
];

/** A request waiting for a decision, as the approvers' list reads it (`ticket_requests_waiting()`). */
export interface WaitingRequest {
  id: string;
  ticket_no: string | null;
  ticket_type: "routine_6m" | "adhoc";
  created_at: string;
  nature_of_complaint: string | null;
  client_name: string | null;
  client_phone: string | null;
  address: string | null;
  plant_capacity: string | null;
  created_by: string | null;
  created_by_name: string | null;
  /** How many of that person's requests were rejected before. */
  rejected_before: number;
  /** The plant's other tickets and requests: how many, and the latest few. */
  site_ticket_count: number;
  site_tickets: SiteTicketBrief[];
}

export interface SiteTicketBrief {
  id: string;
  ticket_no: string | null;
  ticket_type: "routine_6m" | "adhoc";
  status: TicketStatus;
  approval: TicketApproval;
  created_at: string;
  service_date: string | null;
  nature_of_complaint: string | null;
}
