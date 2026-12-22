import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationEvent } from "@/lib/domain/notifications";
import type { EngineerTicketRow, Profile, SiteOption, TicketStatus } from "@/lib/types";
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
  equipmentRepository: { brands: vi.fn() },
  servicePlantsRepository: { create: vi.fn() },
  ticketsRepository: {
    siteCard: vi.fn(),
    summary: vi.fn(),
    findings: vi.fn(),
    engineerTicket: vi.fn(),
    create: vi.fn(),
    byRequestId: vi.fn(),
    approveRequest: vi.fn(),
    rejectRequest: vi.fn(),
    update: vi.fn(),
    assign: vi.fn(),
    setStatus: vi.fn(),
    remove: vi.fn(),
    siteOption: vi.fn(),
    sitesWithConsumerKey: vi.fn(),
    moveToSite: vi.fn(),
    coordinatorIdsFor: vi.fn(),
    fillSiteEquipment: vi.fn(),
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
import {
  equipmentRepository,
  profilesRepository,
  servicePlantsRepository,
  ticketsRepository,
} from "@/server/data";
import {
  approveRequest,
  assignTicket,
  deleteTicket,
  loadPickedSite,
  moveTicket,
  recordSiteBrands,
  rejectRequest,
  requestTicket,
  setTicketStatus,
  submitTicket,
  updateTicket,
} from "./actions";
import { OWN_REQUEST } from "@/lib/domain/ticket-approval";
import { BRANDS_NOT_YOURS, BRANDS_REQUIRED } from "@/lib/domain/ticket-site";

const tickets = vi.mocked(ticketsRepository);
const plants = vi.mocked(servicePlantsRepository);

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: "9847012345",
    address: "Kowdiar, Thiruvananthapuram",
    consumer_number: "1145600012345",
    kseb_section: "Kowdiar",
    plant_capacity: "3kW",
    cancellation: null,
    open_tickets: 0,
    open_ticket_no: null,
    ...overrides,
  };
}

/** What each viewer may raise a ticket for (the view scopes it by role). */
const ANAND = site();
const BABU = site({
  kind: "service_plant",
  id: "sp1",
  client_name: "Babu Raj",
  client_phone: "9847098765",
  consumer_number: "11456 7890-1234",
  plant_capacity: "5kW",
});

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
    service_plant_id: null,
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
  tickets.byRequestId.mockResolvedValue(null);
  tickets.update.mockResolvedValue({ error: null });
  tickets.assign.mockResolvedValue({ error: null });
  tickets.setStatus.mockResolvedValue({ error: null });
  tickets.siteOption.mockImplementation(
    async (ref) => [ANAND, BABU].find((s) => s.kind === ref.kind && s.id === ref.id) ?? null,
  );
  tickets.sitesWithConsumerKey.mockResolvedValue([]);
  tickets.moveToSite.mockResolvedValue({ error: null });
  tickets.coordinatorIdsFor.mockResolvedValue(["coord-1", "coord-2"]);
  plants.create.mockResolvedValue({ id: "sp9", error: null });
  vi.mocked(equipmentRepository.brands).mockResolvedValue([]);
});

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

/** Where a request sent goes: its page, saying it waits for approval. */
const SENT = `REDIRECT:/tickets/t9?flash=${encodeURIComponent(
  "Request sent. A supervisor will approve it before an engineer is assigned.",
)}`;

