import { describe, it, expect, expectTypeOf } from "vitest";
import { formatCurrency, formatDate } from "@/lib/format";
import { STAGE_LABELS } from "@/lib/constants";
import { addDays } from "./dates";
import { FEASIBILITY_WARNING_DAYS } from "./kseb";
import {
  FEASIBILITY_ALERT_STEPS,
  FEASIBILITY_EXPIRED_ALERT_DAYS,
  FEASIBILITY_URGENT_DAYS,
  NOTIFICATION_TYPES,
  RETIRED_NOTIFICATION_TYPES,
  audienceFor,
  categoryOf,
  describe as describeEvent,
  feasibilityAlertStep,
  feasibilityEvents,
  isNotificationType,
  meterReminderEvents,
  resolveRecipients,
  withoutRepeats,
  type EmittedNotificationType,
  type FeasibilityClock,
  type NotificationEvent,
  type NotificationType,
} from "./notifications";

type EventOf<T extends EmittedNotificationType> = Extract<NotificationEvent, { type: T }>;

/**
 * One representative event per type the app still emits. The mapped type makes
 * this a compile-time completeness check in both directions: a catalogue entry
 * with no event variant has `never` as its value type, and a missing entry is a
 * missing property. Retired types (RETIRED_NOTIFICATION_TYPES) have no event.
 */
const EVENTS: { [K in EmittedNotificationType]: EventOf<K> } = {
  "work_order.submitted": {
    type: "work_order.submitted",
    actorId: "coord-1",
    actorName: "Rahul",
    workOrderId: "wo-1",
    clientName: "Anil Kumar",
    capacity: "3kW",
    partnerNames: [],
  },
  "work_order.assigned": {
    type: "work_order.assigned",
    actorId: "admin-1",
    actorName: "Office",
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    clientName: "Anil Kumar",
    capacity: "3kW",
  },
  "work_order.updated": {
    type: "work_order.updated",
    actorId: "coord-1",
    actorName: "Rahul",
    coordinatorIds: ["coord-1", "coord-2"],
    workOrderId: "wo-1",
    clientName: "Anil Kumar",
  },
  "work_order.approved": {
    type: "work_order.approved",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
  },
  "work_order.rejected": {
    type: "work_order.rejected",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    clientName: "Anil Kumar",
  },
  "work_order.coordinator_added": {
    type: "work_order.coordinator_added",
    actorId: "coord-1",
    actorName: "Rahul",
    addedIds: ["coord-2"],
    notifyOffice: true,
    workOrderId: "wo-1",
    projectId: null,
    clientName: "Anil Kumar",
    capacity: "3kW",
    teamNames: ["Rahul", "Priya"],
  },
  "work_order.coordinator_removed": {
    type: "work_order.coordinator_removed",
    actorId: "admin-1",
    actorName: "Office",
    removedIds: ["coord-2"],
    clientName: "Anil Kumar",
  },
  "project.milestone_completed": {
    type: "project.milestone_completed",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    stage: "panel_installation",
  },
  "project.meter_due": {
    type: "project.meter_due",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
  },
  "project.meter_installed": {
    type: "project.meter_installed",
    actorId: "coord-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    doneOn: "2026-12-12",
  },
  "project.meter_reminder": {
    type: "project.meter_reminder",
    actorId: null,
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    days: 14,
    enteredOn: "2026-12-04",
  },
  "collection.followups_due": {
    type: "collection.followups_due",
    actorId: null,
    date: "2026-12-18",
    dueToday: 3,
    overdue: 2,
  },
  "collection.promise_missed": {
    type: "collection.promise_missed",
    actorId: null,
    followupId: "fu-1",
    workOrderId: "wo-1",
    clientName: "Anil Kumar",
    promisedOn: "2026-12-15",
    balanceDue: 45000,
  },
  "project.commissioned": {
    type: "project.commissioned",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    planType: "solar",
  },
  "project.cancelled": {
    type: "project.cancelled",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    cancellation: "cancelled",
    remarks: "Customer withdrew after the survey.",
  },
  "project.reinstated": {
    type: "project.reinstated",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    previous: "refunded",
  },
  "project.documents_ready": {
    type: "project.documents_ready",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    planType: "solar",
  },
  "project.documents_handed_over": {
    type: "project.documents_handed_over",
    actorId: "admin-1",
    actorName: "Office",
    coordinatorIds: ["coord-1"],
    projectId: "pr-1",
    clientName: "Anil Kumar",
    handedOverOn: "2026-12-15",
  },
  "payment.recorded": {
    type: "payment.recorded",
    actorId: "admin-1",
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
    amount: 50000,
    purpose: "contract",
    balanceDue: 25000,
    cancellation: null,
  },
  "incentive.updated": {
    type: "incentive.updated",
    actorId: "admin-1",
    coordinatorId: "coord-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
    amount: 5000,
    paidOn: null,
  },
  "incentive.paid": {
    type: "incentive.paid",
    actorId: "admin-1",
    coordinatorId: "coord-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
    amount: 2360,
    pending: 2640,
  },
  "ticket.assigned": {
    type: "ticket.assigned",
    actorId: "admin-1",
    engineerId: "eng-1",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    scheduledDate: "2026-10-12",
  },
  "ticket.unassigned": {
    type: "ticket.unassigned",
    actorId: "admin-1",
    engineerId: "eng-1",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
  },
  "ticket.status_changed": {
    type: "ticket.status_changed",
    actorId: "eng-1",
    actorName: "Suresh",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    status: "completed",
    clientName: "Anil Kumar",
  },
  "ticket.updated": {
    type: "ticket.updated",
    actorId: "admin-1",
    engineerId: "eng-1",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    reason: "rescheduled",
    status: "scheduled",
    scheduledDate: "2026-10-15",
    stillAssigned: true,
  },
  "ticket.created": {
    type: "ticket.created",
    actorId: "coord-1",
    actorName: "Rahul",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    ticketType: "adhoc",
    coordinatorIds: ["coord-1", "coord-2"],
    notifyOffice: true,
  },
  "ticket.requested": {
    type: "ticket.requested",
    actorId: "coord-1",
    actorName: "Rahul",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    ticketType: "adhoc",
    coordinatorIds: ["coord-1", "coord-2"],
  },
  "ticket.request_approved": {
    type: "ticket.request_approved",
    actorId: "sup-1",
    actorName: "Shyam",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    coordinatorIds: ["coord-1"],
    engineerName: "Suresh",
    scheduledDate: "2026-12-28",
  },
  "ticket.request_rejected": {
    type: "ticket.request_rejected",
    actorId: "sup-1",
    actorName: "Shyam",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    coordinatorIds: ["coord-1"],
    reason: "I called the client, the plant is working.",
  },
  "ticket.progress": {
    type: "ticket.progress",
    actorId: "sup-1",
    actorName: "Shyam",
    ticketId: "t-1",
    ticketNo: "ST-2026-0001",
    clientName: "Anil Kumar",
    coordinatorIds: ["coord-1"],
    change: "assigned",
    engineerName: "Suresh",
    scheduledDate: "2026-10-15",
  },
  "feasibility.expiring": {
    type: "feasibility.expiring",
    actorId: null,
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
    daysLeft: 10,
    validUntil: "2026-01-31",
    threshold: 10,
  },
  "feasibility.expired": {
    type: "feasibility.expired",
    actorId: null,
    coordinatorIds: ["coord-1"],
    workOrderId: "wo-1",
    projectId: "pr-1",
    clientName: "Anil Kumar",
    validUntil: "2026-01-31",
  },
};

const ALL_EVENTS: NotificationEvent[] = Object.values(EVENTS);

