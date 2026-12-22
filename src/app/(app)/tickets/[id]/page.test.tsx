// @vitest-environment jsdom
// The engineer's job page. The service desk — the office and supervisors —
// keeps the sheet and reopens closed work, so that is who the copy names.
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const {
  requireTicketRole,
  engineerTicket,
  byId,
  siteHistory,
  rejectedRequestsBy,
  ticketAssignees,
  switchRoleFor,
  knownBrands,
  redirect,
  notFound,
} = vi.hoisted(() => ({
  requireTicketRole: vi.fn(),
  engineerTicket: vi.fn(),
  byId: vi.fn(),
  siteHistory: vi.fn(),
  rejectedRequestsBy: vi.fn(),
  ticketAssignees: vi.fn(),
  switchRoleFor: vi.fn(),
  knownBrands: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth", () => ({ requireTicketRole }));
vi.mock("@/server/data", () => ({
  ticketsRepository: { engineerTicket, byId, siteHistory, rejectedRequestsBy, switchRoleFor },
  profilesRepository: { ticketAssignees },
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect,
  notFound,
}));
vi.mock("@/server/service-plants", () => ({ knownBrands }));
vi.mock("../actions", () => ({
  deleteTicket: vi.fn(),
  recordSiteBrands: vi.fn(),
  assignTicket: vi.fn(),
  approveRequest: vi.fn(),
  rejectRequest: vi.fn(),
}));
// Client pieces with tests of their own.
vi.mock("@/components/tickets/ticket-status-actions", () => ({
  TicketStatusActions: () => <div data-testid="status-actions" />,
}));
vi.mock("@/components/tickets/service-report-button", () => ({
  ServiceReportButton: () => null,
}));
vi.mock("@/components/tickets/service-sheet-view", () => ({ ServiceSheetView: () => null }));

import type {
  EngineerTicketRow,
  Profile,
  ServiceTicket,
  SiteVisit,
  TicketStatus,
} from "@/lib/types";
import TicketDetailPage from "./page";

const ENGINEER = { id: "eng-1", role: "service_engineer", full_name: "Anil Kumar" } as Profile;

/** The page hands each role to an async server component; jsdom needs it resolved. */
async function resolveServer(node: ReactElement): Promise<ReactElement> {
  const { type, props } = node as ReactElement<object>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return (type as (props: object) => Promise<ReactElement>)(props);
  }
  return node;
}

function job(status: TicketStatus): EngineerTicketRow {
  return {
    ...NO_PLANT_DETAILS,
    id: "t1",
    ticket_no: "BSS-2612-1001",
    ticket_type: "adhoc",
    status,
    scheduled_date: "2026-12-16",
    service_date: status === "completed" ? "2026-12-16" : null,
    nature_of_complaint: "Inverter shows a grid fault",
    created_at: "2026-12-15T04:30:00Z",
    project_id: "p1",
    client_name: "Anand Kumar",
    client_phone: "98470 11111",
    address: "Kowdiar",
    plant_capacity: "3kW",
    consumer_number: null,
    kseb_section: null,
    panel_brand: null,
    inverter_brand: null,
    commissioned_on: null,
    plan_type: "solar",
    site_kind: "project",
    service_plant_id: null,
    location_url: null,
    consumer_key: null,
    client_phone_digits: "9847011111",
    installer: "BSS",
    site_completed: true,
    consumer_digits: null,
  };
}

function ticket(status: TicketStatus): ServiceTicket {
  return {
    id: "t1",
    ticket_no: "BSS-2612-1001",
    ticket_type: "adhoc",
    status,
    created_at: "2026-12-15T04:30:00Z",
    closed_at: status === "completed" ? "2026-12-16T10:30:00Z" : null,
    service_date: status === "completed" ? "2026-12-16" : null,
    site: null,
  } as unknown as ServiceTicket;
}

async function renderJob(status: TicketStatus) {
  engineerTicket.mockResolvedValue(job(status));
  byId.mockResolvedValue(ticket(status));
  return render(
    await resolveServer(
      await TicketDetailPage({
        params: Promise.resolve({ id: "t1" }),
        searchParams: Promise.resolve({}),
      }),
    ),
  );
}

/** An earlier visit to the same site, by another engineer. */
const VISIT: SiteVisit = {
  id: "t0",
  ticket_no: "BSS-2606-1010",
  ticket_type: "routine_6m",
  status: "completed",
  created_at: "2026-06-10T04:30:00Z",
  scheduled_date: "2026-06-12",
  service_date: "2026-06-12",
  closed_at: "2026-06-12T10:00:00Z",
  nature_of_complaint: "Six-monthly check",
  defects_found: "Loose MC4 connector on string 2",
  action_taken: "Replaced the connector",
  engineer_name: "Vineeth Nair",
  sys_make: "Growatt",
  sys_model: "MIN 3000TL-X",
  sys_serial_no: "GW123",
  spv_make: "Waaree",
};

/** The value next to a field's label. */
function fieldValue(label: string) {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireTicketRole.mockResolvedValue(ENGINEER);
  siteHistory.mockResolvedValue([VISIT]);
  ticketAssignees.mockResolvedValue([]);
  knownBrands.mockResolvedValue({ panel: ["Waaree"], inverter: ["Growatt"] });
});

describe("the engineer's job page", () => {
  it("says the service desk records the sheet", async () => {
    await renderJob("in_progress");
    expect(screen.getByTestId("status-actions")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Recorded by the service desk — share your readings and findings with them to update it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/the office/i)).not.toBeInTheDocument();
  });

  it("sends them to the service desk when a closed ticket needs more work", async () => {
    await renderJob("completed");
    expect(screen.queryByTestId("status-actions")).not.toBeInTheDocument();
    expect(
      screen.getByText("This ticket is closed. Contact the service desk if it needs more work."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/the office/i)).not.toBeInTheDocument();
  });

  it("shows the site from their worklist row: one call, WhatsApp, one Maps link", async () => {
    await renderJob("in_progress");
    expect(fieldValue("Client")).toHaveTextContent("Anand Kumar");
    expect(screen.getAllByRole("link", { name: /^call /i })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "WhatsApp 98470 11111" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /in google maps/i })).toHaveLength(1);
    expect(screen.getByText("Installed by BSS")).toBeInTheDocument();
  });

  it("lets them add the brands the site has no record of", async () => {
    await renderJob("in_progress");
    expect(fieldValue("Panel brand")).toHaveTextContent("Not recorded");
    expect(
      screen.getByRole("button", { name: "Brands not recorded — add them" }),
    ).toBeInTheDocument();
    // An engineer cannot read every brand on record: nothing is asked of the database.
    expect(knownBrands).not.toHaveBeenCalled();
  });

  it("lists the site's earlier visits — as text, since other engineers' tickets cannot be opened", async () => {
    await renderJob("in_progress");
    expect(siteHistory).toHaveBeenCalledWith("t1");
    expect(screen.getByText("Previous visits")).toBeInTheDocument();
    expect(screen.getByText(/BSS-2606-1010/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "BSS-2606-1010" })).toBeNull();
    expect(screen.getByText("Loose MC4 connector on string 2")).toBeInTheDocument();
    expect(screen.getByText("Inverter: Growatt MIN 3000TL-X · Sl. no. GW123 · Panels: Waaree")).toBeInTheDocument();
    expect(screen.getByText("Visited 12 Jun 2026 · Vineeth Nair")).toBeInTheDocument();
  });

  it("still opens when the earlier visits cannot be read", async () => {
    siteHistory.mockRejectedValue(new Error("down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderJob("in_progress");
    expect(
      screen.getByText("The earlier visits could not be loaded. Reload the page to try again."),
    ).toBeInTheDocument();
    log.mockRestore();
  });
});

