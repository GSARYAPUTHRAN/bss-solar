import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationEvent } from "@/lib/domain/notifications";
import type { EngineerTicketRow, Profile, TicketStatus } from "@/lib/types";
import type { TicketSummary } from "@/server/data/tickets.repository";

// redirect() throws in Next; emulate that so the target can be asserted.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(),
  requireTicketManager: vi.fn(),
  requireTicketRaiser: vi.fn(),
  requireTicketRole: vi.fn(),
}));
vi.mock("@/server/notifications", () => ({ notify: vi.fn() }));
vi.mock("@/server/data", () => ({
  profilesRepository: { byId: vi.fn() },
  ticketsRepository: {
    summary: vi.fn(),
    findings: vi.fn(),
    engineerTicket: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    setStatus: vi.fn(),
    remove: vi.fn(),
    projectOptions: vi.fn(),
    coordinatorIdsFor: vi.fn(),
  },
}));

import { revalidatePath } from "next/cache";
import {
  requireAdmin,
  requireTicketManager,
  requireTicketRaiser,
  requireTicketRole,
} from "@/lib/auth";
import { notify } from "@/server/notifications";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { createTicket, deleteTicket, setTicketStatus, updateTicket } from "./actions";

const tickets = vi.mocked(ticketsRepository);

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" } as Profile;
const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam" } as Profile;
const COORDINATOR = { id: "coord-1", role: "coordinator", full_name: "Rahul" } as Profile;
const ENGINEER = {
  id: "eng-1",
  role: "service_engineer",
  full_name: "Suresh",
} as Profile;

function summary(overrides: Partial<TicketSummary> = {}): TicketSummary {
  return {
    id: "t1",
    ticket_no: "BSS-2610-1001",
    status: "scheduled",
    scheduled_date: "2026-10-12",
    client_name: "Anand Kumar",
    assigned_to: "eng-1",
    assignee_name: "Suresh",
    project_id: "p1",
    ...overrides,
  };
}

/** Events of one type, across notify() calls. */
function announcedOf(type: NotificationEvent["type"]) {
  return announced().filter((event) => event.type === type);
}

/** The service sheet as the office submits it, unchanged unless overridden. */
function sheet(fields: Record<string, string> = {}): FormData {
  const fd = new FormData();
  const values = {
    id: "t1",
    status: "scheduled",
    assigned_to: "eng-1",
    scheduled_date: "2026-10-12",
    ...fields,
  };
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
}

/** Every event the action announced, across notify() calls. */
function announced() {
  return vi.mocked(notify).mock.calls.flat();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN);
  vi.mocked(requireTicketManager).mockResolvedValue(ADMIN);
  vi.mocked(requireTicketRaiser).mockResolvedValue(ADMIN);
  vi.mocked(profilesRepository.byId).mockResolvedValue({
    id: "eng-2",
    role: "service_engineer",
    roles: ["service_engineer"],
    full_name: "Anil",
  } as Profile);
  tickets.summary.mockResolvedValue(summary());
  tickets.findings.mockResolvedValue({ defectsFound: null, actionTaken: null });
  tickets.create.mockResolvedValue({ id: "t9", error: null });
  tickets.update.mockResolvedValue({ error: null });
  tickets.setStatus.mockResolvedValue({ error: null });
  tickets.projectOptions.mockResolvedValue([
    { id: "p1", client_name: "Anand Kumar", plant_capacity: "3kW", cancellation: null },
  ]);
  tickets.coordinatorIdsFor.mockResolvedValue(["coord-1", "coord-2"]);
});

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

