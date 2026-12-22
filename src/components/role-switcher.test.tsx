// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const switchRole = vi.hoisted(() => vi.fn<(form: FormData) => Promise<void>>(async () => {}));
vi.mock("@/app/(app)/switch/actions", () => ({ switchRole }));

import type { UserRole } from "@/lib/types";
import { RoleSwitcher } from "./role-switcher";

// jsdom lacks what Radix menus need to open.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => vi.clearAllMocks());

const FAISAL: UserRole[] = ["coordinator", "service_engineer"];

async function openMenu(role: UserRole, roles: UserRole[]) {
  const user = userEvent.setup();
  render(<RoleSwitcher role={role} roles={roles} />);
  await user.click(screen.getByRole("button", { name: /^working as/i }));
  return user;
}

describe("RoleSwitcher", () => {
  it.each([
    ["a coordinator", "coordinator", ["coordinator"]],
    ["an engineer", "service_engineer", ["service_engineer"]],
    ["an admin", "admin", ["admin"]],
    ["the Super Admin", "superadmin", ["superadmin"]],
    ["a person whose roles could not be read", "coordinator", []],
  ] as const)("is not shown to %s, who holds one role", (_who, role, roles) => {
    const { container } = render(<RoleSwitcher role={role} roles={[...roles]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says which role a person with several works in, big enough to tap", () => {
    render(<RoleSwitcher role="service_engineer" roles={FAISAL} />);
    const trigger = screen.getByRole("button", { name: "Working as Service Engineer. Switch role" });
    expect(trigger).toHaveTextContent("Service Engineer");
    expect(trigger).toHaveClass("h-11");
  });

  it("lists the roles held, in rank order, with the one worked in ticked", async () => {
    await openMenu("service_engineer", ["service_engineer", "supervisor", "coordinator"]);
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "Coordinator",
      "Supervisor",
      "Service Engineer· working as",
    ]);
    expect(screen.getByRole("menuitemradio", { name: /Service Engineer/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "Coordinator" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    for (const item of items) expect(item).toHaveClass("min-h-10");
  });

  it("never offers a role the person does not hold", async () => {
    await openMenu("coordinator", FAISAL);
    await screen.findAllByRole("menuitemradio");
    expect(screen.queryByRole("menuitemradio", { name: /supervisor|admin/i })).toBeNull();
  });

  it("posts the switch to the role picked", async () => {
    const user = await openMenu("coordinator", FAISAL);
    await user.click(await screen.findByRole("menuitemradio", { name: "Service Engineer" }));
    await waitFor(() => expect(switchRole).toHaveBeenCalledTimes(1));
    const form = switchRole.mock.calls[0][0];
    expect(form.get("role")).toBe("service_engineer");
  });

  it("posts the role shown when it is picked again, so a header left stale by another device catches up", async () => {
    // Switched to Service Engineer on the phone; this tab still shows Coordinator.
    const user = await openMenu("coordinator", FAISAL);
    await user.click(await screen.findByRole("menuitemradio", { name: /Coordinator/ }));
    await waitFor(() => expect(switchRole).toHaveBeenCalledTimes(1));
    expect(switchRole.mock.calls[0][0].get("role")).toBe("coordinator");
  });
});
