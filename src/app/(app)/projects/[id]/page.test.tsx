// @vitest-environment jsdom
// The project page decides who sees what: the office everything, the sale's
// coordinators a read-only view with only their own incentive. These render the
// page for each viewer and kind of project.
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup as cleanupRender, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
  redirect: vi.fn(),
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ requireWorkOrderRole: vi.fn() }));
vi.mock("@/server/data", () => ({
  projectsRepository: { byId: vi.fn() },
  ticketsRepository: { listByProject: vi.fn() },
  equipmentRepository: { brands: vi.fn() },
}));
vi.mock("@/server/data/payments.repository", () => ({
  paymentsRepository: { listForWorkOrder: vi.fn() },
}));
vi.mock("../actions", () => ({
  advanceProject: vi.fn(),
  deleteProject: vi.fn(),
  updateMilestone: vi.fn(),
  setMeterInstallation: vi.fn(),
  updateProjectSettings: vi.fn(),
  updateCoordinatorIncentive: vi.fn(),
  recordIncentivePayment: vi.fn(),
  updateIncentivePayment: vi.fn(),
  deleteIncentivePayment: vi.fn(),
  deleteCoordinatorIncentive: vi.fn(),
  setProjectCancellation: vi.fn(),
  reinstateProject: vi.fn(),
  commissionProject: vi.fn(),
  updateEquipment: vi.fn(),
  markDocumentsHandedOver: vi.fn(),
  undoDocumentsHandover: vi.fn(),
}));
vi.mock("@/app/(app)/work-orders/actions", () => ({ deleteWorkOrder: vi.fn() }));
// An async server component of its own; it has its own tests.
vi.mock("@/components/payments/project-payments-section", () => ({
  ProjectPaymentsSection: (props: {
    cancellation?: string | null;
    viewer: { canRecord: boolean; canEdit: boolean; canDelete: boolean };
  }) => (
    <div
      data-testid="payments"
      data-cancellation={props.cancellation ?? ""}
      data-can-delete={String(props.viewer.canDelete)}
    />
  ),
}));

import { requireWorkOrderRole } from "@/lib/auth";
import { equipmentRepository, projectsRepository, ticketsRepository } from "@/server/data";
import { paymentsRepository } from "@/server/data/payments.repository";
import { formatCurrency } from "@/lib/format";
import type { Payment, Profile, ServiceTicket } from "@/lib/types";
import type { ProjectCoordinator, ProjectDetail } from "@/server/data/projects.repository";
import { returnViewKey } from "@/lib/domain/return-view";
import ProjectDetailPage from "./page";

const projects = vi.mocked(projectsRepository);
const tickets = vi.mocked(ticketsRepository);
const payments = vi.mocked(paymentsRepository);
const equipment = vi.mocked(equipmentRepository);

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Admin" } as Profile;
const SUPERADMIN = { id: "super-1", role: "superadmin", full_name: "BSS SuperAdmin" } as Profile;
const RAVI_PROFILE = { id: "c1", role: "coordinator", full_name: "Ravi Kumar" } as Profile;

const RAVI = (incentive: ProjectCoordinator["incentive"]): ProjectCoordinator => ({
  id: "c1",
  full_name: "Ravi Kumar",
  sort_order: 1,
  incentive,
});
const ABHIJITH = (incentive: ProjectCoordinator["incentive"]): ProjectCoordinator => ({
  id: "c2",
  full_name: "Abhijith Nair",
  sort_order: 2,
  incentive,
});

/** Ravi: ₹6,000 agreed, ₹4,000 paid in two instalments (₹2,000 still to pay). */
const RAVI_PAID_IN_PART = {
  amount: 6000,
  paid_on: null,
  payments: [
    {
      id: "pay-1",
      amount: 2000,
      paid_on: "2026-09-01",
      note: "Advance",
      recorded_by: "admin-1",
      recorded_by_name: "BSS Admin",
    },
    {
      id: "pay-2",
      amount: 2000,
      paid_on: "2026-09-15",
      note: "Cheque 004211",
      recorded_by: "admin-1",
      recorded_by_name: "BSS Admin",
    },
  ],
  paid: 4000,
};
/** Abhijith: ₹3,500 agreed, ₹1,000 paid — what Ravi must never see. */
const ABHIJITH_PAID_IN_PART = {
  amount: 3500,
  paid_on: null,
  payments: [
    {
      id: "pay-9",
      amount: 1000,
      paid_on: "2026-09-20",
      note: "Abhijith only",
      recorded_by: "admin-1",
      recorded_by_name: "BSS Admin",
    },
  ],
  paid: 1000,
};

const MILESTONES: ProjectDetail["milestones"] = [
  {
    id: "m1",
    project_id: "p1",
    stage: "kseb_portal_registration",
    sort_order: 1,
    status: "completed",
    notes: null,
    completed_at: "2026-08-02T05:00:00Z",
  },
  {
    id: "m2",
    project_id: "p1",
    stage: "material_dispatch",
    sort_order: 2,
    status: "in_progress",
    notes: null,
    completed_at: null,
  },
];

