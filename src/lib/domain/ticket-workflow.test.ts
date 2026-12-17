import { describe, it, expect } from "vitest";
import {
  ACTIVE_TICKET_STATUSES,
  ENGINEER_TICKET_SCOPES,
  assignmentEvents,
  engineerActions,
  initialTicketStatus,
  isActiveTicket,
  isTicketStatus,
  parseEngineerScope,
  requiresAssignee,
  scheduleState,
  statusChangeError,
  ticketCreatedEvent,
  ticketProgressChange,
  ticketProgressEvents,
  ticketUpdateEvents,
  type TicketFindings,
  type TicketUpdate,
} from "./ticket-workflow";
import { audienceFor, resolveRecipients, type NotificationEvent } from "./notifications";
import { TICKET_STATUS } from "./status";
import type { TicketStatus } from "@/lib/types";

const ALL_STATUSES = Object.keys(TICKET_STATUS) as TicketStatus[];

describe("isActiveTicket", () => {
  it("is true while the ticket still needs work", () => {
    expect(ALL_STATUSES.filter(isActiveTicket)).toEqual([
      "open",
      "scheduled",
      "in_progress",
    ]);
  });
});

describe("isTicketStatus", () => {
  it("accepts every registered status", () => {
    for (const status of ALL_STATUSES) expect(isTicketStatus(status)).toBe(true);
  });
  it("rejects anything else, including prototype keys", () => {
    for (const value of ["", "done", "Completed", "toString", null, 3]) {
      expect(isTicketStatus(value)).toBe(false);
    }
  });
});

describe("engineerActions", () => {
  const targets = (status: TicketStatus) =>
    engineerActions(status).map((action) => action.to);

  it("offers Start work and Mark completed before work has begun", () => {
    expect(targets("open")).toEqual(["in_progress", "completed"]);
    expect(targets("scheduled")).toEqual(["in_progress", "completed"]);
    expect(engineerActions("scheduled").map((a) => a.label)).toEqual([
      "Start work",
      "Mark completed",
    ]);
  });

  it("offers only Mark completed once work is in progress", () => {
    expect(targets("in_progress")).toEqual(["completed"]);
  });

  it("offers nothing on a closed ticket", () => {
    expect(targets("completed")).toEqual([]);
    expect(targets("cancelled")).toEqual([]);
  });

  it("only ever targets the two statuses the database lets engineers set", () => {
    for (const status of ALL_STATUSES) {
      for (const to of targets(status)) {
        expect(["in_progress", "completed"]).toContain(to);
      }
    }
  });

  it("confirms completion but not starting work", () => {
    const [start, complete] = engineerActions("open");
    expect(start.confirm).toBe(false);
    expect(complete.confirm).toBe(true);
  });
});

describe("statusChangeError", () => {
  it("lets an engineer make exactly the moves their buttons offer", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const offered = engineerActions(from).some((a) => a.to === to);
        expect(statusChangeError("service_engineer", from, to) === null).toBe(
          offered,
        );
      }
    }
  });

  it("explains why an engineer cannot cancel or reopen", () => {
    expect(statusChangeError("service_engineer", "scheduled", "cancelled")).toMatch(
      /start work .* or mark it completed/i,
    );
    expect(statusChangeError("service_engineer", "completed", "in_progress")).toMatch(
      /closed/i,
    );
  });

  it("gives the office and supervisors full control", () => {
    expect(statusChangeError("admin", "completed", "open")).toBeNull();
    expect(statusChangeError("superadmin", "open", "cancelled")).toBeNull();
    expect(statusChangeError("supervisor", "completed", "scheduled")).toBeNull();
    expect(statusChangeError("supervisor", "open", "cancelled")).toBeNull();
  });

  it("rejects a no-op change for everyone", () => {
    expect(statusChangeError("admin", "open", "open")).not.toBeNull();
    expect(statusChangeError("service_engineer", "in_progress", "in_progress")).not.toBeNull();
  });

  it("never lets a coordinator move a ticket", () => {
    for (const to of ALL_STATUSES.filter((s) => s !== "open")) {
      expect(statusChangeError("coordinator", "open", to)).toBe(
        "Only service engineers, supervisors and the office can update tickets.",
      );
    }
  });
});

