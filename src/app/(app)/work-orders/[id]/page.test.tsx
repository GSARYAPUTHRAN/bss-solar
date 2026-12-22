// @vitest-environment jsdom
// The work order's page shows the same payment pieces as the project's payments
// section: the contract summary, the advance line and the ledger. These render
// it for a sale with every kind of entry in its ledger.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
  redirect: vi.fn(),
  unstable_rethrow: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ requireWorkOrderRole: vi.fn() }));
vi.mock("@/server/data", () => ({
  profilesRepository: { coordinatorDirectory: vi.fn() },
  workOrdersRepository: { byId: vi.fn(), loanHandlerNames: vi.fn() },
}));
vi.mock("@/server/data/payments.repository", () => ({
  paymentsRepository: { listForWorkOrder: vi.fn() },
}));
vi.mock("../actions", () => ({
  approveWorkOrder: vi.fn(),
  rejectWorkOrder: vi.fn(),
  deleteWorkOrder: vi.fn(),
  deleteWorkOrders: vi.fn(),
  setWorkOrderCoordinators: vi.fn(),
  setLoanHandler: vi.fn(),
}));
vi.mock("@/app/(app)/payments/actions", () => ({
  recordPayment: vi.fn(),
  updatePayment: vi.fn(),
  deletePayment: vi.fn(),
  writeOffBalance: vi.fn(),
}));

import { requireWorkOrderRole } from "@/lib/auth";
import { profilesRepository, workOrdersRepository } from "@/server/data";
import { paymentsRepository } from "@/server/data/payments.repository";
import { formatCurrency, formatDate, todayISO } from "@/lib/format";
import { addDays } from "@/lib/domain/dates";
import type { Payment, Profile } from "@/lib/types";
import type { WorkOrderDetail } from "@/server/data/work-orders.repository";
import { rejectWorkOrder, setLoanHandler } from "../actions";
import WorkOrderDetailPage from "./page";

const ADMIN = { id: "admin-1", role: "admin", full_name: "BSS Admin" } as Profile;
const SUPERADMIN = { id: "super-1", role: "superadmin", full_name: "BSS SuperAdmin" } as Profile;
const RAHUL = { id: "c1", role: "coordinator", full_name: "Rahul Menon" } as Profile;

function entry(overrides: Partial<Payment> & Pick<Payment, "id" | "amount">): Payment {
  return {
    work_order_id: "wo-1",
    paid_on: "2026-09-20",
    method: "bank_transfer",
    purpose: "contract",
    paid_by_office: false,
    reference: null,
    notes: null,
    recorded_by: "admin-1",
    created_at: "2026-09-20T10:00:00Z",
    updated_at: "2026-09-20T10:00:00Z",
    ...overrides,
  };
}

// ₹3,00,000 sold. ₹40,000 advance by UPI, ₹1,50,000 + ₹1,20,000 in, ₹10,000 back.
const WORK_ORDER = {
  id: "wo-1",
  coordinator_id: "c1",
  client_name: "Gopinathan Pillai",
  client_phone: "+91 98470 12121",
  address: "Ettumanoor, Kottayam",
  plan_type: "solar",
  plant_capacity: "5kW",
  plant_capacity_kw: 5,
  advance_amount: 40000,
  advance_method: "upi",
  advance_paid_on: "2025-02-04",
  advance_reference: "UPI 4410021199",
  total_cost: 300000,
  order_date: "2025-02-01",
  status: "approved",
  financing_type: "self",
  loan_bank_name: null,
  consumer_number: null,
  kseb_section: null,
  notes: null,
  coordinators: [{ id: "c1", full_name: "Rahul Menon", sort_order: 1, incentive: null }],
  project: {
    id: "proj-1",
    current_stage: "plant_commissioning",
    is_completed: true,
    cancellation: null,
  },
} as unknown as WorkOrderDetail;