function project(over: Partial<ProjectDetail> = {}): ProjectDetail {
  return {
    ...NO_PLANT_DETAILS,
    id: "p1",
    work_order_id: "wo1",
    current_stage: "material_dispatch",
    is_completed: false,
    started_at: "2026-08-01T05:00:00Z",
    completed_at: null,
    created_at: "2026-08-01T05:00:00Z",
    updated_at: "2026-08-01T05:00:00Z",
    feasibility_date: "2026-09-25",
    cancellation: null,
    cancelled_on: null,
    cancelled_by: null,
    cancellation_remarks: null,
    cancelled_by_name: null,
    stage_entered_at: "2026-08-01T05:00:00Z",
    panel_brand: null,
    inverter_brand: null,
    documents_handed_over_on: null,
    documents_handed_over_by: null,
    documents_handed_over_by_name: null,
    documents_note: null,
    documents_handed_over_before_tracking: false,
    // As the office loads it: everyone's incentive.
    coordinators: [
      RAVI({ amount: 2000, paid_on: null, payments: [], paid: 0 }),
      ABHIJITH({ amount: 3500, paid_on: null, payments: [], paid: 0 }),
    ],
    milestones: MILESTONES,
    work_order: {
      id: "wo1",
      coordinator_id: "c1",
      client_name: "Anand Kumar",
      client_phone: "9876543210",
      address: "Kochi",
      plant_capacity: "3kW",
      plan_type: "solar",
      plant_capacity_kw: 3,
      advance_amount: 20000,
      advance_method: null,
      advance_paid_on: null,
      advance_reference: null,
      total_cost: 195000,
      order_date: "2026-08-01",
      status: "approved",
      consumer_number: null,
      notes: null,
      kseb_section: null,
      financing_type: "self",
      loan_bank_name: null,
      feasibility_date: null,
      location_url: null,
      created_at: "2026-08-01T05:00:00Z",
      updated_at: "2026-08-01T05:00:00Z",
    },
    ...over,
  };
}

/** What Ravi loads: RLS hides his partner's incentive. */
const asSeenByRavi = (p: ProjectDetail): ProjectDetail => ({
  ...p,
  coordinators: [RAVI({ amount: 2000, paid_on: null, payments: [], paid: 0 }), ABHIJITH(null)],
});

const REFUNDED = {
  cancellation: "refunded",
  cancelled_on: "2026-10-01",
  cancelled_by: "admin-1",
  cancelled_by_name: "BSS Admin",
  cancellation_remarks: "Refunded ₹50,000 by bank transfer",
} as const;

function customPlan(over: Partial<ProjectDetail> = {}): ProjectDetail {
  const base = project({
    current_stage: "plant_commissioning",
    feasibility_date: null,
    milestones: [
      {
        id: "h",
        project_id: "p1",
        stage: "plant_commissioning",
        sort_order: 9,
        status: "in_progress",
        notes: null,
        completed_at: null,
      },
    ],
    ...over,
  });
  base.work_order = {
    ...base.work_order!,
    plan_type: "custom",
    plant_capacity: "Inverter + panel",
    plant_capacity_kw: null,
  };
  return base;
}

async function renderPage(
  profile: Profile,
  p: ProjectDetail | null,
  search: { error?: string; wa?: string | string[] } = {},
) {
  vi.mocked(requireWorkOrderRole).mockResolvedValue(profile);
  projects.byId.mockResolvedValue(p);
  const ui = await ProjectDetailPage({
    params: Promise.resolve({ id: "p1" }),
    searchParams: Promise.resolve(search),
  });
  return render(ui);
}

beforeEach(() => {
  vi.clearAllMocks();
  payments.listForWorkOrder.mockResolvedValue([]);
  equipment.brands.mockResolvedValue([
    { kind: "panel", brand: "Demo Panels A" },
    { kind: "inverter", brand: "Demo Inverters X" },
  ]);
  tickets.listByProject.mockResolvedValue([
    {
      id: "t1",
      ticket_no: "BSS-2610-1001",
      ticket_type: "routine_6m",
      status: "completed",
      scheduled_date: "2026-10-02",
      service_date: "2026-10-02",
      total: 1500,
      created_at: "2026-10-01T04:30:00Z",
      closed_at: "2026-10-02T10:30:00Z",
    } as ServiceTicket,
  ]);
});

describe("the project page's reads", () => {
  it("asks for the office's brand suggestions beside the project, not after it", async () => {
    vi.mocked(requireWorkOrderRole).mockResolvedValue(ADMIN);
    let release!: (p: ProjectDetail) => void;
    projects.byId.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const page = ProjectDetailPage({
      params: Promise.resolve({ id: "p1" }),
      searchParams: Promise.resolve({}),
    });
    await vi.waitFor(() => expect(projects.byId).toHaveBeenCalled());
    expect(equipment.brands).toHaveBeenCalledTimes(1);
    release(project());
    render(await page);
    expect(equipment.brands).toHaveBeenCalledTimes(1);
  });

  it("opens without the brands when they cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    equipment.brands.mockRejectedValue(new Error("boom"));
    await renderPage(ADMIN, project());
    expect(screen.getByText("Project status")).toBeInTheDocument();
    error.mockRestore();
  });
});

describe("the office's view of a live solar project", () => {
  beforeEach(async () => {
    await renderPage(ADMIN, project());
  });

  it("shows the whole sale: each coordinator's incentive block, the status card and the KSEB clock", () => {
    expect(screen.getByRole("group", { name: "Incentive for Ravi Kumar" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Incentive for Abhijith Nair" })).toBeInTheDocument();
    expect(screen.getByText("Project status")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark cancelled" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark refunded" })).toBeInTheDocument();
    expect(screen.getByText("Feasibility validity")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save settings/i })).toBeInTheDocument();
    expect(screen.getByText("KSEB / ANERT Milestones")).toBeInTheDocument();
  });

  it("totals the sale's incentives and lets the office change who shares it", () => {
    const row = screen.getByText("Incentives", { selector: "dt" }).nextElementSibling;
    expect(row).toHaveTextContent("Pending");
    expect(screen.getByRole("link", { name: "Change" })).toHaveAttribute(
      "href",
      "/work-orders/wo1#coordinators",
    );
    expect(screen.queryByText("Your incentive")).not.toBeInTheDocument();
  });

  it("can advance the project, edit its details and raise service tickets", () => {
    expect(screen.getByRole("button", { name: /complete next milestone/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit details/i })).toHaveAttribute(
      "href",
      "/work-orders/wo1/edit",
    );
    expect(screen.getByText("Service Tickets")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new ticket/i })).toBeInTheDocument();
  });

  it("edits milestones in place and passes the project's state to the payments section", () => {
    expect(
      screen.getByLabelText("Status for KSEB Portal Registration / PM Surya Ghar"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("payments")).toHaveAttribute("data-cancellation", "");
  });
});

