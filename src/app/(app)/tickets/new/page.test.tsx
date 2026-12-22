// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/auth", () => ({ requireTicketRaiser: vi.fn() }));
vi.mock("@/server/data", () => ({
  profilesRepository: { ticketAssignees: vi.fn() },
  ticketsRepository: { siteOptions: vi.fn(), siteOption: vi.fn() },
}));
vi.mock("@/server/service-plants", () => ({ knownBrands: vi.fn() }));
vi.mock("../actions", () => ({
  requestTicket: vi.fn(),
  submitTicket: vi.fn(),
  loadPickedSite: vi.fn(async () => ({ ok: false, error: "Not read in this test." })),
}));

import { requireTicketRaiser } from "@/lib/auth";
import { profilesRepository, ticketsRepository } from "@/server/data";
import { knownBrands } from "@/server/service-plants";
import type { Profile, SiteOption } from "@/lib/types";
import NewTicketPage from "./page";

const as = (role: Profile["role"]) =>
  vi.mocked(requireTicketRaiser).mockResolvedValue({ id: "u1", role, full_name: "U" } as Profile);

function site(overrides: Partial<SiteOption> = {}): SiteOption {
  return {
    kind: "project",
    id: "p1",
    client_name: "Anand Kumar",
    client_phone: "9847012345",
    address: "Kowdiar",
    consumer_number: "1145600012345",
    kseb_section: "Kowdiar",
    plant_capacity: "3kW",
    cancellation: null,
    open_tickets: 0,
    open_ticket_no: null,
    ...overrides,
  };
}

const ANAND = site();
const BABU = site({
  kind: "service_plant",
  id: "sp1",
  client_name: "Babu Raj",
  client_phone: "9847098765",
  consumer_number: "11456 7890-1234",
  plant_capacity: "5kW",
});

const sitesAre = (sites: SiteOption[], truncated = false) =>
  vi.mocked(ticketsRepository.siteOptions).mockResolvedValue({ sites, truncated });

const render_ = async (params: Record<string, string> = {}) =>
  render(await NewTicketPage({ searchParams: Promise.resolve(params) }));

/** The picked site, as the form posts it. */
function posted(name: "project_id" | "service_plant_id"): string {
  return (document.querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
}

// jsdom lacks what Radix needs to open its lists.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  as("admin");
  sitesAre([ANAND, BABU]);
  vi.mocked(ticketsRepository.siteOption).mockImplementation(
    async (ref) => [ANAND, BABU].find((s) => s.kind === ref.kind && s.id === ref.id) ?? null,
  );
  vi.mocked(knownBrands).mockResolvedValue({ panel: ["Demo Panels A"], inverter: [] });
  vi.mocked(profilesRepository.ticketAssignees).mockResolvedValue([
    { id: "e1", full_name: "Anil Kumar" },
  ] as Awaited<ReturnType<typeof profilesRepository.ticketAssignees>>);
});

describe("the site picker on the new-ticket page", () => {
  it("says what each site is — a capacity or a custom plan's details — and which are closed", async () => {
    sitesAre([
      ANAND,
      site({ id: "p2", client_name: "Meera Nair", plant_capacity: "Inverter + panel" }),
      site({ id: "p3", client_name: "Sanu Raj", plant_capacity: "5kW", cancellation: "refunded" }),
      site({ id: "p4", client_name: "Haneefa KK", plant_capacity: "Not recorded", cancellation: "cancelled" }),
      BABU,
    ]);
    const user = userEvent.setup();
    await render_();

    await user.click(screen.getByRole("combobox", { name: /project \/ site/i }));
    expect(await screen.findByRole("option", { name: "Anand Kumar — 3kW" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Meera Nair — Inverter + panel" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Sanu Raj — 5kW (Refunded)" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Haneefa KK — Not recorded (Cancelled)" })).toBeInTheDocument();
    // A plant BSS did not install is listed with the projects, marked as one.
    const babu = screen.getByRole("option", { name: "Babu Raj — 5kW" });
    expect(within(babu).getByText("Service-only")).toBeInTheDocument();
  });

  it("starts with the project or plant it was opened for, looked up by id", async () => {
    // Past the end of the list: still picked.
    sitesAre([ANAND], true);
    await render_({ service_plant_id: "sp1" });
    expect(ticketsRepository.siteOption).toHaveBeenCalledWith({ kind: "service_plant", id: "sp1" });
    expect(screen.getByRole("combobox", { name: /project \/ site/i })).toHaveTextContent(
      "Babu Raj — 5kW",
    );
    expect(posted("service_plant_id")).toBe("sp1");
    expect(posted("project_id")).toBe("");
  });

  it("picks the one site a search (?q=) names, by consumer number typed any which way", async () => {
    await render_({ q: "114567890 1234" });
    expect(screen.getByRole("combobox", { name: /project \/ site/i })).toHaveTextContent(
      "Babu Raj — 5kW",
    );
    expect(posted("service_plant_id")).toBe("sp1");
  });

  it("offers to record the plant when a search matches nothing, filled in from it", async () => {
    const user = userEvent.setup();
    await render_({ q: "Thomas Mathew" });
    expect(screen.getByText(/No client or plant on the list matches “Thomas Mathew”/)).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /plant not installed by bss — record it/i }),
    );
    expect(screen.getByRole("textbox", { name: /client name/i })).toHaveValue("Thomas Mathew");
    expect(document.querySelector('input[name="new_plant"]')).toHaveValue("1");
    // No site is posted while recording one.
    expect(posted("project_id")).toBe("");
    expect(posted("service_plant_id")).toBe("");
  });
});