describe("requestTicket — a coordinator's request for their client", () => {
  beforeEach(() => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(COORDINATOR);
    tickets.summary.mockResolvedValue(
      summary({ id: "t9", ticket_no: "BSS-2612-1009", status: "open", assigned_to: null, assignee_name: null }),
    );
  });

  const request = (fields: Record<string, string> = {}) =>
    requestTicket(
      null,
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
      SENT,
    );
    expect(tickets.create).toHaveBeenCalledExactlyOnceWith({
      project_id: "p1",
      service_plant_id: null,
      ticket_type: "adhoc",
      status: "open",
      assigned_to: null,
      scheduled_date: null,
      nature_of_complaint: "Inverter shows a grid fault",
      created_by: "coord-1",
    });
    expect(profilesRepository.byId).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/projects/p1");
    // One lookup of that project among their own sites — not the whole list.
    expect(tickets.siteOption).toHaveBeenCalledExactlyOnceWith({ kind: "project", id: "p1" });
  });

  it("tells the office, the supervisors and the sale's coordinators — not an engineer", async () => {
    await expect(request()).rejects.toThrow(/flash=/);
    expect(tickets.coordinatorIdsFor).toHaveBeenCalledWith("p1");
    expect(announced()).toEqual([
      {
        type: "ticket.requested",
        actorId: "coord-1",
        actorName: "Rahul",
        ticketId: "t9",
        ticketNo: "BSS-2612-1009",
        clientName: "Anand Kumar",
        ticketType: "adhoc",
        coordinatorIds: ["coord-1", "coord-2"],
      },
    ]);
  });

  it.each([
    [{ project_id: "" }, "Choose the client this ticket is for."],
    [{ nature_of_complaint: "  " }, "Describe the complaint, or what the visit is for."],
    [{ project_id: "p-other" }, "You can only raise a ticket for one of your own clients."],
  ])("refuses %j before writing anything", async (fields, message) => {
    await expect(request(fields)).resolves.toEqual({ ok: false, error: message });
    expect(tickets.create).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    [{ project_id: "", service_plant_id: "sp1" }],
    [{ service_plant_id: "sp1" }],
    [{ project_id: "", new_plant: "1", client_name: "Babu Raj" }],
  ])("refuses a service-only plant, which is the service desk's (%j)", async (fields) => {
    await expect(request(fields)).resolves.toEqual({ ok: false, error: "Only the service desk can raise a ticket for a service-only plant." });
    expect(tickets.create).not.toHaveBeenCalled();
    expect(plants.create).not.toHaveBeenCalled();
  });

  it("falls back to an ad-hoc request for an unknown type", async () => {
    await expect(request({ ticket_type: "warranty" })).rejects.toThrow(/flash=/);
    expect(tickets.create).toHaveBeenCalledWith(expect.objectContaining({ ticket_type: "adhoc" }));
  });

  it("shows the database's refusal on the form", async () => {
    tickets.create.mockResolvedValue({ id: null, error: "permission denied" });
    await expect(request()).resolves.toEqual({ ok: false, error: "permission denied" });
    expect(notify).not.toHaveBeenCalled();
  });

  describe("sent twice", () => {
    const REQUEST_ID = "6f1c2f0e-6f43-4f0f-9a57-3a4f6d9b1c11";
    const FIRST = {
      id: "t9",
      ticket_no: "BSS-2612-1009",
      project_id: "p1",
      ticket_type: "adhoc" as const,
      nature_of_complaint: "Inverter shows a grid fault",
    };

    it("carries the form's id to the ticket", async () => {
      await expect(request({ request_id: REQUEST_ID })).rejects.toThrow(SENT);
      expect(tickets.create).toHaveBeenCalledWith(
        expect.objectContaining({ request_id: REQUEST_ID }),
      );
    });

    it("answers the second send with the first one's ticket: nothing raised or told again", async () => {
      tickets.byRequestId.mockResolvedValue(FIRST);
      await expect(request({ request_id: REQUEST_ID })).rejects.toThrow(SENT);
      expect(tickets.create).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    });

    it("and so does one that lands while the first is still on its way", async () => {
      tickets.byRequestId.mockResolvedValueOnce(null).mockResolvedValue(FIRST);
      tickets.create.mockResolvedValue({ id: null, error: "duplicate key value" });
      await expect(request({ request_id: REQUEST_ID })).rejects.toThrow(SENT);
      expect(notify).not.toHaveBeenCalled();
    });

    it("refuses the same form sent again with another complaint", async () => {
      tickets.byRequestId.mockResolvedValue({ ...FIRST, nature_of_complaint: "Panel cracked" });
      await expect(request({ request_id: REQUEST_ID })).resolves.toEqual({
        ok: false,
        error:
          "This form was already sent as BSS-2612-1009. Open it in Service Tickets, or start a new request.",
      });
      expect(tickets.create).not.toHaveBeenCalled();
    });

    it("refuses an id that is not one", async () => {
      await expect(request({ request_id: "1; drop" })).resolves.toMatchObject({ ok: false });
      expect(tickets.create).not.toHaveBeenCalled();
    });
  });

  it("is not for the service desk, whose tickets need an engineer", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    await expect(request()).resolves.toMatchObject({ ok: false });
    expect(tickets.create).not.toHaveBeenCalled();
  });
});