const LEDGER = [
  entry({ id: "p1", amount: 150000, paid_on: "2025-03-01", reference: "UTR 6620091144" }),
  entry({ id: "p2", amount: 120000, paid_on: "2025-04-01", reference: "CHQ 003317" }),
  entry({
    id: "r1",
    amount: 10000,
    purpose: "refund",
    paid_on: "2025-04-20",
    reference: "UTR 6620099021",
  }),
  entry({
    id: "k1",
    amount: 4720,
    purpose: "kseb_fees",
    paid_on: "2025-02-02",
    method: "upi",
  }),
  entry({
    id: "k2",
    amount: 5720,
    purpose: "kseb_fees",
    paid_by_office: true,
    paid_on: "2025-02-03",
    method: "cash",
  }),
];

async function renderPage(
  profile: Profile,
  wo: WorkOrderDetail | null = WORK_ORDER,
  search: { error?: string; wa?: string | string[] } = {},
) {
  vi.mocked(requireWorkOrderRole).mockResolvedValue(profile);
  vi.mocked(workOrdersRepository.byId).mockResolvedValue(wo);
  const ui = await WorkOrderDetailPage({
    params: Promise.resolve({ id: "wo-1" }),
    searchParams: Promise.resolve(search),
  });
  return render(ui);
}

/** The value shown under a label. */
function valueOf(label: string): HTMLElement {
  const value = screen.getByText(label).nextElementSibling;
  if (!value) throw new Error(`no value for ${label}`);
  return value as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(paymentsRepository.listForWorkOrder).mockResolvedValue(LEDGER);
  vi.mocked(profilesRepository.coordinatorDirectory).mockResolvedValue([]);
  vi.mocked(workOrdersRepository.loanHandlerNames).mockResolvedValue(["Anu Thomas", "Biju"]);
});

describe("the work order's page — reads", () => {
  it("asks for the office's coordinator directory beside the order, not after it", async () => {
    vi.mocked(requireWorkOrderRole).mockResolvedValue(ADMIN);
    let release!: (wo: WorkOrderDetail) => void;
    vi.mocked(workOrdersRepository.byId).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const page = WorkOrderDetailPage({
      params: Promise.resolve({ id: "wo-1" }),
      searchParams: Promise.resolve({}),
    });
    await vi.waitFor(() => expect(workOrdersRepository.byId).toHaveBeenCalled());
    // The order has not answered yet, and the directory is already on its way.
    expect(profilesRepository.coordinatorDirectory).toHaveBeenCalledTimes(1);
    release(WORK_ORDER);
    render(await page);
    expect(profilesRepository.coordinatorDirectory).toHaveBeenCalledTimes(1);
  });

  it("does not read the directory for a coordinator who cannot change the team", async () => {
    await renderPage(RAHUL);
    expect(profilesRepository.coordinatorDirectory).not.toHaveBeenCalled();
  });
});

