// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { UserRole } from "@/lib/types";
import { NO_ROLE_CHOSEN, RolesField, RolesInput } from "./roles-field";

function Controlled({ initial, onChange }: { initial: UserRole[]; onChange?: (r: UserRole[]) => void }) {
  const [roles, setRoles] = useState<UserRole[]>(initial);
  return (
    <RolesField
      value={roles}
      onChange={(next) => {
        setRoles(next);
        onChange?.(next);
      }}
    />
  );
}

const box = (name: string) => screen.getByRole("checkbox", { name });

// Inside a form, Radix measures each checkbox with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

describe("RolesField", () => {
  it("offers the three field roles and Admin — never the Super Admin seat", () => {
    render(<Controlled initial={["coordinator"]} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    for (const name of ["Coordinator", "Service Engineer", "Supervisor", "Admin"]) {
      expect(box(name)).toBeInTheDocument();
    }
    expect(screen.queryByRole("checkbox", { name: /super admin/i })).toBeNull();
    expect(screen.getByRole("group", { name: "Roles" })).toBeInTheDocument();
  });

  it("ticks the roles held", () => {
    render(<Controlled initial={["service_engineer", "coordinator"]} />);
    expect(box("Coordinator")).toBeChecked();
    expect(box("Service Engineer")).toBeChecked();
    expect(box("Supervisor")).not.toBeChecked();
    expect(box("Admin")).not.toBeChecked();
  });

  it("lets the field roles be held together", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={["coordinator"]} onChange={onChange} />);
    await user.click(box("Service Engineer"));
    await user.click(box("Supervisor"));
    expect(onChange).toHaveBeenLastCalledWith(["coordinator", "supervisor", "service_engineer"]);
    expect(box("Coordinator")).toBeChecked();
  });

  it("keeps Admin on its own: ticking it unticks the rest, and the other way round", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={["coordinator", "service_engineer"]} onChange={onChange} />);
    await user.click(box("Admin"));
    expect(onChange).toHaveBeenLastCalledWith(["admin"]);
    expect(box("Coordinator")).not.toBeChecked();
    expect(box("Service Engineer")).not.toBeChecked();

    await user.click(box("Supervisor"));
    expect(onChange).toHaveBeenLastCalledWith(["supervisor"]);
    expect(box("Admin")).not.toBeChecked();
  });

  it("asks for a role when none is ticked", async () => {
    const user = userEvent.setup();
    render(<Controlled initial={["coordinator"]} />);
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(box("Coordinator"));
    expect(screen.getByRole("alert")).toHaveTextContent(NO_ROLE_CHOSEN);
  });

  it("explains each role, tied to its checkbox", () => {
    render(<Controlled initial={[]} />);
    expect(box("Supervisor")).toHaveAccessibleDescription(
      "Runs the service desk: every ticket, assigning and scheduling.",
    );
    expect(screen.getByText(/switches between them from the header/)).toBeInTheDocument();
  });

  it("can be disabled while a save is on its way", () => {
    render(<RolesField value={["coordinator"]} onChange={vi.fn()} disabled />);
    for (const checkbox of screen.getAllByRole("checkbox")) expect(checkbox).toBeDisabled();
  });

  it("gives each checkbox a tap area beyond its box", () => {
    render(<Controlled initial={[]} />);
    expect(box("Coordinator")).toHaveClass("after:-inset-3");
  });
});

describe("RolesInput", () => {
  /** What a plain form posts. */
  function posted(): string[] {
    const form = document.querySelector("form");
    if (!form) throw new Error("no form");
    return new FormData(form).getAll("roles") as string[];
  }

  it("posts Coordinator by default", () => {
    render(
      <form>
        <RolesInput />
      </form>,
    );
    expect(posted()).toEqual(["coordinator"]);
  });

  it("posts every role ticked, in rank order", async () => {
    const user = userEvent.setup();
    render(
      <form>
        <RolesInput />
      </form>,
    );
    await user.click(box("Service Engineer"));
    expect(posted()).toEqual(["coordinator", "service_engineer"]);
    await user.click(box("Admin"));
    expect(posted()).toEqual(["admin"]);
    await user.click(box("Admin"));
    expect(posted()).toEqual([]);
  });
});