describe("createTicket — a coordinator's request for their client", () => {
  beforeEach(() => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(COORDINATOR);
    tickets.summary.mockResolvedValue(
      summary({ id: "t9", ticket_no: "BSS-2612-1009", status: "open", assigned_to: null, assignee_name: null }),
    );
  });

  const request = (fields: Record<string, string> = {}) =>
    createTicket(
      form({
        project_id: "p1",
        ticket_type: "adhoc",
        nature_of_complaint: "Inverter shows a grid fault",
        // Whatever else is posted is ignored: a request carries no engineer or date.
        assigned_to: "eng-1",
        scheduled_date: "2026-12-20",
        ...fields,
      }),
    );

  it("raises it open and unassigned, in their name, with only the project, type and complaint", async () => {
    await expect(request()).rejects.toThrow(
      "REDIRECT:/tickets/t9?flash=Ticket%20raised.%20The%20service%20desk%20will%20assign%20an%20engineer.",
    );
    expect(tickets.create).toHaveBeenCalledExactlyOnceWith({
      project_id: "p1",
      ticket_type: "adhoc",
      status: "open",
      assigned_to: null,
      scheduled_date: null,
      nature_of_complaint: "Inverter shows a grid fault",
      created_by: "coord-1",
    });
    expect(profilesRepository.byId).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/projects/p1");
  });

  it("tells the office, the supervisors and the sale's coordinators — not an engineer", async () => {
    await expect(request()).rejects.toThrow(/flash=/);
    expect(tickets.coordinatorIdsFor).toHaveBeenCalledWith("p1");
    expect(announced()).toEqual([
      {
        type: "ticket.created",
        actorId: "coord-1",
        actorName: "Rahul",
        ticketId: "t9",
        ticketNo: "BSS-2612-1009",
        clientName: "Anand Kumar",
        ticketType: "adhoc",
        coordinatorIds: ["coord-1", "coord-2"],
        notifyOffice: true,
      },
    ]);
  });

  it.each([
    [{ project_id: "" }, "Choose the client this ticket is for."],
    [{ nature_of_complaint: "  " }, "Describe the complaint, or what the visit is for."],
    [{ project_id: "p-other" }, "You can only raise a ticket for one of your own clients."],
  ])("refuses %j before writing anything", async (fields, message) => {
    await expect(request(fields)).rejects.toThrow(encodeURIComponent(message));
    expect(tickets.create).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("falls back to an ad-hoc request for an unknown type", async () => {
    await expect(request({ ticket_type: "warranty" })).rejects.toThrow(/flash=/);
    expect(tickets.create).toHaveBeenCalledWith(expect.objectContaining({ ticket_type: "adhoc" }));
  });

  it("shows the database's refusal on the form", async () => {
    tickets.create.mockResolvedValue({ id: null, error: "permission denied" });
    await expect(request()).rejects.toThrow(
      "REDIRECT:/tickets/new?project_id=p1&error=permission%20denied",
    );
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("createTicket — the service desk (office and supervisors)", () => {
  const raise = (fields: Record<string, string> = {}) =>
    createTicket(
      form({
        project_id: "p1",
        ticket_type: "routine_6m",
        assigned_to: "eng-2",
        scheduled_date: "2026-12-20",
        nature_of_complaint: "6-month check",
        ...fields,
      }),
    );

  beforeEach(() => {
    tickets.summary.mockResolvedValue(
      summary({ id: "t9", ticket_no: "BSS-2612-1009", assigned_to: "eng-2", assignee_name: "Anil" }),
    );
  });

  it("a supervisor raises it assigned and scheduled, like the office", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    await expect(raise()).rejects.toThrow(
      "REDIRECT:/tickets/t9?flash=Ticket%20created%20and%20assigned.",
    );
    expect(tickets.create).toHaveBeenCalledExactlyOnceWith({
      project_id: "p1",
      ticket_type: "routine_6m",
      status: "scheduled",
      assigned_to: "eng-2",
      scheduled_date: "2026-12-20",
      nature_of_complaint: "6-month check",
      created_by: "sup-1",
    });
    // The engineer hears it is theirs; the office (outside it) and the sale hear it was raised.
    expect(announced().map((e) => e.type)).toEqual(["ticket.assigned", "ticket.created"]);
    expect(announcedOf("ticket.created")).toEqual([
      expect.objectContaining({ notifyOffice: true, coordinatorIds: ["coord-1", "coord-2"] }),
    ]);
  });

  it("the office raising it does not tell the office", async () => {
    await expect(raise()).rejects.toThrow(/flash=/);
    expect(announcedOf("ticket.created")).toEqual([
      expect.objectContaining({ actorId: "admin-1", notifyOffice: false }),
    ]);
  });

  it("still needs a service engineer", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    await expect(raise({ assigned_to: "" })).rejects.toThrow(
      encodeURIComponent("Choose the service engineer who will handle this ticket."),
    );
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "c",
      role: "coordinator",
      roles: ["coordinator"],
    } as Profile);
    await expect(raise({ assigned_to: "c" })).rejects.toThrow(
      encodeURIComponent("Tickets can only be assigned to a service engineer."),
    );
    // Working as an engineer is not enough: it is the roles held that count.
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "c",
      role: "service_engineer",
      roles: ["coordinator"],
    } as Profile);
    await expect(raise({ assigned_to: "c" })).rejects.toThrow(
      encodeURIComponent("Tickets can only be assigned to a service engineer."),
    );
    expect(tickets.create).not.toHaveBeenCalled();
  });

  it("assigns a member who also coordinates, while they work as a coordinator", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "eng-2",
      role: "coordinator",
      roles: ["coordinator", "service_engineer"],
      full_name: "Faisal",
    } as Profile);
    await expect(raise({ assigned_to: "eng-2" })).rejects.toThrow(/^REDIRECT:/);
    expect(tickets.create).toHaveBeenCalled();
  });
});

