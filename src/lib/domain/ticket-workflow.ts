import type { TicketStatus, TicketType, UserRole } from "@/lib/types";
import type {
  NotificationEvent,
  TicketProgressChange,
  TicketUpdateReason,
} from "./notifications";
import { diffDays, isIsoDate } from "./dates";
import { canManageTickets, isOfficeRole, isServiceEngineerRole } from "./role";
import { TICKET_STATUS } from "./status";

/**
 * How a service ticket moves, and who may move it.
 *
 *   open ──► scheduled ──► in_progress ──► completed
 *     └──────────┴──────────────┴─────────► cancelled   (office / supervisors)
 *
 * Service engineers work only the forward path: they start work and mark it
 * done. The office and supervisors (TICKET_MANAGER_ROLES) keep full control
 * (any status, via the service sheet or the quick buttons). Coordinators raise
 * requests for their clients and read their tickets, but never move them.
 * The database enforces the same boundary (guard_service_ticket and the RLS
 * policies), so these rules decide what the UI offers and the action accepts —
 * the trigger is the backstop.
 */

/** Statuses that still need an engineer's attention. */
export const ACTIVE_TICKET_STATUSES = [
  "open",
  "scheduled",
  "in_progress",
] as const satisfies readonly TicketStatus[];

export function isActiveTicket(status: TicketStatus): boolean {
  return (ACTIVE_TICKET_STATUSES as readonly TicketStatus[]).includes(status);
}

/** Type guard for values arriving from a form/URL. */
export function isTicketStatus(value: unknown): value is TicketStatus {
  return typeof value === "string" && Object.hasOwn(TICKET_STATUS, value);
}

/** A status change a service engineer can make from the field. */
export interface EngineerAction {
  to: "in_progress" | "completed";
  label: string;
  /** Closing a ticket is final for the engineer, so it is confirmed first. */
  confirm: boolean;
}

/** The statuses a field move can land on (what `ticket.status_changed` announces). */
export function isFieldMove(status: TicketStatus): status is EngineerAction["to"] {
  return status === "in_progress" || status === "completed";
}

const START_WORK: EngineerAction = {
  to: "in_progress",
  label: "Start work",
  confirm: false,
};
const MARK_COMPLETED: EngineerAction = {
  to: "completed",
  label: "Mark completed",
  confirm: true,
};

/** The buttons an engineer sees for a ticket in `status`, in display order. */
export function engineerActions(status: TicketStatus): EngineerAction[] {
  switch (status) {
    case "open":
    case "scheduled":
      return [START_WORK, MARK_COMPLETED];
    case "in_progress":
      return [MARK_COMPLETED];
    case "completed":
    case "cancelled":
      return [];
  }
}

/**
 * Why `role` may not move a ticket from `from` to `to`, or `null` when the
 * change is allowed. Messages are shown to the user as-is.
 */
export function statusChangeError(
  role: UserRole,
  from: TicketStatus,
  to: TicketStatus,
): string | null {
  if (from === to) return "The ticket already has that status.";
  if (canManageTickets(role)) return null;
  if (!isServiceEngineerRole(role)) {
    return "Only service engineers, supervisors and the office can update tickets.";
  }
  if (engineerActions(from).some((action) => action.to === to)) return null;
  return isActiveTicket(from)
    ? "You can only start work on a ticket or mark it completed."
    : "This ticket is closed. Ask the office if it needs to be reopened.";
}

/** Office list filter value (`?engineer=`) for tickets nobody holds. */
export const UNASSIGNED_ENGINEER_FILTER = "unassigned";

/** A new ticket with a visit date is already scheduled. */
export function initialTicketStatus(scheduledDate: string | null): TicketStatus {
  return scheduledDate ? "scheduled" : "open";
}

/** Every ticket that still needs work must have an engineer on it. */
export function requiresAssignee(status: TicketStatus): boolean {
  return isActiveTicket(status);
}

export type ScheduleState = "overdue" | "today" | "upcoming";

/**
 * Where an active ticket's visit sits relative to `today` (IST, YYYY-MM-DD).
 * `null` when there is nothing to flag: no date, or the ticket is closed.
 */