describe("the service desk's ticket page", () => {
  const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" } as Profile;
  const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam" } as Profile;
  const COORDINATOR = { id: "coord-1", role: "coordinator", full_name: "Rahul" } as Profile;

  function deskTicket(site: "project" | "plant"): ServiceTicket {
    return {
      ...ticket("open"),
      project_id: site === "project" ? "p1" : null,
      service_plant_id: site === "plant" ? "sp1" : null,
      assigned_to: null,
      scheduled_date: null,
      project:
        site === "project"
          ? { id: "p1", work_order: { client_name: "Anand Kumar", address: "Kowdiar", client_phone: "98470 11111" } }
          : null,
      assignee: null,
      site: {
        client_name: site === "project" ? "Anand Kumar" : "Babu Raj",
        client_phone: site === "project" ? "98470 11111" : "98470 98765",
        address: site === "project" ? "Kowdiar" : "Pattom",
        plant_capacity: "5kW",
        consumer_number: null,
        kseb_section: null,
        panel_brand: site === "project" ? "Waaree" : null,
        inverter_brand: site === "project" ? "Growatt" : null,
        assignee_name: null,
        created_by_name: "BSS Office",
        service_plant_id: site === "plant" ? "sp1" : null,
        site_kind: site === "project" ? "project" : "service_plant",
        plan_type: site === "project" ? "solar" : null,
        installer: site === "project" ? "BSS" : "SunTech Installers",
        commissioned_on: site === "project" ? "2025-03-12" : null,
        location_url: site === "project" ? "https://maps.app.goo.gl/AbC123" : null,
      },
    } as unknown as ServiceTicket;
  }

  async function renderDesk(profile: Profile, site: "project" | "plant") {
    requireTicketRole.mockResolvedValue(profile);
    byId.mockResolvedValue(deskTicket(site));
    return render(
      await resolveServer(
        await TicketDetailPage({
          params: Promise.resolve({ id: "t1" }),
          searchParams: Promise.resolve({}),
        }),
      ),
    );
  }

  it("takes the office to the ticket's project, and offers to move the ticket", async () => {
    await renderDesk(ADMIN, "project");
    expect(screen.getByRole("link", { name: /open project/i })).toHaveAttribute("href", "/projects/p1");
    expect(screen.queryByRole("link", { name: /open plant/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /move to another site/i })).toHaveAttribute(
      "href",
      "/tickets/t1/move",
    );
    expect(screen.getByRole("link", { name: /^edit service sheet$/i })).toHaveAttribute("href", "/tickets/t1/edit");
  });

  it("gives a supervisor sent on the job the engineer's status buttons — nobody else", async () => {
    requireTicketRole.mockResolvedValue(SUPERVISOR);
    byId.mockResolvedValue({ ...deskTicket("project"), assigned_to: SUPERVISOR.id, status: "scheduled" });
    render(
      await resolveServer(
        await TicketDetailPage({ params: Promise.resolve({ id: "t1" }), searchParams: Promise.resolve({}) }),
      ),
    );
    expect(screen.getByText("This job is assigned to you")).toBeInTheDocument();
    expect(screen.getByTestId("status-actions")).toBeInTheDocument();
    cleanup();

    // Someone else's job, or a closed one: the desk edits it as usual.
    await renderDesk(SUPERVISOR, "project");
    expect(screen.queryByTestId("status-actions")).not.toBeInTheDocument();
    cleanup();
    byId.mockResolvedValue({ ...deskTicket("project"), assigned_to: SUPERVISOR.id, status: "completed" });
    render(
      await resolveServer(
        await TicketDetailPage({ params: Promise.resolve({ id: "t1" }), searchParams: Promise.resolve({}) }),
      ),
    );
    expect(screen.queryByTestId("status-actions")).not.toBeInTheDocument();
  });

  it("assigns an engineer from the page while the work is open, not once it is closed", async () => {
    await renderDesk(SUPERVISOR, "project");
    expect(screen.getByRole("button", { name: "Assign engineer" })).toBeInTheDocument();
    cleanup();
    byId.mockResolvedValue({ ...deskTicket("project"), status: "completed" });
    render(
      await resolveServer(
        await TicketDetailPage({ params: Promise.resolve({ id: "t1" }), searchParams: Promise.resolve({}) }),
      ),
    );
    expect(screen.queryByRole("button", { name: /assign engineer|change engineer/i })).toBeNull();
    cleanup();
    await renderDesk(COORDINATOR, "project");
    expect(screen.queryByRole("button", { name: /assign engineer/i })).toBeNull();
  });

  it("keeps the service sheet in a phone's header and the rest under More", async () => {
    const user = userEvent.setup();
    await renderDesk(ADMIN, "project");
    expect(screen.getByRole("link", { name: "Edit service sheet" })).not.toHaveClass("hidden");
    for (const name of [/open project/i, /move to another site/i]) {
      expect(screen.getByRole("link", { name })).toHaveClass("hidden", "md:inline-flex");
    }
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menuitem", { name: "Download PDF" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Move to another site" })).toHaveAttribute(
      "href",
      "/tickets/t1/move",
    );
    expect(screen.getByRole("menuitem", { name: "Open project" })).toHaveAttribute("href", "/projects/p1");
    cleanup();
    await renderDesk(SUPERVISOR, "project");
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: "Open project" })).toBeNull();
  });

  it("does not offer a supervisor the project, which they cannot open", async () => {
    await renderDesk(SUPERVISOR, "project");
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /move to another site/i })).toBeInTheDocument();
  });

  it("shows a service-only plant's client and takes the desk to the plant", async () => {
    await renderDesk(SUPERVISOR, "plant");
    expect(screen.getByRole("link", { name: /open plant/i })).toHaveAttribute(
      "href",
      "/projects/service-plants/sp1",
    );
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/No project linked/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Babu Raj/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Call 98470 98765" })).toBeInTheDocument();
  });

  it("gives a coordinator none of the desk's links", async () => {
    await renderDesk(COORDINATOR, "project");
    expect(screen.queryByRole("link", { name: /open project/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /move to another site/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^edit service sheet$/i })).not.toBeInTheDocument();
  });

  it("shows the desk the site once — client, brands, the saved pin — beside the overview", async () => {
    await renderDesk(ADMIN, "project");
    for (const label of ["Client", "Panel brand", "Engineer", "Raised"]) {
      expect(screen.getAllByText(label, { selector: "dt" })).toHaveLength(1);
    }
    expect(fieldValue("Panel brand")).toHaveTextContent("Waaree");
    expect(screen.getAllByRole("link", { name: /^call /i })).toHaveLength(1);
    expect(screen.getByRole("link", { name: /in google maps/i })).toHaveAttribute(
      "href",
      "https://maps.app.goo.gl/AbC123",
    );
    expect(fieldValue("Commissioned on")).toHaveTextContent("12 Mar 2025");
    // Both brands on record: nothing to add.
    expect(screen.queryByRole("button", { name: /not recorded/i })).toBeNull();
  });

  it("lets the desk add a plant's missing brands, with the brands on record to pick from", async () => {
    await renderDesk(SUPERVISOR, "plant");
    expect(screen.getByText("Installed by SunTech Installers")).toBeInTheDocument();
    expect(fieldValue("Installed on")).toHaveTextContent("—");
    expect(
      screen.getByRole("button", { name: "Brands not recorded — add them" }),
    ).toBeInTheDocument();
    expect(knownBrands).toHaveBeenCalled();
  });

  it("links the desk's earlier visits to their tickets", async () => {
    await renderDesk(ADMIN, "project");
    expect(siteHistory).toHaveBeenCalledWith("t1");
    expect(screen.getByRole("link", { name: "BSS-2606-1010" })).toHaveAttribute(
      "href",
      "/tickets/t0",
    );
  });

  it("shows a coordinator their client's site read-only, and its earlier visits", async () => {
    await renderDesk(COORDINATOR, "project");
    expect(fieldValue("Client")).toHaveTextContent("Anand Kumar");
    expect(fieldValue("Inverter brand")).toHaveTextContent("Growatt");
    expect(screen.queryByRole("button", { name: /not recorded/i })).toBeNull();
    expect(knownBrands).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "BSS-2606-1010" })).toHaveAttribute(
      "href",
      "/tickets/t0",
    );
  });

  it("never asks a coordinator for a missing brand", async () => {
    requireTicketRole.mockResolvedValue(COORDINATOR);
    const t = deskTicket("project");
    byId.mockResolvedValue({ ...t, site: { ...t.site!, panel_brand: null } });
    render(
      await resolveServer(
        await TicketDetailPage({
          params: Promise.resolve({ id: "t1" }),
          searchParams: Promise.resolve({}),
        }),
      ),
    );
    expect(fieldValue("Panel brand")).toHaveTextContent("Not recorded");
    expect(screen.queryByRole("button", { name: /not recorded/i })).toBeNull();
  });
});

