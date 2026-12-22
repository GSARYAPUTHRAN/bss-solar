import type { TicketApproval, TicketStatus } from "@/lib/types";
import { diffDays, isIsoDate, istDateOf } from "./dates";
import { isActiveTicket } from "./ticket-workflow";

/**
 * How long a service ticket has been waiting — the timer supervisors and the
 * office watch. An active ticket shows the time since it was raised ("2d 5h"),
 * coloured by how long the client has waited; a closed one how long it took
 * ("Closed in 3d 2h").
 */

/** From a day's wait the ticket is flagged (amber). */
export const TICKET_AGE_WARN_HOURS = 24;
/** From three days it is overdue for attention (red). */
export const TICKET_AGE_ALERT_HOURS = 72;

export type TicketAgeTone = "neutral" | "warn" | "alert";

export interface TicketAgeInput {
  status: TicketStatus;
  /** timestamptz, ISO: when the ticket was raised. */
  createdAt: string;
  /** timestamptz, ISO: when it was completed or cancelled (null while open). */
  closedAt?: string | null;
  /** The service date on the sheet (YYYY-MM-DD): the fallback for an old closed ticket. */
  serviceDate?: string | null;
  /** A rejected request has no age: nothing was opened or closed. */
  approval?: TicketApproval | null;
}

export type TicketAge =
  | {
      kind: "open";
      /** "45m", "3h 10m", "2d 5h". */
      label: string;
      minutes: number;
      tone: TicketAgeTone;
    }
  | {
      kind: "closed";
      /** "Closed in 3d 2h", "Closed the same day". */
      label: string;
    };

const MINUTE = 60_000;

function instant(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * A span of whole minutes, at most two units: "45m", "3h 10m", "3h", "2d 5h",
 * "2d". Under a minute is "<1m"; a negative span (clock skew) counts as none.
 */
export function formatTicketDuration(minutes: number): string {
  const total = Math.max(0, Math.floor(minutes));
  if (total < 1) return "<1m";
  if (total < 60) return `${total}m`;
  const hours = Math.floor(total / 60);
  if (hours < 24) {
    const rest = total % 60;
    return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest === 0 ? `${days}d` : `${days}d ${rest}h`;
}

/** Neutral under a day, amber from a day, red from three days. */
export function ticketAgeTone(minutes: number): TicketAgeTone {
  if (minutes >= TICKET_AGE_ALERT_HOURS * 60) return "alert";
  if (minutes >= TICKET_AGE_WARN_HOURS * 60) return "warn";
  return "neutral";
}

/**
 * The ticket's age at `now` (epoch ms), or null when there is nothing honest to
 * show: no readable raised time, or a closed ticket with neither a closed time
 * nor a usable service date.
 */
export function ticketAge(ticket: TicketAgeInput, now: number): TicketAge | null {
  if (ticket.approval === "rejected") return null;
  const created = instant(ticket.createdAt);
  if (created === null) return null;

  if (isActiveTicket(ticket.status)) {
    const minutes = Math.max(0, Math.floor((now - created) / MINUTE));
    return {
      kind: "open",
      label: formatTicketDuration(minutes),
      minutes,
      tone: ticketAgeTone(minutes),
    };
  }

  const closed = instant(ticket.closedAt);
  if (closed !== null) {
    const minutes = Math.max(0, Math.floor((closed - created) / MINUTE));
    return { kind: "closed", label: `Closed in ${formatTicketDuration(minutes)}` };
  }

  // Closed before closed_at was recorded: the service date is the best guess,
  // in whole days (it carries no time).
  if (isIsoDate(ticket.serviceDate)) {
    const days = diffDays(istDateOf(new Date(created)), ticket.serviceDate);
    if (days < 0) return null;
    return {
      kind: "closed",
      label: days === 0 ? "Closed the same day" : `Closed in ${days}d`,
    };
  }
  return null;
}
