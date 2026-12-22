import { formatCurrency, formatDate } from "@/lib/format";
import { STAGE_LABELS, TICKET_STATUS_LABELS, TICKET_TYPE_LABELS } from "@/lib/constants";
import { coordinatorsLabel } from "./coordinators";
import { diffDays, istDateOf } from "./dates";
import { feasibilityStatus, FEASIBILITY_WARNING_DAYS } from "./kseb";
import { isActiveTicket } from "./ticket-workflow";
import type {
  PaymentPurpose,
  PlanType,
  ProjectCancellation,
  ProjectStage,
  TicketStatus,
  TicketType,
} from "@/lib/types";

/**
 * The notification catalogue: every event the system can announce, who hears
 * about it, and what it says. Pure — the server layer (src/server/notifications)
 * resolves "office" to user ids, stores the rows and sends Web Push.
 *
 * Rules that hold for every type:
 *   - the actor never notifies themselves;
 *   - "office" means every admin and the SuperAdmin; "supervisors" every
 *     supervisor (the service desk hears of every ticket raised and moved, and
 *     of every coordinator's request to approve);
 *   - a sale is shared by one or more coordinators: events about the sale name
 *     them all (`coordinatorIds`) and each hears it once; a person's incentive
 *     is theirs alone (`incentive.updated` and `incentive.paid` keep a single
 *     `coordinatorId`);
 *   - links are in-app paths (the DB rejects anything else);
 *   - a dedupe key makes an alert once-only per recipient: the scheduled
 *     feasibility alerts, and "documents ready" (once per project).
 */

export type NotificationCategory = "sales" | "project" | "payment" | "service" | "kseb";

interface CatalogueEntry {
  label: string;
  /** Also send a browser push (otherwise in-app only). */
  push: boolean;
  category: NotificationCategory;
}

export const NOTIFICATION_TYPES = {
  "work_order.submitted": { label: "New work order", push: true, category: "sales" },
  "work_order.assigned": { label: "Work order assigned to you", push: true, category: "sales" },
  "work_order.updated": { label: "Work order updated", push: false, category: "sales" },
  "work_order.approved": { label: "Work order approved", push: true, category: "sales" },
  "work_order.rejected": { label: "Work order rejected", push: true, category: "sales" },
  "work_order.coordinator_added": { label: "Added to a sale", push: true, category: "sales" },
  "work_order.coordinator_removed": { label: "Removed from a sale", push: false, category: "sales" },
  "project.milestone_completed": { label: "Milestone completed", push: false, category: "project" },
  "project.meter_due": { label: "Meter installation due", push: true, category: "project" },
  "project.meter_installed": { label: "Meter installed", push: true, category: "project" },
  "project.meter_reminder": { label: "Meter installation reminder", push: true, category: "project" },
  "project.commissioned": { label: "Plant commissioned", push: true, category: "project" },
  "project.cancelled": { label: "Project cancelled or refunded", push: true, category: "project" },
  "project.reinstated": { label: "Project reinstated", push: true, category: "project" },
  "project.documents_ready": { label: "Documents ready to hand over", push: true, category: "project" },
  "project.documents_handed_over": { label: "Documents handed over", push: true, category: "project" },
  "payment.recorded": { label: "Payment recorded", push: true, category: "payment" },
  "collection.followups_due": { label: "Collection follow-ups due", push: true, category: "payment" },
  "collection.promise_missed": { label: "Payment promise passed", push: true, category: "payment" },
  "incentive.updated": { label: "Incentive updated", push: true, category: "payment" },
  "incentive.paid": { label: "Incentive instalment paid", push: true, category: "payment" },
  "ticket.assigned": { label: "Service ticket assigned", push: true, category: "service" },
  "ticket.unassigned": { label: "Service ticket reassigned", push: true, category: "service" },
  "ticket.status_changed": { label: "Service ticket updated", push: true, category: "service" },
  "ticket.updated": { label: "Service ticket changed by the office", push: true, category: "service" },
  "ticket.created": { label: "New service ticket", push: true, category: "service" },
  "ticket.requested": { label: "Service request to approve", push: true, category: "service" },
  "ticket.request_approved": { label: "Service request approved", push: true, category: "service" },
  "ticket.request_rejected": { label: "Service request rejected", push: true, category: "service" },
  "ticket.progress": { label: "Service ticket progress", push: true, category: "service" },
  "feasibility.expiring": { label: "Feasibility expiring", push: true, category: "kseb" },
  "feasibility.expired": { label: "Feasibility expired", push: true, category: "kseb" },
  // Retired 2026-12-17 (KSEB no longer renews a feasibility): never emitted
  // again, kept so the rows already stored keep their label and category.
  "feasibility.extended": { label: "Feasibility extended", push: true, category: "kseb" },
} as const satisfies Record<string, CatalogueEntry>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

/** Catalogue types the app no longer emits (old stored rows still carry them). */
export const RETIRED_NOTIFICATION_TYPES = ["feasibility.extended"] as const;
export type RetiredNotificationType = (typeof RETIRED_NOTIFICATION_TYPES)[number];
/** The types an event can still have — one `NotificationEvent` variant each. */
export type EmittedNotificationType = Exclude<NotificationType, RetiredNotificationType>;

