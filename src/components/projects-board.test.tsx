// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ARUN,
  PRIYA,
  RAHUL,
  projectListRow as fullRow,
  sharedSale as fullSharedSale,
  toBoardRow,
} from "@/components/projects/project-list-row.fixture";
import { BOARD_LANE_CAP, type ProjectBoardRow } from "@/lib/domain/project-list";
import type { ProjectListRow } from "@/lib/types";
import { ProjectsBoard } from "./projects-board";

// The board starts from the address, as Next.js gives it.
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

// The board only ever has the columns it reads (projectsRepository.board):
// every row here is cut down to them, so a card or filter reading anything
// else would show it.
const projectListRow = (overrides: Partial<ProjectListRow> = {}) => toBoardRow(fullRow(overrides));
const sharedSale = (overrides: Partial<ProjectListRow> = {}) =>
  toBoardRow(fullSharedSale(overrides));

beforeEach(() => window.history.replaceState(null, "", "/projects"));

// jsdom lacks what Radix Select needs to open its list.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const COORDINATORS = [
  { id: RAHUL, full_name: "Rahul Menon" },
  { id: PRIYA, full_name: "Priya Suresh" },
  { id: ARUN, full_name: "Arun Krishnan" },
];

const LIVE = projectListRow({ client_name: "Live Sale", current_stage: "panel_installation" });
const COMMISSIONED = projectListRow({
  id: "2",
  client_name: "Commissioned Sale",
  current_stage: "plant_commissioning",
  is_completed: true,
});
const CANCELLED = projectListRow({
  id: "3",
  client_name: "Cancelled Sale",
  current_stage: "material_dispatch",
  cancellation: "cancelled",
});
const REFUNDED = projectListRow({
  id: "4",
  client_name: "Refunded Sale",
  current_stage: "wcr_submitted",
  cancellation: "refunded",
});
const CUSTOM = projectListRow({
  id: "5",
  client_name: "Custom Sale",
  plan_type: "custom",
  plant_capacity: "Inverter + panel",
  current_stage: "plant_commissioning",
  milestones_done: 0,
  milestones_total: 1,
});
const ALL = [LIVE, COMMISSIONED, CANCELLED, REFUNDED, CUSTOM];

function renderBoard(
  projects: ProjectBoardRow[] = ALL,
  props: Partial<Parameters<typeof ProjectsBoard>[0]> = {},
) {
  return render(
    <ProjectsBoard
      projects={projects}
      coordinators={COORDINATORS}
      isAdmin
      viewerId={RAHUL}
      {...props}
    />,
  );
}

function lane(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

/** Names of the projects on the board, whatever lane they are in. */
function onBoard(): string[] {
  return ALL.map((p) => p.client_name as string).filter((name) => screen.queryByText(name));
}

async function pickStatus(option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "Project status" }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("ProjectsBoard — status", () => {
  it("shows only active projects until asked for more, so closed ones stay off the board", () => {
    renderBoard();
    expect(onBoard()).toEqual(["Live Sale", "Custom Sale"]);
    expect(screen.getByRole("combobox", { name: "Project status" })).toHaveTextContent("Active");
  });

  it("offers every status the list does, then all projects", async () => {
    renderBoard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Project status" }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Active",
      "Commissioned",
      "Commissioned · payment pending",
      "Cancelled",
      "Refunded",
      "Cancelled or refunded",
      "All projects",
    ]);
  });

  it("keeps a cancelled project out of Commissioned", async () => {
    renderBoard([COMMISSIONED, projectListRow({ id: "9", client_name: "Gone", is_completed: true, cancellation: "refunded" })]);
    await pickStatus("Commissioned");
    expect(screen.queryByText("Commissioned Sale")).toBeInTheDocument();
    expect(screen.queryByText("Gone")).toBeNull();
  });

  it("shows the refunded projects", async () => {
    renderBoard();
    await pickStatus("Refunded");
    expect(onBoard()).toEqual(["Refunded Sale"]);
    // The card says so.
    expect(within(lane("WCR Submitted to KSEB")).getByText("Refunded")).toBeInTheDocument();
  });

  it("shows cancelled and refunded projects together", async () => {
    renderBoard();
    await pickStatus("Cancelled or refunded");
    expect(onBoard()).toEqual(["Cancelled Sale", "Refunded Sale"]);
  });

  it("shows everything under All projects", async () => {
    renderBoard();
    await pickStatus("All projects");
    expect(onBoard()).toEqual(ALL.map((p) => p.client_name));
  });

  it("counts the projects in view", async () => {
    renderBoard();
    expect(screen.getByText("2 projects")).toBeInTheDocument();
    await pickStatus("Refunded");
    expect(screen.getByText("1 project")).toBeInTheDocument();
  });
});