/** Variants that exercise every branch of `describe`. */
const VARIANTS: NotificationEvent[] = [
  ...ALL_EVENTS,
  { ...EVENTS["work_order.approved"], projectId: null },
  { ...EVENTS["work_order.submitted"], partnerNames: ["Priya", "Arun"] },
  { ...EVENTS["work_order.coordinator_added"], projectId: "pr-1" },
  { ...EVENTS["project.commissioned"], planType: "custom" },
  { ...EVENTS["project.meter_installed"], doneOn: null },
  { ...EVENTS["project.cancelled"], cancellation: "refunded", remarks: null },
  { ...EVENTS["project.cancelled"], remarks: "x".repeat(500) },
  { ...EVENTS["project.reinstated"], previous: "cancelled" },
  { ...EVENTS["project.documents_ready"], planType: "custom" },
  { ...EVENTS["payment.recorded"], projectId: null, balanceDue: 0 },
  { ...EVENTS["payment.recorded"], balanceDue: -100 },
  { ...EVENTS["payment.recorded"], balanceDue: 0, cancellation: "cancelled" },
  { ...EVENTS["payment.recorded"], balanceDue: 0, cancellation: "refunded" },
  { ...EVENTS["payment.recorded"], purpose: "kseb_fees" },
  { ...EVENTS["payment.recorded"], purpose: "kseb_fees", paidByOffice: true },
  { ...EVENTS["payment.recorded"], purpose: "refund" },
  { ...EVENTS["payment.recorded"], purpose: "refund", balanceDue: 0 },
  { ...EVENTS["payment.recorded"], purpose: "refund", balanceDue: 0, cancellation: "refunded" },
  { ...EVENTS["payment.recorded"], purpose: "write_off", balanceDue: 0 },
  { ...EVENTS["payment.recorded"], purpose: "write_off", balanceDue: 1200 },
  { ...EVENTS["incentive.paid"], pending: 0 },
  { ...EVENTS["incentive.updated"], amount: null },
  { ...EVENTS["incentive.updated"], paidOn: "2026-10-01" },
  { ...EVENTS["incentive.updated"], amount: 0 },
  { ...EVENTS["ticket.assigned"], clientName: null, scheduledDate: null },
  { ...EVENTS["ticket.status_changed"], status: "in_progress", clientName: null },
  { ...EVENTS["ticket.updated"], status: "open", scheduledDate: null, clientName: null },
  { ...EVENTS["ticket.updated"], reason: "cancelled", status: "cancelled", stillAssigned: false },
  { ...EVENTS["ticket.updated"], reason: "reopened", status: "open", ticketNo: null },
  { ...EVENTS["ticket.updated"], reason: "status_changed", status: "in_progress" },
  { ...EVENTS["ticket.updated"], reason: "status_changed", status: "completed" },
  { ...EVENTS["ticket.created"], ticketNo: null, clientName: null, ticketType: "routine_6m" },
  { ...EVENTS["ticket.created"], notifyOffice: false },
  { ...EVENTS["ticket.requested"], ticketNo: null, clientName: null },
  { ...EVENTS["ticket.request_approved"], ticketNo: null, engineerName: null, scheduledDate: null },
  { ...EVENTS["ticket.request_rejected"], ticketNo: null, clientName: null },
  { ...EVENTS["ticket.progress"], engineerName: null, scheduledDate: null },
  { ...EVENTS["ticket.progress"], change: "scheduled" },
  { ...EVENTS["ticket.progress"], change: "scheduled", scheduledDate: null },
  { ...EVENTS["ticket.progress"], change: "rescheduled" },
  { ...EVENTS["ticket.progress"], change: "rescheduled", scheduledDate: null },
  { ...EVENTS["ticket.progress"], change: "in_progress", clientName: null },
  { ...EVENTS["ticket.progress"], change: "completed", ticketNo: null },
  { ...EVENTS["ticket.progress"], change: "cancelled" },
  { ...EVENTS["ticket.progress"], change: "reopened" },
  { ...EVENTS["ticket.progress"], change: "findings" },
  { ...EVENTS["feasibility.expiring"], daysLeft: 1, threshold: 1 },
  { ...EVENTS["feasibility.expiring"], daysLeft: 0, threshold: 0 },
  // A pending work order: no project yet.
  { ...EVENTS["feasibility.expiring"], projectId: null },
  { ...EVENTS["feasibility.expired"], projectId: null },
];

describe("NOTIFICATION_TYPES", () => {
  it("has exactly one catalogue entry per event in the union, plus the retired types", () => {
    expectTypeOf<NotificationEvent["type"]>().toEqualTypeOf<EmittedNotificationType>();
    expect([...Object.keys(EVENTS), ...RETIRED_NOTIFICATION_TYPES].sort()).toEqual(
      Object.keys(NOTIFICATION_TYPES).sort(),
    );
    for (const [key, event] of Object.entries(EVENTS)) expect(event.type).toBe(key);
  });

  // KSEB no longer renews a feasibility (2026-12-17): nothing emits "extended",
  // but the rows already stored keep their KSEB label and category.
  it("keeps the retired feasibility.extended entry for the rows already stored", () => {
    expect(RETIRED_NOTIFICATION_TYPES).toEqual(["feasibility.extended"]);
    expect(isNotificationType("feasibility.extended")).toBe(true);
    expect(categoryOf("feasibility.extended")).toBe("kseb");
    expect(NOTIFICATION_TYPES["feasibility.extended"].label).toBe("Feasibility extended");
  });

  it("catalogues the feasibility alerts as pushed KSEB events", () => {
    expect(NOTIFICATION_TYPES["feasibility.expiring"]).toEqual({
      label: "Feasibility expiring",
      push: true,
      category: "kseb",
    });
    expect(NOTIFICATION_TYPES["feasibility.expired"]).toEqual({
      label: "Feasibility expired",
      push: true,
      category: "kseb",
    });
  });

  it("gives every type a label and a known category", () => {
    const categories = ["sales", "project", "payment", "service", "kseb"];
    for (const entry of Object.values(NOTIFICATION_TYPES)) {
      expect(entry.label.trim()).not.toBe("");
      expect(categories).toContain(entry.category);
      expect(typeof entry.push).toBe("boolean");
    }
  });

  it("pushes everything except the three in-app-only types (per the catalogue)", () => {
    const inAppOnly = Object.entries(NOTIFICATION_TYPES)
      .filter(([, entry]) => !entry.push)
      .map(([type]) => type)
      .sort();
    expect(inAppOnly).toEqual([
      "project.milestone_completed",
      "work_order.coordinator_removed",
      "work_order.updated",
    ]);
  });

  it("catalogues the service desk's ticket events as pushed service events", () => {
    expect(NOTIFICATION_TYPES["ticket.created"]).toEqual({
      label: "New service ticket",
      push: true,
      category: "service",
    });
    expect(NOTIFICATION_TYPES["ticket.progress"]).toEqual({
      label: "Service ticket progress",
      push: true,
      category: "service",
    });
  });

  it("catalogues the incentive instalment as a pushed payment-category event", () => {
    expect(NOTIFICATION_TYPES["incentive.paid"]).toEqual({
      label: "Incentive instalment paid",
      push: true,
      category: "payment",
    });
    expect(categoryOf("incentive.paid")).toBe("payment");
    expect(categoryOf("payment.recorded")).toBe("payment");
  });

  it("catalogues the sale-team and cancellation events", () => {
    expect(NOTIFICATION_TYPES["work_order.coordinator_added"]).toEqual({
      label: "Added to a sale",
      push: true,
      category: "sales",
    });
    expect(NOTIFICATION_TYPES["work_order.coordinator_removed"]).toEqual({
      label: "Removed from a sale",
      push: false,
      category: "sales",
    });
    expect(NOTIFICATION_TYPES["project.cancelled"]).toEqual({
      label: "Project cancelled or refunded",
      push: true,
      category: "project",
    });
    expect(NOTIFICATION_TYPES["project.reinstated"]).toEqual({
      label: "Project reinstated",
      push: true,
      category: "project",
    });
  });
});

describe("isNotificationType / categoryOf", () => {
  it("recognises every catalogue type", () => {
    for (const type of Object.keys(NOTIFICATION_TYPES)) {
      expect(isNotificationType(type)).toBe(true);
      expect(categoryOf(type)).toBe(NOTIFICATION_TYPES[type as NotificationType].category);
    }
  });

  it.each(["", "legacy.type", "WORK_ORDER.SUBMITTED", "constructor", "toString", "__proto__"])(
    "treats %j as unknown and files it under sales",
    (type) => {
      expect(isNotificationType(type)).toBe(false);
      expect(categoryOf(type)).toBe("sales");
    },
  );
});

