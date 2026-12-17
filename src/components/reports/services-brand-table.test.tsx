// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ServicesBrandTable, formatPerPlant } from "./services-brand-table";

describe("formatPerPlant", () => {
  it("shows a rate to two decimals, and a dash without a plant count", () => {
    expect(formatPerPlant(0.25)).toBe("0.25");
    expect(formatPerPlant(1)).toBe("1.00");
    expect(formatPerPlant(0)).toBe("0.00");
    expect(formatPerPlant(null)).toBe("—");
  });
});

describe("ServicesBrandTable", () => {
  it("lists each brand's plants, complaints and rate, Not recorded set apart", () => {
    render(
      <ServicesBrandTable
        kind="inverter"
        rows={[
          { brand: "Demo Inverters X", recorded: true, plants: 5, complaints: 1, perPlant: 0.2 },
          { brand: "Not recorded", recorded: false, plants: null, complaints: 2, perPlant: null },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Complaints per inverter brand" });
    expect(
      within(table).getAllByRole("columnheader").map((h) => h.textContent),
    ).toEqual(["Inverter brand", "Plants", "Complaints", "Per plant"]);
    expect(within(table).getByRole("rowheader", { name: "Not recorded" })).toHaveClass("italic");
    expect(within(table).getByRole("rowheader", { name: "Demo Inverters X" })).not.toHaveClass(
      "italic",
    );
  });

  it("says when no brand is recorded yet", () => {
    render(<ServicesBrandTable kind="panel" rows={[]} />);
    expect(
      screen.getByText("No panel brands recorded on commissioned plants yet."),
    ).toBeInTheDocument();
  });
});
