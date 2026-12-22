// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense, startTransition, use, useEffect, useState } from "react";
import {
  announceNavigation,
  onNavigationStart,
  type NavigationStart,
} from "@/lib/loading/navigation-events";
import { ServerDataTable } from "./server-data-table";
import type { ColumnDef, FilterDef } from "./types";

/**
 * The server table's in-place updates. The router is a stand-in that behaves
 * like Next's: `replace` announces the navigation (instrumentation-client)
 * and keeps the transition pending until the "server" answers — so the test
 * can look at the table while a request is on its way.
 */

const nav = vi.hoisted(() => ({
  search: "",
  push: vi.fn<(url: string) => void>(),
  replace: vi.fn<(url: string, options?: unknown) => void>(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  usePathname: () => "/work-orders",
  useSearchParams: () => new URLSearchParams(nav.search),
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

interface Row {
  id: string;
  name: string;
}

const COLUMNS: ColumnDef<Row>[] = [
  { id: "name", header: "Client", cell: (r) => r.name, sortable: true },
];
const FILTERS: FilterDef<Row>[] = [
  {
    id: "status",
    placeholder: "Status",
    options: [
      { value: "all", label: "All statuses" },
      { value: "pending", label: "Pending" },
      { value: "approved", label: "Approved" },
    ],
    predicate: () => true,
  },
  {
    id: "plan",
    placeholder: "Plan",
    options: [
      { value: "all", label: "All plans" },
      { value: "custom", label: "Custom" },
    ],
    predicate: () => true,
  },
];

/** What the "server" answers for each address. */
let answerFor: (search: string) => { rows: Row[]; total: number };
/** Answer the request on its way. */
let respond: () => Promise<void>;
let navigations: NavigationStart[];

function Server() {
  const [data, setData] = useState(() => ({ ...answerFor(nav.search), wait: null as Promise<void> | null }));
  useEffect(() => {
    nav.replace.mockImplementation((url: string) => {
      let done!: () => void;
      const wait = new Promise<void>((resolve) => {
        done = resolve;
      });
      respond = async () => {
        await act(async () => {
          nav.search = new URL(url, "http://localhost").search.replace(/^\?/, "");
          done();
        });
      };
      startTransition(() => {
        announceNavigation(url, "replace");
        setData({ ...answerFor(new URL(url, "http://localhost").search.replace(/^\?/, "")), wait });
      });
    });
  }, []);
  return (
    <Suspense fallback={<p>Route skeleton</p>}>
      <Answer data={data} />
    </Suspense>
  );
}

let foldFilters = false;

function Answer({ data }: { data: { rows: Row[]; total: number; wait: Promise<void> | null } }) {
  if (data.wait) use(data.wait);
  return (
    <ServerDataTable
      rows={data.rows}
      total={data.total}
      page={Number(new URLSearchParams(nav.search).get("page") ?? 1)}
      pageSize={10}
      columns={COLUMNS}
      filters={FILTERS}
      search={{ placeholder: "Search", predicate: () => true }}
      noun="work orders"
      foldFilters={foldFilters}
      emptyState={<p>No work orders yet</p>}
    />
  );
}

async function renderTable() {
  await act(async () => {
    render(<Server />);
  });
}

const rows = (n: number, from = 1): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: `r${from + i}`, name: `Client ${from + i}` }));

let stop: () => void;

beforeEach(() => {
  foldFilters = false;
  nav.search = "";
  nav.push.mockReset();
  nav.replace.mockReset();
  navigations = [];
  stop = onNavigationStart((start) => navigations.push(start));
  answerFor = () => ({ rows: rows(3), total: 3 });
});

afterEach(() => stop());

async function pick(trigger: string, option: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: trigger }));
  const choice = await screen.findByRole("option", { name: option });
  await press(() => user.click(choice));
}

/**
 * A press that starts a transition the "server" holds open: run inside an
 * awaited act, or React cannot finish the transition once it is answered.
 */
async function press(run: () => Promise<void>) {
  await act(async () => {
    await run();
  });
}

const table = () => screen.getByRole("table");
const busy = () => table().closest("[aria-busy]")?.getAttribute("aria-busy") === "true";