describe("the new-ticket page's reads", () => {
  it("asks the service desk's engineers and brands beside the sites, not after them", async () => {
    let release!: (v: { sites: SiteOption[]; truncated: boolean }) => void;
    vi.mocked(ticketsRepository.siteOptions).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const page = NewTicketPage({ searchParams: Promise.resolve({}) });
    await vi.waitFor(() => expect(ticketsRepository.siteOptions).toHaveBeenCalled());
    expect(profilesRepository.ticketAssignees).toHaveBeenCalledTimes(1);
    expect(knownBrands).toHaveBeenCalledTimes(1);
    release({ sites: [ANAND], truncated: false });
    render(await page);
    expect(screen.getByRole("heading", { name: "New Service Ticket" })).toBeInTheDocument();
  });
});

describe("who raises what", () => {
  it("the office picks from every site and assigns an engineer", async () => {
    await render_();
    // Every site: two pages, asked for together.
    expect(ticketsRepository.siteOptions).toHaveBeenCalledWith({ pagesAtOnce: 2 });
    expect(screen.getByRole("heading", { name: "New Service Ticket" })).toBeInTheDocument();
    expect(screen.getByText("Service engineer")).toBeInTheDocument();
    expect(screen.getByLabelText(/scheduled date/i)).toBeInTheDocument();
  });

  it("a supervisor picks from the service desk's sites and assigns an engineer", async () => {
    as("supervisor");
    const user = userEvent.setup();
    await render_();
    expect(screen.getByText("Service engineer")).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: /project \/ site/i }));
    expect(await screen.findByRole("option", { name: "Anand Kumar — 3kW" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /plant not installed by bss — record it/i }),
    ).toBeInTheDocument();
  });

  it("with no engineer on the team, points the office to add one — and tells a supervisor to ask the office", async () => {
    vi.mocked(profilesRepository.ticketAssignees).mockResolvedValue([]);
    const { unmount } = await render_();
    expect(screen.getByRole("link", { name: /add engineer/i })).toHaveAttribute("href", "/team/new");
    unmount();

    // /team/new is the office's: a supervisor would be bounced back to the tickets.
    as("supervisor");
    await render_();
    expect(screen.queryByRole("link", { name: /add engineer/i })).not.toBeInTheDocument();
    expect(
      screen.getByText("No service engineers yet. Ask the office to add one to the team."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create ticket/i })).toBeDisabled();
  });

  it("with no sites yet, the desk can still record a plant — the office is pointed to approve a sale", async () => {
    sitesAre([]);
    const { unmount } = await render_();
    expect(
      screen.getByText(
        "No clients or plants yet. Approve a work order, or record a plant BSS did not install.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create ticket/i })).toBeEnabled();
    unmount();

    // Work orders are the office's: a supervisor cannot approve one.
    as("supervisor");
    await render_();
    expect(screen.getByText(/once the office approves their sale/)).toBeInTheDocument();
    expect(screen.queryByText(/approve a work order/i)).not.toBeInTheDocument();
  });

  it("a coordinator raises a request for their client: no engineer, no date, a complaint required", async () => {
    as("coordinator");
    sitesAre([ANAND]);
    await render_({ project_id: "p1" });
    // Their own clients fit one page.
    expect(ticketsRepository.siteOptions).toHaveBeenCalledWith({ pagesAtOnce: 1 });
    expect(profilesRepository.ticketAssignees).not.toHaveBeenCalled();
    expect(knownBrands).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Raise a service ticket" })).toBeInTheDocument();
    expect(screen.getByText(/goes to the supervisor for approval first/)).toBeInTheDocument();
    expect(screen.queryByText("Service engineer")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/scheduled date/i)).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /what is the complaint/i })).toBeRequired();
    expect(screen.getByRole("button", { name: "Send request" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: /project \/ site/i })).toHaveTextContent(
      "Anand Kumar — 3kW",
    );
    expect(posted("project_id")).toBe("p1");
    // Back to the client's project it was raised from.
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/projects/p1");
  });

  it("never offers a coordinator a service-only plant, or recording one", async () => {
    as("coordinator");
    sitesAre([ANAND]);
    const user = userEvent.setup();
    await render_({ service_plant_id: "sp1" });
    // The plant in the URL is not even looked up.
    expect(ticketsRepository.siteOption).not.toHaveBeenCalled();
    expect(posted("service_plant_id")).toBe("");
    await user.click(screen.getByRole("combobox", { name: /project \/ site/i }));
    expect(await screen.findByRole("option", { name: "Anand Kumar — 3kW" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /record it/i })).not.toBeInTheDocument();
  });

  it("a coordinator's form is sized for a phone: 44px pickers and buttons", async () => {
    as("coordinator");
    await render_({ project_id: "p1" });
    expect(screen.getByRole("combobox", { name: /project \/ site/i })).toHaveClass("min-h-11");
    expect(screen.getByRole("combobox", { name: /ticket type/i })).toHaveClass(
      "data-[size=default]:h-11",
      "md:data-[size=default]:h-9",
    );
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveClass("h-11", "md:h-9");
    expect(screen.getByRole("button", { name: "Send request" })).toHaveClass("h-11", "md:h-9");
  });

  it("a coordinator with no clients yet cannot raise one", async () => {
    as("coordinator");
    sitesAre([]);
    await render_();
    expect(screen.getByText("None of your clients has a project yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send request" })).toBeDisabled();
  });

  it("shows a refusal carried back in the URL", async () => {
    await render_({ error: "That client or plant is no longer on the list. Choose it again." });
    expect(
      screen.getByText("That client or plant is no longer on the list. Choose it again."),
    ).toBeInTheDocument();
  });
});
