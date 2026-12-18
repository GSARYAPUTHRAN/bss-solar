// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DataTable } from "./data-table";
import type { ColumnDef, FilterDef } from "./types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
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
  status: string;
}

const COLUMNS: ColumnDef<Row>[] = [{ id: "name", header: "Client", cell: (r) => r.name }];
const FILTERS: FilterDef<Row>[] = [
  {
    id: "status",
    placeholder: "Status",
    options: [
      { value: "all", label: "All statuses" },
      { value: "pending", label: "Pending" },
      { value: "rejected", label: "Rejected" },
    ],
    predicate: (r, v) => r.status === v,
  },
];
const SEARCH = {
  placeholder: "Search",
  predicate: (r: Row, q: string) => r.name.toLowerCase().includes(q),
};

const ROWS: Row[] = [
  { id: "1", name: "Anand Kumar", status: "pending" },
  { id: "2", name: "Meera Nair", status: "pending" },
];

function renderTable(data: Row[] = ROWS) {
  render(
    <DataTable
      data={data}
      columns={COLUMNS}
      filters={FILTERS}
      search={SEARCH}
      noun="latest work orders"
      emptyState={<p>No work orders yet</p>}
    />,
  );
}

describe("DataTable — empty", () => {
  it("filters that hide every row say No matches, with a way back to them", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByRole("option", { name: "Rejected" }));

    expect(screen.getByText("No matches")).toBeInTheDocument();
    expect(screen.getByText("Nothing matches these filters.")).toBeInTheDocument();
    expect(screen.queryByText("No work orders yet")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Anand Kumar")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("All statuses");
  });

  it("a search that finds nothing is cleared the same way", async () => {
    const user = userEvent.setup();
    renderTable();
    await user.type(screen.getByPlaceholderText("Search"), "zzz");
    expect(screen.getByText("Nothing matches your search.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByPlaceholderText("Search")).toHaveValue("");
    expect(screen.getByText("Meera Nair")).toBeInTheDocument();
  });

  it("keeps the first-time copy for no rows at all", () => {
    renderTable([]);
    expect(screen.getByText("No work orders yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /clear/i })).not.toBeInTheDocument();
  });
});
