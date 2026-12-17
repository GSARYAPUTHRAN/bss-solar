// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const updateUserRoles = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/team/actions", () => ({ updateUserRoles }));
vi.mock("@/lib/loading/loading-context", () => ({
  useLoading: () => ({ trackStart: vi.fn(), trackPromise: <T,>(promise: Promise<T>) => promise }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import { RoleBadges, RolesEditor } from "./role-editor";

beforeEach(() => {
  vi.clearAllMocks();
  updateUserRoles.mockResolvedValue({ ok: true, data: undefined });
});

describe("RoleBadges", () => {
  it("shows one badge per role held, in rank order", () => {
    render(<RoleBadges roles={["service_engineer", "coordinator"]} role="coordinator" />);
    const badges = screen.getAllByText(/Coordinator|Service Engineer/);
    expect(badges.map((b) => b.textContent)).toEqual(["Coordinator", "Service Engineer"]);
  });

  it("marks the role worked in when there are several", () => {
    render(<RoleBadges roles={["coordinator", "service_engineer"]} role="service_engineer" />);
    expect(screen.getByText("Service Engineer")).toHaveAttribute("title", "Working as Service Engineer now");
  });

  it("carries the reason the viewer may not change a single role", () => {
    render(<RoleBadges roles={["admin"]} role="admin" reason="Only the Super Admin can change an admin's role." />);
    expect(screen.getByText("Admin")).toHaveAttribute(
      "title",
      "Only the Super Admin can change an admin's role.",
    );
  });

  it("shows the Super Admin seat as a locked badge", () => {
    render(<RoleBadges roles={["superadmin"]} role="superadmin" />);
    expect(screen.getByText("Super Admin")).toHaveAttribute(
      "title",
      "Set directly on the database — not editable here",
    );
  });
});

describe("RolesEditor", () => {
  const FAISAL = { userId: "faisal-1", name: "Faisal Hameed" };

  async function open(roles = ["coordinator"] as const) {
    const user = userEvent.setup();
    render(<RolesEditor {...FAISAL} roles={[...roles]} role={roles[0]} />);
    await user.click(screen.getByRole("button", { name: "Change roles of Faisal Hameed" }));
    const dialog = await screen.findByRole("dialog", { name: "Roles of Faisal Hameed" });
    return { user, dialog };
  }

  it("is a locked badge, with no button, for the Super Admin seat", () => {
    render(<RolesEditor {...FAISAL} roles={["superadmin"]} role="superadmin" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Super Admin")).toBeInTheDocument();
  });

  it("opens with the roles held ticked", async () => {
    const { dialog } = await open(["coordinator", "service_engineer"] as never);
    expect(within(dialog).getByRole("checkbox", { name: "Coordinator" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Service Engineer" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Supervisor" })).not.toBeChecked();
  });

  it("saves the roles ticked, in rank order, and says so", async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole("checkbox", { name: "Service Engineer" }));
    await user.click(within(dialog).getByRole("button", { name: "Save roles" }));
    await waitFor(() =>
      expect(updateUserRoles).toHaveBeenCalledWith("faisal-1", ["coordinator", "service_engineer"]),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Roles updated for Faisal Hameed."));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes without saving when nothing changed", async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole("button", { name: "Save roles" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateUserRoles).not.toHaveBeenCalled();
  });

  it("cannot save with no role ticked", async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole("checkbox", { name: "Coordinator" }));
    expect(within(dialog).getByRole("button", { name: "Save roles" })).toBeDisabled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose at least one role.");
  });

  it("shows the server's refusal and stays open", async () => {
    updateUserRoles.mockResolvedValue({
      ok: false,
      error:
        "Faisal Hameed owns or shares 1 work order. Only coordinators and admins can own sales work — keep Coordinator, or take them off those sales first.",
    });
    const { user, dialog } = await open(["coordinator", "service_engineer"] as never);
    await user.click(within(dialog).getByRole("checkbox", { name: "Coordinator" }));
    await user.click(within(dialog).getByRole("button", { name: "Save roles" }));
    expect(await within(dialog).findByText(/keep Coordinator, or take them off those sales first/)).toBeVisible();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says the server could not be reached when the call fails", async () => {
    updateUserRoles.mockRejectedValue(new TypeError("Failed to fetch"));
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole("checkbox", { name: "Supervisor" }));
    await user.click(within(dialog).getByRole("button", { name: "Save roles" }));
    expect(await within(dialog).findByText(SERVER_UNREACHABLE_MESSAGE)).toBeVisible();
  });

  it("starts again from the roles held each time it opens", async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole("checkbox", { name: "Supervisor" }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Change roles of Faisal Hameed" }));
    const again = await screen.findByRole("dialog", { name: "Roles of Faisal Hameed" });
    expect(within(again).getByRole("checkbox", { name: "Supervisor" })).not.toBeChecked();
  });

  it("makes its controls big enough to tap", async () => {
    const user = userEvent.setup();
    render(<RolesEditor {...FAISAL} roles={["coordinator"]} role="coordinator" />);
    const pencil = screen.getByRole("button", { name: "Change roles of Faisal Hameed" });
    expect(pencil).toHaveClass("size-10");
    await user.click(pencil);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save roles" })).toHaveClass("h-10");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveClass("h-10");
  });
});