describe("initialTicketStatus / requiresAssignee", () => {
  it("schedules a ticket that has a visit date", () => {
    expect(initialTicketStatus("2026-10-12")).toBe("scheduled");
    expect(initialTicketStatus(null)).toBe("open");
  });

  it("requires an engineer exactly while the ticket is active", () => {
    expect(ALL_STATUSES.filter(requiresAssignee)).toEqual([
      ...ACTIVE_TICKET_STATUSES,
    ]);
  });
});

describe("scheduleState", () => {
  const today = "2026-10-10";

  it("flags an overdue visit with the number of days late", () => {
    expect(scheduleState("scheduled", "2026-10-07", today)).toEqual({
      state: "overdue",
      days: 3,
    });
  });

  it("flags a visit due today", () => {
    expect(scheduleState("open", today, today)).toEqual({ state: "today", days: 0 });
  });

  it("counts down to an upcoming visit, across a month boundary", () => {
    expect(scheduleState("in_progress", "2026-11-02", today)).toEqual({
      state: "upcoming",
      days: 23,
    });
  });

  it("has nothing to say about closed tickets or missing dates", () => {
    expect(scheduleState("completed", "2026-10-01", today)).toBeNull();
    expect(scheduleState("cancelled", "2026-10-01", today)).toBeNull();
    expect(scheduleState("open", null, today)).toBeNull();
    expect(scheduleState("open", "not-a-date", today)).toBeNull();
  });
});

describe("assignmentEvents", () => {
  const base = {
    actorId: "office",
    ticketId: "t1",
    ticketNo: "BSS-2610-1001",
    clientName: "Anand Kumar",
    scheduledDate: "2026-10-12",
    status: "scheduled" as TicketStatus,
  };

  it("tells a newly assigned engineer about the ticket", () => {
    expect(
      assignmentEvents({ ...base, previousEngineerId: null, engineerId: "eng-1" }),
    ).toEqual([
      {
        type: "ticket.assigned",
        actorId: "office",
        engineerId: "eng-1",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        scheduledDate: "2026-10-12",
      },
    ]);
  });

  it("on reassignment tells the previous engineer first, then the new one", () => {
    const events = assignmentEvents({
      ...base,
      previousEngineerId: "eng-1",
      engineerId: "eng-2",
    });
    expect(events.map((e) => e.type)).toEqual(["ticket.unassigned", "ticket.assigned"]);
    expect(events[0]).toMatchObject({ engineerId: "eng-1", ticketId: "t1" });
    expect(events[1]).toMatchObject({ engineerId: "eng-2", ticketId: "t1" });
  });

  it("tells only the previous engineer when the ticket is left unassigned", () => {
    const events = assignmentEvents({
      ...base,
      previousEngineerId: "eng-1",
      engineerId: null,
    });
    expect(events.map((e) => e.type)).toEqual(["ticket.unassigned"]);
  });

  it("is silent when the assignee did not change", () => {
    expect(
      assignmentEvents({ ...base, previousEngineerId: "eng-1", engineerId: "eng-1" }),
    ).toEqual([]);
  });

  it("is silent for closed tickets", () => {
    for (const status of ["completed", "cancelled"] as TicketStatus[]) {
      expect(
        assignmentEvents({
          ...base,
          status,
          previousEngineerId: "eng-1",
          engineerId: "eng-2",
        }),
      ).toEqual([]);
    }
  });
});