describe("updateTicket — the service desk", () => {
  it("is for the office and supervisors only: a refused guard saves nothing", async () => {
    vi.mocked(requireTicketManager).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(updateTicket(sheet({}))).rejects.toThrow("REDIRECT:/work-orders");
    expect(tickets.update).not.toHaveBeenCalled();
  });

  it("a supervisor's reassignment tells both engineers, the other supervisors and the sale", async () => {
    vi.mocked(requireTicketManager).mockResolvedValue(SUPERVISOR);
    await expect(updateTicket(sheet({ assigned_to: "eng-2" }))).rejects.toThrow(/flash=/);
    expect(announced().map((e) => e.type)).toEqual([
      "ticket.unassigned",
      "ticket.assigned",
      "ticket.progress",
    ]);
    expect(announcedOf("ticket.progress")).toEqual([
      {
        type: "ticket.progress",
        actorId: "sup-1",
        actorName: "Shyam",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        coordinatorIds: ["coord-1", "coord-2"],
        change: "assigned",
        engineerName: "Anil",
        scheduledDate: "2026-10-12",
      },
    ]);
  });

  it("looks the sale's coordinators up only when there is news for them", async () => {
    await expect(
      updateTicket(sheet({ nature_of_complaint: "Inverter shows a fault light", sys_make: "X" })),
    ).rejects.toThrow(/flash=/);
    expect(tickets.coordinatorIdsFor).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });
});

describe("updateTicket — the engineer's findings", () => {
  const FINDINGS = {
    type: "ticket.progress",
    actorId: "admin-1",
    actorName: "BSS Office",
    ticketId: "t1",
    ticketNo: "BSS-2610-1001",
    clientName: "Anand Kumar",
    coordinatorIds: ["coord-1", "coord-2"],
    change: "findings",
    engineerName: "Suresh",
    scheduledDate: "2026-10-12",
  };

  it("tells the supervisors and the client's coordinators when they are first recorded — once per save", async () => {
    await expect(
      updateTicket(
        sheet({ defects_found: "Loose MC4 connector", action_taken: "Re-crimped and tightened" }),
      ),
    ).rejects.toThrow(/flash=/);
    expect(announced()).toEqual([FINDINGS]);
  });

  it("and when they change, on a completed ticket too", async () => {
    tickets.summary.mockResolvedValue(summary({ status: "completed" }));
    tickets.findings.mockResolvedValue({
      defectsFound: "Loose MC4 connector",
      actionTaken: null,
    });
    await expect(
      updateTicket(
        sheet({
          status: "completed",
          defects_found: "Loose MC4 connector",
          action_taken: "Re-crimped",
        }),
      ),
    ).rejects.toThrow(/flash=/);
    expect(announcedOf("ticket.progress")).toEqual([FINDINGS]);
  });

  it("says nothing when they are saved unchanged, or cleared", async () => {
    tickets.findings.mockResolvedValue({ defectsFound: "Loose MC4 connector", actionTaken: "Re-crimped" });
    await expect(
      updateTicket(
        sheet({ defects_found: " Loose MC4 connector ", action_taken: "Re-crimped" }),
      ),
    ).rejects.toThrow(/flash=/);
    await expect(updateTicket(sheet({ defects_found: "", action_taken: "" }))).rejects.toThrow(
      /flash=/,
    );
    expect(announced()).toEqual([]);
  });

  it("a bigger change in the same save is the one told", async () => {
    await expect(
      updateTicket(
        sheet({ status: "completed", service_date: "2026-10-12", defects_found: "Dust on panels" }),
      ),
    ).rejects.toThrow(/flash=/);
    expect(announcedOf("ticket.progress").map((e) => e.type === "ticket.progress" && e.change)).toEqual([
      "completed",
    ]);
  });

  it("tells nothing of them when the sheet as it was could not be read", async () => {
    tickets.findings.mockResolvedValue(null);
    await expect(updateTicket(sheet({ defects_found: "Loose MC4 connector" }))).rejects.toThrow(
      /flash=/,
    );
    expect(announced()).toEqual([]);
  });
});

