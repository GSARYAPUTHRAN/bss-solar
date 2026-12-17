// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({
  commissionProject: vi.fn(),
  updateEquipment: vi.fn(),
}));
vi.mock("@/app/(app)/projects/actions", () => actions);

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => router,
}));

import { CommissionDialog, EquipmentDialog } from "./plant-equipment-dialogs";
import { PlantEquipmentSection } from "./plant-equipment-section";

const NONE = { panel_brand: null, inverter_brand: null };
const SUGGESTIONS = { panel: ["Demo Panels A", "Demo Panels B"], inverter: ["Demo Inverters X"] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("EquipmentDialog", () => {
  it("records the brands, offering the known ones, and closes once saved", async () => {
    const user = userEvent.setup();
    actions.updateEquipment.mockResolvedValue({ ok: true, data: { message: "Plant equipment saved." } });
    render(<EquipmentDialog projectId="p1" equipment={NONE} suggestions={SUGGESTIONS} />);

    await user.click(screen.getByRole("button", { name: "Record brands" }));
    const dialog = await screen.findByRole("dialog", { name: "Plant equipment" });
    const panel = within(dialog).getByLabelText(/^panel brand/i);
    const inverter = within(dialog).getByLabelText(/^inverter brand/i);
    // Neither is required outside commissioning; each is held to 80 characters.
    expect(panel).not.toBeRequired();
    expect(panel).toHaveAttribute("maxLength", "80");
    const options = [...document.querySelectorAll(`#${CSS.escape(panel.getAttribute("list")!)} option`)];
    expect(options.map((o) => o.getAttribute("value"))).toEqual(["Demo Panels A", "Demo Panels B"]);

    await user.type(panel, "demo panels a");
    await user.type(inverter, "Demo Inverters X");
    await user.click(within(dialog).getByRole("button", { name: "Save brands" }));

    await waitFor(() => expect(actions.updateEquipment).toHaveBeenCalledTimes(1));
    const formData = actions.updateEquipment.mock.calls[0][1] as FormData;
    expect(formData.get("project_id")).toBe("p1");
    expect(formData.get("panel_brand")).toBe("demo panels a");
    expect(formData.get("inverter_brand")).toBe("Demo Inverters X");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Plant equipment saved.");
  });

  it("edits brands on record, and keeps the dialog with the refusal", async () => {
    const user = userEvent.setup();
    actions.updateEquipment.mockResolvedValue({
      ok: false,
      error: "A commissioned plant keeps its panel brand on record — correct it instead of clearing it.",
    });
    render(
      <EquipmentDialog
        projectId="p1"
        equipment={{ panel_brand: "Demo Panels A", inverter_brand: null }}
        suggestions={SUGGESTIONS}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit brands" }));
    const dialog = await screen.findByRole("dialog");
    const panel = within(dialog).getByLabelText(/^panel brand/i);
    expect(panel).toHaveValue("Demo Panels A");
    await user.clear(panel);
    await user.click(within(dialog).getByRole("button", { name: "Save brands" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/keeps its panel brand/);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("CommissionDialog", () => {
  it("asks for both brands, prefilled when on record, and commissions in one go", async () => {
    const user = userEvent.setup();
    actions.commissionProject.mockResolvedValue({
      ok: true,
      data: { message: "Plant commissioned.", clientUpdate: "commissioned" },
    });
    render(
      <CommissionDialog
        projectId="p1"
        stepLabel="Plant Commissioning"
        equipment={{ panel_brand: "Demo Panels A", inverter_brand: null }}
        suggestions={SUGGESTIONS}
      />,
    );

    await user.click(screen.getByRole("button", { name: /complete next milestone/i }));
    const dialog = await screen.findByRole("dialog", { name: "Commission the plant" });
    expect(dialog).toHaveTextContent("This completes Plant Commissioning, the last step.");
    const panel = within(dialog).getByLabelText(/^panel brand/i);
    const inverter = within(dialog).getByLabelText(/^inverter brand/i);
    expect(panel).toHaveValue("Demo Panels A");
    expect(panel).toBeRequired();
    expect(inverter).toBeRequired();

    await user.type(inverter, "Demo Inverters X");
    await user.click(within(dialog).getByRole("button", { name: "Commission plant" }));

    await waitFor(() => expect(actions.commissionProject).toHaveBeenCalledTimes(1));
    const formData = actions.commissionProject.mock.calls[0][1] as FormData;
    expect(formData.get("project_id")).toBe("p1");
    expect(formData.get("panel_brand")).toBe("Demo Panels A");
    expect(formData.get("inverter_brand")).toBe("Demo Inverters X");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith("Plant commissioned.");
    // Then the page offers to tell the customer on WhatsApp.
    expect(router.replace).toHaveBeenCalledWith("/projects/p1?wa=commissioned");
  });

  it("stays open with the refusal, offering nothing to the customer", async () => {
    const user = userEvent.setup();
    actions.commissionProject.mockResolvedValue({
      ok: false,
      error: "Enter the inverter brand.",
    });
    render(
      <CommissionDialog
        projectId="p1"
        stepLabel="Plant Commissioning"
        equipment={{ panel_brand: "Demo Panels A", inverter_brand: null }}
        suggestions={SUGGESTIONS}
      />,
    );

    await user.click(screen.getByRole("button", { name: /complete next milestone/i }));
    const dialog = await screen.findByRole("dialog", { name: "Commission the plant" });
    await user.type(within(dialog).getByLabelText(/^inverter brand/i), " ");
    await user.click(within(dialog).getByRole("button", { name: "Commission plant" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Enter the inverter brand.");
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("PlantEquipmentSection", () => {
  it("reads 'Not recorded' and says both are needed before a solar plant is commissioned", () => {
    render(
      <PlantEquipmentSection projectId="p1" equipment={NONE} plan="solar" isCompleted={false} canEdit={false} />,
    );
    expect(screen.getAllByText("Not recorded")).toHaveLength(2);
    expect(screen.getByText("Both are needed before the plant is commissioned.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says a custom plan's brands are optional", () => {
    render(
      <PlantEquipmentSection projectId="p1" equipment={NONE} plan="custom" isCompleted={false} canEdit />,
    );
    expect(screen.getByText("Optional for a custom plan.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record brands" })).toBeInTheDocument();
  });

  it("an imported commissioned plant without brands is not told to record them first", () => {
    render(
      <PlantEquipmentSection projectId="p1" equipment={NONE} plan="solar" isCompleted canEdit={false} />,
    );
    expect(screen.queryByText(/before the plant is commissioned/)).not.toBeInTheDocument();
  });
});