export function isNotificationType(value: string): value is NotificationType {
  return Object.hasOwn(NOTIFICATION_TYPES, value);
}

/** Category of a stored row's `type`; unknown/legacy types fall back to sales. */
export function categoryOf(type: string): NotificationCategory {
  return isNotificationType(type) ? NOTIFICATION_TYPES[type].category : "sales";
}

/** Who performed the action. `null` for the system (scheduled jobs). */
interface Actor {
  actorId: string | null;
}

/** What the office changed on a ticket an engineer holds (`ticket.updated`). */
export type TicketUpdateReason = "rescheduled" | "cancelled" | "reopened" | "status_changed";

/**
 * How a ticket moved, as the supervisors and the client's coordinators hear it
 * (`ticket.progress`): an engineer put on it, a visit date set or moved, work
 * started, done, called off or reopened, or the engineer's findings (defects
 * found, action taken) recorded on the service sheet.
 */
export type TicketProgressChange =
  | "assigned"
  | "scheduled"
  | "rescheduled"
  | "in_progress"
  | "completed"
  | "cancelled"
  | "reopened"
  | "findings";

export type NotificationEvent = Actor &
  (
    | {
        type: "work_order.submitted";
        actorName: string;
        workOrderId: string;
        clientName: string;
        capacity: string;
        /** Names of the partners the coordinator logged it with (not the actor). */
        partnerNames: readonly string[];
      }
    | {
        type: "work_order.assigned";
        actorName: string;
        coordinatorIds: readonly string[];
        workOrderId: string;
        clientName: string;
        capacity: string;
      }
    | {
        type: "work_order.updated";
        actorName: string;
        /** The sale's coordinators — they hear about edits alongside the office. */
        coordinatorIds: readonly string[];
        workOrderId: string;
        clientName: string;
      }
    | {
        type: "work_order.approved";
        coordinatorIds: readonly string[];
        workOrderId: string;
        projectId: string | null;
        clientName: string;
      }
    | {
        type: "work_order.rejected";
        coordinatorIds: readonly string[];
        workOrderId: string;
        clientName: string;
      }
    | {
        type: "work_order.coordinator_added";
        actorName: string;
        /** Who was just put on the sale. */
        addedIds: readonly string[];
        /** A coordinator brought partners onto an existing sale: the office hears too. */
        notifyOffice: boolean;
        workOrderId: string;
        projectId: string | null;
        clientName: string;
        capacity: string;
        /** Everyone on the sale after the change, in order. */
        teamNames: readonly string[];
      }
    | {
        type: "work_order.coordinator_removed";
        actorName: string;
        removedIds: readonly string[];
        clientName: string;
      }
    | {
        type: "project.milestone_completed";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        stage: ProjectStage;
      }
    | {
        /** WCR was submitted: the bi-directional meter is next. Once per project. */
        type: "project.meter_due";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
      }
    | {
        /** The meter is in: KSEB inspection is next. */
        type: "project.meter_installed";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        /** The day it was installed (YYYY-MM-DD), when known. */
        doneOn: string | null;
      }
    | {
        /** The daily reminder while a live project sits at Meter Installation. */
        type: "project.meter_reminder";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        /** Whole days at the step: 7, 14, 21, … */
        days: number;
        /** The day the project entered the step (dedupe key: a later visit starts again). */
        enteredOn: string;
      }
    | {
        /** The daily digest of the collection desk's follow-ups due (office only). */
        type: "collection.followups_due";
        /** IST day it is for (dedupe key: once a day). */
        date: string;
        dueToday: number;
        overdue: number;
      }
    | {
        /** A client's promised payment day passed with no payment since (office only). */
        type: "collection.promise_missed";
        followupId: string;
        workOrderId: string;
        clientName: string;
        promisedOn: string;
        balanceDue: number;
      }
    | {
        type: "project.commissioned";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        /** A custom plan is "handed over", not commissioned. */
        planType: PlanType;
      }
    | {
        type: "project.cancelled";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        cancellation: ProjectCancellation;
        remarks: string | null;
      }
    | {
        type: "project.reinstated";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        /** What it was before. */
        previous: ProjectCancellation;
      }
    | {
        /** Commissioned (a custom plan handed over) and fully paid: once per project. */
        type: "project.documents_ready";
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        planType: PlanType;
      }
    | {
        type: "project.documents_handed_over";
        actorName: string;
        coordinatorIds: readonly string[];
        projectId: string;
        clientName: string;
        /** The day the office recorded. */
        handedOverOn: string;
      }
    | {
        type: "payment.recorded";
        coordinatorIds: readonly string[];
        workOrderId: string;
        projectId: string | null;
        clientName: string;
        amount: number;
        /** What the entry is: money in, a KSEB fee, money back, or a balance given up. */
        purpose: PaymentPurpose;
        /** A KSEB fee only: the office paid KSEB on the customer's behalf (default: the customer paid). */
        paidByOffice?: boolean;
        /** What is still collectable — from `collectibleBalance` (0 once cancelled). */
        balanceDue: number;
        /** The project's state; null while live or before there is a project. */
        cancellation: ProjectCancellation | null;
      }
    | {
        type: "incentive.updated";
        coordinatorId: string;
        projectId: string;
        clientName: string;
        amount: number | null;
        paidOn: string | null;
      }
    | {
        type: "incentive.paid";
        /** The one person it was paid to. */
        coordinatorId: string;
        projectId: string;
        clientName: string;
        /** This instalment. */
        amount: number;
        /** What is still to pay on their incentive after it (0 = fully paid). */
        pending: number;
      }
    | {
        type: "ticket.assigned";
        engineerId: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        scheduledDate: string | null;
      }
    | {
        type: "ticket.unassigned";
        engineerId: string;
        ticketId: string;
        ticketNo: string | null;
      }
    | {
        type: "ticket.status_changed";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        /** Only the field moves an engineer can make are announced. */
        status: Extract<TicketStatus, "in_progress" | "completed">;
        clientName: string | null;
      }
    | {
        type: "ticket.updated";
        engineerId: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        reason: TicketUpdateReason;
        /** Status and visit date after the change. */
        status: TicketStatus;
        scheduledDate: string | null;
        /** False when the same edit also took the ticket off the engineer's list. */
        stillAssigned: boolean;
      }
    | {
        type: "ticket.created";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        ticketType: TicketType;
        /** The coordinators of the ticket's sale: it is their client. */
        coordinatorIds: readonly string[];
        /** Raised outside the office (a coordinator or a supervisor): the office hears too. */
        notifyOffice: boolean;
        /** Told about this ticket by a message of their own in the same batch (`withoutRepeats`). */
        exceptIds?: readonly string[];
      }
    | {
        /** A coordinator asks for a visit: the service desk approves or rejects it. */
        type: "ticket.requested";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        ticketType: TicketType;
        /** The coordinators of the client's sale: it is their client. */
        coordinatorIds: readonly string[];
      }
    | {
        type: "ticket.request_approved";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        /** Who raised it, and everyone else on the client's sale. */
        coordinatorIds: readonly string[];
        /** Who was put on it in the same step, if anyone, and the visit date. */
        engineerName: string | null;
        scheduledDate: string | null;
        /** Told about this ticket by a message of their own in the same batch (`withoutRepeats`). */
        exceptIds?: readonly string[];
      }
    | {
        type: "ticket.request_rejected";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        coordinatorIds: readonly string[];
        reason: string;
      }
    | {
        type: "ticket.progress";
        actorName: string;
        ticketId: string;
        ticketNo: string | null;
        clientName: string | null;
        /** The coordinators of the ticket's sale. */
        coordinatorIds: readonly string[];
        change: TicketProgressChange;
        /** Who holds it after the change. */
        engineerName?: string | null;
        /** The visit date after the change. */
        scheduledDate?: string | null;
        /** Told about this ticket by a message of their own in the same batch (`withoutRepeats`). */
        exceptIds?: readonly string[];
      }
    | {
        type: "feasibility.expiring";
        coordinatorIds: readonly string[];
        /** The sale: the clock runs from it, before approval too (dedupe key). */
        workOrderId: string;
        /** Its project once approved; null while the work order is pending. */
        projectId: string | null;
        clientName: string;
        /** 0 on the deadline day. */
        daysLeft: number;
        /** The deadline: feasibility date + 30 days (KSEB never renews it). */
        validUntil: string;
        /** The alert step reached (FEASIBILITY_ALERT_STEPS) — part of the dedupe key. */
        threshold: number;
      }
    | {
        type: "feasibility.expired";
        coordinatorIds: readonly string[];
        workOrderId: string;
        projectId: string | null;
        clientName: string;
        /** The deadline that has passed. */
        validUntil: string;
      }
  );