export function scheduleState(
  status: TicketStatus,
  scheduledDate: string | null,
  today: string,
): { state: ScheduleState; days: number } | null {
  if (!isActiveTicket(status) || !isIsoDate(scheduledDate) || !isIsoDate(today)) {
    return null;
  }
  const days = diffDays(today, scheduledDate);
  if (days < 0) return { state: "overdue", days: -days };
  if (days === 0) return { state: "today", days: 0 };
  return { state: "upcoming", days };
}

/** A ticket's assignee as it stands after a change, and who held it before. */
export interface TicketAssignment {
  actorId: string;
  ticketId: string;
  ticketNo: string | null;
  clientName: string | null;
  scheduledDate: string | null;
  status: TicketStatus;
  previousEngineerId: string | null;
  engineerId: string | null;
}

/** What the engineer found and did, as the service sheet records it. */
export interface TicketFindings {
  defectsFound: string | null;
  actionTaken: string | null;
}

/** An edit of an existing ticket: the assignment plus where it stood before. */
export interface TicketUpdate extends TicketAssignment {
  previousStatus: TicketStatus;
  previousScheduledDate: string | null;
  /**
   * The engineer's findings before and after an edit of the service sheet;
   * absent for a status move, which never touches them.
   */
  findings?: { before: TicketFindings; after: TicketFindings };
}

/**
 * Whether an edit recorded the engineer's findings or changed them: defects
 * found or the action taken is on the sheet now and reads differently from
 * before. Clearing them is not news.
 */
export function findingsRecorded(findings: TicketUpdate["findings"]): boolean {
  if (!findings) return false;
  const tidy = (value: string | null) => value?.trim() || null;
  return (["defectsFound", "actionTaken"] as const).some((field) => {
    const after = tidy(findings.after[field]);
    return after !== null && after !== tidy(findings.before[field]);
  });
}

/**
 * The ticket.assigned / ticket.unassigned notifications an assignment change
 * warrants. Only active tickets notify: re-pointing a closed ticket is record
 * keeping, not new work for anyone.
 */
export function assignmentEvents(change: TicketAssignment): NotificationEvent[] {
  if (change.previousEngineerId === change.engineerId) return [];
  if (!isActiveTicket(change.status)) return [];

  const events: NotificationEvent[] = [];
  if (change.previousEngineerId) {
    events.push({
      type: "ticket.unassigned",
      actorId: change.actorId,
      engineerId: change.previousEngineerId,
      ticketId: change.ticketId,
      ticketNo: change.ticketNo,
    });
  }
  if (change.engineerId) {
    events.push({
      type: "ticket.assigned",
      actorId: change.actorId,
      engineerId: change.engineerId,
      ticketId: change.ticketId,
      ticketNo: change.ticketNo,
      clientName: change.clientName,
      scheduledDate: change.scheduledDate,
    });
  }
  return events;
}

/**
 * What an office edit changed that the engineer holding the ticket acts on, or
 * null when nothing did. Edits of a ticket that stays closed are record keeping.
 */
function ticketUpdateReason(update: TicketUpdate): TicketUpdateReason | null {
  const wasActive = isActiveTicket(update.previousStatus);
  const isActive = isActiveTicket(update.status);
  if (!wasActive && !isActive) return null;
  if (update.status === "cancelled") return "cancelled";
  if (!wasActive) return "reopened";
  if (isActive && update.scheduledDate !== update.previousScheduledDate) {
    return "rescheduled";
  }
  return update.status !== update.previousStatus ? "status_changed" : null;
}

/**
 * Everything an office edit of a ticket tells its engineers. An open ticket
 * that changed hands is announced by assignmentEvents. Otherwise the engineer
 * who held it hears (`ticket.updated`) when the office moved the visit,
 * cancelled, reopened or otherwise changed the status — even when the same
 * edit closed the ticket and took it off their list.
 */
export function ticketUpdateEvents(update: TicketUpdate): NotificationEvent[] {
  const holder = update.previousEngineerId;
  const stillAssigned = holder === update.engineerId;
  if (!stillAssigned && isActiveTicket(update.status)) return assignmentEvents(update);

  const reason = ticketUpdateReason(update);
  if (!holder || !reason) return [];
  return [
    {
      type: "ticket.updated",
      actorId: update.actorId,
      engineerId: holder,
      ticketId: update.ticketId,
      ticketNo: update.ticketNo,
      clientName: update.clientName,
      reason,
      status: update.status,
      scheduledDate: update.scheduledDate,
      stillAssigned,
    },
  ];
}

// ---------------------------------------------------------------------------
// What the service desk and the client's coordinators hear
// ---------------------------------------------------------------------------