describe("audienceFor", () => {
  type Who = { office: boolean; supervisors: boolean; users: string[] };
  const office = (users: string[] = []): Who => ({ office: true, supervisors: false, users });
  const only = (users: string[]): Who => ({ office: false, supervisors: false, users });

  it.each<[EmittedNotificationType, Who]>([
    ["work_order.submitted", office()],
    ["work_order.assigned", only(["coord-1"])],
    ["work_order.updated", office(["coord-1", "coord-2"])],
    ["work_order.approved", only(["coord-1"])],
    ["work_order.rejected", only(["coord-1"])],
    ["work_order.coordinator_added", office(["coord-2"])],
    ["work_order.coordinator_removed", only(["coord-2"])],
    ["project.milestone_completed", only(["coord-1"])],
    ["project.meter_due", office(["coord-1"])],
    ["project.meter_installed", office(["coord-1"])],
    ["project.meter_reminder", office(["coord-1"])],
    ["project.commissioned", office(["coord-1"])],
    ["project.cancelled", office(["coord-1"])],
    ["project.reinstated", office(["coord-1"])],
    ["project.documents_ready", office(["coord-1"])],
    ["project.documents_handed_over", office(["coord-1"])],
    ["payment.recorded", only(["coord-1"])],
    ["collection.followups_due", office()],
    ["collection.promise_missed", office()],
    ["incentive.updated", only(["coord-1"])],
    ["incentive.paid", only(["coord-1"])],
    ["ticket.assigned", only(["eng-1"])],
    ["ticket.unassigned", only(["eng-1"])],
    ["ticket.status_changed", office()],
    ["ticket.updated", only(["eng-1"])],
    ["ticket.created", { office: true, supervisors: true, users: ["coord-1", "coord-2"] }],
    ["ticket.requested", { office: true, supervisors: true, users: ["coord-1", "coord-2"] }],
    ["ticket.request_approved", { office: false, supervisors: true, users: ["coord-1"] }],
    ["ticket.request_rejected", { office: false, supervisors: true, users: ["coord-1"] }],
    ["ticket.progress", { office: false, supervisors: true, users: ["coord-1"] }],
    ["feasibility.expiring", office(["coord-1"])],
    ["feasibility.expired", office(["coord-1"])],
  ])("%s → %j", (type, audience) => {
    expect(audienceFor(EVENTS[type])).toEqual(audience);
  });

  it("tells the supervisors only about service tickets being requested, raised, decided and moved", () => {
    const toSupervisors = (Object.keys(EVENTS) as EmittedNotificationType[]).filter(
      (type) => audienceFor(EVENTS[type]).supervisors,
    );
    expect(toSupervisors.sort()).toEqual([
      "ticket.created",
      "ticket.progress",
      "ticket.request_approved",
      "ticket.request_rejected",
      "ticket.requested",
    ]);
  });

  it("tells the office of a new ticket only when someone outside the office raised it", () => {
    expect(audienceFor({ ...EVENTS["ticket.created"], notifyOffice: false }).office).toBe(false);
    expect(audienceFor({ ...EVENTS["ticket.created"], notifyOffice: true }).office).toBe(true);
  });

  it("never sends a service engineer's event to a coordinator or vice versa", () => {
    expect(audienceFor(EVENTS["ticket.assigned"]).users).not.toContain("coord-1");
    expect(audienceFor(EVENTS["payment.recorded"]).users).not.toContain("eng-1");
  });

  describe("on a sale shared by two coordinators", () => {
    const TEAM = ["coord-1", "coord-2"];
    const OFFICE = ["admin-1", "super-1"];
    const shared = {
      "work_order.assigned": { ...EVENTS["work_order.assigned"], coordinatorIds: TEAM },
      "work_order.updated": { ...EVENTS["work_order.updated"], coordinatorIds: TEAM },
      "work_order.approved": { ...EVENTS["work_order.approved"], coordinatorIds: TEAM },
      "work_order.rejected": { ...EVENTS["work_order.rejected"], coordinatorIds: TEAM },
      "project.milestone_completed": {
        ...EVENTS["project.milestone_completed"],
        coordinatorIds: TEAM,
      },
      "project.meter_due": { ...EVENTS["project.meter_due"], coordinatorIds: TEAM },
      "project.meter_installed": { ...EVENTS["project.meter_installed"], coordinatorIds: TEAM },
      "project.meter_reminder": { ...EVENTS["project.meter_reminder"], coordinatorIds: TEAM },
      "project.commissioned": { ...EVENTS["project.commissioned"], coordinatorIds: TEAM },
      "project.cancelled": { ...EVENTS["project.cancelled"], coordinatorIds: TEAM },
      "project.reinstated": { ...EVENTS["project.reinstated"], coordinatorIds: TEAM },
      "project.documents_ready": { ...EVENTS["project.documents_ready"], coordinatorIds: TEAM },
      "project.documents_handed_over": {
        ...EVENTS["project.documents_handed_over"],
        coordinatorIds: TEAM,
      },
      "payment.recorded": { ...EVENTS["payment.recorded"], coordinatorIds: TEAM },
      "feasibility.expiring": { ...EVENTS["feasibility.expiring"], coordinatorIds: TEAM },
      "feasibility.expired": { ...EVENTS["feasibility.expired"], coordinatorIds: TEAM },
    } as const;

    /** Whether each event also reaches the office. */
    const OFFICE_TOO: Record<keyof typeof shared, boolean> = {
      "work_order.assigned": false,
      "work_order.updated": true,
      "work_order.approved": false,
      "work_order.rejected": false,
      "project.milestone_completed": false,
      "project.meter_due": true,
      "project.meter_installed": true,
      "project.meter_reminder": true,
      "project.commissioned": true,
      "project.cancelled": true,
      "project.reinstated": true,
      "project.documents_ready": true,
      "project.documents_handed_over": true,
      "payment.recorded": false,
      "feasibility.expiring": true,
      "feasibility.expired": true,
    };

    const heard = (event: NotificationEvent, actorId: string | null) =>
      resolveRecipients(audienceFor(event), { officeIds: OFFICE, supervisorIds: [], actorId }).sort();

    it.each(Object.entries(shared) as [keyof typeof shared, NotificationEvent][])(
      "%s reaches every coordinator (and the office where it should)",
      (type, event) => {
        const expected = OFFICE_TOO[type] ? [...TEAM, ...OFFICE] : TEAM;
        expect(heard(event, null)).toEqual([...expected].sort());
      },
    );

    it.each(Object.entries(shared) as [keyof typeof shared, NotificationEvent][])(
      "%s leaves the actor out — a coordinator acting, or the office",
      (type, event) => {
        const withoutCoordinator = heard(event, "coord-1");
        expect(withoutCoordinator).not.toContain("coord-1");
        expect(withoutCoordinator).toContain("coord-2");
        expect(heard(event, "admin-1")).not.toContain("admin-1");
      },
    );

    it("tells the actor's partner and the office when a coordinator edits the order", () => {
      expect(heard(shared["work_order.updated"], "coord-1")).toEqual(
        ["admin-1", "coord-2", "super-1"].sort(),
      );
    });

    it("keeps an incentive with its one person", () => {
      for (const incentive of [EVENTS["incentive.updated"], EVENTS["incentive.paid"]]) {
        expect(audienceFor(incentive)).toEqual({
          office: false,
          supervisors: false,
          users: ["coord-1"],
        });
        expect("coordinatorIds" in incentive).toBe(false);
      }
    });

    it("tells the person an instalment was paid to, never their partner, and not the office that paid it", () => {
      const paid = { ...EVENTS["incentive.paid"], coordinatorId: "coord-2" };
      expect(heard(paid, "admin-1")).toEqual(["coord-2"]);
      expect(heard(paid, null)).toEqual(["coord-2"]);
      // The person is never told of their own action.
      expect(heard(paid, "coord-2")).toEqual([]);
    });

    it("sends added and removed people their own events only", () => {
      const added = { ...EVENTS["work_order.coordinator_added"], addedIds: ["coord-2", "coord-3"] };
      expect(heard({ ...added, notifyOffice: false }, "coord-1")).toEqual(["coord-2", "coord-3"]);
      expect(heard({ ...added, notifyOffice: true }, "coord-1")).toEqual(
        ["admin-1", "coord-2", "coord-3", "super-1"].sort(),
      );
      const removed = { ...EVENTS["work_order.coordinator_removed"], removedIds: ["coord-2"] };
      expect(heard(removed, "admin-1")).toEqual(["coord-2"]);
    });

    it("does not alias the event's own id list", () => {
      const event = shared["project.cancelled"];
      audienceFor(event).users.push("intruder");
      expect(event.coordinatorIds).toEqual(TEAM);
    });
  });
});

describe("withoutRepeats — one action tells a person about a ticket once", () => {
  const SUPERVISORS = ["sup-1", "eng-1"]; // eng-1 is a supervisor and an engineer
  const heard = (event: NotificationEvent) =>
    resolveRecipients(audienceFor(event), {
      officeIds: ["admin-1"],
      supervisorIds: SUPERVISORS,
      actorId: event.actorId,
    }).sort();

  it("keeps the engineer's own message, not 'New service ticket' as well", () => {
    // The desk raises a ticket for eng-1, who also coordinates the client.
    const created = {
      ...EVENTS["ticket.created"],
      actorId: "admin-1",
      coordinatorIds: ["eng-1", "coord-2"],
    } as NotificationEvent;
    const [assigned, createdOnce] = withoutRepeats([EVENTS["ticket.assigned"], created]);
    expect(assigned).toBe(EVENTS["ticket.assigned"]);
    expect(heard(assigned)).toEqual(["eng-1"]);
    expect(heard(createdOnce)).toEqual(["coord-2", "sup-1"]);
    // Without the batch, eng-1 would hear both.
    expect(heard(created)).toContain("eng-1");
  });

  it("keeps the engineer's change, not the ticket's progress as well", () => {
    for (const own of [EVENTS["ticket.updated"], EVENTS["ticket.unassigned"]]) {
      const progress = { ...EVENTS["ticket.progress"], actorId: "admin-1" } as NotificationEvent;
      const [, progressOnce] = withoutRepeats([own, progress]);
      expect(heard(progressOnce)).toEqual(["coord-1", "sup-1"]);
    }
  });

  it("keeps the engineer's own message when a request is approved with them on it", () => {
    const approved = {
      ...EVENTS["ticket.request_approved"],
      actorId: "admin-1",
    } as NotificationEvent;
    const [, approvedOnce] = withoutRepeats([EVENTS["ticket.assigned"], approved]);
    expect(heard(approvedOnce)).toEqual(["coord-1", "sup-1"]);
  });

  it("leaves other tickets' events, and a batch with no engineer's message, as they are", () => {
    const other = { ...EVENTS["ticket.created"], ticketId: "t-2" } as NotificationEvent;
    const batch = [EVENTS["ticket.assigned"], other, EVENTS["work_order.submitted"]];
    expect(withoutRepeats(batch)).toEqual(batch);
    expect(withoutRepeats([EVENTS["ticket.progress"]])).toEqual([EVENTS["ticket.progress"]]);
  });
});