describe("updateTicket — telling the engineer who holds it", () => {
  async function save(fields: Record<string, string>) {
    await expect(updateTicket(sheet(fields))).rejects.toThrow(/^REDIRECT:\/tickets\/t1\?flash=/);
  }

  it("tells the engineer when the office moves the visit", async () => {
    await save({ scheduled_date: "2026-10-15" });
    expect(announcedOf("ticket.updated")).toEqual([
      {
        type: "ticket.updated",
        actorId: "admin-1",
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
    // …and the desk and the sale hear the visit moved.
    expect(announcedOf("ticket.progress")).toEqual([
      expect.objectContaining({ change: "rescheduled", engineerName: "Suresh" }),
    ]);
  });

  it("tells the engineer when the office cancels and unassigns the ticket", async () => {
    await save({ status: "cancelled", assigned_to: "" });
    expect(announcedOf("ticket.updated")).toEqual([
      expect.objectContaining({
        type: "ticket.updated",
        engineerId: "eng-1",
        reason: "cancelled",
        stillAssigned: false,
      }),
    ]);
  });

  it("tells the engineer when the office reopens their completed ticket", async () => {
    tickets.summary.mockResolvedValue(summary({ status: "completed" }));
    await save({ status: "open" });
    expect(announcedOf("ticket.updated")).toEqual([
      expect.objectContaining({ engineerId: "eng-1", reason: "reopened", status: "open" }),
    ]);
    expect(announcedOf("ticket.progress")).toEqual([
      expect.objectContaining({ change: "reopened" }),
    ]);
  });

  it("still announces a change of hands as unassigned + assigned", async () => {
    await save({ assigned_to: "eng-2" });
    expect(
      announced()
        .filter((e) => e.type !== "ticket.progress")
        .map((e) => [e.type, "engineerId" in e && e.engineerId]),
    ).toEqual([
      ["ticket.unassigned", "eng-1"],
      ["ticket.assigned", "eng-2"],
    ]);
  });

  it("says nothing when only the service sheet's details changed", async () => {
    await save({ battery_voltage: "12.6", amc_charge: "1500" });
    expect(tickets.update).toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });

  it("does not tell the engineer of the findings they found (the desk and the sale hear)", async () => {
    await save({ defects_found: "Loose MC4 connector" });
    expect(announcedOf("ticket.updated")).toEqual([]);
    expect(announced().map((e) => e.type)).toEqual(["ticket.progress"]);
  });
});

describe("setTicketStatus", () => {
  it("an office status change tells the engineer holding the ticket", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ADMIN);
    expect(await setTicketStatus("t1", "cancelled")).toEqual({ ok: true, data: undefined });
    expect(announcedOf("ticket.updated")).toEqual([
      {
        type: "ticket.updated",
        actorId: "admin-1",
        engineerId: "eng-1",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        reason: "cancelled",
        status: "cancelled",
        scheduledDate: "2026-10-12",
        stillAssigned: true,
      },
    ]);
  });

  it.each<[TicketStatus, TicketStatus, string]>([
    ["completed", "scheduled", "reopened"],
    ["scheduled", "in_progress", "status_changed"],
  ])("an office move %s → %s is announced as %s", async (from, to, reason) => {
    vi.mocked(requireTicketRole).mockResolvedValue(ADMIN);
    tickets.summary.mockResolvedValue(summary({ status: from }));
    await setTicketStatus("t1", to);
    expect(announcedOf("ticket.updated")).toEqual([
      expect.objectContaining({ engineerId: "eng-1", reason }),
    ]);
  });

  it("an office change to an unassigned ticket tells no engineer — only the desk and the sale", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ADMIN);
    tickets.summary.mockResolvedValue(
      summary({ status: "open", assigned_to: null, assignee_name: null }),
    );
    await setTicketStatus("t1", "cancelled");
    expect(announced()).toEqual([
      expect.objectContaining({
        type: "ticket.progress",
        change: "cancelled",
        coordinatorIds: ["coord-1", "coord-2"],
      }),
    ]);
  });

  it("a supervisor moves any ticket, like the office", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(SUPERVISOR);
    tickets.summary.mockResolvedValue(summary({ status: "completed" }));
    expect(await setTicketStatus("t1", "scheduled")).toEqual({ ok: true, data: undefined });
    expect(tickets.setStatus).toHaveBeenCalledWith("t1", "scheduled");
    expect(announced().map((e) => e.type)).toEqual(["ticket.updated", "ticket.progress"]);
  });

  it("a coordinator cannot move a ticket, even their client's", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(COORDINATOR);
    expect(await setTicketStatus("t1", "cancelled")).toEqual({
      ok: false,
      error: "Only service engineers, supervisors and the office can update tickets.",
    });
    expect(tickets.setStatus).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("an engineer's field move tells the office, and the desk and the sale how it moved", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ENGINEER);
    tickets.engineerTicket.mockResolvedValue({
      id: "t1",
      ticket_no: "BSS-2610-1001",
      status: "scheduled",
      scheduled_date: "2026-10-12",
      client_name: "Anand Kumar",
      project_id: "p1",
    } as EngineerTicketRow);
    await setTicketStatus("t1", "in_progress");
    expect(announced()).toEqual([
      expect.objectContaining({ type: "ticket.status_changed", actorId: "eng-1" }),
      {
        type: "ticket.progress",
        actorId: "eng-1",
        actorName: "Suresh",
        ticketId: "t1",
        ticketNo: "BSS-2610-1001",
        clientName: "Anand Kumar",
        coordinatorIds: ["coord-1", "coord-2"],
        change: "in_progress",
        engineerName: "Suresh",
        scheduledDate: "2026-10-12",
      },
    ]);
    expect(tickets.coordinatorIdsFor).toHaveBeenCalledWith("p1");
  });
});