describe("ServerDataTable — a filter change on its way", () => {
  it("shows the new value at once and keeps the old rows, dimmed, until the server answers", async () => {
    await renderTable();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("All statuses");

    answerFor = () => ({ rows: [{ id: "p1", name: "Pending client" }], total: 1 });
    await pick("Status", "Pending");

    // The pick holds — no snapping back to "All statuses" while the rows load.
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("Pending");
    expect(busy()).toBe(true);
    expect(table()).toHaveClass("opacity-60");
    expect(screen.getByText("Client 1")).toBeInTheDocument();

    await respond();
    expect(screen.getByText("Pending client")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("Pending");
    expect(busy()).toBe(false);
  });

  it("is an in-place update: the page-level bar stays out of it", async () => {
    await renderTable();
    await pick("Status", "Approved");
    expect(nav.replace).toHaveBeenCalledWith("/work-orders?status=approved", { scroll: false });
    expect(navigations).toHaveLength(1);
    expect(navigations[0]).toMatchObject({ inPlace: true, kind: "replace" });
    await respond();
  });

  it("keeps both of two quick changes, the first still on its way", async () => {
    await renderTable();
    await pick("Status", "Pending");
    await pick("Plan", "Custom");
    expect(nav.replace).toHaveBeenLastCalledWith("/work-orders?status=pending&plan=custom", {
      scroll: false,
    });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("Pending");
    expect(screen.getByRole("combobox", { name: "Plan" })).toHaveTextContent("Custom");
    await respond();
  });

  it("moves the pager at once", async () => {
    answerFor = (search) => {
      const page = Number(new URLSearchParams(search).get("page") ?? 1);
      return { rows: rows(10, (page - 1) * 10 + 1), total: 25 };
    };
    await renderTable();
    expect(screen.getByText(/showing 1–10 of 25 work orders/i)).toBeInTheDocument();

    const next = screen.getByRole("button", { name: /next/i });
    await press(() => userEvent.setup().click(next));
    expect(screen.getByText(/showing 11–20 of 25 work orders/i)).toBeInTheDocument();
    expect(screen.getByText("Client 1")).toBeInTheDocument();

    await respond();
    expect(screen.getByText("Client 11")).toBeInTheDocument();
  });

  it("turns the sort arrow at once", async () => {
    await renderTable();
    const sort = screen.getByRole("button", { name: "Sort by Client" });
    await press(() => userEvent.setup().click(sort));
    expect(within(sort).getByText("", { selector: "svg.lucide-arrow-up" })).toBeInTheDocument();
    await respond();
  });
});

describe("ServerDataTable — empty", () => {
  it("never flashes an empty state while a request is on its way", async () => {
    nav.search = "q=nobody";
    answerFor = (search) =>
      new URLSearchParams(search).get("q") ? { rows: [], total: 0 } : { rows: rows(2), total: 2 };
    await renderTable();
    expect(screen.getByText("No matches")).toBeInTheDocument();

    const clear = screen.getByRole("button", { name: "Clear search" });
    await press(() => userEvent.setup().click(clear));
    // On its way: neither the old "No matches" nor a first-time "No work orders yet".
    expect(screen.queryByText("No matches")).not.toBeInTheDocument();
    expect(screen.queryByText("No work orders yet")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search" })).toHaveValue("");

    await respond();
    expect(screen.getByText("Client 1")).toBeInTheDocument();
  });

  it("filters that match nothing get No matches and a way out, not the first-time copy", async () => {
    nav.search = "status=pending&plan=custom&sort=name";
    answerFor = () => ({ rows: [], total: 0 });
    await renderTable();
    expect(screen.getByText("No matches")).toBeInTheDocument();
    expect(screen.queryByText("No work orders yet")).not.toBeInTheDocument();

    const clear = screen.getByRole("button", { name: "Clear filters" });
    await press(() => userEvent.setup().click(clear));
    expect(nav.replace).toHaveBeenCalledWith("/work-orders?sort=name", { scroll: false });
    await respond();
  });

  it("keeps the first-time copy for a list with nothing in it", async () => {
    answerFor = () => ({ rows: [], total: 0 });
    await renderTable();
    expect(screen.getByText("No work orders yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /clear/i })).not.toBeInTheDocument();
  });

  it("past the last page offers the first page, not 'no matches'", async () => {
    nav.search = "page=9";
    answerFor = () => ({ rows: [], total: 25 });
    await renderTable();
    expect(screen.getByText("Nothing on this page.")).toBeInTheDocument();
    const first = screen.getByRole("button", { name: "Go to the first page" });
    await press(() => userEvent.setup().click(first));
    expect(nav.replace).toHaveBeenCalledWith("/work-orders", { scroll: false });
    await respond();
  });
});

describe("ServerDataTable — on a phone", () => {
  it("folds the filters behind a button that says how many are on", async () => {
    foldFilters = true;
    nav.search = "status=pending";
    await renderTable();
    const button = screen.getByRole("button", { name: "Filters, 1 on" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    // Out of the way on a phone; from `sm` up the filters are in the toolbar.
    expect(panel).toHaveClass("hidden", "sm:contents");
    expect(button).toHaveClass("sm:hidden");

    await userEvent.setup().click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveClass("hidden");
    expect(within(panel).getAllByRole("combobox")).toHaveLength(2);
  });

  it("has no such button on a list that did not ask for it", async () => {
    await renderTable();
    expect(screen.queryByRole("button", { name: /^filters/i })).not.toBeInTheDocument();
  });

  it("searches at once on the keyboard's search key", async () => {
    await renderTable();
    const box = screen.getByRole("searchbox", { name: "Search" });
    expect(box).toHaveAttribute("enterkeyhint", "search");
    await press(() => userEvent.setup().type(box, "meera{Enter}"));
    expect(nav.replace).toHaveBeenCalledTimes(1);
    expect(nav.replace.mock.calls[0][0]).toContain("q=meera");
    await respond();
  });

  it("goes back to the top of the list on another page, once its rows are in", async () => {
    answerFor = () => ({ rows: rows(10), total: 25 });
    await renderTable();
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect");
    // The list's top has been scrolled past.
    place.mockReturnValue({ top: -900 } as DOMRect);
    await press(() => userEvent.setup().click(screen.getByRole("button", { name: /next/i })));
    expect(scroll).not.toHaveBeenCalled();
    await respond();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "start" });

    // Already in view: nothing moves.
    scroll.mockClear();
    place.mockReturnValue({ top: 200 } as DOMRect);
    await press(() => userEvent.setup().click(screen.getByRole("button", { name: /next/i })));
    await respond();
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
    place.mockRestore();
  });

  it("stays put when a filter changes", async () => {
    await renderTable();
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: -900 } as DOMRect);
    await pick("Status", "Pending");
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await respond();
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
    place.mockRestore();
  });
});