describe("deciding a coordinator's request", () => {
  const REQUEST = summary({
    status: "open",
    scheduled_date: null,
    assigned_to: null,
    assignee_name: null,
    approval: "pending",
    created_by: "coord-1",
  });

  beforeEach(() => {
    vi.mocked(requireTicketManager).mockResolvedValue(SUPERVISOR);
    tickets.summary.mockResolvedValue(REQUEST);
    tickets.coordinatorIdsFor.mockResolvedValue(["coord-2"]);
    tickets.approveRequest.mockResolvedValue({ error: null });
    tickets.rejectRequest.mockResolvedValue({ error: null });
  });

  it("approves with who will go and when: the engineer and the coordinators are told", async () => {
    await expect(
      approveRequest(null, form({ id: "t1", assigned_to: "eng-2", scheduled_date: "2026-12-28" })),
    ).resolves.toEqual({
      ok: true,
      data: { message: "BSS-2610-1001 approved and assigned to Anil." },
    });
    expect(tickets.approveRequest).toHaveBeenCalledExactlyOnceWith("t1", {
      assignedTo: "eng-2",
      scheduledDate: "2026-12-28",
      wasRejected: false,
    });
    expect(announcedOf("ticket.assigned")).toEqual([
      expect.objectContaining({ engineerId: "eng-2" }),
    ]);
    // Whoever raised it is told even if they are off the sale now.
    expect(announcedOf("ticket.request_approved")).toEqual([
      expect.objectContaining({ coordinatorIds: ["coord-1", "coord-2"], engineerName: "Anil" }),
    ]);
    const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
    expect(paths).toEqual(expect.arrayContaining(["/", "/tickets", "/tickets/t1", "/projects/p1"]));
  });

  it("approves with both left for later, telling no engineer", async () => {
    const answer = await approveRequest(null, form({ id: "t1", assigned_to: "later" }));
    expect(answer).toMatchObject({ ok: true });
    expect(tickets.approveRequest).toHaveBeenCalledWith("t1", {
      assignedTo: null,
      scheduledDate: null,
      wasRejected: false,
    });
    expect(profilesRepository.byId).not.toHaveBeenCalled();
    expect(announced().map((e) => e.type)).toEqual(["ticket.request_approved"]);
  });

  it("says a rejected one was seen as rejected when it is approved after all", async () => {
    tickets.summary.mockResolvedValue({ ...REQUEST, approval: "rejected", status: "cancelled" });
    await approveRequest(null, form({ id: "t1", was_rejected: "1" }));
    expect(tickets.approveRequest).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ wasRejected: true }),
    );
  });

  it.each([
    [{ scheduled_date: "28/12/2026" }, "Choose a valid visit date."],
    [{ id: "" }, "This request no longer exists."],
  ])("refuses to approve %j", async (fields, error) => {
    await expect(approveRequest(null, form({ id: "t1", ...fields }))).resolves.toEqual({
      ok: false,
      error,
    });
    expect(tickets.approveRequest).not.toHaveBeenCalled();
  });

  it("refuses someone who does not take service jobs", async () => {
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "c",
      role: "coordinator",
      roles: ["coordinator"],
    } as Profile);
    await expect(
      approveRequest(null, form({ id: "t1", assigned_to: "c" })),
    ).resolves.toMatchObject({ ok: false });
    expect(tickets.approveRequest).not.toHaveBeenCalled();
  });

  it("rejects with the reason, trimmed, and tells the coordinators", async () => {
    await expect(
      rejectRequest(null, form({ id: "t1", reason: "  The plant is working.\r\nI called.  " })),
    ).resolves.toEqual({
      ok: true,
      data: { message: "BSS-2610-1001 rejected. The coordinator will see the reason." },
    });
    expect(tickets.rejectRequest).toHaveBeenCalledExactlyOnceWith(
      "t1",
      "The plant is working.\nI called.",
    );
    expect(announced()).toEqual([
      expect.objectContaining({
        type: "ticket.request_rejected",
        coordinatorIds: ["coord-1", "coord-2"],
        reason: "The plant is working.\nI called.",
      }),
    ]);
  });

  it.each([["  "], ["x".repeat(501)]])("refuses a reason that is empty or too long", async (reason) => {
    await expect(rejectRequest(null, form({ id: "t1", reason }))).resolves.toMatchObject({
      ok: false,
    });
    expect(tickets.rejectRequest).not.toHaveBeenCalled();
  });

  it("passes on that someone else decided it first, and tells nobody", async () => {
    const error = "This request was already approved by Sobha.";
    tickets.approveRequest.mockResolvedValue({ error });
    tickets.rejectRequest.mockResolvedValue({ error });
    await expect(approveRequest(null, form({ id: "t1" }))).resolves.toEqual({ ok: false, error });
    await expect(rejectRequest(null, form({ id: "t1", reason: "No" }))).resolves.toEqual({
      ok: false,
      error,
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a supervisor cannot decide a request they raised as a coordinator; the office can", async () => {
    tickets.summary.mockResolvedValue({ ...REQUEST, created_by: "sup-1" });
    await expect(approveRequest(null, form({ id: "t1" }))).resolves.toEqual({
      ok: false,
      error: OWN_REQUEST,
    });
    await expect(rejectRequest(null, form({ id: "t1", reason: "No" }))).resolves.toEqual({
      ok: false,
      error: OWN_REQUEST,
    });
    vi.mocked(requireTicketManager).mockResolvedValue(ADMIN);
    tickets.summary.mockResolvedValue({ ...REQUEST, created_by: "admin-1" });
    await expect(approveRequest(null, form({ id: "t1" }))).resolves.toMatchObject({ ok: true });
  });

  it("is the desk's: a refused guard decides nothing", async () => {
    vi.mocked(requireTicketManager).mockRejectedValue(new Error("REDIRECT:/tickets"));
    await expect(approveRequest(null, form({ id: "t1" }))).rejects.toThrow("REDIRECT:/tickets");
    await expect(rejectRequest(null, form({ id: "t1", reason: "No" }))).rejects.toThrow("REDIRECT:/tickets");
    expect(tickets.approveRequest).not.toHaveBeenCalled();
    expect(tickets.rejectRequest).not.toHaveBeenCalled();
  });

  it.each([["pending"], ["rejected"]] as const)(
    "nothing else changes a %s request: not the sheet, the status or the site",
    async (approval) => {
      vi.mocked(requireTicketRole).mockResolvedValue(SUPERVISOR);
      tickets.summary.mockResolvedValue({ ...REQUEST, approval });
      await expect(updateTicket(sheet())).rejects.toThrow(/^REDIRECT:\/tickets\/t1\?/);
      await expect(moveTicket(form({ id: "t1", service_plant_id: "sp1" }))).rejects.toThrow(
        /^REDIRECT:\/tickets\/t1\?/,
      );
      await expect(setTicketStatus("t1", "in_progress")).resolves.toMatchObject({ ok: false });
      expect(tickets.update).not.toHaveBeenCalled();
      expect(tickets.moveToSite).not.toHaveBeenCalled();
      expect(tickets.setStatus).not.toHaveBeenCalled();
    },
  );
});