describe("deleteTicket", () => {
  const revalidated = () => vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
  const remove = vi.mocked(ticketsRepository.remove);

  function body(id = "t1"): FormData {
    const fd = new FormData();
    fd.set("id", id);
    return fd;
  }

  beforeEach(() => {
    remove.mockResolvedValue({ projectId: "p1", error: null });
  });

  it("is office-only: a refused guard deletes nothing", async () => {
    vi.mocked(requireAdmin).mockRejectedValue(new Error("REDIRECT:/tickets"));
    await expect(deleteTicket(body())).rejects.toThrow("REDIRECT:/tickets");
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([
    ["an admin", ADMIN],
    ["the Super Admin", { ...ADMIN, role: "superadmin" } as Profile],
  ])("lets %s delete a ticket", async (_who, profile) => {
    vi.mocked(requireAdmin).mockResolvedValue(profile);
    await expect(deleteTicket(body())).rejects.toThrow("REDIRECT:/tickets?flash=Ticket%20deleted.");
    expect(remove).toHaveBeenCalledWith("t1");
  });

  it("refreshes the tickets, the ticket's project and the dashboard", async () => {
    await expect(deleteTicket(body())).rejects.toThrow(/flash=/);
    expect(revalidated()).toEqual(expect.arrayContaining(["/tickets", "/projects/p1", "/"]));
  });

  it("refreshes no project for a ticket that had none", async () => {
    remove.mockResolvedValue({ projectId: null, error: null });
    await expect(deleteTicket(body())).rejects.toThrow(/flash=/);
    expect(revalidated().filter((path) => path.startsWith("/projects"))).toEqual([]);
    expect(revalidated()).toEqual(expect.arrayContaining(["/tickets", "/"]));
  });

  it("says so when the ticket was already deleted, on the list (it has no page)", async () => {
    remove.mockResolvedValue({ projectId: null, error: "That ticket was already deleted." });
    await expect(deleteTicket(body())).rejects.toThrow(
      "REDIRECT:/tickets?flash=That%20ticket%20was%20already%20deleted.&flashType=error",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("shows any other refusal on the ticket's page", async () => {
    remove.mockResolvedValue({ projectId: null, error: "permission denied" });
    await expect(deleteTicket(body())).rejects.toThrow(
      "REDIRECT:/tickets/t1?error=permission%20denied",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
