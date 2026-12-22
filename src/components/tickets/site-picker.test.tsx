// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SiteOption } from "@/lib/types";
import { SITE_RENDER_LIMIT, SitePicker } from "./site-picker";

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
  open_tickets: 1,
  open_ticket_no: "BSS-2606-1007",
});
const SITES = [ANAND, BABU];

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

function posted(name: "project_id" | "service_plant_id"): string {
  return (document.querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
}

function renderPicker(props: Partial<React.ComponentProps<typeof SitePicker>> = {}) {
  return render(
    <form aria-label="Ticket">
      <label htmlFor="site">Project / Site</label>
      <SitePicker id="site" sites={SITES} {...props} />
      <button type="submit">Save</button>
    </form>,
  );
}

const trigger = () => screen.getByRole("combobox", { name: "Project / Site" });

describe("SitePicker", () => {
  it("opens a list of 44px rows named by client and capacity, plants marked", async () => {
    const user = userEvent.setup();
    renderPicker();
    expect(trigger()).toHaveTextContent("Choose a client or plant");
    await user.click(trigger());
    const anand = await screen.findByRole("option", { name: "Anand Kumar — 3kW" });
    expect(anand).toHaveClass("min-h-11");
    const babu = screen.getByRole("option", { name: "Babu Raj — 5kW" });
    expect(within(babu).getByText("Service-only")).toBeInTheDocument();
    expect(within(babu).getByText("1 open ticket (BSS-2606-1007)")).toBeInTheDocument();
    // On a phone it is a bottom sheet (jsdom has no matchMedia: the phone layout).
    expect(screen.getByRole("dialog", { name: "Choose the client or plant" })).toBeInTheDocument();
  });

  it("searches name, phone and consumer number, typed any which way", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(trigger());
    const search = screen.getByRole("searchbox", { name: "Search clients and plants" });
    await user.type(search, "1145678901234");
    expect(screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"))).toEqual([
      "Babu Raj — 5kW",
    ]);
    await user.clear(search);
    await user.type(search, "+91 98470 12345");
    expect(screen.getAllByRole("option").map((o) => o.getAttribute("aria-label"))).toEqual([
      "Anand Kumar — 3kW",
    ]);
    await user.clear(search);
    await user.type(search, "Thomas");
    expect(screen.getByText("No client or plant matches “Thomas”.")).toBeInTheDocument();
  });

  it("posts the pick as project_id or service_plant_id, the other empty", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(trigger());
    await user.click(screen.getByRole("option", { name: "Babu Raj — 5kW" }));
    expect(trigger()).toHaveTextContent("Babu Raj — 5kW");
    expect(posted("service_plant_id")).toBe("sp1");
    expect(posted("project_id")).toBe("");
    await user.click(trigger());
    await user.click(screen.getByRole("option", { name: "Anand Kumar — 3kW" }));
    expect(posted("project_id")).toBe("p1");
    expect(posted("service_plant_id")).toBe("");
  });

  it("picks from the keyboard, and never submits the form from the search box", async () => {
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    const user = userEvent.setup();
    renderPicker();
    screen.getByRole("form", { name: "Ticket" }).addEventListener("submit", onSubmit);
    await user.click(trigger());
    const search = screen.getByRole("searchbox", { name: "Search clients and plants" });
    await user.keyboard("{ArrowDown}");
    expect(search.getAttribute("aria-activedescendant")).toBe(
      screen.getByRole("option", { name: "Babu Raj — 5kW" }).id,
    );
    await user.keyboard("{Enter}");
    expect(posted("service_plant_id")).toBe("sp1");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("warns that the picked site already has an open ticket, with a link to it", () => {
    renderPicker({ defaultValue: BABU });
    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent("Babu Raj already has 1 open ticket (BSS-2606-1007)");
    expect(within(warning).getByRole("link", { name: "View BSS-2606-1007" })).toHaveAttribute(
      "href",
      "/tickets?q=BSS-2606-1007",
    );
    // What else is known of it, under the picker.
    expect(screen.getByText(/Service-only plant · Cons\. no\. 11456 7890-1234/)).toBeInTheDocument();
  });

  it("warns that a request for the client is still waiting for approval, with a link to it", () => {
    renderPicker({
      defaultValue: site({ pending_ticket_id: "t7", pending_ticket_no: "BSS-2612-1007" }),
    });
    const warning = screen.getByRole("status");
    expect(warning).toHaveTextContent("Anand Kumar already has a request waiting for approval");
    expect(within(warning).getByRole("link", { name: "View BSS-2612-1007" })).toHaveAttribute(
      "href",
      "/tickets/t7",
    );
  });

  it("says when the list was cut short, and how to find one not on it", async () => {
    const user = userEvent.setup();
    renderPicker({ truncated: true });
    await user.click(trigger());
    expect(screen.getByText(/Only the first 2 by name are listed/)).toBeInTheDocument();
    // Never "open their project": a supervisor cannot.
    expect(screen.getByText(/their plant's page under Service-only plants/)).toBeInTheDocument();
  });

  it("speaks only for the sites listed when a search finds none on a list that stopped short", () => {
    renderPicker({ truncated: true, initialQuery: "Vijayan", onRecordPlant: vi.fn() });
    expect(screen.queryByText(/on the list matches/)).toBeNull();
    expect(
      screen.getByText(/None of the first 2 listed matches “Vijayan” — the list stops there/),
    ).toBeInTheDocument();
  });

  it("draws the first rows only, and says to type more", async () => {
    const many = Array.from({ length: SITE_RENDER_LIMIT + 7 }, (_, i) =>
      site({ id: `p${i}`, client_name: `Client ${String(i).padStart(3, "0")}` }),
    );
    const user = userEvent.setup();
    renderPicker({ sites: many });
    await user.click(trigger());
    expect(screen.getAllByRole("option")).toHaveLength(SITE_RENDER_LIMIT);
    expect(
      screen.getByText(`Showing the first ${SITE_RENDER_LIMIT} of ${SITE_RENDER_LIMIT + 7} — type more of the name or number to narrow it.`),
    ).toBeInTheDocument();
  });

  it("when required, stops the form and says so until a site is picked", async () => {
    const user = userEvent.setup();
    renderPicker({ required: true, requiredMessage: "Choose the client this ticket is for." });
    const proxy = document.querySelector("input[required]") as HTMLInputElement;
    expect(proxy.checkValidity()).toBe(false);
    fireEvent.invalid(proxy);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the client this ticket is for.");
    expect(trigger()).toHaveAttribute("aria-invalid", "true");
    await user.click(trigger());
    await user.click(screen.getByRole("option", { name: "Anand Kumar — 3kW" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(proxy.checkValidity()).toBe(true);
  });

  it("starts with what was searched for elsewhere, and offers to record a plant when nothing matches", async () => {
    const onRecordPlant = vi.fn();
    const user = userEvent.setup();
    const { unmount } = renderPicker({ initialQuery: "Kumar" });
    expect(screen.getByText(/1 match “Kumar”/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Choose one" }));
    expect(screen.getByRole("searchbox", { name: "Search clients and plants" })).toHaveValue("Kumar");
    unmount();

    renderPicker({ initialQuery: "Thomas", onRecordPlant });
    expect(screen.getByText("No client or plant on the list matches “Thomas”.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /plant not installed by bss — record it/i }));
    expect(onRecordPlant).toHaveBeenCalledExactlyOnceWith("Thomas");
  });

  it("ends the list with recording a plant, for the service desk only", async () => {
    const onRecordPlant = vi.fn();
    const user = userEvent.setup();
    const { unmount } = renderPicker();
    await user.click(trigger());
    expect(screen.queryByRole("button", { name: /record it/i })).toBeNull();
    unmount();

    renderPicker({ onRecordPlant });
    await user.click(trigger());
    await user.type(screen.getByRole("searchbox", { name: "Search clients and plants" }), " 1145 4590 24941 ");
    const record = screen.getByRole("button", { name: /plant not installed by bss — record it/i });
    expect(record).toHaveClass("min-h-11");
    await user.click(record);
    // What was being searched for goes with it, so it is not typed twice.
    expect(onRecordPlant).toHaveBeenCalledExactlyOnceWith("1145 4590 24941");
  });

  it("while a plant is being recorded, posts no site and says where its details are", () => {
    renderPicker({ value: ANAND, recording: true, required: true });
    expect(trigger()).toHaveTextContent("New plant — its details are below");
    expect(posted("project_id")).toBe("");
    expect(document.querySelector("input[required]")).toBeNull();
  });

  it("follows the value it is given when controlled", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      <SitePicker id="site" sites={SITES} value={ANAND} onChange={onChange} />,
    );
    expect(screen.getByRole("combobox")).toHaveTextContent("Anand Kumar — 3kW");
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: "Babu Raj — 5kW" }));
    expect(onChange).toHaveBeenCalledWith(BABU);
    // Not changed until the parent says so.
    expect(screen.getByRole("combobox")).toHaveTextContent("Anand Kumar — 3kW");
    rerender(<SitePicker id="site" sites={SITES} value={BABU} onChange={onChange} />);
    expect(screen.getByRole("combobox")).toHaveTextContent("Babu Raj — 5kW");
  });
});