describe("submitTicket — the service desk (office and supervisors)", () => {
  const raise = (fields: Record<string, string> = {}) =>
    submitTicket(
      null,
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
      service_plant_id: null,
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
    await expect(raise({ assigned_to: "" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Choose the service engineer or supervisor who will handle this ticket."),
    });
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "c",
      role: "coordinator",
      roles: ["coordinator"],
    } as Profile);
    await expect(raise({ assigned_to: "c" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Tickets can only be assigned to a service engineer or a supervisor."),
    });
    // Working as an engineer is not enough: it is the roles held that count.
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "c",
      role: "service_engineer",
      roles: ["coordinator"],
    } as Profile);
    await expect(raise({ assigned_to: "c" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Tickets can only be assigned to a service engineer or a supervisor."),
    });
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

  it.each([
    ["a supervisor", ["supervisor"]],
    ["a coordinator who is also a supervisor, working as a coordinator", ["coordinator", "supervisor"]],
  ])("assigns %s, who hears the job is theirs", async (_who, roles) => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    vi.mocked(profilesRepository.byId).mockResolvedValue({
      id: "sup-2",
      role: roles[0],
      roles,
      full_name: "Sobha",
    } as Profile);
    await expect(raise({ assigned_to: "sup-2" })).rejects.toThrow(
      "REDIRECT:/tickets/t9?flash=Ticket%20created%20and%20assigned.",
    );
    expect(tickets.create).toHaveBeenCalledWith(expect.objectContaining({ assigned_to: "sup-2" }));
    expect(announcedOf("ticket.assigned")).toEqual([
      expect.objectContaining({ engineerId: "sup-2" }),
    ]);
  });
});

describe("submitTicket — the service desk, for a site", () => {
  const raise = (fields: Record<string, string> = {}) =>
    submitTicket(
      null,
      form({
        assigned_to: "eng-2",
        nature_of_complaint: "Inverter shows a grid fault",
        ...fields,
      }),
    );

  beforeEach(() => {
    tickets.summary.mockResolvedValue(
      summary({
        id: "t9",
        ticket_no: "BSS-2612-1009",
        client_name: "Babu Raj",
        project_id: null,
        service_plant_id: "sp1",
        assigned_to: "eng-2",
        assignee_name: "Anil",
        status: "open",
      }),
    );
  });

  it("raises a service-only plant's ticket on the plant, ad-hoc unless chosen", async () => {
    await expect(raise({ service_plant_id: "sp1" })).rejects.toThrow(
      "REDIRECT:/tickets/t9?flash=Ticket%20created%20and%20assigned.",
    );
    expect(tickets.siteOption).toHaveBeenCalledExactlyOnceWith({ kind: "service_plant", id: "sp1" });
    expect(tickets.create).toHaveBeenCalledExactlyOnceWith({
      project_id: null,
      service_plant_id: "sp1",
      ticket_type: "adhoc",
      status: "open",
      assigned_to: "eng-2",
      scheduled_date: null,
      nature_of_complaint: "Inverter shows a grid fault",
      created_by: "admin-1",
    });
    expect(plants.create).not.toHaveBeenCalled();
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual(
      expect.arrayContaining(["/tickets", "/projects/service-plants", "/projects/service-plants/sp1"]),
    );
  });

  it("keeps the type the desk chose for a plant", async () => {
    await expect(raise({ service_plant_id: "sp1", ticket_type: "routine_6m" })).rejects.toThrow(
      /flash=/,
    );
    expect(tickets.create).toHaveBeenCalledWith(
      expect.objectContaining({ ticket_type: "routine_6m" }),
    );
  });

  it("tells the engineer, the office and the supervisors — no coordinator: a plant has no sale", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(SUPERVISOR);
    await expect(raise({ service_plant_id: "sp1" })).rejects.toThrow(/flash=/);
    expect(tickets.coordinatorIdsFor).not.toHaveBeenCalled();
    expect(announced().map((e) => e.type)).toEqual(["ticket.assigned", "ticket.created"]);
    expect(announcedOf("ticket.created")).toEqual([
      expect.objectContaining({
        clientName: "Babu Raj",
        coordinatorIds: [],
        notifyOffice: true,
      }),
    ]);
  });

  it.each([
    [{}, "Choose the client or plant this ticket is for — or record a plant BSS did not install."],
    [{ project_id: "p1", service_plant_id: "sp1" }, "Choose one client or plant for the ticket."],
    [{ service_plant_id: "sp-gone" }, "That client or plant is no longer on the list. Choose it again."],
    [{ project_id: "p-gone" }, "That client or plant is no longer on the list. Choose it again."],
  ])("refuses %j before writing anything", async (fields, message) => {
    await expect(raise(fields)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining(message),
    });
    expect(tickets.create).not.toHaveBeenCalled();
    expect(plants.create).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("answers the database's refusal to the form", async () => {
    tickets.create.mockResolvedValue({ id: null, error: "permission denied" });
    await expect(raise({ service_plant_id: "sp1" })).resolves.toEqual({
      ok: false,
      error: "permission denied",
    });
  });
});