describe("the work order's page — payments", () => {
  it("heads the ledger with how and when the advance was paid", async () => {
    await renderPage(ADMIN);
    expect(
      screen.getByText(
        `Advance ${formatCurrency(40000)} · UPI · ${formatDate("2025-02-04")} · UPI 4410021199`,
      ),
    ).toBeInTheDocument();
  });

  it("splits what was collected, what went back and what is held", async () => {
    await renderPage(ADMIN);
    expect(valueOf("Collected")).toHaveTextContent(formatCurrency(310000));
    expect(valueOf("Refunded")).toHaveTextContent(`−${formatCurrency(10000)}`);
    expect(valueOf("Net received")).toHaveTextContent(formatCurrency(300000));
    expect(valueOf("Balance due")).toHaveTextContent(formatCurrency(0));
  });

  it("keeps the KSEB fees apart, the customer's from the office's", async () => {
    await renderPage(ADMIN);
    expect(valueOf("KSEB fees collected")).toHaveTextContent(formatCurrency(4720));
    expect(valueOf("KSEB fees paid by office")).toHaveTextContent(formatCurrency(5720));
  });

  it("lists a refund as a negative line and the office's fee with its tag", async () => {
    await renderPage(ADMIN);
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    const refund = rows.find((r) => within(r).getAllByRole("cell")[0].textContent === "Refund");
    expect(within(refund!).getByText(`−${formatCurrency(10000)}`)).toBeInTheDocument();
    expect(screen.getAllByText("Paid by office").length).toBeGreaterThan(0);
  });

  it("says a written-off sale is settled, with the reason in the ledger", async () => {
    vi.mocked(paymentsRepository.listForWorkOrder).mockResolvedValue([
      entry({ id: "p1", amount: 159200 }),
      entry({
        id: "w1",
        amount: 800,
        purpose: "write_off",
        method: "other",
        notes: "Customer was short at handover",
      }),
    ]);
    await renderPage(ADMIN, { ...WORK_ORDER, total_cost: 175000, advance_amount: 15000 });
    expect(screen.getByText(`Settled — ${formatCurrency(800)} written off`)).toBeInTheDocument();
    expect(
      screen.getAllByText("Written off — Customer was short at handover").length,
    ).toBeGreaterThan(0);
  });

  it("shows a coordinator the same figures, and no way to change them", async () => {
    await renderPage(RAHUL);
    expect(valueOf("Net received")).toHaveTextContent(formatCurrency(300000));
    expect(screen.getByText(/^Advance ₹/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /record payment|write off|edit refund/i })).toBeNull();
    // The way to the ledger's controls is the project, for the office only.
    expect(screen.getByRole("link", { name: /open the payments ledger/i })).toHaveAttribute(
      "href",
      "/projects/proj-1#payments",
    );
  });

  it("shows no advance line for a sale with no advance and nothing recorded", async () => {
    await renderPage(ADMIN, {
      ...WORK_ORDER,
      advance_amount: 0,
      advance_method: null,
      advance_paid_on: null,
      advance_reference: null,
    });
    expect(screen.queryByText(/^Advance ₹/)).not.toBeInTheDocument();
  });

  it("is not found for an order the viewer cannot see", async () => {
    await expect(renderPage(RAHUL, null)).rejects.toThrow("NOT_FOUND");
  });
});

describe("the work order's page — deleting", () => {
  /** The same sale before approval: no project yet. */
  const PENDING = { ...WORK_ORDER, status: "pending", project: null } as unknown as WorkOrderDetail;

  it("offers the office Delete, saying everything that goes with the sale", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN);

    await user.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete this work order?" });
    expect(dialog).toHaveAccessibleDescription(
      "This permanently deletes the sale Gopinathan Pillai, its project and milestones, 5 ledger entries and every coordinator's incentive. Service tickets stay but lose their link to the project. This cannot be undone.",
    );
    expect(within(dialog).getByRole("button", { name: "Delete work order" })).toBeInTheDocument();
  });

  it("offers the Super Admin the same Delete", async () => {
    await renderPage(SUPERADMIN);
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });

  it("never offers a coordinator a delete", async () => {
    await renderPage(RAHUL);
    expect(screen.queryByRole("button", { name: /^delete/i })).not.toBeInTheDocument();
  });

  it("with a project, sends ledger deletes to the project page", async () => {
    await renderPage(ADMIN);
    expect(screen.queryByRole("button", { name: /^delete (stage|refund|kseb)/i })).toBeNull();
    expect(
      screen.getByRole("link", { name: /record or correct payments on the project/i }),
    ).toHaveAttribute("href", "/projects/proj-1#payments");
  });

  it("before a project exists, lets a deleter delete a ledger entry here", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN, PENDING);

    // Each entry once in the desktop table and once in the phone cards.
    expect(screen.getAllByRole("button", { name: "Delete stage 1 payment" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Delete refund" })).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /record or correct payments/i })).toBeNull();

    await user.click(screen.getAllByRole("button", { name: "Delete refund" })[0]);
    expect(await screen.findByRole("dialog", { name: "Delete this refund?" })).toBeInTheDocument();
  });

  it("says less about a pending sale: it has no project or tickets yet", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN, PENDING);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("dialog")).toHaveAccessibleDescription(
      "This permanently deletes the sale Gopinathan Pillai, 5 ledger entries and every coordinator's incentive. This cannot be undone.",
    );
  });

  it("gives a coordinator no ledger delete on a pending sale either", async () => {
    await renderPage(RAHUL, PENDING);
    expect(screen.queryByRole("button", { name: /^delete/i })).toBeNull();
  });
});