describe("ProjectsBoard — custom plans", () => {
  it("gives custom plans a lane of their own, ahead of stage 1", () => {
    renderBoard();
    const custom = lane("Custom plans");
    expect(within(custom).getByText("Custom Sale")).toBeInTheDocument();
    expect(within(custom).getByText("1")).toBeInTheDocument();

    const lanes = screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(lanes[0]).toBe("Custom plans");
    expect(lanes[1]).toBe("KSEB Portal Registration / PM Surya Ghar");
  });

  it("does not also put a custom plan in the stage it is stored at", () => {
    renderBoard();
    expect(within(lane("Plant Commissioning")).queryByText("Custom Sale")).toBeNull();
    expect(within(lane("Plant Commissioning")).getByText("Empty")).toBeInTheDocument();
  });

  it("keeps solar projects in their stage lane", () => {
    renderBoard();
    expect(within(lane("Panel Installation")).getByText("Live Sale")).toBeInTheDocument();
    expect(within(lane("Custom plans")).queryByText("Live Sale")).toBeNull();
  });

  it("has no custom lane while nothing in view is a custom plan", () => {
    renderBoard([LIVE, COMMISSIONED]);
    expect(screen.queryByRole("region", { name: "Custom plans" })).toBeNull();
  });

  it("holds a finished or refunded custom plan too, once they are in view", async () => {
    const handedOver = projectListRow({
      id: "6",
      client_name: "Handed Over Sale",
      plan_type: "custom",
      plant_capacity: "1 panel",
      is_completed: true,
    });
    const refunded = projectListRow({
      id: "7",
      client_name: "Refunded Custom",
      plan_type: "custom",
      plant_capacity: "Inverter",
      cancellation: "refunded",
    });
    renderBoard([CUSTOM, handedOver, refunded]);
    await pickStatus("All projects");
    const custom = lane("Custom plans");
    expect(within(custom).getByText("Handed Over Sale")).toBeInTheDocument();
    expect(within(custom).getByText("Refunded Custom")).toBeInTheDocument();
    expect(within(custom).getByText("3")).toBeInTheDocument();
  });

  it("marks the cards as custom plans", () => {
    renderBoard();
    expect(within(lane("Custom plans")).getByText("Custom plan")).toBeInTheDocument();
  });
});