describe("submitTicket — a plant not installed by BSS, recorded with its ticket", () => {
  const PLANT = {
    new_plant: "1",
    client_name: "Mohammed Rafi",
    client_phone: "98470 11223",
    consumer_number: "1155 1234 5678",
    address: "Pattom",
    installer_choice: "other",
    installer_name: "SunTech Installers",
    panel_brand: "",
    inverter_brand: "",
  };
  const raise = (fields: Record<string, string> = {}) =>
    submitTicket(
      null,
      form({ assigned_to: "eng-2", nature_of_complaint: "No generation", ...PLANT, ...fields }),
    );

  it("records the plant, then raises the ticket on it", async () => {
    await expect(raise()).rejects.toThrow(
      "REDIRECT:/tickets/t9?flash=Plant%20recorded%2C%20and%20the%20ticket%20created%20and%20assigned.",
    );
    expect(plants.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        client_name: "Mohammed Rafi",
        client_phone: "98470 11223",
        consumer_number: "1155 1234 5678",
        installer: "SunTech Installers",
      }),
    );
    expect(tickets.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ project_id: null, service_plant_id: "sp9", ticket_type: "adhoc" }),
    );
    // A posted site is ignored while recording one.
    expect(tickets.siteOption).not.toHaveBeenCalled();
    expect(tickets.coordinatorIdsFor).not.toHaveBeenCalled();
  });

  it("refuses a consumer number a BSS project has, naming it, before recording anything", async () => {
    tickets.sitesWithConsumerKey.mockResolvedValue([ANAND]);
    await expect(raise()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("This consumer number belongs to Anand Kumar, a BSS project — raise the ticket on that project instead."),
    });
    expect(plants.create).not.toHaveBeenCalled();
    expect(tickets.create).not.toHaveBeenCalled();
  });

  it("refuses one another plant has, naming it", async () => {
    tickets.sitesWithConsumerKey.mockResolvedValue([BABU]);
    await expect(raise()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Babu Raj is already recorded with this consumer number — pick that plant instead."),
    });
    expect(plants.create).not.toHaveBeenCalled();
  });

  it("lets a cancelled sale's consumer number be recorded on a plant", async () => {
    tickets.sitesWithConsumerKey.mockResolvedValue([site({ cancellation: "cancelled" })]);
    await expect(raise()).rejects.toThrow(/flash=/);
    expect(plants.create).toHaveBeenCalled();
  });

  it("refuses a plant with no way to find it, or with no name", async () => {
    await expect(raise({ client_phone: "", consumer_number: "" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Enter the consumer number or a phone number"),
    });
    await expect(raise({ client_name: " " })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Enter the client's name."),
    });
    expect(plants.create).not.toHaveBeenCalled();
  });

  it("checks the engineer before recording the plant", async () => {
    await expect(raise({ assigned_to: "" })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Choose the service engineer or supervisor who will handle this ticket."),
    });
    expect(plants.create).not.toHaveBeenCalled();
  });

  it("shows the database's refusal of the plant", async () => {
    plants.create.mockResolvedValue({ id: null, error: "Only the service desk can record or change a service-only plant." });
    await expect(raise()).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("Only the service desk can record or change a service-only plant."),
    });
    expect(tickets.create).not.toHaveBeenCalled();
  });
});

describe("submitTicket — the desk's form keeps what was typed", () => {
  const PLANT = {
    new_plant: "1",
    client_name: "Mohammed Rafi",
    client_phone: "9847011223",
    installer_choice: "unknown",
  };

  it("answers a refusal to the form instead of redirecting", async () => {
    await expect(
      submitTicket(null, form({ assigned_to: "eng-2", ...PLANT, client_name: "" })),
    ).resolves.toEqual({ ok: false, error: "Enter the client's name." });
  });

  it("hands back the plant when it was recorded but the ticket was not, so a retry picks it", async () => {
    tickets.create.mockResolvedValue({ id: null, error: "permission denied" });
    const state = await submitTicket(null, form({ assigned_to: "eng-2", ...PLANT }));
    expect(state).toMatchObject({
      ok: false,
      error:
        "The plant was recorded, but the ticket was not created: permission denied. The plant is now picked — try again.",
      recordedPlant: {
        kind: "service_plant",
        id: "sp9",
        client_name: "Mohammed Rafi",
        client_phone: "9847011223",
      },
    });
  });

  it("redirects to the ticket once raised", async () => {
    await expect(
      submitTicket(null, form({ assigned_to: "eng-2", project_id: "p1" })),
    ).rejects.toThrow("REDIRECT:/tickets/t9?flash=Ticket%20created%20and%20assigned.");
  });

  it("answers a coordinator's refusal too", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(COORDINATOR);
    await expect(submitTicket(null, form({ project_id: "p1" }))).resolves.toEqual({
      ok: false,
      error: "Describe the complaint, or what the visit is for.",
    });
  });
});