describe("a coordinator's request", () => {
  const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Office" } as Profile;
  const SUPERVISOR = { id: "sup-1", role: "supervisor", full_name: "Shyam" } as Profile;
  const COORDINATOR = { id: "coord-1", role: "coordinator", full_name: "Rahul" } as Profile;

  function request(approval: "pending" | "rejected" | "approved"): ServiceTicket {
    const decided = approval !== "pending";
    return {
      ...ticket(approval === "rejected" ? "cancelled" : "open"),
      nature_of_complaint: "Inverter shows a grid fault",
      project_id: "p1",
      created_by: "coord-1",
      approval,
      approval_at: decided ? "2026-12-26T06:30:00Z" : null,
      rejection_reason: approval === "rejected" ? "I called, the plant is working." : null,
      site: {
        client_name: "Anand Kumar",
        client_phone: "98470 11111",
        site_kind: "project",
        installer: "BSS",
        assignee_name: null,
        created_by_name: "Rahul Menon",
        approval_by_name: decided ? "Shyam" : null,
      },
    } as unknown as ServiceTicket;
  }

  async function open(profile: Profile, row: ServiceTicket) {
    requireTicketRole.mockResolvedValue(profile);
    byId.mockResolvedValue(row);
    // The desk's page hands a request to a component of its own.
    const page = await resolveServer(
      await TicketDetailPage({
        params: Promise.resolve({ id: "t1" }),
        searchParams: Promise.resolve({}),
      }),
    );
    return render(await resolveServer(page));
  }

  beforeEach(() => {
    ticketAssignees.mockResolvedValue([]);
    rejectedRequestsBy.mockResolvedValue(2);
  });

  it("gives an approver what they need to decide, and nothing to work on", async () => {
    await open(SUPERVISOR, request("pending"));
    expect(screen.getByText("Awaiting approval")).toBeInTheDocument();
    expect(screen.getByText("2 earlier requests by Rahul Menon were rejected")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^call /i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^approve:/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^reject:/i })).toBeInTheDocument();
    for (const link of [/^edit service sheet$/i, /move to another site/i]) {
      expect(screen.queryByRole("link", { name: link })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: /assign engineer|^more$/i })).toBeNull();
  });

  it("does not let a supervisor decide the request they raised as a coordinator", async () => {
    await open(SUPERVISOR, { ...request("pending"), created_by: "sup-1" } as ServiceTicket);
    expect(screen.queryByRole("button", { name: /^(approve|reject):/i })).not.toBeInTheDocument();
    expect(screen.getByText(/another supervisor or the office must decide it/)).toBeInTheDocument();
  });

  it("shows why it was rejected, not counting itself, and can be approved after all", async () => {
    await open(ADMIN, request("rejected"));
    expect(screen.getByText("Reason: I called, the plant is working.")).toBeInTheDocument();
    expect(screen.getByText(/^By Shyam/)).toBeInTheDocument();
    expect(screen.getByText("1 earlier request by Rahul Menon was rejected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^approve after all/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^reject/i })).not.toBeInTheDocument();
  });

  it("tells the coordinator it waits, or why it was rejected — never the count, nor the buttons", async () => {
    const { unmount } = await open(COORDINATOR, request("pending"));
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
    expect(screen.getByText("Awaiting approval")).toBeInTheDocument();
    expect(screen.queryByText("Unassigned")).not.toBeInTheDocument();
    unmount();
    await open(COORDINATOR, request("rejected"));
    expect(screen.getByText("Reason: I called, the plant is working.")).toBeInTheDocument();
    expect(screen.queryByText(/earlier request/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /approve|reject/i })).not.toBeInTheDocument();
    expect(rejectedRequestsBy).not.toHaveBeenCalled();
  });

  it("an approved one is an ordinary ticket that says who approved it", async () => {
    await open(ADMIN, request("approved"));
    expect(screen.getByRole("link", { name: /^edit service sheet$/i })).toBeInTheDocument();
    expect(screen.getByText(/by Shyam$/)).toBeInTheDocument();
  });
});