describe("ticketUpdateEvents", () => {
  /** An office edit of eng-1's scheduled ticket that, as given, changes nothing. */
  const unchanged: TicketUpdate = {
    actorId: "office",
    ticketId: "t1",
    ticketNo: "BSS-2610-1001",
    clientName: "Anand Kumar",
    previousStatus: "scheduled",
    status: "scheduled",
    previousScheduledDate: "2026-10-12",
    scheduledDate: "2026-10-12",
    previousEngineerId: "eng-1",
    engineerId: "eng-1",
  };
  const edit = (overrides: Partial<TicketUpdate>) =>
    ticketUpdateEvents({ ...unchanged, ...overrides });
  const reasons = (events: NotificationEvent[]) =>
    events.map((e) => (e.type === "ticket.updated" ? e.reason : e.type));

  it("tells the holding engineer when the office moves the visit", () => {
    expect(edit({ scheduledDate: "2026-10-15" })).toEqual([
      {
        type: "ticket.updated",
        actorId: "office",
        engineerId: "eng-1",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        reason: "rescheduled",
        status: "scheduled",
        scheduledDate: "2026-10-15",
        stillAssigned: true,
      },
    ]);
  });

  it("counts a visit date set or cleared as a reschedule", () => {
    expect(
      reasons(edit({ previousStatus: "open", previousScheduledDate: null })),
    ).toEqual(["rescheduled"]);
    expect(reasons(edit({ status: "open", scheduledDate: null }))).toEqual(["rescheduled"]);
  });

  it("tells the holding engineer about a cancellation", () => {
    for (const previousStatus of ACTIVE_TICKET_STATUSES) {
      expect(reasons(edit({ previousStatus, status: "cancelled" }))).toEqual(["cancelled"]);
    }
  });

  it("tells the holding engineer when a closed ticket is reopened", () => {
    for (const previousStatus of ["completed", "cancelled"] as TicketStatus[]) {
      expect(reasons(edit({ previousStatus, status: "open" }))).toEqual(["reopened"]);
    }
    // Reopened with a new visit date: still "reopened", and the date travels.
    const [event] = edit({ previousStatus: "completed", scheduledDate: "2026-11-02" });
    expect(event).toMatchObject({ reason: "reopened", scheduledDate: "2026-11-02" });
  });

  it("reports any other office status change, including completing it", () => {
    expect(reasons(edit({ status: "in_progress" }))).toEqual(["status_changed"]);
    expect(reasons(edit({ previousStatus: "in_progress", status: "open" }))).toEqual([
      "status_changed",
    ]);
    expect(reasons(edit({ status: "completed" }))).toEqual(["status_changed"]);
  });

  it("still tells the previous engineer when closing the ticket also unassigns it", () => {
    for (const status of ["cancelled", "completed"] as TicketStatus[]) {
      const events = edit({ status, engineerId: null });
      expect(events).toEqual([
        expect.objectContaining({
          type: "ticket.updated",
          engineerId: "eng-1",
          status,
          stillAssigned: false,
        }),
      ]);
    }
    // Closed and handed to someone else for the record: only eng-1 needs to know.
    expect(edit({ status: "cancelled", engineerId: "eng-2" })).toEqual([
      expect.objectContaining({ engineerId: "eng-1", reason: "cancelled", stillAssigned: false }),
    ]);
  });

  it("leaves a change of hands on an open ticket to the assignment events", () => {
    expect(
      edit({ engineerId: "eng-2", scheduledDate: "2026-10-15", status: "in_progress" }).map(
        (e) => [e.type, "engineerId" in e && e.engineerId],
      ),
    ).toEqual([
      ["ticket.unassigned", "eng-1"],
      ["ticket.assigned", "eng-2"],
    ]);
  });

  it("is silent when nothing the engineer acts on changed", () => {
    expect(edit({})).toEqual([]);
  });

  it("is silent about record keeping on a ticket that stays closed", () => {
    expect(edit({ previousStatus: "completed", status: "cancelled" })).toEqual([]);
    expect(
      edit({ previousStatus: "completed", status: "completed", scheduledDate: "2026-09-01" }),
    ).toEqual([]);
    expect(
      edit({ previousStatus: "completed", status: "completed", engineerId: "eng-2" }),
    ).toEqual([]);
  });

  it("is silent when nobody held the ticket", () => {
    expect(
      edit({ previousEngineerId: null, engineerId: null, previousStatus: "open", status: "cancelled" }),
    ).toEqual([]);
  });

  it("goes only to the engineer, and never back to whoever made the change", () => {
    const [event] = edit({ scheduledDate: "2026-10-15" });
    const officeIds = ["office", "admin-2"];
    const supervisorIds = ["sup-1"];
    expect(
      resolveRecipients(audienceFor(event), { officeIds, supervisorIds, actorId: "office" }),
    ).toEqual(["eng-1"]);
    expect(
      resolveRecipients(audienceFor(event), { officeIds, supervisorIds, actorId: "eng-1" }),
    ).toEqual([]);
  });
});

describe("engineer worklist scopes", () => {
  it("defaults to the active scope for unknown or missing values", () => {
    expect(parseEngineerScope(undefined)).toBe("active");
    expect(parseEngineerScope("bogus")).toBe("active");
    expect(parseEngineerScope("constructor")).toBe("active");
    expect(parseEngineerScope("completed")).toBe("completed");
    expect(parseEngineerScope("all")).toBe("all");
  });

  it("covers active work, finished work and everything", () => {
    expect(ENGINEER_TICKET_SCOPES.active.statuses).toEqual(ACTIVE_TICKET_STATUSES);
    expect(ENGINEER_TICKET_SCOPES.completed.statuses).toEqual(["completed"]);
    expect(ENGINEER_TICKET_SCOPES.all.statuses).toBeNull();
  });

  it("lists pending visits soonest first and finished ones newest first", () => {
    expect(ENGINEER_TICKET_SCOPES.active).toMatchObject({
      sort: "scheduled_date",
      dir: "asc",
    });
    expect(ENGINEER_TICKET_SCOPES.completed).toMatchObject({
      sort: "service_date",
      dir: "desc",
    });
  });
});