export interface Audience {
  /** Every admin + the SuperAdmin. */
  office: boolean;
  /** Every supervisor (the service desk). */
  supervisors: boolean;
  users: string[];
  /** Left out whatever else names them: they hear about it another way. */
  except?: string[];
}

export function audienceFor(event: NotificationEvent): Audience {
  switch (event.type) {
    case "work_order.submitted":
    case "ticket.status_changed":
    case "collection.followups_due":
    case "collection.promise_missed":
      return { office: true, supervisors: false, users: [] };
    case "work_order.assigned":
    case "work_order.approved":
    case "work_order.rejected":
    case "project.milestone_completed":
    case "payment.recorded":
      return { office: false, supervisors: false, users: [...event.coordinatorIds] };
    case "work_order.updated":
    case "project.meter_due":
    case "project.meter_installed":
    case "project.meter_reminder":
    case "project.commissioned":
    case "project.cancelled":
    case "project.reinstated":
    case "project.documents_ready":
    case "project.documents_handed_over":
    case "feasibility.expiring":
    case "feasibility.expired":
      return { office: true, supervisors: false, users: [...event.coordinatorIds] };
    case "work_order.coordinator_added":
      return { office: event.notifyOffice, supervisors: false, users: [...event.addedIds] };
    case "work_order.coordinator_removed":
      return { office: false, supervisors: false, users: [...event.removedIds] };
    case "incentive.updated":
    case "incentive.paid":
      return { office: false, supervisors: false, users: [event.coordinatorId] };
    case "ticket.assigned":
    case "ticket.unassigned":
    case "ticket.updated":
      return { office: false, supervisors: false, users: [event.engineerId] };
    case "ticket.created":
      return {
        office: event.notifyOffice,
        supervisors: true,
        users: [...event.coordinatorIds],
        ...exceptFor(event),
      };
    case "ticket.requested":
      return { office: true, supervisors: true, users: [...event.coordinatorIds] };
    case "ticket.request_rejected":
      return { office: false, supervisors: true, users: [...event.coordinatorIds] };
    case "ticket.request_approved":
    case "ticket.progress":
      return {
        office: false,
        supervisors: true,
        users: [...event.coordinatorIds],
        ...exceptFor(event),
      };
  }
}

