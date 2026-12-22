// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/x",
  useSearchParams: () => new URLSearchParams(),
}));

import { DataTable } from "./data-table";
import { RowLink } from "./row-link";

const open = vi.fn();
beforeEach(() => {
  push.mockClear();
  open.mockClear();
  vi.stubGlobal("open", open);
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  render(
    <DataTable
      data={[{ id: "1", name: "Meera Nair" }]}
      getRowHref={(r) => `/work-orders/${r.id}`}
      columns={[
        {
          id: "name",
          header: "Client",
          cell: (r) => <RowLink href={`/work-orders/${r.id}`}>{r.name}</RowLink>,
        },
        { id: "city", header: "City", cell: () => "Kollam" },
        { id: "act", header: "", cell: () => <button type="button">Edit</button> },
      ]}
    />,
  );
}

describe("a table row that opens a page", () => {
  it("is named by a real link, reachable with Tab", () => {
    setup();
    const link = screen.getByRole("link", { name: "Meera Nair" });
    expect(link).toHaveAttribute("href", "/work-orders/1");
    expect(link).not.toHaveAttribute("tabindex", "-1");
  });

  it("opens from a click anywhere else on the row", () => {
    setup();
    fireEvent.click(screen.getByText("Kollam"));
    expect(push).toHaveBeenCalledExactlyOnceWith("/work-orders/1");
  });

  it("opens a new tab for a Ctrl- or middle-click on the row", () => {
    setup();
    fireEvent.click(screen.getByText("Kollam"), { ctrlKey: true });
    fireEvent(
      screen.getByText("Kollam"),
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith("/work-orders/1", "_blank", "noopener");
    expect(push).not.toHaveBeenCalled();
  });

  it("leaves a click on the link, or on a button in the row, to them", () => {
    setup();
    const link = screen.getByRole("link", { name: "Meera Nair" });
    // jsdom cannot follow it; the row must not follow it a second time either.
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(push).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});