describe("going back", () => {
  afterEach(() => window.sessionStorage.clear());

  it("goes back to the tracker as this person left it — board or list, filters and all", async () => {
    window.sessionStorage.setItem(
      returnViewKey("/projects", ADMIN.id),
      "/projects?view=list&status=closed",
    );
    await renderPage(ADMIN, project());
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute(
      "href",
      "/projects?view=list&status=closed",
    );
  });

  it("goes to the plain tracker when it was not opened from it in this tab", async () => {
    await renderPage(RAVI_PROFILE, project());
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/projects");
  });
});

describe("the office's view of incentive instalments", () => {
  beforeEach(async () => {
    await renderPage(
      ADMIN,
      project({
        coordinators: [RAVI(RAVI_PAID_IN_PART), ABHIJITH(ABHIJITH_PAID_IN_PART)],
      }),
    );
  });

  it("lists every coordinator's instalments in their own block, and can record, edit and remove them", () => {
    const ravi = within(screen.getByRole("group", { name: "Incentive for Ravi Kumar" }));
    expect(ravi.getByRole("list", { name: "Payments to Ravi Kumar" })).toHaveTextContent(
      "Cheque 004211",
    );
    expect(ravi.getByRole("button", { name: "Record payment for Ravi Kumar" })).toBeEnabled();
    expect(ravi.getAllByRole("button", { name: /^edit the/i })).toHaveLength(2);
    expect(ravi.getAllByRole("button", { name: /^remove the/i })).toHaveLength(2);

    const abhijith = within(screen.getByRole("group", { name: "Incentive for Abhijith Nair" }));
    expect(abhijith.getByRole("list", { name: "Payments to Abhijith Nair" })).toHaveTextContent(
      "Abhijith only",
    );
  });

  it("totals the sale as agreed, paid and where it stands", () => {
    const row = screen.getByText("Incentives", { selector: "dt" }).nextElementSibling;
    expect(row).toHaveTextContent(formatCurrency(9500));
    expect(row).toHaveTextContent(`${formatCurrency(5000)} paid`);
    expect(row).toHaveTextContent("Partly paid");
  });

  it("has no read-only 'your incentive' section — that is for the coordinator", () => {
    expect(screen.queryByText("Your incentive payments")).not.toBeInTheDocument();
  });
});