describe("ProjectsBoard — coordinators", () => {
  const RAHUL_ALONE = projectListRow({ client_name: "Rahul Alone" });
  const TOGETHER = sharedSale({ id: "2", client_name: "Together" });
  const ARUN_ALONE = projectListRow({
    id: "3",
    client_name: "Arun Alone",
    coordinator_ids: [ARUN],
    coordinator_names: ["Arun Krishnan"],
  });

  it("shows the office everyone on a shared sale", () => {
    renderBoard([TOGETHER]);
    expect(screen.getByText("Rahul Menon & Priya Suresh")).toBeInTheDocument();
  });

  it("tells a coordinator who they share a sale with", () => {
    renderBoard([TOGETHER, RAHUL_ALONE], { isAdmin: false, viewerId: RAHUL });
    expect(screen.getByText("with Priya Suresh")).toBeInTheDocument();
    expect(screen.queryByText(/Rahul Menon/)).toBeNull();
  });

  it("tells a coordinator who they share a custom plan with, too", () => {
    renderBoard([sharedSale({ id: "9", client_name: "Shared Custom", plan_type: "custom" })], {
      isAdmin: false,
      viewerId: PRIYA,
    });
    expect(within(lane("Custom plans")).getByText("with Rahul Menon")).toBeInTheDocument();
  });

  it("filters by any member of the sale, not only its first coordinator", async () => {
    renderBoard([RAHUL_ALONE, TOGETHER, ARUN_ALONE]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Coordinator" }));
    await user.click(await screen.findByRole("option", { name: "Priya Suresh" }));
    expect(screen.queryByText("Together")).toBeInTheDocument();
    expect(screen.queryByText("Rahul Alone")).toBeNull();
    expect(screen.queryByText("Arun Alone")).toBeNull();
  });

  it("has no coordinator filter for a coordinator", () => {
    renderBoard([RAHUL_ALONE], { isAdmin: false, viewerId: RAHUL });
    expect(screen.queryByRole("combobox", { name: "Coordinator" })).toBeNull();
  });
});

describe("ProjectsBoard — search", () => {
  const CALLER = projectListRow({
    id: "8",
    client_name: "Sathyan Nambiar",
    client_phone: "+91 98470 55555",
    consumer_number: "11456 7890-1234",
    current_stage: "plant_commissioning",
    is_completed: true,
  });
  const OTHER = projectListRow({
    id: "9",
    client_name: "Deepa Pillai",
    client_phone: "0471-2439322",
    consumer_number: "1156304012",
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function searchBox(): HTMLElement {
    return screen.getByRole("searchbox", { name: "Search projects" });
  }

  it("says what it searches", () => {
    renderBoard();
    expect(searchBox()).toHaveAttribute("placeholder", "Search client, phone, consumer no.…");
  });

  it("finds a commissioned plant by its consumer number typed without spaces, past the Active filter", async () => {
    renderBoard([LIVE, CALLER, OTHER]);
    expect(screen.queryByText("Sathyan Nambiar")).toBeNull();
    await userEvent.setup().type(searchBox(), "1145678901234");
    expect(screen.getByText("Sathyan Nambiar")).toBeInTheDocument();
    expect(screen.queryByText("Deepa Pillai")).toBeNull();
    expect(screen.queryByText("Live Sale")).toBeNull();
    expect(screen.getByText("1 match across all statuses")).toBeInTheDocument();
  });

  it("finds a client by a phone typed with +91, or 0 and an STD code", async () => {
    renderBoard([LIVE, CALLER, OTHER]);
    const user = userEvent.setup();
    await user.type(searchBox(), "98470-55555");
    expect(screen.getByText("Sathyan Nambiar")).toBeInTheDocument();
    await user.clear(searchBox());
    await user.type(searchBox(), "0471 2439322");
    expect(screen.getByText("Deepa Pillai")).toBeInTheDocument();
    expect(screen.queryByText("Sathyan Nambiar")).toBeNull();
  });

  it("rests the status filter while searching, and counts the matches", async () => {
    renderBoard([LIVE, CALLER, OTHER, CANCELLED]);
    await userEvent.setup().type(searchBox(), "sale");
    expect(screen.getByRole("combobox", { name: "Project status" })).toBeDisabled();
    // A cancelled sale is found too: the search looks across every status.
    expect(screen.getByText("Cancelled Sale")).toBeInTheDocument();
    expect(screen.getByText("2 matches across all statuses")).toBeInTheDocument();
  });

  it("keeps the coordinator filter while searching", async () => {
    renderBoard([
      projectListRow({ id: "10", client_name: "Rahul's Sale" }),
      projectListRow({
        id: "11",
        client_name: "Arun's Sale",
        coordinator_ids: [ARUN],
        coordinator_names: ["Arun Krishnan"],
      }),
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Coordinator" }));
    await user.click(await screen.findByRole("option", { name: "Arun Krishnan" }));
    await user.type(searchBox(), "sale");
    expect(screen.getByText("Arun's Sale")).toBeInTheDocument();
    expect(screen.queryByText("Rahul's Sale")).toBeNull();
  });

  it("goes back to the active projects when the search is cleared", async () => {
    renderBoard([LIVE, CALLER]);
    const user = userEvent.setup();
    await user.type(searchBox(), "Sathyan");
    await user.clear(searchBox());
    expect(screen.getByRole("combobox", { name: "Project status" })).toBeEnabled();
    expect(onBoardOf([LIVE, CALLER])).toEqual(["Live Sale"]);
    expect(screen.getByText("1 project")).toBeInTheDocument();
  });

  it("keeps the search in the address bar without reloading the board", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    window.history.pushState(null, "", "/projects?coordinator=x");
    renderBoard([LIVE, CALLER]);
    const user = userEvent.setup();
    await user.type(searchBox(), "98");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/projects?coordinator=x&q=98");
    await user.clear(searchBox());
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/projects?coordinator=x");
  });

  it("opens with the search in the address", () => {
    window.history.replaceState(null, "", "/projects?q=Sathyan");
    renderBoard([LIVE, CALLER]);
    expect(searchBox()).toHaveValue("Sathyan");
    expect(onBoardOf([LIVE, CALLER])).toEqual(["Sathyan Nambiar"]);
  });
});

describe("ProjectsBoard — when the board stops at its limit", () => {
  it("says so, and sends a search to the list, which reads every project", async () => {
    renderBoard([LIVE, COMMISSIONED], { truncated: true });
    expect(screen.getByText(/The board shows the newest 2 projects\./)).toBeInTheDocument();
    expect(screen.getByText(/Search the List tab for an older one\./)).toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search projects" }), "Old Client");
    expect(screen.getByRole("link", { name: "Search every project in the list" })).toHaveAttribute(
      "href",
      "/projects?view=list&q=Old+Client",
    );
  });

  it("says nothing while the board holds every project", () => {
    renderBoard([LIVE, COMMISSIONED]);
    expect(screen.queryByText(/The board shows the newest/)).toBeNull();
  });
});

/** Names of the given projects that are on the board. */
function onBoardOf(projects: ProjectBoardRow[]): string[] {
  return projects.map((p) => p.client_name as string).filter((name) => screen.queryByText(name));
}

describe("ProjectsBoard — the filters in the address", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opens with the status, feasibility and coordinator in the address", () => {
    window.history.replaceState(
      null,
      "",
      `/projects?status=closed&coordinator=${ARUN}&feasibility=expired`,
    );
    renderBoard();
    expect(screen.getByRole("combobox", { name: "Project status" })).toHaveTextContent(
      "Cancelled or refunded",
    );
    expect(screen.getByRole("combobox", { name: "Feasibility" })).toHaveTextContent(
      "Feasibility expired",
    );
    expect(screen.getByRole("combobox", { name: "Coordinator" })).toHaveTextContent(
      "Arun Krishnan",
    );
  });

  it("shows what the address asks for", () => {
    window.history.replaceState(null, "", "/projects?status=refunded");
    renderBoard();
    expect(onBoard()).toEqual(["Refunded Sale"]);
  });

  it("ignores a coordinator in the address on a coordinator's own board", () => {
    window.history.replaceState(null, "", `/projects?coordinator=${PRIYA}`);
    renderBoard([LIVE], { isAdmin: false });
    expect(onBoard()).toEqual(["Live Sale"]);
  });

  it("keeps each change in the address, a default leaving it, without reloading the board", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    renderBoard();
    await pickStatus("Refunded");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/projects?status=refunded");
    await pickStatus("All projects");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/projects?status=all");

    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Coordinator" }));
    await user.click(await screen.findByRole("option", { name: "Priya Suresh" }));
    expect(replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/projects?status=all&coordinator=${PRIYA}`,
    );

    await pickStatus("Active");
    expect(replaceState).toHaveBeenLastCalledWith(null, "", `/projects?coordinator=${PRIYA}`);
  });
});

describe("ProjectsBoard — long lanes", () => {
  /** `n` active projects in one stage, newest first: "Client 1", "Client 2"… */
  function lane(n: number, overrides: Partial<ProjectListRow> = {}): ProjectBoardRow[] {
    return Array.from({ length: n }, (_, i) =>
      projectListRow({
        id: `lane-${overrides.plan_type ?? "solar"}-${i + 1}`,
        client_name: `Client ${i + 1}`,
        current_stage: "kseb_portal_registration",
        ...overrides,
      }),
    );
  }

  const cardsIn = (name: string) => within(lane_(name)).queryAllByRole("link");
  const lane_ = (name: string) => screen.getByRole("region", { name });

  it(`draws the first ${BOARD_LANE_CAP} cards of a longer lane, and offers the rest`, async () => {
    renderBoard(lane(30));
    const survey = lane_("KSEB Portal Registration / PM Surya Ghar");
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(BOARD_LANE_CAP);
    // The newest come first; the count is the whole lane's.
    expect(within(survey).getByText("Client 1")).toBeInTheDocument();
    expect(within(survey).queryByText("Client 26")).toBeNull();
    expect(within(survey).getByText("30")).toBeInTheDocument();
    expect(screen.getByText("30 projects")).toBeInTheDocument();

    const more = within(survey).getByRole("button", {
      name: "Show all 30 in KSEB Portal Registration / PM Surya Ghar",
    });
    expect(more).toHaveTextContent("Show all 30");
    // A phone-sized tap target (44 px), and never under 40 px on a wider screen.
    expect(more.className).toMatch(/\bh-11\b/);
    expect(more.className).toMatch(/\bsm:h-10\b/);

    await userEvent.setup().click(more);
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(30);
    expect(within(survey).getByText("Client 30")).toBeInTheDocument();
    expect(within(survey).queryByRole("button", { name: /show all/i })).toBeNull();
  });

  it("can be opened from the keyboard", async () => {
    renderBoard(lane(26));
    const user = userEvent.setup();
    within(lane_("KSEB Portal Registration / PM Surya Ghar"))
      .getByRole("button", { name: /show all 26/i })
      .focus();
    await user.keyboard("{Enter}");
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(26);
    // Focus moves on to the first card it brought in, not back to the page.
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")[BOARD_LANE_CAP]).toHaveFocus();
  });

  it(`draws a lane of ${BOARD_LANE_CAP} whole, with nothing to show`, () => {
    renderBoard(lane(BOARD_LANE_CAP));
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(BOARD_LANE_CAP);
    expect(screen.queryByRole("button", { name: /show all/i })).toBeNull();
  });

  it("caps the custom plans lane too", async () => {
    renderBoard(lane(27, { plan_type: "custom", plant_capacity: "Inverter" }));
    expect(cardsIn("Custom plans")).toHaveLength(BOARD_LANE_CAP);
    expect(within(lane_("Custom plans")).getByText("27")).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show all 27 in Custom plans" }));
    expect(cardsIn("Custom plans")).toHaveLength(27);
  });

  it("caps the last lane under Commissioned", async () => {
    renderBoard(lane(40, { current_stage: "plant_commissioning", is_completed: true }));
    await pickStatus("Commissioned");
    expect(cardsIn("Plant Commissioning")).toHaveLength(BOARD_LANE_CAP);
    expect(screen.getByRole("button", { name: "Show all 40 in Plant Commissioning" })).toBeVisible();
  });

  it("caps a search's matches too, and counts every one of them", async () => {
    renderBoard([...lane(28), projectListRow({ id: "x", client_name: "Someone Else" })]);
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "Search projects" }), "client");
    expect(screen.getByText("28 matches across all statuses")).toBeInTheDocument();
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(BOARD_LANE_CAP);
    expect(screen.getByRole("button", { name: "Show all 28 in KSEB Portal Registration / PM Surya Ghar" })).toBeVisible();
  });

  it("closes an opened lane again when the filters change", async () => {
    renderBoard(lane(30));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /show all 30/i }));
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(30);

    await pickStatus("All projects");
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(BOARD_LANE_CAP);
    expect(screen.getByRole("button", { name: /show all 30/i })).toBeVisible();
  });

  it("keeps other lanes as they are when one is opened", async () => {
    renderBoard([
      ...lane(30),
      ...lane(30, { current_stage: "panel_installation" }).map((p, i) => ({
        ...p,
        id: `panel-${i}`,
      })),
    ]);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show all 30 in KSEB Portal Registration / PM Surya Ghar" }));
    expect(cardsIn("KSEB Portal Registration / PM Surya Ghar")).toHaveLength(30);
    expect(cardsIn("Panel Installation")).toHaveLength(BOARD_LANE_CAP);
  });
});

describe("ProjectsBoard — nothing matches", () => {
  it("says No matches — not a board of empty lanes — and clears back to the default view", async () => {
    window.history.replaceState(null, "", "/projects?feasibility=expired&coordinator=" + ARUN);
    renderBoard();
    expect(screen.getByText("No matches")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /stage|commission/i })).toBeNull();

    await userEvent.setup().click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Live Sale")).toBeInTheDocument();
    expect(screen.queryByText("No matches")).toBeNull();
    // The address is the board's default again (no reload).
    expect(window.location.search).toBe("");
    expect(screen.getByRole("combobox", { name: "Feasibility" })).toHaveTextContent(
      "Any feasibility",
    );
  });

  it("a search that finds nothing offers to clear it", async () => {
    renderBoard();
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "Search projects" }), "nobody at all");
    expect(await screen.findByText("Nothing matches your search.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("searchbox", { name: "Search projects" })).toHaveValue("");
    expect(screen.getByText("Live Sale")).toBeInTheDocument();
  });

  it("an office or coordinator with no projects yet is told how they start", () => {
    renderBoard([]);
    expect(screen.getByText("No projects yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /clear/i })).toBeNull();
  });

  it("keeps the lanes when the default view is merely empty", () => {
    renderBoard([COMMISSIONED]);
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.getAllByText("Empty").length).toBeGreaterThan(0);
  });
});
