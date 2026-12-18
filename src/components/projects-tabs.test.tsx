// @vitest-environment jsdom
import { Suspense, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PROJECT_LIST_FILTER_KEYS } from "@/lib/domain/project-list";
import {
  announceNavigation,
  onNavigationStart,
  type NavigationStart,
} from "@/lib/loading/navigation-events";
import { ProjectsTabs } from "./projects-tabs";

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn<(url: string, opts?: unknown) => void>(),
  search: { current: "" },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => "/projects",
  useSearchParams: () => new URLSearchParams(search.current),
}));

const VIEWER = "00000000-0000-0000-0000-000000000002";

function renderTabs(view: string, query: string) {
  search.current = query;
  return render(
    <ProjectsTabs
      view={view}
      viewerId={VIEWER}
      board={<p>the board</p>}
      list={<p>the list</p>}
    />,
  );
}

function lastUrl(): URL {
  const [url] = replace.mock.calls.at(-1) ?? [];
  if (!url) throw new Error("the tabs did not navigate");
  return new URL(url, "http://bss.test");
}

beforeEach(() => {
  replace.mockClear();
  window.sessionStorage.clear();
});

describe("ProjectsTabs", () => {
  it("shows the board unless the list is asked for", () => {
    renderTabs("board", "");
    expect(screen.getByText("the board")).toBeInTheDocument();
    expect(screen.queryByText("the list")).toBeNull();
  });

  it("shows the list for ?view=list", () => {
    renderTabs("list", "view=list");
    expect(screen.getByText("the list")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
  });

  it("opens the list in the URL, keeping what is already there", async () => {
    renderTabs("board", "foo=bar");
    await userEvent.setup().click(screen.getByRole("tab", { name: "List" }));
    expect(lastUrl().pathname).toBe("/projects");
    expect(lastUrl().searchParams.get("view")).toBe("list");
    expect(lastUrl().searchParams.get("foo")).toBe("bar");
  });

  it("clears every list filter, the plan and status ones included, when leaving the list — but keeps the search", async () => {
    const filters = Object.fromEntries(PROJECT_LIST_FILTER_KEYS.map((k) => [k, "x"]));
    renderTabs(
      "list",
      new URLSearchParams({
        view: "list",
        ...filters,
        q: "anand",
        sort: "incentive_total",
        dir: "desc",
        page: "3",
        size: "50",
        foo: "bar",
      }).toString(),
    );
    expect(PROJECT_LIST_FILTER_KEYS).toContain("plan");

    await userEvent.setup().click(screen.getByRole("tab", { name: "Board" }));

    const params = lastUrl().searchParams;
    // The board searches the same way, across every status.
    expect([...params.keys()]).toEqual(["q", "foo"]);
    expect(params.get("q")).toBe("anand");
  });

  it("takes the board's search to the list", async () => {
    renderTabs("board", "q=1145678901234");
    await userEvent.setup().click(screen.getByRole("tab", { name: "List" }));
    expect(lastUrl().searchParams.get("view")).toBe("list");
    expect(lastUrl().searchParams.get("q")).toBe("1145678901234");
  });

  it("asks for the other view once per tap — the press, not again on the focus that follows", async () => {
    renderTabs("board", "");
    const list = screen.getByRole("tab", { name: "List" });
    // A tap: the press, then the focus it gives the tab.
    fireEvent.mouseDown(list, { button: 0 });
    fireEvent.focus(list);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("does not ask for the view already shown", () => {
    renderTabs("board", "");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Board" }), { button: 0 });
    expect(replace).not.toHaveBeenCalled();
  });

  it("switches from the keyboard with Enter, and only moves focus with the arrows", async () => {
    renderTabs("board", "");
    const user = userEvent.setup();
    screen.getByRole("tab", { name: "Board" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "List" })).toHaveFocus();
    expect(replace).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(replace).toHaveBeenCalledTimes(1);
    expect(lastUrl().searchParams.get("view")).toBe("list");
  });

  it("labels the one panel with the view it shows", () => {
    renderTabs("list", "view=list");
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("the list");
    expect(panel).toHaveAccessibleName("List");
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab).toHaveAttribute("aria-controls", panel.id);
    }
  });

  it("remembers the tracker as it is, for a project's Back link", () => {
    renderTabs("list", "view=list&status=closed&q=anand");
    expect(window.sessionStorage.getItem(`bss:return-view:/projects:${VIEWER}`)).toBe(
      "/projects?view=list&status=closed&q=anand",
    );
  });

  it("takes the board's filters to the list", async () => {
    renderTabs("board", "status=completed&feasibility=expired&q=anand");
    await userEvent.setup().click(screen.getByRole("tab", { name: "List" }));
    const params = lastUrl().searchParams;
    expect(params.get("view")).toBe("list");
    expect(params.get("status")).toBe("completed");
    expect(params.get("feasibility")).toBe("expired");
    expect(params.get("q")).toBe("anand");
  });
});

describe("ProjectsTabs — while the other view is on its way", () => {
  /** Never arrives: the navigation the tabs started stays pending. */
  function NeverArrives(): never {
    throw new Promise(() => {});
  }

  /**
   * The tabs inside a page whose navigation suspends, as Next.js's does until
   * the new view's payload is in: `replace` starts it.
   */
  function Page({ view, query }: { view: string; query: string }) {
    const [navigating, setNavigating] = useState(false);
    replace.mockImplementation(() => setNavigating(true));
    search.current = query;
    return (
      <Suspense fallback={<p>a fallback</p>}>
        {navigating && <NeverArrives />}
        <ProjectsTabs
          view={view}
          viewerId={VIEWER}
          board={<p>the board</p>}
          list={<p>the list</p>}
        />
      </Suspense>
    );
  }

  it("moves the tab at once and keeps the old view, dimmed, until the new one arrives", () => {
    render(<Page view="board" query="" />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "List" }), { button: 0 });

    expect(screen.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("the board");
    expect(panel).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("a fallback")).toBeNull();
  });

  it("switches in place: the page-level bar stays out of it", () => {
    const starts: NavigationStart[] = [];
    const stop = onNavigationStart((start) => starts.push(start));
    replace.mockImplementation((url: string) => announceNavigation(url, "replace"));
    search.current = "";
    render(
      <ProjectsTabs view="board" viewerId={VIEWER} board={<p>the board</p>} list={<p>the list</p>} />,
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "List" }), { button: 0 });
    stop();
    expect(starts).toEqual([expect.objectContaining({ url: "/projects?view=list", inPlace: true })]);
  });

  it("does not ask again for the view already on its way", () => {
    render(<Page view="list" query="view=list" />);
    const board = screen.getByRole("tab", { name: "Board" });
    fireEvent.mouseDown(board, { button: 0 });
    fireEvent.focus(board);
    fireEvent.mouseDown(board, { button: 0 });
    fireEvent.keyDown(board, { key: "Enter" });
    expect(replace).toHaveBeenCalledTimes(1);
  });
});