function exceptFor(event: { exceptIds?: readonly string[] }): Pick<Audience, "except"> {
  return event.exceptIds?.length ? { except: [...event.exceptIds] } : {};
}

/** The events that tell one engineer about a ticket of theirs. */
const ENGINEER_TICKET_EVENTS = new Set<NotificationEvent["type"]>([
  "ticket.assigned",
  "ticket.unassigned",
  "ticket.updated",
]);

/**
 * One action's events, each person told about a ticket once. A person may
 * hold several roles, so the engineer an action assigns (or moves, or takes
 * off) a ticket can also be a supervisor, or a coordinator of the client — and
 * hear "New service ticket" or the ticket's progress as well as the message
 * meant for them, in two inbox rows and two pushes. Their own message is the
 * one kept: they are left out of the same ticket's `ticket.created`,
 * `ticket.request_approved` and `ticket.progress` in the batch.
 */
export function withoutRepeats(events: readonly NotificationEvent[]): NotificationEvent[] {
  const told = new Map<string, Set<string>>();
  for (const event of events) {
    if (ENGINEER_TICKET_EVENTS.has(event.type) && "engineerId" in event && "ticketId" in event) {
      const ids = told.get(event.ticketId) ?? new Set<string>();
      ids.add(event.engineerId);
      told.set(event.ticketId, ids);
    }
  }
  return events.map((event) => {
    if (
      event.type !== "ticket.created" &&
      event.type !== "ticket.request_approved" &&
      event.type !== "ticket.progress"
    ) {
      return event;
    }
    const ids = told.get(event.ticketId);
    if (!ids) return event;
    return { ...event, exceptIds: [...new Set([...(event.exceptIds ?? []), ...ids])] };
  });
}

/** Unique recipient ids for an audience, never including the actor. */
export function resolveRecipients(
  audience: Audience,
  context: {
    officeIds: readonly string[];
    supervisorIds: readonly string[];
    actorId: string | null;
  },
): string[] {
  const ids = new Set<string>(audience.users.filter(Boolean));
  if (audience.office) context.officeIds.forEach((id) => ids.add(id));
  if (audience.supervisors) context.supervisorIds.forEach((id) => ids.add(id));
  audience.except?.forEach((id) => ids.delete(id));
  if (context.actorId) ids.delete(context.actorId);
  return [...ids];
}

export interface NotificationMessage {
  title: string;
  body: string | null;
  link: string | null;
  /**
   * Makes an alert idempotent per recipient (the scheduled feasibility alerts,
   * "documents ready" once per project); null for one-offs.
   */
  dedupeKey: string | null;
  /**
   * The push's tag when it is not the dedupe key: a newer push with the same
   * tag replaces the one still on the device. The feasibility ladder gives
   * every step of one sale the same tag (its dedupe keys differ per step), so
   * today's "expires in 2 days" takes the place of yesterday's "3 days" instead
   * of piling up beside it.
   */
  pushTag?: string;
  /**
   * Present (and true) only for an alert that must not slip by: its push stays
   * on screen until the person acts on it (`requireInteraction`).
   */
  urgent?: true;
}

/** "BSS-2610-1001" or, before a number is assigned, a phrase that starts a title. */
function ticketSubject(ticketNo: string | null): string {
  return ticketNo ?? "A service ticket";
}

type TicketUpdatedEvent = Extract<NotificationEvent, { type: "ticket.updated" }>;

function ticketUpdateTitle(event: TicketUpdatedEvent): string {
  const subject = ticketSubject(event.ticketNo);
  switch (event.reason) {
    case "rescheduled":
      return `${subject} was rescheduled`;
    case "cancelled":
      return `${subject} was cancelled`;
    case "reopened":
      return `${subject} was reopened`;
    case "status_changed":
      return `${subject} was marked ${TICKET_STATUS_LABELS[event.status].toLowerCase()}`;
  }
}

/** Whether (and when) the engineer still has a visit to make. */
function visitNote(event: TicketUpdatedEvent): string {
  if (!isActiveTicket(event.status)) return "no visit needed";
  return event.scheduledDate
    ? `visit on ${formatDate(event.scheduledDate)}`
    : "visit date to be confirmed";
}

/** How much of a cancellation's remarks a notification carries. */
const REMARKS_SNIPPET_MAX = 120;

/** The remarks on one line, cut at 120 characters with an ellipsis; null when blank. */
function remarkSnippet(remarks: string | null): string | null {
  const text = (remarks ?? "").replace(/\s+/g, " ").trim();
  if (text === "") return null;
  const chars = [...text];
  return chars.length > REMARKS_SNIPPET_MAX
    ? `${chars.slice(0, REMARKS_SNIPPET_MAX).join("").trimEnd()}…`
    : text;
}