describe("moveTicket — the service desk", () => {
  const move = (fields: Record<string, string>) => moveTicket(form({ id: "t1", ...fields }));
  const revalidated = () => vi.mocked(revalidatePath).mock.calls.map(([path]) => path);

  it("moves a project's ticket to a service-only plant", async () => {
    vi.mocked(requireTicketManager).mockResolvedValue(SUPERVISOR);
    await expect(move({ service_plant_id: "sp1" })).rejects.toThrow(
      "REDIRECT:/tickets/t1?flash=Ticket%20moved%20to%20Babu%20Raj.",
    );
    expect(tickets.moveToSite).toHaveBeenCalledExactlyOnceWith("t1", {
      kind: "service_plant",
      id: "sp1",
    });
    // The old site's page and the new one's both list it differently now.
    expect(revalidated()).toEqual(
      expect.arrayContaining(["/tickets", "/tickets/t1", "/projects/p1", "/projects/service-plants/sp1"]),
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it("is the desk's: a refused guard moves nothing", async () => {
    vi.mocked(requireTicketManager).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(move({ service_plant_id: "sp1" })).rejects.toThrow("REDIRECT:/work-orders");
    expect(tickets.moveToSite).not.toHaveBeenCalled();
  });

  it.each([
    [{}, "Choose the client or plant to move the ticket to."],
    [{ project_id: "p1" }, "The ticket is already on that site — choose another."],
    [{ project_id: "p1", service_plant_id: "sp1" }, "Choose one client or plant for the ticket."],
    [{ service_plant_id: "sp-gone" }, "That client or plant is no longer on the list. Choose it again."],
  ])("refuses %j on the move page", async (fields, message) => {
    await expect(move(fields)).rejects.toThrow(
      `REDIRECT:/tickets/t1/move?error=${encodeURIComponent(message)}`,
    );
    expect(tickets.moveToSite).not.toHaveBeenCalled();
  });

  it("says so when the ticket is gone", async () => {
    tickets.summary.mockResolvedValue(null);
    await expect(move({ service_plant_id: "sp1" })).rejects.toThrow(
      "REDIRECT:/tickets?flash=This%20ticket%20no%20longer%20exists.&flashType=error",
    );
  });

  it("shows the database's refusal", async () => {
    tickets.moveToSite.mockResolvedValue({ error: "permission denied" });
    await expect(move({ service_plant_id: "sp1" })).rejects.toThrow(
      "REDIRECT:/tickets/t1/move?error=permission%20denied",
    );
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

describe("updateTicket — a refusal is answered to the form, which keeps what was typed", () => {
  it.each([
    ["an open ticket without an engineer", { assigned_to: "" }, /every open ticket needs one/],
    ["someone who cannot hold tickets", { assigned_to: "coord-1" }, /only be assigned to/],
  ])("%s", async (_what, fields, message) => {
    vi.mocked(profilesRepository.byId).mockResolvedValue(COORDINATOR);
    expect(await updateTicket(sheet(fields as Record<string, string>))).toEqual({
      ok: false,
      error: expect.stringMatching(message),
    });
    expect(tickets.update).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });

  it("the database's own refusal", async () => {
    tickets.update.mockResolvedValue({ error: "permission denied" });
    expect(await updateTicket(sheet())).toEqual({ ok: false, error: "permission denied" });
    expect(announced()).toEqual([]);
  });
});

describe("assignTicket — who goes and when, from the ticket's page", () => {
  const assign = (fields: Record<string, string> = {}) =>
    assignTicket(null, form({ id: "t1", assigned_to: "eng-2", scheduled_date: "2026-10-12", ...fields }));

  it("writes those two only, and tells people what the service sheet would", async () => {
    vi.mocked(requireTicketManager).mockResolvedValue(SUPERVISOR);
    expect(await assign()).toEqual({
      ok: true,
      data: { message: "BSS-2610-1001 assigned to Anil." },
    });
    expect(tickets.assign).toHaveBeenCalledWith("t1", {
      assignedTo: "eng-2",
      scheduledDate: "2026-10-12",
    });
    expect(tickets.update).not.toHaveBeenCalled();
    const quick = announced();
    expect(revalidatePath).toHaveBeenCalledWith("/tickets/t1");

    vi.mocked(notify).mockClear();
    await expect(updateTicket(sheet({ assigned_to: "eng-2" }))).rejects.toThrow(/flash=/);
    expect(quick).toEqual(announced());
    expect(quick.map((e) => e.type)).toEqual([
      "ticket.unassigned",
      "ticket.assigned",
      "ticket.progress",
    ]);
  });

  it("a new date with the same engineer tells them the visit moved; blank clears it", async () => {
    expect(await assign({ assigned_to: "eng-1", scheduled_date: "2026-10-15" })).toMatchObject({
      data: { message: "BSS-2610-1001 saved." },
    });
    expect(announcedOf("ticket.updated")).toEqual([
      expect.objectContaining({ reason: "rescheduled", engineerId: "eng-1", scheduledDate: "2026-10-15" }),
    ]);
    // Kept, not chosen again: a legacy assignee is not refused.
    expect(profilesRepository.byId).not.toHaveBeenCalled();
    await assign({ assigned_to: "eng-1", scheduled_date: "" });
    expect(tickets.assign).toHaveBeenLastCalledWith("t1", { assignedTo: "eng-1", scheduledDate: null });
  });

  it("is the desk's: a refused guard changes nothing", async () => {
    vi.mocked(requireTicketManager).mockRejectedValue(new Error("REDIRECT:/work-orders"));
    await expect(assign()).rejects.toThrow("REDIRECT:/work-orders");
    expect(tickets.assign).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<TicketSummary>, Record<string, string>, RegExp]>([
    ["a request waiting for approval", { approval: "pending", status: "open" }, {}, /waiting for approval/],
    ["a rejected request", { approval: "rejected", status: "cancelled" }, {}, /was rejected/],
    ["a closed ticket", { status: "completed" }, {}, /is closed/],
    ["no engineer", {}, { assigned_to: "" }, /Choose the service engineer/],
    ["a date that is not one", {}, { scheduled_date: "12/10/2026" }, /valid visit date/],
  ])("refuses %s", async (_what, row, fields, message) => {
    tickets.summary.mockResolvedValue(summary(row));
    expect(await assign(fields)).toEqual({ ok: false, error: expect.stringMatching(message) });
    expect(tickets.assign).not.toHaveBeenCalled();
    expect(announced()).toEqual([]);
  });

  it("refuses someone who does not take service jobs, a ticket gone, and passes the database's refusal on", async () => {
    vi.mocked(profilesRepository.byId).mockResolvedValue(COORDINATOR);
    expect(await assign()).toMatchObject({ ok: false, error: expect.stringMatching(/only be assigned to/) });
    tickets.summary.mockResolvedValue(null);
    expect(await assign()).toMatchObject({ ok: false, error: "This ticket no longer exists." });
    tickets.summary.mockResolvedValue(summary());
    tickets.assign.mockResolvedValue({ error: "permission denied" });
    expect(await assign({ assigned_to: "eng-1" })).toEqual({ ok: false, error: "permission denied" });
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
    remove.mockResolvedValue({ projectId: "p1", servicePlantId: null, error: null });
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
    remove.mockResolvedValue({ projectId: null, servicePlantId: null, error: null });
    await expect(deleteTicket(body())).rejects.toThrow(/flash=/);
    expect(revalidated().filter((path) => path.startsWith("/projects"))).toEqual([]);
    expect(revalidated()).toEqual(expect.arrayContaining(["/tickets", "/"]));
  });

  it("refreshes a service-only plant's pages for a plant's ticket", async () => {
    remove.mockResolvedValue({ projectId: null, servicePlantId: "sp1", error: null });
    await expect(deleteTicket(body())).rejects.toThrow(/flash=/);
    expect(revalidated()).toEqual(
      expect.arrayContaining(["/projects/service-plants", "/projects/service-plants/sp1"]),
    );
  });

  it("says so when the ticket was already deleted, on the list (it has no page)", async () => {
    remove.mockResolvedValue({
      projectId: null,
      servicePlantId: null,
      error: "That ticket was already deleted.",
    });
    await expect(deleteTicket(body())).rejects.toThrow(
      "REDIRECT:/tickets?flash=That%20ticket%20was%20already%20deleted.&flashType=error",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("shows any other refusal on the ticket's page", async () => {
    remove.mockResolvedValue({ projectId: null, servicePlantId: null, error: "permission denied" });
    await expect(deleteTicket(body())).rejects.toThrow(
      "REDIRECT:/tickets/t1?error=permission%20denied",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("recordSiteBrands — a brand the site has no record of", () => {
  const brands = (fields: Record<string, string>) =>
    recordSiteBrands(null, form({ ticket_id: "t1", ...fields }));

  beforeEach(() => {
    vi.mocked(requireTicketRole).mockResolvedValue(SUPERVISOR);
    tickets.fillSiteEquipment.mockResolvedValue({
      brands: { panel_brand: "Waaree", inverter_brand: null },
      error: null,
    });
  });

  it("the desk records it in the spelling on record, and the site's pages are refreshed", async () => {
    vi.mocked(equipmentRepository.brands).mockResolvedValue([{ kind: "panel", brand: "Waaree" }]);
    tickets.summary.mockResolvedValue(summary({ project_id: null, service_plant_id: "sp1" }));

    expect(await brands({ panel_brand: "  waaree ", inverter_brand: "" })).toEqual({
      ok: true,
      data: { message: "Brands recorded." },
    });
    expect(tickets.fillSiteEquipment).toHaveBeenCalledWith("t1", { panel: "Waaree", inverter: null });
    const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "/tickets/t1",
        "/tickets",
        "/reports/services",
        "/projects/service-plants/sp1",
      ]),
    );
  });

  it("refreshes a BSS project's page for a project's ticket", async () => {
    await brands({ panel_brand: "Waaree" });
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toContain("/projects/p1");
  });

  it("the engineer on the ticket records it — without reading every brand on record", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ENGINEER);
    tickets.fillSiteEquipment.mockResolvedValue({
      brands: { panel_brand: null, inverter_brand: "Growatt" },
      error: null,
    });
    expect(await brands({ inverter_brand: "Growatt" })).toMatchObject({ ok: true });
    expect(equipmentRepository.brands).not.toHaveBeenCalled();
    expect(tickets.fillSiteEquipment).toHaveBeenCalledWith("t1", {
      panel: null,
      inverter: "Growatt",
    });
  });

  it("an engineer's ticket that is not theirs is refused in plain words", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ENGINEER);
    tickets.summary.mockResolvedValue(null);
    expect(await brands({ panel_brand: "Waaree" })).toEqual({
      ok: false,
      error: "This ticket is not assigned to you.",
    });
    expect(tickets.fillSiteEquipment).not.toHaveBeenCalled();
  });

  it("the database's refusal reads as who may record brands", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(ENGINEER);
    tickets.fillSiteEquipment.mockResolvedValue({
      brands: null,
      error: "Only the service desk or the engineer on this ticket can record the plant's brands",
    });
    expect(await brands({ panel_brand: "Waaree" })).toEqual({ ok: false, error: BRANDS_NOT_YOURS });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes the database's other refusals on", async () => {
    tickets.fillSiteEquipment.mockResolvedValue({
      brands: null,
      error: "This ticket is not linked to a plant",
    });
    expect(await brands({ panel_brand: "Waaree" })).toEqual({
      ok: false,
      error: "This ticket is not linked to a plant",
    });
  });

  it("a coordinator is refused, whatever the ticket", async () => {
    vi.mocked(requireTicketRole).mockResolvedValue(COORDINATOR);
    expect(await brands({ panel_brand: "Waaree" })).toEqual({ ok: false, error: BRANDS_NOT_YOURS });
    expect(tickets.fillSiteEquipment).not.toHaveBeenCalled();
  });

  it("asks for a brand when none was typed", async () => {
    expect(await brands({ panel_brand: "  ", inverter_brand: "" })).toEqual({
      ok: false,
      error: BRANDS_REQUIRED,
    });
    expect(tickets.fillSiteEquipment).not.toHaveBeenCalled();
  });

  it("refuses a brand longer than the database keeps", async () => {
    const result = await brands({ inverter_brand: "x".repeat(81) });
    expect(result).toEqual({
      ok: false,
      error: "Inverter brand is too long — 80 characters at most.",
    });
  });

  it("says so when someone recorded another brand first — theirs is kept", async () => {
    tickets.fillSiteEquipment.mockResolvedValue({
      brands: { panel_brand: "Adani Solar", inverter_brand: null },
      error: null,
    });
    expect(await brands({ panel_brand: "Waaree" })).toEqual({
      ok: true,
      data: { message: "The panel brand was already recorded as Adani Solar — it was kept." },
    });
  });
});

describe("loadPickedSite", () => {
  const PLANT_ID = "00000000-0000-4000-8000-0000000000a1";

  it("refuses anyone who may not raise a ticket, before reading anything", async () => {
    vi.mocked(requireTicketRaiser).mockRejectedValue(new Error("REDIRECT:/tickets"));
    await expect(loadPickedSite("project", PLANT_ID)).rejects.toThrow("REDIRECT:/tickets");
    expect(ticketsRepository.siteCard).not.toHaveBeenCalled();
  });

  it("refuses a kind or id that is not one", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(ADMIN);
    expect(await loadPickedSite("work_order", PLANT_ID)).toMatchObject({ ok: false });
    expect(await loadPickedSite("project", "1 or 1=1")).toMatchObject({ ok: false });
    expect(ticketsRepository.siteCard).not.toHaveBeenCalled();
  });

  it("reads the site the database lets the caller see, and nothing for one it does not", async () => {
    vi.mocked(requireTicketRaiser).mockResolvedValue(ADMIN);
    vi.mocked(ticketsRepository.siteCard).mockResolvedValueOnce(null);
    expect(await loadPickedSite("service_plant", PLANT_ID)).toEqual({
      ok: false,
      error: "This site could not be found.",
    });
    expect(ticketsRepository.siteCard).toHaveBeenCalledWith({ kind: "service_plant", id: PLANT_ID });
  });
});