describe("resolveRecipients", () => {
  const officeIds = ["admin-1", "admin-2", "super-1"];
  const supervisorIds = ["sup-1", "sup-2"];
  const ctx = (actorId: string | null, over: Partial<{ officeIds: string[]; supervisorIds: string[] }> = {}) => ({
    officeIds,
    supervisorIds,
    actorId,
    ...over,
  });
  const audience = (office: boolean, users: string[], supervisors = false) => ({
    office,
    supervisors,
    users,
  });

  it("merges the office with named users, without duplicates", () => {
    expect(resolveRecipients(audience(true, ["coord-1", "admin-2"]), ctx(null)).sort()).toEqual([
      "admin-1",
      "admin-2",
      "coord-1",
      "super-1",
    ]);
  });

  it("ignores the office and supervisor ids when the audience is neither", () => {
    expect(resolveRecipients(audience(false, ["coord-1"]), ctx(null))).toEqual(["coord-1"]);
  });

  it("adds every supervisor when the audience asks for them — with or without the office", () => {
    expect(resolveRecipients(audience(false, ["coord-1"], true), ctx(null)).sort()).toEqual([
      "coord-1",
      "sup-1",
      "sup-2",
    ]);
    expect(resolveRecipients(audience(true, [], true), ctx(null)).sort()).toEqual(
      [...officeIds, ...supervisorIds].sort(),
    );
  });

  it("never notifies the actor — whether named, part of the office or a supervisor", () => {
    expect(resolveRecipients(audience(true, ["coord-1"]), ctx("admin-1")).sort()).toEqual([
      "admin-2",
      "coord-1",
      "super-1",
    ]);
    expect(resolveRecipients(audience(false, ["coord-1"]), ctx("coord-1"))).toEqual([]);
    expect(resolveRecipients(audience(false, ["coord-1"], true), ctx("sup-1")).sort()).toEqual([
      "coord-1",
      "sup-2",
    ]);
  });

  it("deduplicates repeated user ids and drops blanks", () => {
    expect(
      resolveRecipients(audience(false, ["u1", "u1", "", "u2"]), ctx(null, { officeIds: [] })),
    ).toEqual(["u1", "u2"]);
  });

  it("is empty when nobody is left", () => {
    expect(
      resolveRecipients(audience(true, [], true), ctx(null, { officeIds: [], supervisorIds: [] })),
    ).toEqual([]);
    expect(
      resolveRecipients(audience(true, []), ctx("admin-1", { officeIds: ["admin-1"] })),
    ).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const who = audience(true, ["coord-1"], true);
    const ids = ["admin-1"];
    const sups = ["sup-1"];
    resolveRecipients(who, { officeIds: ids, supervisorIds: sups, actorId: "coord-1" });
    expect(who.users).toEqual(["coord-1"]);
    expect(ids).toEqual(["admin-1"]);
    expect(sups).toEqual(["sup-1"]);
  });
});