describe("the work order's page — the KSEB feasibility date", () => {
  const today = todayISO();

  it("shows the date, its deadline and the days left while the order is pending", async () => {
    const date = addDays(today, -27);
    await renderPage(RAHUL, {
      ...WORK_ORDER,
      status: "pending",
      project: null,
      feasibility_date: date,
    } as WorkOrderDetail);
    const value = valueOf("KSEB feasibility date");
    expect(value).toHaveTextContent(formatDate(date));
    expect(value).toHaveTextContent(`deadline ${formatDate(addDays(date, 30))}`);
    expect(within(value).getByText("Expiring · 3 days left")).toBeInTheDocument();
  });

  it("counts down on a live project, and says how long ago it expired", async () => {
    const date = addDays(today, -32);
    await renderPage(ADMIN, {
      ...WORK_ORDER,
      feasibility_date: date,
      project: { id: "proj-1", current_stage: "material_dispatch", is_completed: false, cancellation: null },
    } as WorkOrderDetail);
    expect(within(valueOf("KSEB feasibility date")).getByText("Expired 2 days ago")).toBeInTheDocument();
  });

  it("shows the deadline without a countdown once the plant is commissioned", async () => {
    const date = addDays(today, -60);
    await renderPage(ADMIN, { ...WORK_ORDER, feasibility_date: date } as WorkOrderDetail);
    const value = valueOf("KSEB feasibility date");
    expect(value).toHaveTextContent(`deadline ${formatDate(addDays(date, 30))}`);
    expect(within(value).queryByText(/left|expired|expires/i)).toBeNull();
  });

  it("says when it has not been recorded", async () => {
    await renderPage(ADMIN, { ...WORK_ORDER, feasibility_date: null } as WorkOrderDetail);
    expect(valueOf("KSEB feasibility date")).toHaveTextContent("Not recorded yet");
  });

  it("is not shown for a custom plan, which has no KSEB process", async () => {
    await renderPage(ADMIN, {
      ...WORK_ORDER,
      plan_type: "custom",
      plant_capacity: "Inverter + panel",
      feasibility_date: null,
    } as WorkOrderDetail);
    expect(screen.queryByText("KSEB feasibility date")).toBeNull();
  });
});

