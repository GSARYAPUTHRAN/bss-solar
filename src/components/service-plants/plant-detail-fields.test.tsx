// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NO_PLANT_DETAILS } from "@/lib/domain/plant-details";
import { PlantDetailFields } from "./plant-detail-fields";

function fields(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form).entries());
}

describe("PlantDetailFields", () => {
  it("asks for the battery's details only once the plant has one", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <form>
        <PlantDetailFields />
      </form>,
    );
    expect(screen.queryByRole("textbox", { name: /battery brand/i })).not.toBeInTheDocument();
    const battery = screen.getByRole("group", { name: "Battery" });
    await user.click(within(battery).getByRole("radio", { name: "Yes" }));
    await user.type(screen.getByRole("textbox", { name: /battery brand/i }), "Exide");
    await user.type(screen.getByRole("textbox", { name: /number of panels/i }), "10");
    await user.click(within(screen.getByRole("group", { name: "System type" })).getByRole("radio", { name: "Hybrid" }));
    expect(fields(container.querySelector("form")!)).toMatchObject({
      system_type: "hybrid",
      has_battery: "yes",
      battery_brand: "Exide",
      panel_count: "10",
    });
  });

  it("starts from what is on record, numeric keypad for the counts", () => {
    render(
      <form>
        <PlantDetailFields
          defaults={{ ...NO_PLANT_DETAILS, system_type: "on_grid", has_battery: false, panel_count: 8 }}
        />
      </form>,
    );
    expect(screen.getByRole("radio", { name: "On-grid" })).toBeChecked();
    expect(within(screen.getByRole("group", { name: "Battery" })).getByRole("radio", { name: "No" })).toBeChecked();
    const count = screen.getByRole("textbox", { name: /number of panels/i });
    expect(count).toHaveValue("8");
    expect(count).toHaveAttribute("inputmode", "numeric");
  });
});