describe("ticketCreatedEvent", () => {
  const raised = (role: "coordinator" | "supervisor" | "admin" | "superadmin") =>
    ticketCreatedEvent({
      actor: { id: "who-1", full_name: "Rahul", role },
      ticketId: "t1",
      ticketNo: "BSS-2612-1001",
      clientName: "Anand Kumar",
      ticketType: "adhoc",
      coordinatorIds: ["coord-1", "coord-2"],
    });

  it("announces the ticket to the client's coordinators and the supervisors", () => {
    expect(raised("coordinator")).toEqual({
      type: "ticket.created",
      actorId: "who-1",
      actorName: "Rahul",
      ticketId: "t1",
      ticketNo: "BSS-2612-1001",
      clientName: "Anand Kumar",
      ticketType: "adhoc",
      coordinatorIds: ["coord-1", "coord-2"],
      notifyOffice: true,
    });
  });

  it("tells the office only when someone outside it raised the ticket", () => {
    expect(raised("coordinator")).toMatchObject({ notifyOffice: true });
    expect(raised("supervisor")).toMatchObject({ notifyOffice: true });
    expect(raised("admin")).toMatchObject({ notifyOffice: false });
    expect(raised("superadmin")).toMatchObject({ notifyOffice: false });
  });

  it("reaches everyone but whoever raised it", () => {
    const event = ticketCreatedEvent({
      actor: { id: "coord-1", full_name: "Rahul", role: "coordinator" },
      ticketId: "t1",
      ticketNo: null,
      clientName: null,
      ticketType: "routine_6m",
      coordinatorIds: ["coord-1", "coord-2"],
    });
    expect(
      resolveRecipients(audienceFor(event), {
        officeIds: ["admin-1"],
        supervisorIds: ["sup-1"],
        actorId: "coord-1",
      }).sort(),
    ).toEqual(["admin-1", "coord-2", "sup-1"]);
  });
});