describe("the office's view of a refunded project", () => {
  beforeEach(async () => {
    await renderPage(ADMIN, project({ ...REFUNDED }));
  });

  it("says so in the header and the status card, with who recorded it", () => {
    expect(screen.getAllByText("Refunded").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Recorded by")).toBeInTheDocument();
    expect(screen.getByText("BSS Admin")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reinstate" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark refunded" })).not.toBeInTheDocument();
  });

  it("freezes the milestones, and says how to unlock them", () => {
    expect(screen.getByText("Reinstate the project to change its milestones.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /complete next milestone/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("still lets the office change or clear an incentive that will not be paid", () => {
    expect(screen.getByRole("group", { name: "Incentive for Ravi Kumar" })).toBeInTheDocument();
    expect(screen.getByRole("form", { name: "Agreed incentive for Ravi Kumar" })).toBeInTheDocument();
  });

  it("owes nothing, and the payments section knows", () => {
    expect(screen.getByTestId("payments")).toHaveAttribute("data-cancellation", "refunded");
    const payment = screen.getByText("Payment", { selector: "dt" }).nextElementSibling;
    expect(payment).toHaveTextContent("Nothing due — refunded");
  });

  it("shows where the feasibility clock stopped, not a running one", () => {
    expect(screen.getByText(/Stopped — project refunded/)).toBeInTheDocument();
  });
});

describe("a sale whose ledger holds a refund and a write-off", () => {
  // ₹1,95,000 sale: ₹20,000 advance + ₹1,80,000 contract − ₹10,000 refunded
  // = ₹1,90,000 held, and the ₹5,000 left is written off.
  const LEDGER = [
    { id: "a", amount: 180000, purpose: "contract", paid_on: "2026-09-01", paid_by_office: false },
    { id: "b", amount: 10000, purpose: "refund", paid_on: "2026-09-20", paid_by_office: false },
    {
      id: "c",
      amount: 5000,
      purpose: "write_off",
      paid_on: "2026-09-21",
      paid_by_office: false,
      notes: "Customer short at handover",
    },
  ] as unknown as Payment[];

  beforeEach(async () => {
    payments.listForWorkOrder.mockResolvedValue(LEDGER);
    await renderPage(ADMIN, project({ is_completed: true }));
  });

  it("reads Received net of the refund, like the ledger and the lists", () => {
    const received = screen.getByText("Received", { selector: "dt" }).nextElementSibling;
    expect(received).toHaveTextContent(formatCurrency(190000));
    expect(received).not.toHaveTextContent(formatCurrency(200000));
  });

  it("calls a written-off balance settled, not 'Payment pending'", () => {
    const payment = screen.getByText("Payment", { selector: "dt" }).nextElementSibling;
    expect(payment).toHaveTextContent("Settled — written off");
    expect(payment).not.toHaveTextContent(/Payment pending|Paid in full/);
  });

  it("tells the cancel dialog what is held now and that nothing is still outstanding", async () => {
    await userEvent.click(screen.getByRole("button", { name: "Mark cancelled" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(`${formatCurrency(190000)} collected stays in the ledger`);
    expect(dialog).not.toHaveTextContent(/balance is no longer counted as outstanding/);
  });
});

describe("a coordinator's view of a shared project", () => {
  beforeEach(async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(project()));
  });

  it("sees their own incentive and nobody else's", () => {
    const row = screen.getByText("Your incentive", { selector: "dt" }).nextElementSibling;
    expect(row).toHaveTextContent("2,000");
    // Abhijith's ₹3,500 never reaches the page.
    expect(screen.queryByText(/3,500/)).not.toBeInTheDocument();
    expect(screen.queryByText("Incentives", { selector: "dt" })).not.toBeInTheDocument();
    expect(screen.queryByText("Coordinator incentives")).not.toBeInTheDocument();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  });

  it("sees the team and can edit the work order, but changes nothing on the project", () => {
    expect(screen.getByText("Abhijith Nair")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /edit details/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Change" })).not.toBeInTheDocument();
    expect(screen.queryByText("Project status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /mark (cancelled|refunded)/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /complete next milestone/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save settings/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("opens the client's tickets and raises a new one, without the charges", () => {
    expect(screen.getByText("Service Tickets")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /bss-2610-1001/i })).toHaveAttribute(
      "href",
      "/tickets/t1",
    );
    expect(screen.getByRole("link", { name: /raise a ticket/i })).toHaveAttribute(
      "href",
      "/tickets/new?project_id=p1",
    );
    expect(screen.queryByRole("link", { name: /new ticket/i })).not.toBeInTheDocument();
    expect(screen.getByText("Closed in 1d 6h")).toBeInTheDocument();
    expect(tickets.listByProject).toHaveBeenCalledWith("p1");
  });
});

describe("a coordinator's view of their incentive payments", () => {
  /** What Ravi loads: his own instalments; RLS hides Abhijith's row and its payments. */
  const asRavi = () =>
    project({
      coordinators: [RAVI(RAVI_PAID_IN_PART), ABHIJITH(null)],
    });

  beforeEach(async () => {
    await renderPage(RAVI_PROFILE, asRavi());
  });

  it("reads what was agreed, what was paid, each payment and what is to come — only his own", () => {
    const section = screen.getByText("Your incentive payments").closest('[data-slot="card"]')!;
    const own = within(section as HTMLElement);
    expect(own.getByText("Agreed").nextElementSibling).toHaveTextContent(formatCurrency(6000));
    expect(own.getByText("Paid").nextElementSibling).toHaveTextContent(formatCurrency(4000));
    expect(own.getByText("Still to pay").nextElementSibling).toHaveTextContent(
      formatCurrency(2000),
    );
    expect(own.getByRole("list", { name: "Payments to you" })).toHaveTextContent("Cheque 004211");
    expect(own.getByText("Partly paid")).toBeInTheDocument();
  });

  it("never sees a partner's amount, payments or notes — nor any control to record one", () => {
    expect(screen.queryByText(/3,500/)).not.toBeInTheDocument();
    expect(screen.queryByText("Abhijith only")).not.toBeInTheDocument();
    expect(screen.queryByText(/Payments to Abhijith/)).not.toBeInTheDocument();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /^Incentive for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /record payment/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(edit|remove) the/i })).not.toBeInTheDocument();
  });

  it("the summary card's row reads the same figures", () => {
    const row = screen.getByText("Your incentive", { selector: "dt" }).nextElementSibling;
    expect(row).toHaveTextContent(formatCurrency(6000));
    expect(row).toHaveTextContent(`${formatCurrency(4000)} paid`);
  });
});

describe("a coordinator whose incentive is not set yet", () => {
  it("is told so, not shown zeros", async () => {
    await renderPage(
      RAVI_PROFILE,
      project({
        coordinators: [RAVI({ amount: null, paid_on: null, payments: [], paid: 0 }), ABHIJITH(null)],
      }),
    );
    expect(
      screen.getByText("The office has not set your incentive on this sale yet."),
    ).toBeInTheDocument();
  });
});

describe("a coordinator's view of a refunded project", () => {
  beforeEach(async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(project({ ...REFUNDED })));
  });

  it("is a read-only banner with the office's remarks", () => {
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("This project was refunded on 01 Oct 2026.");
    expect(within(banner).getByText("Refunded ₹50,000 by bank transfer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reinstate" })).not.toBeInTheDocument();
    // Who recorded it is the office's business.
    expect(screen.queryByText("Recorded by")).not.toBeInTheDocument();
  });

  it("has frozen milestones", () => {
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });
});

describe("a custom plan's project", () => {
  it("has one Handover step, no KSEB, and is handed over rather than advanced", async () => {
    await renderPage(ADMIN, customPlan());

    expect(screen.getAllByText("Handover").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("Status for Handover")).toBeInTheDocument();
    expect(screen.queryByText("KSEB / ANERT Milestones")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mark handed over/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /complete next milestone/i })).not.toBeInTheDocument();

    expect(
      screen.getByText("Custom plan — no KSEB registration or feasibility."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Feasibility validity")).not.toBeInTheDocument();
    expect(screen.queryByText(/feasibility not set/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /save settings/i })).not.toBeInTheDocument();
    expect(screen.getByText("Custom plan")).toBeInTheDocument();
  });

  it("keeps incentives, payments and tickets like any sale", async () => {
    await renderPage(ADMIN, customPlan());
    expect(screen.getByRole("group", { name: "Incentive for Ravi Kumar" })).toBeInTheDocument();
    expect(screen.getByTestId("payments")).toBeInTheDocument();
    expect(screen.getByText("Service Tickets")).toBeInTheDocument();
  });
});