type TicketProgressEvent = Extract<NotificationEvent, { type: "ticket.progress" }>;

function ticketProgressTitle(event: TicketProgressEvent): string {
  const subject = ticketSubject(event.ticketNo);
  switch (event.change) {
    case "assigned":
      return event.engineerName
        ? `${subject} assigned to ${event.engineerName}`
        : `${subject} was assigned`;
    case "scheduled":
      return event.scheduledDate
        ? `${subject} scheduled for ${formatDate(event.scheduledDate)}`
        : `${subject} was scheduled`;
    case "rescheduled":
      return event.scheduledDate
        ? `${subject} moved to ${formatDate(event.scheduledDate)}`
        : `${subject} was rescheduled`;
    case "in_progress":
      return `${subject} is in progress`;
    case "completed":
      return `${subject} was completed`;
    case "cancelled":
      return `${subject} was cancelled`;
    case "reopened":
      return `${subject} was reopened`;
    case "findings":
      return event.ticketNo
        ? `${event.ticketNo}: the engineer's findings are recorded`
        : "The engineer's findings are recorded on a service ticket";
  }
}

type PaymentRecordedEvent = Extract<NotificationEvent, { type: "payment.recorded" }>;

/** Contract money in, a KSEB fee (whoever paid it), a refund and a write-off each read differently. */
function paymentTitle(event: PaymentRecordedEvent): string {
  const amount = formatCurrency(event.amount);
  switch (event.purpose) {
    case "contract":
      return `Payment received: ${amount}`;
    case "kseb_fees":
      return event.paidByOffice
        ? `KSEB fee paid by the office: ${amount}`
        : `KSEB fee received: ${amount}`;
    case "refund":
      return `Refund recorded: ${amount}`;
    case "write_off":
      return `Balance written off: ${amount}`;
  }
}

function paymentBody(event: PaymentRecordedEvent): string {
  // A KSEB fee never touches the contract balance, so it says nothing about it.
  if (event.purpose === "kseb_fees") {
    return event.paidByOffice
      ? `${event.clientName} — paid to KSEB on the customer's behalf`
      : `${event.clientName} — collected for KSEB, not part of the contract`;
  }
  // Nothing more is collectable once a project is cancelled or refunded.
  if (event.cancellation) return `${event.clientName} — project ${event.cancellation}`;
  if (event.balanceDue > 0) {
    return `${event.clientName} — ${formatCurrency(event.balanceDue)} still due`;
  }
  return `${event.clientName} — ${event.purpose === "write_off" ? "settled" : "paid in full"}`;
}