/**
 * The `ticket.created` event for a ticket just raised: the supervisors and the
 * coordinators of the client's sale always hear; the office too when someone
 * outside it raised the ticket (a coordinator or a supervisor).
 */
export function ticketCreatedEvent(created: {
  actor: { id: string; full_name: string; role: UserRole };
  ticketId: string;
  ticketNo: string | null;
  clientName: string | null;
  ticketType: TicketType;
  coordinatorIds: readonly string[];
}): NotificationEvent {
  return {
    type: "ticket.created",
    actorId: created.actor.id,
    actorName: created.actor.full_name,
    ticketId: created.ticketId,
    ticketNo: created.ticketNo,
    clientName: created.clientName,
    ticketType: created.ticketType,
    coordinatorIds: [...created.coordinatorIds],
    notifyOffice: !isOfficeRole(created.actor.role),
  };
}

/**
 * The one thing worth telling about an edit — one notice per save, however
 * much changed — most important first: the ticket was closed (cancelled,
 * completed) or reopened; an engineer was put on it; work started; a visit
 * date was set or moved; the engineer's findings were recorded or changed
 * (open or closed, the client's coordinators want to know what was found).
 * Null when nothing the service desk follows changed — the complaint, the
 * readings, the charges, a closed ticket's status.
 */
export function ticketProgressChange(update: TicketUpdate): TicketProgressChange | null {
  const wasActive = isActiveTicket(update.previousStatus);
  const isActive = isActiveTicket(update.status);
  const findings = findingsRecorded(update.findings) ? ("findings" as const) : null;
  if (!wasActive && !isActive) return findings;
  if (update.status !== update.previousStatus) {
    if (update.status === "cancelled") return "cancelled";
    if (update.status === "completed") return "completed";
    if (!wasActive) return "reopened";
  }
  if (update.engineerId && update.engineerId !== update.previousEngineerId) return "assigned";
  if (update.status === "in_progress" && update.previousStatus !== "in_progress") {
    return "in_progress";
  }
  if (update.scheduledDate && update.scheduledDate !== update.previousScheduledDate) {
    return update.previousScheduledDate ? "rescheduled" : "scheduled";
  }
  return findings;
}

/**
 * The `ticket.progress` event an edit or a status move warrants — to the
 * supervisors and the coordinators of the client's sale, whoever made it (an
 * engineer in the field, a supervisor, the office) — or none.
 */
export function ticketProgressEvents(
  update: TicketUpdate & {
    actorName: string;
    coordinatorIds: readonly string[];
    /** Who holds the ticket after the change. */
    engineerName: string | null;
  },
): NotificationEvent[] {
  const change = ticketProgressChange(update);
  if (!change) return [];
  return [
    {
      type: "ticket.progress",
      actorId: update.actorId,
      actorName: update.actorName,
      ticketId: update.ticketId,
      ticketNo: update.ticketNo,
      clientName: update.clientName,
      coordinatorIds: [...update.coordinatorIds],
      change,
      engineerName: update.engineerName,
      scheduledDate: update.scheduledDate,
    },
  ];
}

/**
 * The engineer's worklist tabs. Each scope picks its statuses and the order
 * that makes sense for it: soonest visit first while work is pending, most
 * recent first once it is done.
 */
export const ENGINEER_TICKET_SCOPES = {
  active: {
    label: "Active",
    statuses: ACTIVE_TICKET_STATUSES,
    sort: "scheduled_date",
    dir: "asc",
  },
  completed: {
    label: "Completed",
    statuses: ["completed"],
    sort: "service_date",
    dir: "desc",
  },
  all: {
    label: "All",
    statuses: null,
    sort: "created_at",
    dir: "desc",
  },
} as const satisfies Record<
  string,
  {
    label: string;
    statuses: readonly TicketStatus[] | null;
    sort: string;
    dir: "asc" | "desc";
  }
>;

export type EngineerTicketScope = keyof typeof ENGINEER_TICKET_SCOPES;

export const DEFAULT_ENGINEER_SCOPE: EngineerTicketScope = "active";

export function parseEngineerScope(value: unknown): EngineerTicketScope {
  return typeof value === "string" && Object.hasOwn(ENGINEER_TICKET_SCOPES, value)
    ? (value as EngineerTicketScope)
    : DEFAULT_ENGINEER_SCOPE;
}