describe("deleting", () => {
  it("offers the office Delete project, and says what happens to the incentives", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN, project());

    await user.click(screen.getByRole("button", { name: "Delete project" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this project?" });
    expect(dialog).toHaveTextContent("Its work order is returned to pending");
    expect(dialog).toHaveTextContent(
      "Coordinator incentives stay with the sale and reappear if it is approved again.",
    );
  });

  it("offers Delete sale next to it, saying everything that goes with the sale", async () => {
    const user = userEvent.setup();
    payments.listForWorkOrder.mockResolvedValue([
      { id: "a", amount: 50000, purpose: "contract", paid_on: "2026-09-01" },
      { id: "b", amount: 4720, purpose: "kseb_fees", paid_on: "2026-09-02" },
    ] as unknown as Payment[]);
    await renderPage(ADMIN, project());

    await user.click(screen.getByRole("button", { name: "Delete sale" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this sale?" });
    expect(dialog).toHaveAccessibleDescription(
      "This permanently deletes the sale Anand Kumar, its project and milestones, 2 ledger entries and every coordinator's incentive. Service tickets stay but lose their link to the project. This cannot be undone.",
    );
    expect(within(dialog).getByRole("button", { name: "Delete sale" })).toBeInTheDocument();
  });

  it("posts the sale's work order with back=projects", async () => {
    const user = userEvent.setup();
    const { deleteWorkOrder } = await import("@/app/(app)/work-orders/actions");
    await renderPage(ADMIN, project());

    await user.click(screen.getByRole("button", { name: "Delete sale" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this sale?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete sale" }));

    await vi.waitFor(() => expect(deleteWorkOrder).toHaveBeenCalledTimes(1));
    const formData = vi.mocked(deleteWorkOrder).mock.calls[0][0] as FormData;
    expect(formData.get("id")).toBe("wo1");
    expect(formData.get("back")).toBe("projects");
  });

  it("gives the office ledger deletes and incentive deletes", async () => {
    await renderPage(ADMIN, project());
    expect(screen.getByTestId("payments")).toHaveAttribute("data-can-delete", "true");
    expect(
      screen.getByRole("button", { name: "Delete Ravi Kumar's incentive" }),
    ).toBeInTheDocument();
  });

  it("offers the Super Admin the same", async () => {
    await renderPage(SUPERADMIN, project());
    expect(screen.getByRole("button", { name: "Delete project" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete sale" })).toBeInTheDocument();
    expect(screen.getByTestId("payments")).toHaveAttribute("data-can-delete", "true");
  });

  it("never offers a coordinator a delete", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(project()));
    expect(screen.queryByRole("button", { name: /^delete/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("payments")).toHaveAttribute("data-can-delete", "false");
  });
});

describe("access", () => {
  it("a project RLS hides is a 404", async () => {
    vi.mocked(requireWorkOrderRole).mockResolvedValue(RAVI_PROFILE);
    projects.byId.mockResolvedValue(null);
    await expect(
      ProjectDetailPage({
        params: Promise.resolve({ id: "p1" }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NOT_FOUND");
  });

  it("someone who is not on the sale gets no service history and no edit link", async () => {
    // Should not happen (RLS hides the project), but the page does not rely on it.
    await renderPage(
      { ...RAVI_PROFILE, id: "stranger" } as Profile,
      asSeenByRavi(project()),
    );
    expect(tickets.listByProject).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: /edit details/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Service Tickets")).not.toBeInTheDocument();
    expect(screen.queryByText("Your incentive")).not.toBeInTheDocument();
  });
});

describe("days in the current stage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T06:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("the current milestone says how long the project has been in it", async () => {
    // 2 Dec, 11:30 IST → 17 Dec: 15 days.
    await renderPage(ADMIN, project({ stage_entered_at: "2026-12-02T06:00:00Z" }));
    expect(screen.getByText("In this stage for 15 days")).toBeInTheDocument();
  });

  it("coordinators see it too", async () => {
    await renderPage(
      RAVI_PROFILE,
      asSeenByRavi(project({ stage_entered_at: "2026-12-16T06:00:00Z" })),
    );
    expect(screen.getByText("In this stage for 1 day")).toBeInTheDocument();
  });

  it("a custom plan is waiting for its handover", async () => {
    await renderPage(ADMIN, customPlan({ stage_entered_at: "2026-12-14T06:00:00Z" }));
    expect(screen.getByText("Waiting for handover · 3 days")).toBeInTheDocument();
  });

  it("says nothing once commissioned or cancelled", async () => {
    await renderPage(
      ADMIN,
      project({ stage_entered_at: "2026-12-02T06:00:00Z", is_completed: true }),
    );
    expect(screen.queryByText(/in this stage/i)).not.toBeInTheDocument();
    cleanupRender();
    await renderPage(ADMIN, project({ stage_entered_at: "2026-12-02T06:00:00Z", ...REFUNDED }));
    expect(screen.queryByText(/in this stage/i)).not.toBeInTheDocument();
  });
});

describe("commissioning a solar plant", () => {
  const THREE_STEPS: ProjectDetail["milestones"] = [
    ...MILESTONES,
    {
      id: "m3",
      project_id: "p1",
      stage: "structure_fabrication",
      sort_order: 3,
      status: "pending",
      notes: null,
      completed_at: null,
    },
  ];

  it("asks for both brands when the next step is the last, prefilled and with suggestions", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN, project({ panel_brand: "Demo Panels A" }));

    const button = screen.getByRole("button", { name: /complete next milestone/i });
    expect(button).toHaveAttribute("type", "button");
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Commission the plant" });
    expect(dialog).toHaveTextContent("This completes Material Dispatch (Panels & Structure)");
    expect(within(dialog).getByLabelText(/^panel brand/i)).toHaveValue("Demo Panels A");
    expect(within(dialog).getByLabelText(/^inverter brand/i)).toHaveValue("");
    expect(within(dialog).getByLabelText(/^inverter brand/i)).toBeRequired();
    expect(dialog.querySelector('datalist option[value="Demo Inverters X"]')).not.toBeNull();
    expect(within(dialog).getByRole("button", { name: "Commission plant" })).toBeInTheDocument();
  });

  it("completes an earlier step outright", async () => {
    await renderPage(ADMIN, project({ milestones: THREE_STEPS }));
    expect(screen.getByRole("button", { name: /complete next milestone/i })).toHaveAttribute(
      "type",
      "submit",
    );
  });

  it("says on the last open step that the brands are needed, until they are recorded", async () => {
    await renderPage(ADMIN, project({ milestones: THREE_STEPS }));
    expect(screen.getAllByText(/record the panel and inverter brands under plant equipment/i)).toHaveLength(1);

    cleanupRender();
    await renderPage(
      ADMIN,
      project({
        milestones: THREE_STEPS,
        panel_brand: "Demo Panels A",
        inverter_brand: "Demo Inverters X",
      }),
    );
    expect(screen.queryByText(/record the panel and inverter brands/i)).not.toBeInTheDocument();
  });

  describe("every step done but the plant not commissioned (a commissioning that stopped half-way)", () => {
    const ALL_DONE: ProjectDetail["milestones"] = MILESTONES.map((m) => ({
      ...m,
      status: "completed" as const,
      completed_at: "2026-12-01T05:00:00Z",
    }));

    it("offers the commissioning dialog to finish it, named after the last step", async () => {
      const user = userEvent.setup();
      await renderPage(ADMIN, project({ milestones: ALL_DONE }));
      const button = screen.getByRole("button", { name: /finish commissioning/i });
      expect(button).toHaveAttribute("type", "button");
      await user.click(button);
      const dialog = await screen.findByRole("dialog", { name: "Commission the plant" });
      expect(dialog).toHaveTextContent(
        "Material Dispatch (Panels & Structure), the last step, is marked done, but the plant is not commissioned yet.",
      );
      expect(within(dialog).getByLabelText(/^inverter brand/i)).toBeRequired();
    });

    it("says on the last step that the brands are needed", async () => {
      await renderPage(ADMIN, project({ milestones: ALL_DONE }));
      expect(
        screen.getAllByText(/record the panel and inverter brands under plant equipment/i),
      ).toHaveLength(1);
    });

    it("offers nothing once the plant is commissioned", async () => {
      await renderPage(ADMIN, project({ milestones: ALL_DONE, is_completed: true }));
      expect(
        screen.queryByRole("button", { name: /complete next milestone|finish commissioning/i }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/record the panel and inverter brands/i)).not.toBeInTheDocument();
    });
  });

  it("hands a custom plan over outright, with no brand hint", async () => {
    await renderPage(ADMIN, customPlan());
    expect(screen.getByRole("button", { name: /mark handed over/i })).toHaveAttribute(
      "type",
      "submit",
    );
    expect(screen.queryByText(/record the panel and inverter brands/i)).not.toBeInTheDocument();
  });

  it("works without the recorded brands", async () => {
    equipment.brands.mockRejectedValue(new Error("down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderPage(ADMIN, project());
    expect(screen.getByRole("button", { name: /complete next milestone/i })).toBeInTheDocument();
    error.mockRestore();
  });

  it("never reads the recorded brands for a coordinator", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(project()));
    expect(equipment.brands).not.toHaveBeenCalled();
  });
});

describe("plant equipment", () => {
  const section = () =>
    within(screen.getByText("Plant equipment").closest('[data-slot="card"]') as HTMLElement);

  it("the office records the brands; none yet reads 'Not recorded'", async () => {
    await renderPage(ADMIN, project());
    expect(section().getAllByText("Not recorded")).toHaveLength(2);
    expect(section().getByText("Both are needed before the plant is commissioned.")).toBeInTheDocument();
    expect(section().getByRole("button", { name: "Record brands" })).toBeInTheDocument();
  });

  it("a coordinator reads them and changes nothing", async () => {
    await renderPage(
      RAVI_PROFILE,
      asSeenByRavi(project({ panel_brand: "Demo Panels A", inverter_brand: "Demo Inverters X" })),
    );
    expect(section().getByText("Demo Panels A")).toBeInTheDocument();
    expect(section().getByText("Demo Inverters X")).toBeInTheDocument();
    expect(section().queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("invoices & certificates", () => {
  const section = () =>
    within(screen.getByText("Invoices & certificates").closest('[data-slot="card"]') as HTMLElement);
  const PAID_UP = [
    { id: "a", amount: 175000, purpose: "contract", paid_on: "2026-11-01", paid_by_office: false },
  ] as unknown as Payment[];

  it("are due after commissioning and full payment", async () => {
    await renderPage(ADMIN, project());
    expect(section().getByText("After commissioning and full payment.")).toBeInTheDocument();
    expect(section().queryByRole("button")).not.toBeInTheDocument();
  });

  it("wait for the money on a commissioned plant", async () => {
    await renderPage(ADMIN, project({ is_completed: true }));
    expect(
      section().getByText(`Waiting for full payment — ${formatCurrency(175000)} due.`),
    ).toBeInTheDocument();
  });

  it("are ready once it is fully paid — the office marks them handed over", async () => {
    payments.listForWorkOrder.mockResolvedValue(PAID_UP);
    await renderPage(ADMIN, project({ is_completed: true }));
    expect(section().getByText("Ready to hand over")).toBeInTheDocument();
    expect(section().getByRole("button", { name: /mark as handed over/i })).toBeInTheDocument();
  });

  it("a coordinator sees that they are ready, without the button", async () => {
    payments.listForWorkOrder.mockResolvedValue(PAID_UP);
    await renderPage(RAVI_PROFILE, asSeenByRavi(project({ is_completed: true })));
    expect(section().getByText("Ready to hand over")).toBeInTheDocument();
    expect(section().queryByRole("button")).not.toBeInTheDocument();
  });

  it("say when and by whom they were handed over, and the office can undo it", async () => {
    payments.listForWorkOrder.mockResolvedValue(PAID_UP);
    await renderPage(
      ADMIN,
      project({
        is_completed: true,
        documents_handed_over_on: "2026-12-10",
        documents_handed_over_by: "admin-1",
        documents_handed_over_by_name: "BSS Admin",
        documents_note: "Invoice and warranty cards",
      }),
    );
    expect(section().getByText("Handed over on 10 Dec 2026 by BSS Admin")).toBeInTheDocument();
    expect(section().getByText("Invoice and warranty cards")).toBeInTheDocument();
    expect(section().getByRole("button", { name: /undo/i })).toBeInTheDocument();
  });

  it("handed over before the app tracked handovers: no day and nobody, and the office can undo it", async () => {
    payments.listForWorkOrder.mockResolvedValue(PAID_UP);
    await renderPage(
      ADMIN,
      project({ is_completed: true, documents_handed_over_before_tracking: true }),
    );
    expect(section().getByText("Handed over before the app tracked handovers")).toBeInTheDocument();
    expect(section().queryByText("Ready to hand over")).not.toBeInTheDocument();
    expect(section().queryByRole("button", { name: /mark as handed over/i })).not.toBeInTheDocument();
    expect(section().getByRole("button", { name: /undo/i })).toBeInTheDocument();
    cleanupRender();

    // A coordinator sees it, without the button.
    await renderPage(
      RAVI_PROFILE,
      asSeenByRavi(project({ is_completed: true, documents_handed_over_before_tracking: true })),
    );
    expect(section().getByText("Handed over before the app tracked handovers")).toBeInTheDocument();
    expect(section().queryByRole("button")).not.toBeInTheDocument();
  });

  it("are not due on a cancelled project", async () => {
    await renderPage(ADMIN, project({ is_completed: true, ...REFUNDED }));
    expect(section().getByText("Not due — this project was refunded.")).toBeInTheDocument();
  });
});

describe("WhatsApp updates for the client", () => {
  /** The project with the client's phone set to `phone`. */
  const withPhone = (phone: string | null, over: Partial<ProjectDetail> = {}) => {
    const p = project(over);
    p.work_order = { ...p.work_order!, client_phone: phone };
    return p;
  };
  const menuButton = () => screen.getByRole("button", { name: /whatsapp client/i });
  const callout = () => screen.queryByRole("status", { name: "WhatsApp update" });

  async function openMenu() {
    const user = userEvent.setup();
    const trigger = menuButton();
    trigger.focus();
    await user.keyboard("{Enter}");
    return screen.findByRole("menu");
  }

  it("the office picks the update that fits the project, each a link to the client's chat", async () => {
    await renderPage(ADMIN, project());
    const menu = await openMenu();
    const items = within(menu).getAllByRole("menuitem");
    // The survey was done after the project started: that news first.
    expect(items.map((item) => item.textContent)).toEqual([
      "KSEB Portal Registration / PM Surya Ghar complete",
      "Work started",
    ]);
    for (const item of items) {
      expect(item).toHaveAttribute("target", "_blank");
      expect(item).toHaveAttribute("rel", "noopener noreferrer");
      expect(item.getAttribute("href")).toMatch(/^https:\/\/wa\.me\/919876543210\?text=Dear%20Anand%20Kumar/);
    }
    expect(decodeURIComponent(items[0].getAttribute("href")!.split("text=")[1])).toContain(
      "KSEB Portal Registration / PM Surya Ghar is complete.\nNext: Material Dispatch (Panels & Structure).",
    );
  });

  it("the sale's coordinator has it too", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(project()));
    expect(menuButton()).toBeEnabled();
  });

  it("is disabled with the reason when the client has no mobile number", async () => {
    await renderPage(ADMIN, withPhone("0471-2439322"));
    expect(menuButton()).toBeDisabled();
    expect(menuButton()).toHaveAccessibleDescription(
      "Could not read a mobile number from the client's phone, so WhatsApp cannot be opened.",
    );
    cleanupRender();

    await renderPage(ADMIN, withPhone(null));
    expect(menuButton()).toHaveAccessibleDescription("No client phone number on file.");
  });

  it("offers nothing on a cancelled or refunded project", async () => {
    await renderPage(ADMIN, project(REFUNDED));
    expect(screen.queryByRole("button", { name: /whatsapp client/i })).not.toBeInTheDocument();
  });

  it("after the office records news (?wa=), a callout offers that message in one tap", async () => {
    await renderPage(ADMIN, project(), { wa: "done.kseb_portal_registration" });
    const box = callout();
    expect(box).toHaveTextContent("Let Anand Kumar know on WhatsApp");
    expect(box).toHaveTextContent("KSEB Portal Registration / PM Surya Ghar complete");
    const send = within(box!).getByRole("link", { name: /send on whatsapp/i });
    expect(send).toHaveAttribute("target", "_blank");
    expect(send).toHaveAttribute("rel", "noopener noreferrer");
    expect(decodeURIComponent(send.getAttribute("href")!)).toContain(
      "https://wa.me/919876543210?text=Dear Anand Kumar,",
    );
    // Dismissing is the same page without ?wa=.
    expect(within(box!).getByRole("link", { name: /dismiss/i })).toHaveAttribute("href", "/projects/p1");
  });

  it("the commissioning and the documents handed over, once they are true", async () => {
    const commissioned = project({
      is_completed: true,
      completed_at: "2026-12-12T09:00:00Z",
      documents_handed_over_on: "2026-12-14",
    });
    await renderPage(ADMIN, commissioned, { wa: "commissioned" });
    expect(callout()).toHaveTextContent("Plant commissioned");
    cleanupRender();

    await renderPage(ADMIN, commissioned, { wa: "documents" });
    expect(callout()).toHaveTextContent("Documents handed over");
    const menu = await openMenu();
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Documents handed over",
      "Plant commissioned",
    ]);
  });

  it("no callout for news that is not true of the project, an unknown key, or no mobile number", async () => {
    await renderPage(ADMIN, project(), { wa: "commissioned" });
    expect(callout()).toBeNull();
    cleanupRender();
    await renderPage(ADMIN, project(), { wa: "done.panel_installation" });
    expect(callout()).toBeNull();
    cleanupRender();
    await renderPage(ADMIN, project(), { wa: "anything" });
    expect(callout()).toBeNull();
    cleanupRender();
    await renderPage(ADMIN, project(), { wa: ["started", "started"] });
    expect(callout()).toBeNull();
    cleanupRender();
    await renderPage(ADMIN, withPhone("0471-2439322"), { wa: "started" });
    expect(callout()).toBeNull();
    cleanupRender();
    await renderPage(ADMIN, project(REFUNDED), { wa: "started" });
    expect(callout()).toBeNull();
  });
});

describe("the Meter Installation step — the one a coordinator of the sale updates", () => {
  const AT_METER = (over: Partial<ProjectDetail> = {}) =>
    project({
      current_stage: "meter_installation",
      milestones: [
        { id: "m5", project_id: "p1", stage: "wcr_submitted", sort_order: 5, status: "completed", notes: null, completed_at: "2026-12-10T05:00:00Z", completed_on: "2026-12-10" },
        { id: "m6", project_id: "p1", stage: "meter_installation", sort_order: 6, status: "in_progress", notes: null, completed_at: null },
        { id: "m7", project_id: "p1", stage: "kseb_inspection_meter", sort_order: 7, status: "pending", notes: null, completed_at: null },
        { id: "m8", project_id: "p1", stage: "plant_commissioning", sort_order: 8, status: "pending", notes: null, completed_at: null },
      ],
      ...over,
    });

  it("the sale's coordinator can update the meter step and no other", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(AT_METER()));
    expect(screen.getByLabelText("Status for Meter Installation")).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^Status for/)).toHaveLength(1);
    expect(screen.queryByLabelText(/^Notes for/)).not.toBeInTheDocument();
  });

  it("is announced at the top to the coordinator whose step it is, with a way down to it", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(AT_METER()));
    const due = screen.getByTestId("meter-step-due");
    expect(due).toHaveTextContent("Your step now: Meter Installation.");
    const link = within(due).getByRole("link", { name: "Update this step" });
    const step = document.querySelector(link.getAttribute("href")!)!;
    expect(within(step as HTMLElement).getByLabelText("Status for Meter Installation")).toBeInTheDocument();
  });

  it("is not announced to the office, before its turn, or when done", async () => {
    await renderPage(ADMIN, AT_METER());
    expect(screen.queryByTestId("meter-step-due")).toBeNull();
    for (const statuses of [
      ["in_progress", "pending"],
      ["completed", "completed"],
    ] as const) {
      cleanupRender();
      const at = AT_METER();
      const milestones = at.milestones.map((m, i) => (i < 2 ? { ...m, status: statuses[i] } : m));
      await renderPage(RAVI_PROFILE, asSeenByRavi({ ...at, milestones }));
      expect(screen.queryByTestId("meter-step-due")).toBeNull();
    }
  });

  it("the office has every step", async () => {
    await renderPage(ADMIN, AT_METER());
    expect(screen.getAllByLabelText(/^Status for/)).toHaveLength(4);
  });

  it("a coordinator not on the sale has no control", async () => {
    await renderPage({ ...RAVI_PROFILE, id: "stranger" } as Profile, asSeenByRavi(AT_METER()));
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("not on a cancelled or commissioned project", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(AT_METER(REFUNDED)));
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
    cleanupRender();
    await renderPage(RAVI_PROFILE, asSeenByRavi(AT_METER({ is_completed: true })));
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });

  it("not on a custom plan, which has no meter step", async () => {
    await renderPage(RAVI_PROFILE, asSeenByRavi(customPlan()));
    expect(screen.queryByLabelText(/^Status for/)).not.toBeInTheDocument();
  });
});