describe("describe — invariants for every event", () => {
  it.each(VARIANTS.map((e) => [e.type, e] as const))("%s renders a clean message", (_type, event) => {
    const message = describeEvent(event);

    expect(message.title.trim()).not.toBe("");
    for (const text of [message.title, message.body ?? ""]) {
      expect(text).not.toMatch(/undefined|null|NaN|\[object/);
    }

    // The DB rejects anything but an in-app path; "//host" would also be a
    // protocol-relative URL when the service worker opens it.
    expect(message.link).not.toBeNull();
    expect(message.link!.startsWith("/")).toBe(true);
    expect(message.link!.startsWith("//")).toBe(false);
    expect(message.link).not.toMatch(/\/\/|\s/);
  });

  it("is deterministic", () => {
    for (const event of VARIANTS) expect(describeEvent(event)).toEqual(describeEvent(event));
  });

  it("dedupes only the scheduled alerts, the once-per-project documents reminder and the meter notices", () => {
    for (const event of VARIANTS) {
      const once =
        event.type.startsWith("feasibility.") ||
        event.type === "project.documents_ready" ||
        event.type === "project.meter_due" ||
        event.type === "project.meter_reminder" ||
        event.type.startsWith("collection.");
      if (once) expect(describeEvent(event).dedupeKey).toEqual(expect.any(String));
      else expect(describeEvent(event).dedupeKey).toBeNull();
    }
  });
});

describe("describe — content per type", () => {
  it("work_order.submitted names the coordinator, client and capacity", () => {
    expect(describeEvent(EVENTS["work_order.submitted"])).toEqual({
      title: "New work order from Rahul",
      body: "Anil Kumar · 3kW — awaiting approval",
      link: "/work-orders/wo-1",
      dedupeKey: null,
    });
  });

  it("work_order.submitted names the partners the coordinator logged it with", () => {
    const submitted = EVENTS["work_order.submitted"];
    expect(describeEvent({ ...submitted, partnerNames: ["Priya Suresh"] }).body).toBe(
      "Anil Kumar · 3kW — awaiting approval · with Priya Suresh",
    );
    expect(
      describeEvent({ ...submitted, partnerNames: ["Priya Suresh", "Arun Krishnan"] }).body,
    ).toBe("Anil Kumar · 3kW — awaiting approval · with Priya Suresh & Arun Krishnan");
  });

  it("work_order.coordinator_added says who added you and who is on the sale", () => {
    expect(describeEvent(EVENTS["work_order.coordinator_added"])).toEqual({
      title: "Rahul added you to a sale",
      body: "Anil Kumar · 3kW — with Rahul & Priya",
      link: "/work-orders/wo-1",
      dedupeKey: null,
    });
  });

  it("work_order.coordinator_added links to the project once there is one", () => {
    expect(
      describeEvent({ ...EVENTS["work_order.coordinator_added"], projectId: "pr-1" }).link,
    ).toBe("/projects/pr-1");
  });

  it("work_order.coordinator_removed sends the person back to their list", () => {
    expect(describeEvent(EVENTS["work_order.coordinator_removed"])).toEqual({
      title: "You were taken off a sale",
      body: "Anil Kumar — by Office. It is no longer on your list.",
      link: "/work-orders",
      dedupeKey: null,
    });
  });

  it("project.cancelled says cancelled or refunded, with the remarks", () => {
    expect(describeEvent(EVENTS["project.cancelled"])).toEqual({
      title: "Project cancelled",
      body: "Anil Kumar — Customer withdrew after the survey.",
      link: "/projects/pr-1",
      dedupeKey: null,
    });
    expect(
      describeEvent({ ...EVENTS["project.cancelled"], cancellation: "refunded" }).title,
    ).toBe("Project refunded");
  });

  it("project.cancelled carries no dash when there are no remarks", () => {
    for (const remarks of [null, "", "   ", "\n"]) {
      expect(describeEvent({ ...EVENTS["project.cancelled"], remarks }).body).toBe("Anil Kumar");
    }
  });

  it("project.cancelled keeps remarks to one short line", () => {
    const body = describeEvent({
      ...EVENTS["project.cancelled"],
      remarks: `Refunded in full.\n\n${"x".repeat(300)}`,
    }).body!;
    expect(body).not.toMatch(/\n/);
    expect(body.startsWith("Anil Kumar — Refunded in full. xxx")).toBe(true);
    expect(body.endsWith("…")).toBe(true);
    // client + separator + at most 120 characters + the ellipsis
    expect(body.length).toBeLessThanOrEqual("Anil Kumar — ".length + 121);
  });

  it("project.cancelled leaves remarks of exactly 120 characters whole", () => {
    const remarks = "r".repeat(120);
    expect(describeEvent({ ...EVENTS["project.cancelled"], remarks }).body).toBe(
      `Anil Kumar — ${remarks}`,
    );
  });

  it("project.documents_ready is keyed on the project, so it is sent once per project", () => {
    expect(describeEvent(EVENTS["project.documents_ready"])).toEqual({
      title: "Documents ready to hand over",
      body: "Anil Kumar — commissioned and fully paid. Hand over every invoice and certificate.",
      link: "/projects/pr-1",
      dedupeKey: "project.documents_ready:pr-1",
    });
    expect(
      describeEvent({ ...EVENTS["project.documents_ready"], planType: "custom" }).body,
    ).toBe("Anil Kumar — handed over and fully paid. Hand over every invoice and certificate.");
    // The same project from another path (a payment, a milestone) shares the key.
    expect(
      describeEvent({ ...EVENTS["project.documents_ready"], actorId: null }).dedupeKey,
    ).toBe("project.documents_ready:pr-1");
  });

  it("project.documents_handed_over says when and who", () => {
    expect(describeEvent(EVENTS["project.documents_handed_over"])).toEqual({
      title: "Documents handed over",
      body: `Anil Kumar — invoices and certificates handed over on ${formatDate("2026-12-15")} (by Office)`,
      link: "/projects/pr-1",
      dedupeKey: null,
    });
  });

  it("catalogues the documents events as pushed project events", () => {
    expect(NOTIFICATION_TYPES["project.documents_ready"]).toEqual({
      label: "Documents ready to hand over",
      push: true,
      category: "project",
    });
    expect(NOTIFICATION_TYPES["project.documents_handed_over"]).toEqual({
      label: "Documents handed over",
      push: true,
      category: "project",
    });
  });

  it("project.reinstated says what it was", () => {
    expect(describeEvent(EVENTS["project.reinstated"])).toEqual({
      title: "Project reinstated",
      body: "Anil Kumar is back in the pipeline (was refunded).",
      link: "/projects/pr-1",
      dedupeKey: null,
    });
    expect(
      describeEvent({ ...EVENTS["project.reinstated"], previous: "cancelled" }).body,
    ).toBe("Anil Kumar is back in the pipeline (was cancelled).");
  });

  it("work_order.assigned says who logged it", () => {
    expect(describeEvent(EVENTS["work_order.assigned"])).toMatchObject({
      title: "Work order logged for you",
      body: "Anil Kumar · 3kW (by Office)",
      link: "/work-orders/wo-1",
    });
  });

  it("work_order.updated", () => {
    expect(describeEvent(EVENTS["work_order.updated"])).toMatchObject({
      title: "Rahul updated a work order",
      body: "Anil Kumar",
      link: "/work-orders/wo-1",
    });
  });

  it("work_order.approved links to the new project, else the work order", () => {
    expect(describeEvent(EVENTS["work_order.approved"])).toMatchObject({
      title: "Work order approved",
      link: "/projects/pr-1",
    });
    expect(describeEvent({ ...EVENTS["work_order.approved"], projectId: null }).link).toBe(
      "/work-orders/wo-1",
    );
  });

  it("work_order.rejected", () => {
    expect(describeEvent(EVENTS["work_order.rejected"])).toMatchObject({
      title: "Work order rejected",
      body: "Anil Kumar",
      link: "/work-orders/wo-1",
    });
  });

  it("project.milestone_completed uses the stage label", () => {
    expect(describeEvent(EVENTS["project.milestone_completed"]).title).toBe(
      `Milestone completed: ${STAGE_LABELS.panel_installation}`,
    );
  });

  it("project.commissioned", () => {
    expect(describeEvent(EVENTS["project.commissioned"])).toMatchObject({
      title: "Plant commissioned",
      body: "Anil Kumar — all KSEB/ANERT milestones complete.",
      link: "/projects/pr-1",
    });
  });

  it("project.commissioned for a custom plan says handed over, not KSEB milestones", () => {
    expect(
      describeEvent({ ...EVENTS["project.commissioned"], planType: "custom" }),
    ).toEqual({
      title: "Custom plan handed over",
      body: "Anil Kumar — handed over.",
      link: "/projects/pr-1",
      dedupeKey: null,
    });
  });

  it("payment.recorded states the amount and what is still due", () => {
    expect(describeEvent(EVENTS["payment.recorded"])).toMatchObject({
      title: `Payment received: ${formatCurrency(50000)}`,
      body: `Anil Kumar — ${formatCurrency(25000)} still due`,
      link: "/projects/pr-1",
    });
  });

  it("payment.recorded on a cancelled or refunded project never says anything is still due", () => {
    for (const cancellation of ["cancelled", "refunded"] as const) {
      // Even if a caller forgot to zero the balance, the project's state wins.
      for (const balanceDue of [0, 25000]) {
        expect(
          describeEvent({ ...EVENTS["payment.recorded"], balanceDue, cancellation }),
        ).toMatchObject({
          title: `Payment received: ${formatCurrency(50000)}`,
          body: `Anil Kumar — project ${cancellation}`,
          link: "/projects/pr-1",
        });
      }
    }
  });

  it("payment.recorded is unchanged on a live project", () => {
    expect(describeEvent({ ...EVENTS["payment.recorded"], cancellation: null }).body).toBe(
      `Anil Kumar — ${formatCurrency(25000)} still due`,
    );
  });

  it("payment.recorded says paid in full at zero or negative balance", () => {
    for (const balanceDue of [0, -100]) {
      expect(describeEvent({ ...EVENTS["payment.recorded"], balanceDue }).body).toBe(
        "Anil Kumar — paid in full",
      );
    }
  });

  it("payment.recorded links to the work order before approval", () => {
    expect(describeEvent({ ...EVENTS["payment.recorded"], projectId: null }).link).toBe(
      "/work-orders/wo-1",
    );
  });

  it("payment.recorded says contract money was received, as it always did", () => {
    expect(describeEvent(EVENTS["payment.recorded"])).toEqual({
      title: `Payment received: ${formatCurrency(50000)}`,
      body: `Anil Kumar — ${formatCurrency(25000)} still due`,
      link: "/projects/pr-1",
      dedupeKey: null,
    });
  });

  it("payment.recorded tells a KSEB fee the customer paid from one the office paid, and neither touches the contract", () => {
    const fee = { ...EVENTS["payment.recorded"], amount: 4540, purpose: "kseb_fees" } as const;
    expect(describeEvent(fee)).toMatchObject({
      title: `KSEB fee received: ${formatCurrency(4540)}`,
      body: "Anil Kumar — collected for KSEB, not part of the contract",
    });
    expect(describeEvent({ ...fee, paidByOffice: false }).title).toBe(
      `KSEB fee received: ${formatCurrency(4540)}`,
    );
    expect(describeEvent({ ...fee, paidByOffice: true })).toMatchObject({
      title: `KSEB fee paid by the office: ${formatCurrency(4540)}`,
      body: "Anil Kumar — paid to KSEB on the customer's behalf",
    });
    // Whatever the contract balance or the project's state, a fee says nothing about them.
    for (const over of [{ balanceDue: 0 }, { cancellation: "cancelled" as const }]) {
      expect(describeEvent({ ...fee, ...over }).body).toBe(
        "Anil Kumar — collected for KSEB, not part of the contract",
      );
    }
  });

  it("payment.recorded names a refund, and what is due after it", () => {
    const refund = { ...EVENTS["payment.recorded"], amount: 10000, purpose: "refund" } as const;
    expect(describeEvent(refund)).toMatchObject({
      title: `Refund recorded: ${formatCurrency(10000)}`,
      body: `Anil Kumar — ${formatCurrency(25000)} still due`,
      link: "/projects/pr-1",
    });
    expect(describeEvent({ ...refund, balanceDue: 0 }).body).toBe("Anil Kumar — paid in full");
    expect(describeEvent({ ...refund, balanceDue: 0, cancellation: "refunded" }).body).toBe(
      "Anil Kumar — project refunded",
    );
  });

  it("payment.recorded names a write-off, and says the sale is settled rather than paid in full", () => {
    const writeOff = { ...EVENTS["payment.recorded"], amount: 800, purpose: "write_off" } as const;
    expect(describeEvent({ ...writeOff, balanceDue: 0 })).toMatchObject({
      title: `Balance written off: ${formatCurrency(800)}`,
      body: "Anil Kumar — settled",
    });
    expect(describeEvent({ ...writeOff, balanceDue: 1200 }).body).toBe(
      `Anil Kumar — ${formatCurrency(1200)} still due`,
    );
    expect(describeEvent({ ...writeOff, balanceDue: 0, cancellation: "cancelled" }).body).toBe(
      "Anil Kumar — project cancelled",
    );
  });

  it("incentive.paid says what was paid and what is still to pay, or that it is fully paid", () => {
    expect(describeEvent(EVENTS["incentive.paid"])).toEqual({
      title: `${formatCurrency(2360)} incentive instalment paid`,
      body: `Anil Kumar · ${formatCurrency(2640)} still to pay`,
      link: "/projects/pr-1",
      dedupeKey: null,
    });
    expect(describeEvent({ ...EVENTS["incentive.paid"], pending: 0 })).toMatchObject({
      title: `${formatCurrency(2360)} incentive instalment paid`,
      body: "Anil Kumar · fully paid",
    });
  });

  it("incentive.updated distinguishes set, paid and removed", () => {
    const base = EVENTS["incentive.updated"];
    expect(describeEvent(base).title).toBe(`Incentive set: ${formatCurrency(5000)}`);
    expect(describeEvent({ ...base, paidOn: "2026-10-01" }).title).toBe(
      `Incentive paid: ${formatCurrency(5000)}`,
    );
    expect(describeEvent({ ...base, amount: null }).title).toBe("Incentive removed");
    expect(describeEvent({ ...base, amount: null, paidOn: "2026-10-01" }).title).toBe(
      "Incentive removed",
    );
    expect(describeEvent({ ...base, amount: 0 }).title).toBe(`Incentive set: ${formatCurrency(0)}`);
  });

  it("ticket.assigned shows the client and the schedule", () => {
    expect(describeEvent(EVENTS["ticket.assigned"])).toMatchObject({
      title: "New service ticket ST-2026-0001",
      body: `Anil Kumar · scheduled ${formatDate("2026-10-12")}`,
      link: "/tickets/t-1",
    });
  });

  it("ticket.assigned has no body when there is nothing to say", () => {
    expect(
      describeEvent({ ...EVENTS["ticket.assigned"], clientName: null, scheduledDate: null }).body,
    ).toBeNull();
    expect(
      describeEvent({ ...EVENTS["ticket.assigned"], clientName: null }).body,
    ).toBe(`scheduled ${formatDate("2026-10-12")}`);
  });

  it("ticket.unassigned sends the engineer back to their list", () => {
    expect(describeEvent(EVENTS["ticket.unassigned"])).toMatchObject({
      title: "ST-2026-0001 was reassigned",
      link: "/tickets",
    });
  });

  it("ticket.status_changed reports completed and in progress", () => {
    const base = EVENTS["ticket.status_changed"];
    expect(describeEvent(base)).toMatchObject({
      title: "ST-2026-0001 was completed",
      body: "Anil Kumar · by Suresh",
      link: "/tickets/t-1",
    });
    expect(describeEvent({ ...base, status: "in_progress", clientName: null })).toMatchObject({
      title: "ST-2026-0001 is in progress",
      body: "by Suresh",
    });
  });

  // Only the two field moves an engineer can make are announceable, so an
  // office move to open / scheduled / cancelled can never be mis-titled
  // "in progress" — the type system refuses it.
  it("ticket.status_changed only accepts the engineer's field moves", () => {
    const base = EVENTS["ticket.status_changed"];
    // @ts-expect-error — "cancelled" is not an announceable field move.
    const cancelled: NotificationEvent = { ...base, status: "cancelled" };
    // @ts-expect-error — nor is "open".
    const reopened: NotificationEvent = { ...base, status: "open" };
    expect([cancelled, reopened]).toHaveLength(2);
  });

  it("ticket.updated says what the office changed and whether a visit is still due", () => {
    const base = EVENTS["ticket.updated"];
    const message = (overrides: Partial<typeof base>) => describeEvent({ ...base, ...overrides });

    expect(message({})).toEqual({
      title: "ST-2026-0001 was rescheduled",
      body: `Anil Kumar · visit on ${formatDate("2026-10-15")}`,
      link: "/tickets/t-1",
      dedupeKey: null,
    });
    expect(message({ status: "open", scheduledDate: null, clientName: null }).body).toBe(
      "visit date to be confirmed",
    );
    expect(message({ reason: "cancelled", status: "cancelled" })).toMatchObject({
      title: "ST-2026-0001 was cancelled",
      body: "Anil Kumar · no visit needed",
    });
    expect(message({ reason: "reopened", status: "open" }).title).toBe(
      "ST-2026-0001 was reopened",
    );
    expect(message({ reason: "status_changed", status: "in_progress" }).title).toBe(
      "ST-2026-0001 was marked in progress",
    );
    expect(message({ reason: "status_changed", status: "completed" })).toMatchObject({
      title: "ST-2026-0001 was marked completed",
      body: "Anil Kumar · no visit needed",
    });
  });

  it("ticket.updated sends an engineer no longer holding the ticket to their list", () => {
    const event = { ...EVENTS["ticket.updated"], reason: "cancelled", status: "cancelled" } as const;
    expect(describeEvent({ ...event, stillAssigned: true }).link).toBe("/tickets/t-1");
    expect(describeEvent({ ...event, stillAssigned: false }).link).toBe("/tickets");
  });

  it("ticket.created names the client, the kind of visit and who raised it", () => {
    expect(describeEvent(EVENTS["ticket.created"])).toEqual({
      title: "New service ticket ST-2026-0001",
      body: "Anil Kumar · Ad-hoc Issue · raised by Rahul",
      link: "/tickets/t-1",
      dedupeKey: null,
    });
    expect(
      describeEvent({
        ...EVENTS["ticket.created"],
        ticketNo: null,
        clientName: null,
        ticketType: "routine_6m",
      }),
    ).toMatchObject({
      title: "New service ticket",
      body: "Routine (6-Month Check) · raised by Rahul",
    });
  });

  it("a coordinator's request: asked, approved, rejected with the reason", () => {
    expect(describeEvent(EVENTS["ticket.requested"])).toMatchObject({
      title: "Service request ST-2026-0001 needs approval",
      body: "Anil Kumar · Ad-hoc Issue · raised by Rahul",
      link: "/tickets/t-1",
    });
    expect(describeEvent(EVENTS["ticket.request_approved"])).toMatchObject({
      title: "Service request ST-2026-0001 approved",
      body: "Anil Kumar · Suresh · visit on 28 Dec 2026 · by Shyam",
      link: "/tickets/t-1",
    });
    expect(
      describeEvent({
        ...EVENTS["ticket.request_approved"],
        engineerName: null,
        scheduledDate: null,
      } as NotificationEvent).body,
    ).toBe("Anil Kumar · an engineer will be assigned · by Shyam");
    expect(describeEvent(EVENTS["ticket.request_rejected"])).toMatchObject({
      title: "Service request ST-2026-0001 rejected",
      body: "Anil Kumar · Reason: I called the client, the plant is working. · by Shyam",
      link: "/tickets/t-1",
    });
  });

  it("ticket.progress says how the ticket moved, and by whom", () => {
    const base = EVENTS["ticket.progress"];
    const message = (overrides: Partial<typeof base>) => describeEvent({ ...base, ...overrides });

    expect(message({})).toEqual({
      title: "ST-2026-0001 assigned to Suresh",
      body: `Anil Kumar · visit on ${formatDate("2026-10-15")} · by Shyam`,
      link: "/tickets/t-1",
      dedupeKey: null,
    });
    expect(message({ engineerName: null, scheduledDate: null })).toMatchObject({
      title: "ST-2026-0001 was assigned",
      body: "Anil Kumar · by Shyam",
    });
    expect(message({ change: "scheduled" })).toMatchObject({
      title: `ST-2026-0001 scheduled for ${formatDate("2026-10-15")}`,
      body: "Anil Kumar · by Shyam",
    });
    expect(message({ change: "rescheduled" }).title).toBe(
      `ST-2026-0001 moved to ${formatDate("2026-10-15")}`,
    );
    expect(message({ change: "scheduled", scheduledDate: null }).title).toBe(
      "ST-2026-0001 was scheduled",
    );
    expect(message({ change: "rescheduled", scheduledDate: null }).title).toBe(
      "ST-2026-0001 was rescheduled",
    );
    expect(message({ change: "in_progress", clientName: null })).toMatchObject({
      title: "ST-2026-0001 is in progress",
      body: "by Shyam",
    });
    expect(message({ change: "completed" }).title).toBe("ST-2026-0001 was completed");
    expect(message({ change: "cancelled" }).title).toBe("ST-2026-0001 was cancelled");
    expect(message({ change: "reopened" }).title).toBe("ST-2026-0001 was reopened");
    expect(message({ change: "findings" })).toMatchObject({
      title: "ST-2026-0001: the engineer's findings are recorded",
      body: "Anil Kumar · by Shyam",
    });
    expect(message({ change: "findings", ticketNo: null }).title).toBe(
      "The engineer's findings are recorded on a service ticket",
    );
  });

  // `ticketNo` is nullable (a fresh insert may not have its number yet), so
  // every title must still read as a sentence without it.
  it("titles read naturally when the ticket number is unknown", () => {
    const titles = [
      describeEvent({ ...EVENTS["ticket.assigned"], ticketNo: null }).title,
      describeEvent({ ...EVENTS["ticket.unassigned"], ticketNo: null }).title,
      describeEvent({ ...EVENTS["ticket.status_changed"], ticketNo: null }).title,
      describeEvent({ ...EVENTS["ticket.updated"], ticketNo: null }).title,
      describeEvent({ ...EVENTS["ticket.created"], ticketNo: null }).title,
      describeEvent({ ...EVENTS["ticket.progress"], ticketNo: null }).title,
    ];
    for (const title of titles) {
      expect(title).toMatch(/^[A-Z]/);
      expect(title).not.toMatch(/ticket a service ticket/);
    }
  });

  it("feasibility.expiring counts down to the deadline, which KSEB will not renew", () => {
    const base = EVENTS["feasibility.expiring"];
    expect(describeEvent(base)).toEqual({
      title: "Feasibility expires in 10 days — finish Anil Kumar's plant",
      body: `Anil Kumar · deadline ${formatDate("2026-01-31")}. KSEB will not renew it.`,
      link: "/projects/pr-1",
      dedupeKey: "feasibility.expiring:wo-1:2026-01-31:d10",
      pushTag: "feasibility:wo-1",
    });
    expect(describeEvent({ ...base, daysLeft: 1, threshold: 1 }).title).toBe(
      "Feasibility expires in 1 day — finish Anil Kumar's plant",
    );
    expect(describeEvent({ ...base, daysLeft: 0, threshold: 0 }).title).toBe(
      "Feasibility expires today — finish Anil Kumar's plant",
    );
    expect(describeEvent(base).body).not.toMatch(/₹|renewal/);
  });

  it("feasibility.expired says so once, urgently", () => {
    expect(describeEvent(EVENTS["feasibility.expired"])).toEqual({
      title: "Feasibility expired",
      body: `Anil Kumar · deadline ${formatDate("2026-01-31")}. KSEB will not renew it.`,
      link: "/projects/pr-1",
      dedupeKey: "feasibility.expired:wo-1:2026-01-31",
      pushTag: "feasibility:wo-1",
      urgent: true,
    });
  });

  it("tags every feasibility push of one sale alike — each step replaces the last on the device", () => {
    const expiring = EVENTS["feasibility.expiring"];
    const tags = new Set([
      describeEvent(expiring).pushTag,
      describeEvent({ ...expiring, daysLeft: 3, threshold: 3 }).pushTag,
      describeEvent({ ...expiring, daysLeft: 0, threshold: 0 }).pushTag,
      describeEvent({ ...expiring, validUntil: "2026-03-02" }).pushTag,
      describeEvent({ ...expiring, projectId: null }).pushTag,
      describeEvent(EVENTS["feasibility.expired"]).pushTag,
    ]);
    expect(tags).toEqual(new Set(["feasibility:wo-1"]));
    expect(describeEvent({ ...expiring, workOrderId: "wo-2" }).pushTag).toBe("feasibility:wo-2");
    // Nothing else sets one: the dedupe key (or nothing) tags it.
    for (const event of VARIANTS) {
      if (
        event.type.startsWith("feasibility.") ||
        event.type === "project.meter_reminder" ||
        event.type === "collection.followups_due"
      ) {
        continue;
      }
      expect(describeEvent(event)).not.toHaveProperty("pushTag");
    }
  });

  it("collection alerts link to the desk's list, never to a client by name, once each", () => {
    const due = describeEvent(EVENTS["collection.followups_due"]);
    expect(due).toMatchObject({
      title: "5 collection follow-ups due",
      body: "3 due today, 2 overdue.",
      link: "/collections?followup=due",
      dedupeKey: "collection.followups_due:2026-12-18",
    });
    const missed = describeEvent(EVENTS["collection.promise_missed"]);
    expect(missed.link).toBe("/collections?followup=broken");
    expect(missed.dedupeKey).toBe("collection.promise_missed:fu-1");
    expect(missed.body).toContain("Anil Kumar promised to pay by");
  });

  it("links a pending work order's alert to the work order, a project's to the project", () => {
    for (const type of ["feasibility.expiring", "feasibility.expired"] as const) {
      expect(describeEvent(EVENTS[type]).link).toBe("/projects/pr-1");
      expect(describeEvent({ ...EVENTS[type], projectId: null }).link).toBe("/work-orders/wo-1");
    }
  });

  it("marks an alert urgent from 3 days left — and only then", () => {
    const base = EVENTS["feasibility.expiring"];
    for (const daysLeft of [10, 9, 7, 5, 4]) {
      const message = describeEvent({ ...base, daysLeft, threshold: feasibilityAlertStep(daysLeft) });
      expect(message).not.toHaveProperty("urgent");
    }
    for (const daysLeft of [3, 2, 1, 0]) {
      const message = describeEvent({ ...base, daysLeft, threshold: feasibilityAlertStep(daysLeft) });
      expect(message.urgent).toBe(true);
    }
    expect(FEASIBILITY_URGENT_DAYS).toBe(3);
  });

  it("marks no other event urgent", () => {
    for (const event of VARIANTS) {
      if (event.type.startsWith("feasibility.")) continue;
      expect(describeEvent(event)).not.toHaveProperty("urgent");
    }
  });

  it("builds feasibility dedupe keys from the work order, deadline and step only", () => {
    const expiring = EVENTS["feasibility.expiring"];
    // Day-to-day changes inside one step keep the key.
    expect(describeEvent({ ...expiring, daysLeft: 9 }).dedupeKey).toBe(
      describeEvent(expiring).dedupeKey,
    );
    // The project being created (approval) keeps the key: no repeat alert.
    expect(describeEvent({ ...expiring, projectId: null }).dedupeKey).toBe(
      describeEvent(expiring).dedupeKey,
    );
    // A new step, deadline or sale is a new alert.
    const keys = new Set([
      describeEvent(expiring).dedupeKey,
      describeEvent({ ...expiring, threshold: 7, daysLeft: 7 }).dedupeKey,
      describeEvent({ ...expiring, validUntil: "2026-03-02" }).dedupeKey,
      describeEvent({ ...expiring, workOrderId: "wo-2" }).dedupeKey,
      describeEvent(EVENTS["feasibility.expired"]).dedupeKey,
    ]);
    expect(keys.size).toBe(5);

    const expired = EVENTS["feasibility.expired"];
    expect(describeEvent({ ...expired, projectId: null }).dedupeKey).toBe(
      describeEvent(expired).dedupeKey,
    );
    expect(describeEvent({ ...expired, validUntil: "2026-03-02" }).dedupeKey).not.toBe(
      describeEvent(expired).dedupeKey,
    );
  });
});

describe("the meter notices", () => {
  it("meter due asks the coordinators to arrange the meter, once per project", () => {
    expect(describeEvent(EVENTS["project.meter_due"])).toEqual({
      title: "Arrange the bi-directional meter",
      body: "Anil Kumar — WCR is submitted. Arrange the bi-directional meter with KSEB.",
      link: "/projects/pr-1",
      dedupeKey: "project.meter_due:pr-1",
    });
  });

  it("meter installed says KSEB inspection is next, and the day", () => {
    const message = describeEvent(EVENTS["project.meter_installed"]);
    expect(message.title).toBe("Meter installed — KSEB inspection next");
    expect(message.body).toContain(formatDate("2026-12-12"));
    expect(describeEvent({ ...EVENTS["project.meter_installed"], doneOn: null }).body).not.toMatch(
      / on /,
    );
  });

  it("a meter installed by a coordinator reaches the office and the other coordinator, not the actor", () => {
    const event = { ...EVENTS["project.meter_installed"], coordinatorIds: ["coord-1", "coord-2"] };
    const heard = resolveRecipients(audienceFor(event), {
      officeIds: ["admin-1"],
      supervisorIds: ["sup-1"],
      actorId: "coord-1",
    }).sort();
    expect(heard).toEqual(["admin-1", "coord-2"]);
  });

  it("the reminder replaces last week's on the device and dedupes per visit and week", () => {
    const message = describeEvent(EVENTS["project.meter_reminder"]);
    expect(message.title).toBe("Meter installation pending for 14 days");
    expect(message.dedupeKey).toBe("project.meter_reminder:pr-1:2026-12-04:d14");
    expect(message.pushTag).toBe("meter:pr-1");
  });
});

describe("meterReminderEvents", () => {
  const wait = {
    projectId: "pr-1",
    coordinatorIds: ["coord-1", "coord-2"],
    clientName: "Anil Kumar",
    // 10 Dec 08:00 IST
    stageEnteredAt: "2026-12-10T02:30:00Z",
  };
  const on = (today: string, over: Partial<typeof wait> = {}) =>
    meterReminderEvents({ ...wait, ...over }, today);

  it("is silent before the first week, then fires at 7, 14, 21 days", () => {
    expect(on("2026-12-10")).toEqual([]);
    expect(on("2026-12-16")).toEqual([]);
    expect(on("2026-12-17")).toHaveLength(1);
    expect(on("2026-12-18")).toEqual([]);
    expect(on("2026-12-24")).toHaveLength(1);
    expect(on("2026-12-31")).toHaveLength(1);
  });

  it("goes to every coordinator of the sale, with the days and the day it entered", () => {
    expect(on("2026-12-24")).toEqual([
      {
        type: "project.meter_reminder",
        actorId: null,
        coordinatorIds: ["coord-1", "coord-2"],
        projectId: "pr-1",
        clientName: "Anil Kumar",
        days: 14,
        enteredOn: "2026-12-10",
      },
    ]);
  });

  it("counts IST days: late evening UTC is already tomorrow in India", () => {
    // 10 Dec 20:00 UTC = 11 Dec 01:30 IST
    expect(on("2026-12-18", { stageEnteredAt: "2026-12-10T20:00:00Z" })).toHaveLength(1);
  });

  it("ignores an unreadable instant", () => {
    expect(on("2026-12-24", { stageEnteredAt: "garbage" })).toEqual([]);
  });

  it("a re-run the same day produces the same dedupe key", () => {
    const [a] = on("2026-12-24");
    const [b] = on("2026-12-24");
    expect(describeEvent(a).dedupeKey).toBe(describeEvent(b).dedupeKey);
  });
});

describe("feasibilityAlertStep", () => {
  it("starts at the expiring window and counts down 10, 7, 5, 3, 2, 1, 0", () => {
    expect(FEASIBILITY_ALERT_STEPS).toEqual([10, 7, 5, 3, 2, 1, 0]);
    expect(FEASIBILITY_ALERT_STEPS[0]).toBe(FEASIBILITY_WARNING_DAYS);
  });

  it("is the smallest step at or above the days left", () => {
    const steps = Array.from({ length: 11 }, (_, daysLeft) => feasibilityAlertStep(daysLeft));
    // daysLeft:  0  1  2  3  4  5  6  7  8   9   10
    expect(steps).toEqual([0, 1, 2, 3, 5, 5, 7, 7, 10, 10, 10]);
  });
});

describe("feasibilityEvents", () => {
  const START = "2026-01-01"; // deadline 31 Jan
  const project: FeasibilityClock = {
    workOrderId: "wo-1",
    projectId: "pr-1",
    coordinatorIds: ["coord-1"],
    clientName: "Anil Kumar",
    feasibilityDate: START,
    completedAt: null,
    isCompleted: false,
  };
  const on = (elapsed: number, overrides: Partial<FeasibilityClock> = {}) =>
    feasibilityEvents({ ...project, ...overrides }, addDays(START, elapsed));
  const types = (events: NotificationEvent[]) => events.map((e) => e.type);
  const keyOn = (elapsed: number, overrides: Partial<FeasibilityClock> = {}) =>
    on(elapsed, overrides).map((e) => describeEvent(e).dedupeKey);

  it("emits nothing without a feasibility date", () => {
    expect(on(30, { feasibilityDate: null })).toEqual([]);
  });

  it("emits nothing for a commissioned project, even one past its deadline", () => {
    for (const elapsed of [25, 30, 31, 32, 59]) {
      expect(on(elapsed, { isCompleted: true, completedAt: "2026-02-28T06:00:00Z" })).toEqual([]);
      expect(on(elapsed, { isCompleted: true })).toEqual([]);
    }
  });

  it("emits nothing while more than 10 days are left", () => {
    expect(on(0)).toEqual([]);
    expect(on(19)).toEqual([]);
  });

  it("emits nothing for a future feasibility date", () => {
    expect(on(-20)).toEqual([]);
  });

  it("warns at 10 days left with the sale, the project and the deadline", () => {
    expect(on(20)).toEqual([
      {
        type: "feasibility.expiring",
        actorId: null,
        coordinatorIds: ["coord-1"],
        workOrderId: "wo-1",
        projectId: "pr-1",
        clientName: "Anil Kumar",
        daysLeft: 10,
        validUntil: "2026-01-31",
        threshold: 10,
      },
    ]);
  });

  it("climbs the ladder: one alert per step, 10, 7, 5, 3, 2, 1 and the deadline day", () => {
    const sent = new Map<string, number>();
    for (let elapsed = 0; elapsed <= 30; elapsed++) {
      for (const event of on(elapsed)) {
        expect(event.type).toBe("feasibility.expiring");
        const key = describeEvent(event).dedupeKey!;
        if (!sent.has(key)) sent.set(key, 30 - elapsed);
      }
    }
    // The first day each key appears is the day its step is reached.
    expect([...sent.values()]).toEqual([10, 7, 5, 3, 2, 1, 0]);
    expect([...sent.keys()]).toEqual(
      [10, 7, 5, 3, 2, 1, 0].map((d) => `feasibility.expiring:wo-1:2026-01-31:d${d}`),
    );
  });

  it("sends a missed step the next day (the step is the smallest one at or above the days left)", () => {
    // Runs missed at 10 and 9 days left: the 10-day alert goes out at 8.
    expect(on(22)).toMatchObject([{ daysLeft: 8, threshold: 10 }]);
    // Missed at 5: the 5-day alert goes out at 4.
    expect(on(26)).toMatchObject([{ daysLeft: 4, threshold: 5 }]);
  });

  it("is urgent from 3 days left", () => {
    expect(describeEvent(on(26)[0])).not.toHaveProperty("urgent"); // 4 left
    for (const elapsed of [27, 28, 29, 30]) {
      expect(describeEvent(on(elapsed)[0]).urgent).toBe(true);
    }
  });

  it("says it expired once, in the first days after the deadline, urgently", () => {
    for (let overdue = 1; overdue <= FEASIBILITY_EXPIRED_ALERT_DAYS; overdue++) {
      const events = on(30 + overdue);
      expect(events).toEqual([
        {
          type: "feasibility.expired",
          actorId: null,
          coordinatorIds: ["coord-1"],
          workOrderId: "wo-1",
          projectId: "pr-1",
          clientName: "Anil Kumar",
          validUntil: "2026-01-31",
        },
      ]);
      // One key for the whole window: a re-run or a missed day sends it once.
      expect(describeEvent(events[0])).toMatchObject({
        dedupeKey: "feasibility.expired:wo-1:2026-01-31",
        urgent: true,
      });
    }
  });

  it("stays quiet about a feasibility that expired long ago — no flood after the release", () => {
    expect(FEASIBILITY_EXPIRED_ALERT_DAYS).toBe(3);
    for (const elapsed of [34, 35, 45, 59, 61, 140, 400]) {
      expect(on(elapsed)).toEqual([]);
    }
  });

  it("never announces a renewal — KSEB does not renew", () => {
    for (let elapsed = -10; elapsed <= 400; elapsed++) {
      for (const type of types(on(elapsed))) {
        expect(["feasibility.expiring", "feasibility.expired"]).toContain(type);
      }
    }
  });

  it("produces stable dedupe keys across daily re-runs", () => {
    expect(keyOn(25)).toEqual(keyOn(25));
    // Inside one step → the same key every day.
    expect(keyOn(20)).toEqual(keyOn(22));
    // The next step → a new key.
    expect(keyOn(23)).not.toEqual(keyOn(22));
  });

  describe("a pending work order (no project yet)", () => {
    const pending = { projectId: null };

    it("counts down from the work order's own date and links to it", () => {
      const [event] = on(23, pending);
      expect(event).toMatchObject({ type: "feasibility.expiring", workOrderId: "wo-1", projectId: null, threshold: 7 });
      expect(describeEvent(event).link).toBe("/work-orders/wo-1");
      const [expired] = on(31, pending);
      expect(expired).toMatchObject({ type: "feasibility.expired", projectId: null });
      expect(describeEvent(expired).link).toBe("/work-orders/wo-1");
    });

    it("keeps its keys once approved, so a step already sent is not sent again", () => {
      for (const elapsed of [20, 23, 27, 30, 31]) {
        expect(keyOn(elapsed, pending)).toEqual(keyOn(elapsed));
      }
    });
  });

  // The office corrects feasibility dates (e.g. after a fresh KSEB
  // application). Keys are built from the deadline, so the corrected
  // deadline's alerts never collide with the old one's rows in UNIQUE
  // (recipient_id, dedupe_key).
  it("a corrected feasibility date gets fresh alerts", () => {
    const key = (feasibilityDate: string, today: string) =>
      feasibilityEvents({ ...project, feasibilityDate }, today).map(
        (e) => describeEvent(e).dedupeKey,
      );
    const original = key("2026-01-01", "2026-01-24"); // deadline 31 Jan, 7 left
    const corrected = key("2026-01-10", "2026-02-02"); // deadline 9 Feb, 7 left
    expect(original).toHaveLength(1);
    expect(corrected).toHaveLength(1);
    expect(corrected).not.toEqual(original);
  });

  it("only emits events whose recipients are the coordinators and the office", () => {
    for (let elapsed = 0; elapsed <= 120; elapsed++) {
      for (const event of on(elapsed)) {
        expect(event.actorId).toBeNull();
        expect(audienceFor(event)).toEqual({ office: true, supervisors: false, users: ["coord-1"] });
      }
    }
  });

  it("reaches every coordinator of a shared sale, each alert once", () => {
    const team = ["coord-1", "coord-2"];
    for (const elapsed of [25, 30, 31]) {
      const events = on(elapsed, { coordinatorIds: team });
      expect(events).toHaveLength(1);
      expect(audienceFor(events[0])).toEqual({ office: true, supervisors: false, users: team });
      // One alert, one dedupe key: the recipients are the rows, not the events.
      expect(describeEvent(events[0]).dedupeKey).toEqual(expect.any(String));
    }
  });

  describe("cancelled and refunded projects", () => {
    it.each(["cancelled", "refunded"] as const)(
      "emits nothing for a %s project, however close to or past its deadline",
      (cancellation) => {
        for (const elapsed of [25, 29, 31, 32, 59, 120]) {
          expect(on(elapsed, { cancellation, cancelledOn: addDays(START, 10) })).toEqual([]);
          // …nor when the date was never recorded.
          expect(on(elapsed, { cancellation, cancelledOn: null })).toEqual([]);
        }
      },
    );

    it("emits nothing for a project with a cancellation date alone", () => {
      expect(on(29, { cancelledOn: addDays(START, 5) })).toEqual([]);
    });

    it("still warns for a live project whose fields are null", () => {
      expect(types(on(29, { cancellation: null, cancelledOn: null }))).toEqual([
        "feasibility.expiring",
      ]);
    });
  });
});