describe("ticketProgressChange", () => {
  const unchanged: TicketUpdate = {
    actorId: "sup-1",
    ticketId: "t1",
    ticketNo: "BSS-2610-1001",
    clientName: "Anand Kumar",
    previousStatus: "scheduled",
    status: "scheduled",
    previousScheduledDate: "2026-10-12",
    scheduledDate: "2026-10-12",
    previousEngineerId: "eng-1",
    engineerId: "eng-1",
  };
  const change = (overrides: Partial<TicketUpdate>) =>
    ticketProgressChange({ ...unchanged, ...overrides });

  it("is nothing when nothing the desk follows changed", () => {
    expect(change({})).toBeNull();
    // Clearing the visit date, or a move back to open, is not news.
    expect(change({ scheduledDate: null })).toBeNull();
    expect(change({ status: "open" })).toBeNull();
  });

  it("names a closed ticket's change first", () => {
    expect(change({ status: "cancelled", engineerId: "eng-2" })).toBe("cancelled");
    expect(change({ status: "completed", scheduledDate: "2026-10-20" })).toBe("completed");
  });

  it("reopens a closed ticket", () => {
    expect(change({ previousStatus: "completed", status: "open" })).toBe("reopened");
    expect(change({ previousStatus: "cancelled", status: "scheduled", engineerId: "eng-2" })).toBe(
      "reopened",
    );
  });

  it("is silent while a ticket stays closed — record keeping", () => {
    expect(change({ previousStatus: "completed", status: "completed", engineerId: "eng-2" })).toBeNull();
    expect(change({ previousStatus: "completed", status: "cancelled" })).toBeNull();
  });

  it("puts a new engineer before a new date", () => {
    expect(change({ engineerId: "eng-2", scheduledDate: "2026-10-15" })).toBe("assigned");
    expect(change({ previousEngineerId: null, engineerId: "eng-1" })).toBe("assigned");
  });

  it("announces work starting", () => {
    expect(change({ status: "in_progress" })).toBe("in_progress");
  });

  it("tells a first visit date from a moved one", () => {
    expect(change({ previousScheduledDate: null, scheduledDate: "2026-10-15" })).toBe("scheduled");
    expect(change({ scheduledDate: "2026-10-15" })).toBe("rescheduled");
  });

  describe("the engineer's findings", () => {
    const NONE: TicketFindings = { defectsFound: null, actionTaken: null };
    const findings = (before: TicketFindings, after: TicketFindings) => ({
      findings: { before, after },
    });

    it("announces them when first recorded, or changed — one notice for both fields", () => {
      expect(change(findings(NONE, { defectsFound: "Loose MC4 connector", actionTaken: null }))).toBe(
        "findings",
      );
      expect(change(findings(NONE, { defectsFound: "Loose MC4", actionTaken: "Re-crimped" }))).toBe(
        "findings",
      );
      expect(
        change(
          findings(
            { defectsFound: "Loose MC4", actionTaken: "Re-crimped" },
            { defectsFound: "Loose MC4", actionTaken: "Replaced the connector" },
          ),
        ),
      ).toBe("findings");
    });

    it("announces them on a closed ticket too — they are usually written after the visit", () => {
      expect(
        change({
          previousStatus: "completed",
          status: "completed",
          ...findings(NONE, { defectsFound: "Dust on panels", actionTaken: "Cleaned" }),
        }),
      ).toBe("findings");
    });

    it("is silent when they are saved unchanged (spacing aside), cleared, or not part of the change", () => {
      const recorded = { defectsFound: "Loose MC4", actionTaken: "Re-crimped" };
      expect(change(findings(recorded, { defectsFound: " Loose MC4 ", actionTaken: "Re-crimped" }))).toBeNull();
      expect(change(findings(recorded, NONE))).toBeNull();
      expect(change(findings(recorded, { defectsFound: "", actionTaken: "Re-crimped" }))).toBeNull();
      expect(change({ findings: undefined })).toBeNull();
    });

    it("gives way to a bigger change in the same save", () => {
      const found = findings(NONE, { defectsFound: "Loose MC4", actionTaken: null });
      expect(change({ status: "completed", ...found })).toBe("completed");
      expect(change({ engineerId: "eng-2", ...found })).toBe("assigned");
      expect(change({ scheduledDate: "2026-10-15", ...found })).toBe("rescheduled");
    });
  });
});

describe("ticketProgressEvents", () => {
  const base = {
    actorId: "sup-1",
    actorName: "Shyam",
    ticketId: "t1",
    ticketNo: "BSS-2610-1001",
    clientName: "Anand Kumar",
    previousStatus: "open" as TicketStatus,
    status: "scheduled" as TicketStatus,
    previousScheduledDate: null,
    scheduledDate: "2026-10-15",
    previousEngineerId: null,
    engineerId: "eng-1",
    coordinatorIds: ["coord-1"],
    engineerName: "Suresh",
  };

  it("tells the supervisors and the client's coordinators what moved", () => {
    expect(ticketProgressEvents(base)).toEqual([
      {
        type: "ticket.progress",
        actorId: "sup-1",
        actorName: "Shyam",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        coordinatorIds: ["coord-1"],
        change: "assigned",
        engineerName: "Suresh",
        scheduledDate: "2026-10-15",
      },
    ]);
  });

  it("covers an engineer's own field moves too", () => {
    const [started] = ticketProgressEvents({
      ...base,
      actorId: "eng-1",
      actorName: "Suresh",
      previousStatus: "scheduled",
      status: "in_progress",
      previousScheduledDate: "2026-10-15",
      previousEngineerId: "eng-1",
    });
    expect(started).toMatchObject({ change: "in_progress", actorId: "eng-1" });
  });

  it("sends nothing when nothing changed", () => {
    expect(
      ticketProgressEvents({
        ...base,
        previousStatus: "scheduled",
        previousScheduledDate: "2026-10-15",
        previousEngineerId: "eng-1",
      }),
    ).toEqual([]);
  });

  it("never reaches the office or the engineer, only the desk and the sale", () => {
    const [event] = ticketProgressEvents(base);
    expect(
      resolveRecipients(audienceFor(event), {
        officeIds: ["admin-1"],
        supervisorIds: ["sup-1", "sup-2"],
        actorId: "sup-1",
      }).sort(),
    ).toEqual(["coord-1", "sup-2"]);
  });
});