describe("the work order's page — the site survey date and the approval gate", () => {
  const today = todayISO();
  const pending = (over: Record<string, unknown> = {}) =>
    ({
      ...WORK_ORDER,
      status: "pending",
      project: null,
      site_survey_on: addDays(today, -9),
      feasibility_date: addDays(today, -5),
      ...over,
    }) as unknown as WorkOrderDetail;
  const approveButton = () => screen.getByRole("button", { name: /approve & create project/i });

  it("shows the survey date beside the KSEB feasibility date", async () => {
    await renderPage(ADMIN, pending());
    expect(valueOf("Site survey date")).toHaveTextContent(formatDate(addDays(today, -9)));
  });

  it("says when it has not been recorded", async () => {
    await renderPage(ADMIN, pending({ site_survey_on: null }));
    expect(valueOf("Site survey date")).toHaveTextContent("Not recorded yet");
  });

  it("is not shown for a custom plan", async () => {
    await renderPage(ADMIN, pending({ plan_type: "custom", plant_capacity: "Inverter + panel", site_survey_on: null, feasibility_date: null }));
    expect(screen.queryByText("Site survey date")).toBeNull();
  });

  it("the office can approve a solar sale that has both dates", async () => {
    await renderPage(ADMIN, pending());
    expect(approveButton()).toBeEnabled();
    expect(screen.queryByTestId("approve-blocked")).toBeNull();
  });

  it.each([
    [{ site_survey_on: null }, "Record the site survey date before approving this work order."],
    [{ feasibility_date: null }, "Record the KSEB feasibility date before approving this work order."],
    [
      { site_survey_on: null, feasibility_date: null },
      "Record the site survey date and the KSEB feasibility date before approving this work order.",
    ],
  ])("Approve is disabled and explained when a date is missing (%j)", async (missing, message) => {
    await renderPage(ADMIN, pending(missing));
    expect(approveButton()).toBeDisabled();
    expect(approveButton()).toHaveAttribute("aria-describedby", "approve-blocked");
    expect(screen.getByTestId("approve-blocked")).toHaveTextContent(message);
    expect(within(screen.getByTestId("approve-blocked")).getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      "/work-orders/wo-1/edit",
    );
  });

  it("a custom plan is approvable without either", async () => {
    await renderPage(ADMIN, pending({ plan_type: "custom", plant_capacity: "Inverter + panel", site_survey_on: null, feasibility_date: null }));
    expect(approveButton()).toBeEnabled();
  });

  it.each([
    [{ site_survey_on: null }, "the site survey date is recorded", "Add the date", "site_survey_on"],
    [{ feasibility_date: null }, "the KSEB feasibility date is recorded", "Add the date", "feasibility_date"],
    [
      { site_survey_on: null, feasibility_date: null },
      "the site survey date and the KSEB feasibility date are recorded",
      "Add the dates",
      "site_survey_on",
    ],
  ])("tells the sale's coordinator what the approval waits for (%j)", async (missing, words, link, field) => {
    await renderPage(RAHUL, pending(missing));
    const note = screen.getByTestId("approve-blocked");
    expect(note).toHaveTextContent(`The office can approve this once ${words}.`);
    expect(within(note).getByRole("link", { name: link })).toHaveAttribute(
      "href",
      `/work-orders/wo-1/edit#${field}`,
    );
  });

  it("says nothing to the coordinator once both are in, or once the order was rejected", async () => {
    await renderPage(RAHUL, pending());
    expect(screen.queryByTestId("approve-blocked")).toBeNull();
    cleanup();
    // The dates are the office's by then: there is nothing for them to add.
    await renderPage(RAHUL, pending({ status: "rejected", site_survey_on: null }));
    expect(screen.queryByTestId("approve-blocked")).toBeNull();
  });

  it("puts the decision before the details", async () => {
    await renderPage(ADMIN, pending());
    const details = screen.getByText("Order Information");
    expect(
      approveButton().compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("asks before rejecting", async () => {
    const user = userEvent.setup();
    await renderPage(ADMIN, pending());
    await user.click(screen.getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("dialog", { name: "Reject this work order?" });
    expect(rejectWorkOrder).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Reject" }));
    expect(rejectWorkOrder).toHaveBeenCalledTimes(1);
    expect(vi.mocked(rejectWorkOrder).mock.calls[0][0].get("id")).toBe("wo-1");
  });

  it("a coordinator gets no Approve at all", async () => {
    await renderPage(RAHUL, pending({ site_survey_on: null }));
    expect(screen.queryByRole("button", { name: /approve & create project/i })).toBeNull();
  });
});

describe("the work order's page — telling the client the work has started", () => {
  /** Approved, its project under way. */
  const UNDER_WAY = {
    ...WORK_ORDER,
    project: { id: "proj-1", current_stage: "material_dispatch", is_completed: false, cancellation: null },
  } as WorkOrderDetail;
  const callout = () => screen.queryByRole("status", { name: "WhatsApp update" });

  it("offers the 'work started' message as a link to the client's chat", async () => {
    await renderPage(RAHUL, UNDER_WAY);
    const link = screen.getByRole("link", { name: "WhatsApp client: Work started" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    const href = link.getAttribute("href")!;
    expect(href).toMatch(/^https:\/\/wa\.me\/919847012121\?text=/);
    expect(decodeURIComponent(href.split("text=")[1])).toBe(
      [
        "Dear Gopinathan Pillai,",
        "",
        "Work on your 5kW solar plant has started. We will keep you updated.",
        "",
        "— BSS Solar",
      ].join("\n"),
    );
    expect(callout()).toBeNull();
  });

  it("is disabled with the reason when the client has no mobile number", async () => {
    await renderPage(ADMIN, { ...UNDER_WAY, client_phone: "0481-2531234" } as WorkOrderDetail);
    const button = screen.getByRole("button", { name: /whatsapp client/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      "Could not read a mobile number from the client's phone, so WhatsApp cannot be opened.",
    );
  });

  it("is not offered before approval, once commissioned, or on a cancelled project", async () => {
    for (const wo of [
      { ...WORK_ORDER, status: "pending", project: null },
      WORK_ORDER,
      { ...UNDER_WAY, project: { ...UNDER_WAY.project!, cancellation: "cancelled" } },
    ]) {
      await renderPage(ADMIN, wo as WorkOrderDetail, { wa: "started" });
      expect(screen.queryByRole("link", { name: /whatsapp client/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /whatsapp client/i })).toBeNull();
      expect(callout()).toBeNull();
      cleanup();
    }
  });

  it("after approving (?wa=started), a callout offers it in one tap", async () => {
    await renderPage(ADMIN, UNDER_WAY, { wa: "started" });
    const box = callout()!;
    expect(box).toHaveTextContent("Let Gopinathan Pillai know on WhatsApp");
    expect(box).toHaveTextContent("Work started");
    expect(within(box).getByRole("link", { name: /send on whatsapp/i }).getAttribute("href")).toMatch(
      /^https:\/\/wa\.me\/919847012121\?text=/,
    );
    expect(within(box).getByRole("link", { name: /dismiss/i })).toHaveAttribute("href", "/work-orders/wo-1");
  });

  it("no callout for any other key", async () => {
    await renderPage(ADMIN, UNDER_WAY, { wa: "commissioned" });
    expect(callout()).toBeNull();
  });
});

describe("the work order's page — who handles the loan", () => {
  const loan = (over: Record<string, unknown> = {}) =>
    ({ ...WORK_ORDER, financing_type: "loan", loan_handled_by: null, ...over }) as unknown as WorkOrderDetail;

  it("lets the office name the person here, with the names in use suggested", async () => {
    const user = userEvent.setup();
    vi.mocked(setLoanHandler).mockResolvedValue({ ok: true, data: { message: "Loan handled by Biju." } });
    await renderPage(ADMIN, loan());
    await user.click(screen.getByRole("button", { name: "Assign loan handler" }));
    const dialog = await screen.findByRole("dialog", { name: "Loan handled by" });
    expect([...dialog.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"))).toEqual([
      "Anu Thomas",
      "Biju",
    ]);
    await user.type(within(dialog).getByLabelText("Name"), "Biju");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const sent = vi.mocked(setLoanHandler).mock.calls[0][1];
    expect([sent.get("id"), sent.get("loan_handled_by")]).toEqual(["wo-1", "Biju"]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the name typed when the save is refused", async () => {
    const user = userEvent.setup();
    vi.mocked(setLoanHandler).mockResolvedValue({ ok: false, error: "No longer on a bank loan." });
    await renderPage(ADMIN, loan({ loan_handled_by: "Biju" }));
    await user.click(screen.getByRole("button", { name: "Change loan handler" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), " K");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("No longer on a bank loan.");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Biju K");
  });

  it("is only read by a coordinator, and is not there without a loan", async () => {
    await renderPage(RAHUL, loan({ loan_handled_by: "Biju" }));
    expect(valueOf("Loan handled by")).toHaveTextContent("Biju");
    expect(screen.queryByRole("button", { name: /loan handler/i })).toBeNull();
    expect(workOrdersRepository.loanHandlerNames).not.toHaveBeenCalled();
    cleanup();
    await renderPage(ADMIN);
    expect(screen.queryByText("Loan handled by")).toBeNull();
  });
});
