// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const actions = vi.hoisted(() => ({ recordSiteBrands: vi.fn() }));
vi.mock("@/app/(app)/tickets/actions", () => actions);

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { SiteBrandsForm } from "./site-brands-form";

const SUGGESTIONS = { panel: ["Waaree", "Adani Solar"], inverter: ["Growatt"] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SiteBrandsForm", () => {
  it("asks for the missing brands behind one tap-sized prompt", async () => {
    const user = userEvent.setup();
    render(<SiteBrandsForm ticketId="t1" missing={["panel", "inverter"]} suggestions={SUGGESTIONS} />);

    const prompt = screen.getByRole("button", { name: "Brands not recorded — add them" });
    expect(prompt).toHaveClass("h-11");
    expect(screen.queryByLabelText(/panel brand/i)).toBeNull();

    await user.click(prompt);
    const panel = screen.getByLabelText(/^panel brand/i);
    expect(panel).toHaveAttribute("maxLength", "80");
    expect(panel).toHaveClass("h-11");
    const options = [
      ...document.querySelectorAll(`#${CSS.escape(panel.getAttribute("list")!)} option`),
    ];
    expect(options.map((o) => o.getAttribute("value"))).toEqual(["Waaree", "Adani Solar"]);
    expect(screen.getByLabelText(/^inverter brand/i)).toBeInTheDocument();
  });

  it("asks only for the brand that is missing", async () => {
    const user = userEvent.setup();
    render(<SiteBrandsForm ticketId="t1" missing={["inverter"]} suggestions={SUGGESTIONS} />);
    await user.click(screen.getByRole("button", { name: "Inverter brand not recorded — add it" }));
    expect(screen.getByRole("form", { name: "Record the plant's brands" })).toBeInTheDocument();
    expect(screen.getByLabelText(/^inverter brand/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^panel brand/i)).toBeNull();
  });

  it("records them for the ticket, says so and closes", async () => {
    const user = userEvent.setup();
    actions.recordSiteBrands.mockResolvedValue({ ok: true, data: { message: "Brands recorded." } });
    render(<SiteBrandsForm ticketId="t1" missing={["panel", "inverter"]} suggestions={SUGGESTIONS} />);

    await user.click(screen.getByRole("button", { name: /not recorded/i }));
    await user.type(screen.getByLabelText(/^inverter brand/i), "growatt");
    await user.click(screen.getByRole("button", { name: "Save brands" }));

    await waitFor(() => expect(actions.recordSiteBrands).toHaveBeenCalledTimes(1));
    const formData = actions.recordSiteBrands.mock.calls[0][1] as FormData;
    expect(formData.get("ticket_id")).toBe("t1");
    expect(formData.get("inverter_brand")).toBe("growatt");
    expect(formData.get("panel_brand")).toBe("");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Brands recorded."));
    expect(screen.queryByRole("form", { name: "Record the plant's brands" })).toBeNull();
    // (The page re-renders without the prompt once the brands are on record.)
    expect(screen.getByRole("button", { name: /not recorded/i })).toBeInTheDocument();
  });

  it("keeps what was typed beside the refusal", async () => {
    const user = userEvent.setup();
    actions.recordSiteBrands.mockResolvedValue({
      ok: false,
      error: "Only the service desk or the engineer on this ticket can record the plant's brands.",
    });
    render(<SiteBrandsForm ticketId="t1" missing={["panel"]} suggestions={SUGGESTIONS} />);

    await user.click(screen.getByRole("button", { name: /not recorded/i }));
    await user.type(screen.getByLabelText(/^panel brand/i), "Waaree");
    await user.click(screen.getByRole("button", { name: "Save brands" }));

    expect(
      await screen.findByText(
        "Only the service desk or the engineer on this ticket can record the plant's brands.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^panel brand/i)).toHaveValue("Waaree");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says when the server could not be reached", async () => {
    const user = userEvent.setup();
    actions.recordSiteBrands.mockRejectedValue(new TypeError("Failed to fetch"));
    render(<SiteBrandsForm ticketId="t1" missing={["panel"]} suggestions={SUGGESTIONS} />);
    await user.click(screen.getByRole("button", { name: /not recorded/i }));
    await user.type(screen.getByLabelText(/^panel brand/i), "Waaree");
    await user.click(screen.getByRole("button", { name: "Save brands" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("cancel puts the prompt back", async () => {
    const user = userEvent.setup();
    render(<SiteBrandsForm ticketId="t1" missing={["panel"]} suggestions={SUGGESTIONS} />);
    await user.click(screen.getByRole("button", { name: /not recorded/i }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Panel brand not recorded — add it" })).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Record the plant's brands" })).toBeNull();
  });

  it("keeps keyboard and screen-reader focus: into the form on opening, back to the prompt on Cancel", async () => {
    const user = userEvent.setup();
    render(<SiteBrandsForm ticketId="t1" missing={["panel", "inverter"]} suggestions={SUGGESTIONS} />);
    const prompt = screen.getByRole("button", { name: "Brands not recorded — add them" });
    expect(prompt).toHaveAttribute("aria-expanded", "false");
    expect(prompt).not.toHaveAttribute("aria-controls");

    // Opened from the keyboard.
    prompt.focus();
    await user.keyboard("{Enter}");
    const form = screen.getByRole("form", { name: "Record the plant's brands" });
    expect(prompt).toHaveAttribute("aria-expanded", "true");
    expect(prompt).toHaveAttribute("aria-controls", form.id);
    await waitFor(() => expect(screen.getByLabelText(/^panel brand/i)).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(prompt).toHaveFocus();
    expect(prompt).toHaveAttribute("aria-expanded", "false");
  });

  it("hands focus back to the prompt after a save", async () => {
    const user = userEvent.setup();
    actions.recordSiteBrands.mockResolvedValue({ ok: true, data: { message: "Brands recorded." } });
    render(<SiteBrandsForm ticketId="t1" missing={["panel"]} suggestions={SUGGESTIONS} />);
    await user.click(screen.getByRole("button", { name: /not recorded/i }));
    await user.type(screen.getByLabelText(/^panel brand/i), "Waaree");
    await user.click(screen.getByRole("button", { name: "Save brands" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /not recorded/i })).toHaveFocus();
  });

  it("shows nothing when no brand is missing", () => {
    const { container } = render(
      <SiteBrandsForm ticketId="t1" missing={[]} suggestions={SUGGESTIONS} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