export function describe(event: NotificationEvent): NotificationMessage {
  const plain = (title: string, body: string | null, link: string | null) => ({
    title,
    body,
    link,
    dedupeKey: null,
  });

  switch (event.type) {
    case "work_order.submitted":
      return plain(
        `New work order from ${event.actorName}`,
        `${event.clientName} · ${event.capacity} — awaiting approval${
          event.partnerNames.length > 0
            ? ` · with ${coordinatorsLabel(event.partnerNames)}`
            : ""
        }`,
        `/work-orders/${event.workOrderId}`,
      );
    case "work_order.assigned":
      return plain(
        "Work order logged for you",
        `${event.clientName} · ${event.capacity} (by ${event.actorName})`,
        `/work-orders/${event.workOrderId}`,
      );
    case "work_order.updated":
      return plain(
        `${event.actorName} updated a work order`,
        event.clientName,
        `/work-orders/${event.workOrderId}`,
      );
    case "work_order.approved":
      return plain(
        "Work order approved",
        `${event.clientName} is now an active project.`,
        event.projectId ? `/projects/${event.projectId}` : `/work-orders/${event.workOrderId}`,
      );
    case "work_order.rejected":
      return plain(
        "Work order rejected",
        event.clientName,
        `/work-orders/${event.workOrderId}`,
      );
    case "work_order.coordinator_added":
      return plain(
        `${event.actorName} added you to a sale`,
        `${event.clientName} · ${event.capacity} — with ${coordinatorsLabel(event.teamNames)}`,
        event.projectId ? `/projects/${event.projectId}` : `/work-orders/${event.workOrderId}`,
      );
    case "work_order.coordinator_removed":
      return plain(
        "You were taken off a sale",
        `${event.clientName} — by ${event.actorName}. It is no longer on your list.`,
        "/work-orders",
      );
    case "project.milestone_completed":
      return plain(
        `Milestone completed: ${STAGE_LABELS[event.stage]}`,
        event.clientName,
        `/projects/${event.projectId}`,
      );
    case "project.meter_due":
      return {
        title: "Arrange the bi-directional meter",
        body: `${event.clientName} — WCR is submitted. Arrange the bi-directional meter with KSEB.`,
        link: `/projects/${event.projectId}`,
        // Once per project: WCR can be reopened and submitted again.
        dedupeKey: `project.meter_due:${event.projectId}`,
      };
    case "project.meter_installed":
      return plain(
        "Meter installed — KSEB inspection next",
        `${event.clientName} — meter installed${
          event.doneOn ? ` on ${formatDate(event.doneOn)}` : ""
        }. KSEB inspection is next.`,
        `/projects/${event.projectId}`,
      );
    case "collection.followups_due": {
      const total = event.dueToday + event.overdue;
      return {
        title: `${total} collection follow-up${total === 1 ? "" : "s"} due`,
        body:
          event.overdue > 0
            ? `${event.dueToday} due today, ${event.overdue} overdue.`
            : `${event.dueToday} due today.`,
        link: "/collections?followup=due",
        // Once a day.
        dedupeKey: `collection.followups_due:${event.date}`,
        pushTag: "collection.followups_due",
      };
    }
    case "collection.promise_missed":
      return {
        title: "Payment promise passed",
        body: `${event.clientName} promised to pay by ${formatDate(event.promisedOn)} — ${formatCurrency(event.balanceDue)} still due.`,
        // The list, never the client's name, in the link.
        link: "/collections?followup=broken",
        // Once per promise.
        dedupeKey: `collection.promise_missed:${event.followupId}`,
      };
    case "project.meter_reminder":
      return {
        title: `Meter installation pending for ${event.days} days`,
        body: `${event.clientName} — WCR is submitted but the meter is not installed yet.`,
        link: `/projects/${event.projectId}`,
        // One reminder per week at the step, per visit to it.
        dedupeKey: `project.meter_reminder:${event.projectId}:${event.enteredOn}:d${event.days}`,
        // This week's takes the place of last week's on the device.
        pushTag: `meter:${event.projectId}`,
      };
    case "project.commissioned":
      return event.planType === "custom"
        ? plain(
            "Custom plan handed over",
            `${event.clientName} — handed over.`,
            `/projects/${event.projectId}`,
          )
        : plain(
            "Plant commissioned",
            `${event.clientName} — all KSEB/ANERT milestones complete.`,
            `/projects/${event.projectId}`,
          );
    case "project.cancelled": {
      const remarks = remarkSnippet(event.remarks);
      return plain(
        event.cancellation === "refunded" ? "Project refunded" : "Project cancelled",
        remarks ? `${event.clientName} — ${remarks}` : event.clientName,
        `/projects/${event.projectId}`,
      );
    }
    case "project.reinstated":
      return plain(
        "Project reinstated",
        `${event.clientName} is back in the pipeline (was ${event.previous}).`,
        `/projects/${event.projectId}`,
      );
    case "project.documents_ready":
      return {
        title: "Documents ready to hand over",
        body: `${event.clientName} — ${
          event.planType === "custom" ? "handed over" : "commissioned"
        } and fully paid. Hand over every invoice and certificate.`,
        link: `/projects/${event.projectId}`,
        // Once per project: settlement can come and go (a refund, a payment
        // corrected), the reminder is sent the first time only.
        dedupeKey: `project.documents_ready:${event.projectId}`,
      };
    case "project.documents_handed_over":
      return plain(
        "Documents handed over",
        `${event.clientName} — invoices and certificates handed over on ${formatDate(
          event.handedOverOn,
        )} (by ${event.actorName})`,
        `/projects/${event.projectId}`,
      );
    case "payment.recorded":
      return plain(
        paymentTitle(event),
        paymentBody(event),
        event.projectId ? `/projects/${event.projectId}` : `/work-orders/${event.workOrderId}`,
      );
    case "incentive.updated":
      return plain(
        event.amount === null
          ? "Incentive removed"
          : event.paidOn
            ? `Incentive paid: ${formatCurrency(event.amount)}`
            : `Incentive set: ${formatCurrency(event.amount)}`,
        event.clientName,
        `/projects/${event.projectId}`,
      );
    case "incentive.paid":
      return plain(
        `${formatCurrency(event.amount)} incentive instalment paid`,
        event.pending > 0
          ? `${event.clientName} · ${formatCurrency(event.pending)} still to pay`
          : `${event.clientName} · fully paid`,
        `/projects/${event.projectId}`,
      );
    case "ticket.assigned":
      return plain(
        event.ticketNo ? `New service ticket ${event.ticketNo}` : "New service ticket",
        [
          event.clientName,
          event.scheduledDate ? `scheduled ${formatDate(event.scheduledDate)}` : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
        `/tickets/${event.ticketId}`,
      );
    case "ticket.unassigned":
      return plain(
        `${ticketSubject(event.ticketNo)} was reassigned`,
        "It is no longer on your list.",
        "/tickets",
      );
    case "ticket.status_changed":
      return plain(
        event.status === "completed"
          ? `${ticketSubject(event.ticketNo)} was completed`
          : `${ticketSubject(event.ticketNo)} is in progress`,
        [event.clientName, `by ${event.actorName}`].filter(Boolean).join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "ticket.updated":
      return plain(
        ticketUpdateTitle(event),
        [event.clientName, visitNote(event)].filter(Boolean).join(" · "),
        // Off their list, the ticket page is closed to them (as for unassigned).
        event.stillAssigned ? `/tickets/${event.ticketId}` : "/tickets",
      );
    case "ticket.created":
      return plain(
        event.ticketNo ? `New service ticket ${event.ticketNo}` : "New service ticket",
        [event.clientName, TICKET_TYPE_LABELS[event.ticketType], `raised by ${event.actorName}`]
          .filter(Boolean)
          .join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "ticket.requested":
      return plain(
        event.ticketNo
          ? `Service request ${event.ticketNo} needs approval`
          : "A service request needs approval",
        [event.clientName, TICKET_TYPE_LABELS[event.ticketType], `raised by ${event.actorName}`]
          .filter(Boolean)
          .join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "ticket.request_approved":
      return plain(
        event.ticketNo ? `Service request ${event.ticketNo} approved` : "Service request approved",
        [
          event.clientName,
          event.engineerName ?? "an engineer will be assigned",
          event.scheduledDate ? `visit on ${formatDate(event.scheduledDate)}` : null,
          `by ${event.actorName}`,
        ]
          .filter(Boolean)
          .join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "ticket.request_rejected":
      return plain(
        event.ticketNo ? `Service request ${event.ticketNo} rejected` : "Service request rejected",
        [
          event.clientName,
          `Reason: ${remarkSnippet(event.reason) ?? "not given"}`,
          `by ${event.actorName}`,
        ]
          .filter(Boolean)
          .join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "ticket.progress":
      return plain(
        ticketProgressTitle(event),
        [
          event.clientName,
          event.change === "assigned" && event.scheduledDate
            ? `visit on ${formatDate(event.scheduledDate)}`
            : null,
          `by ${event.actorName}`,
        ]
          .filter(Boolean)
          .join(" · "),
        `/tickets/${event.ticketId}`,
      );
    case "feasibility.expiring":
      return {
        title:
          event.daysLeft <= 0
            ? `Feasibility expires today — finish ${event.clientName}'s plant`
            : `Feasibility expires in ${event.daysLeft} day${event.daysLeft === 1 ? "" : "s"} — finish ${event.clientName}'s plant`,
        body: feasibilityBody(event),
        link: feasibilityLink(event),
        // Keyed on the sale (the clock starts before approval, so an alert sent
        // while the work order was pending is not repeated once the project
        // exists) and on the deadline, not its ordinal: if the office corrects
        // the feasibility date, the new deadline's alerts must not collide with
        // the old one's rows in UNIQUE (recipient_id, dedupe_key).
        dedupeKey: `feasibility.expiring:${event.workOrderId}:${event.validUntil}:d${event.threshold}`,
        pushTag: feasibilityPushTag(event),
        ...(event.daysLeft <= FEASIBILITY_URGENT_DAYS ? { urgent: true as const } : {}),
      };
    case "feasibility.expired":
      return {
        title: "Feasibility expired",
        body: feasibilityBody(event),
        link: feasibilityLink(event),
        dedupeKey: `feasibility.expired:${event.workOrderId}:${event.validUntil}`,
        pushTag: feasibilityPushTag(event),
        urgent: true,
      };
  }
}

type FeasibilityEvent = Extract<
  NotificationEvent,
  { type: "feasibility.expiring" | "feasibility.expired" }
>;

function feasibilityBody(event: FeasibilityEvent): string {
  return `${event.clientName} · deadline ${formatDate(event.validUntil)}. KSEB will not renew it.`;
}

/** One per sale: each day's step replaces the last one on the device. */
function feasibilityPushTag(event: FeasibilityEvent): string {
  return `feasibility:${event.workOrderId}`;
}

/** The project once there is one; the work order while it waits for approval. */
function feasibilityLink(event: FeasibilityEvent): string {
  return event.projectId ? `/projects/${event.projectId}` : `/work-orders/${event.workOrderId}`;
}

/**
 * Days left at which the daily alert fires: each step once per deadline (the
 * step reached is the smallest one at or above the days left, so a missed run
 * still sends it the next day). The first step is the expiring window,
 * FEASIBILITY_WARNING_DAYS.
 */
export const FEASIBILITY_ALERT_STEPS = [FEASIBILITY_WARNING_DAYS, 7, 5, 3, 2, 1, 0] as const;

/** At or below this many days left an alert is urgent (it stays on screen). */
export const FEASIBILITY_URGENT_DAYS = 3;

/**
 * The one "expired" alert goes out in the first days after the deadline (a few,
 * so a missed run still sends it) — never later, so the projects that expired
 * long ago (before the release, say) do not flood everyone's inbox.
 */
export const FEASIBILITY_EXPIRED_ALERT_DAYS = 3;

/** The alert step reached with `daysLeft` (0–10) left: the smallest step at or above it. */
export function feasibilityAlertStep(daysLeft: number): number {
  let step: number = FEASIBILITY_ALERT_STEPS[0];
  for (const candidate of FEASIBILITY_ALERT_STEPS) {
    if (candidate >= daysLeft) step = candidate;
  }
  return step;
}

/** Remind every this many days while a project sits at Meter Installation. */
export const METER_REMINDER_EVERY_DAYS = 7;

/** A live project at Meter Installation, as the daily reminder reads it. */
export interface MeterWait {
  projectId: string;
  /** Everyone on the sale, in order. */
  coordinatorIds: readonly string[];
  clientName: string;
  /** timestamptz: when it entered the step. */
  stageEnteredAt: string;
}

/**
 * The reminder a project at Meter Installation warrants today: one at 7, 14,
 * 21, … whole IST days at the step (a missed run is not made up, and the
 * dedupe key keeps a re-run harmless). Goes to the office and every
 * coordinator of the sale.
 */
export function meterReminderEvents(wait: MeterWait, today: string): NotificationEvent[] {
  const entered = new Date(wait.stageEnteredAt);
  if (Number.isNaN(entered.getTime())) return [];
  const enteredOn = istDateOf(entered);
  const days = diffDays(enteredOn, today);
  if (days < METER_REMINDER_EVERY_DAYS || days % METER_REMINDER_EVERY_DAYS !== 0) return [];
  return [
    {
      type: "project.meter_reminder",
      actorId: null,
      coordinatorIds: wait.coordinatorIds,
      projectId: wait.projectId,
      clientName: wait.clientName,
      days,
      enteredOn,
    },
  ];
}

/** A sale's latest collection follow-up, as the daily alerts read it. */
export interface CollectionFollowupWatch {
  followupId: string;
  workOrderId: string;
  clientName: string;
  /** A live project (not cancelled or refunded) with a balance above zero. */
  owing: boolean;
  balanceDue: number;
  nextFollowupOn: string | null;
  promisedOn: string | null;
  /** The India day the follow-up was logged. */
  loggedOn: string;
  /** The last contract payment, if any. */
  lastPaymentOn: string | null;
}

/** A promise that passed longer ago than this is not announced (a first run must not flood). */
export const PROMISE_MISSED_LOOKBACK_DAYS = 7;

/**
 * The collection desk's daily alerts, to the office only: one digest of the
 * follow-ups due today and overdue (once a day), and one alert per promised
 * payment day that has passed with no contract payment since the promise was
 * logged (once per promise; promises older than a week are left to the desk's
 * filter). Only sales that still owe money count.
 */
export function collectionAlertEvents(
  watches: readonly CollectionFollowupWatch[],
  today: string,
): NotificationEvent[] {
  const owing = watches.filter((w) => w.owing && w.balanceDue > 0);
  const dueToday = owing.filter((w) => w.nextFollowupOn === today).length;
  const overdue = owing.filter((w) => w.nextFollowupOn !== null && w.nextFollowupOn < today).length;
  const events: NotificationEvent[] = [];
  if (dueToday + overdue > 0) {
    events.push({ type: "collection.followups_due", actorId: null, date: today, dueToday, overdue });
  }
  for (const w of owing) {
    if (!w.promisedOn || w.promisedOn >= today) continue;
    if (diffDays(w.promisedOn, today) > PROMISE_MISSED_LOOKBACK_DAYS) continue;
    if (w.lastPaymentOn && w.lastPaymentOn >= w.loggedOn) continue;
    events.push({
      type: "collection.promise_missed",
      actorId: null,
      followupId: w.followupId,
      workOrderId: w.workOrderId,
      clientName: w.clientName,
      promisedOn: w.promisedOn,
      balanceDue: w.balanceDue,
    });
  }
  return events;
}

/** One sale's feasibility clock, as the daily alerts read it. */
export interface FeasibilityClock {
  workOrderId: string;
  /** Null while the work order is pending (no project yet). */
  projectId: string | null;
  /** Everyone on the sale, in order. */
  coordinatorIds: readonly string[];
  clientName: string;
  feasibilityDate: string | null;
  completedAt: string | null;
  isCompleted: boolean;
  /** Cancelled or refunded: no clock runs, so no alerts. */
  cancellation?: ProjectCancellation | null;
  cancelledOn?: string | null;
}

/**
 * The feasibility alerts a sale warrants today (the daily cron emits these;
 * dedupe keys make re-runs harmless). KSEB never renews a feasibility, so the
 * plant must be commissioned within 30 days of its date:
 *   - "expiring" at 10, 7, 5, 3, 2, 1 and 0 days left (FEASIBILITY_ALERT_STEPS),
 *     each once; urgent from 3 days left;
 *   - "expired" once, 1–3 days after the deadline; urgent.
 * Each goes to the office and every coordinator of the sale. The clock runs for
 * a pending work order with a date and for a live project; a commissioned,
 * cancelled or refunded one warrants nothing.
 */
export function feasibilityEvents(sale: FeasibilityClock, today: string): NotificationEvent[] {
  if (sale.cancellation != null || sale.cancelledOn != null) return [];
  const status = feasibilityStatus({
    feasibilityDate: sale.feasibilityDate,
    completedAt: sale.completedAt,
    isCompleted: sale.isCompleted,
    today,
  });
  if (status.validUntil === null || status.daysLeft === null) return [];

  const common = {
    actorId: null,
    coordinatorIds: sale.coordinatorIds,
    workOrderId: sale.workOrderId,
    projectId: sale.projectId,
    clientName: sale.clientName,
    validUntil: status.validUntil,
  };
  if (status.state === "expiring") {
    return [
      {
        ...common,
        type: "feasibility.expiring",
        daysLeft: status.daysLeft,
        threshold: feasibilityAlertStep(status.daysLeft),
      },
    ];
  }
  if (status.state === "expired" && -status.daysLeft <= FEASIBILITY_EXPIRED_ALERT_DAYS) {
    return [{ ...common, type: "feasibility.expired" }];
  }
  return [];
}