describe("a ticket link for another role the person holds", () => {
  // Faisal holds coordinator and service engineer. Notifications reach him by
  // every role he holds, so a ticket link may be for the role he is not in.
  const FAISAL = {
    id: "faisal-1",
    full_name: "Faisal Hameed",
    role: "coordinator",
    roles: ["coordinator", "service_engineer"],
  } as Profile;
  const SWITCH_TO = (role: string) => `REDIRECT:/switch?to=${role}&next=%2Ftickets%2Ft1`;

  async function open(profile: Profile) {
    requireTicketRole.mockResolvedValue(profile);
    return render(
      await resolveServer(
        await TicketDetailPage({
          params: Promise.resolve({ id: "t1" }),
          searchParams: Promise.resolve({}),
        }),
      ),
    );
  }

  it("offers the engineer's role for his job opened while working as a coordinator", async () => {
    byId.mockResolvedValue(null);
    switchRoleFor.mockResolvedValue("service_engineer");
    await expect(open(FAISAL)).rejects.toThrow(SWITCH_TO("service_engineer"));
    expect(switchRoleFor).toHaveBeenCalledWith("t1");
    expect(notFound).not.toHaveBeenCalled();
  });

  it("offers the coordinator's role for a client's ticket opened while out on a job", async () => {
    engineerTicket.mockResolvedValue(null);
    byId.mockResolvedValue(ticket("open"));
    switchRoleFor.mockResolvedValue("coordinator");
    await expect(open({ ...FAISAL, role: "service_engineer" } as Profile)).rejects.toThrow(
      SWITCH_TO("coordinator"),
    );
  });

  it("is not found when no other role he holds would show it", async () => {
    byId.mockResolvedValue(null);
    switchRoleFor.mockResolvedValue(null);
    await expect(open(FAISAL)).rejects.toThrow("NOT_FOUND");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("never offers the role worked in or one not held, whatever comes back", async () => {
    byId.mockResolvedValue(null);
    for (const role of ["coordinator", "supervisor"]) {
      switchRoleFor.mockResolvedValue(role);
      await expect(open(FAISAL)).rejects.toThrow("NOT_FOUND");
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it("asks nothing for someone who holds one role: their tickets are simply not found", async () => {
    byId.mockResolvedValue(null);
    await expect(
      open({ ...FAISAL, roles: ["coordinator"] } as Profile),
    ).rejects.toThrow("NOT_FOUND");
    engineerTicket.mockResolvedValue(null);
    await expect(open(ENGINEER)).rejects.toThrow("NOT_FOUND");
    expect(switchRoleFor).not.toHaveBeenCalled();
  });
});
