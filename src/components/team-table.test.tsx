// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ADMIN_ROLE_RESERVED,
  roleChangeAuthority,
  teamDeleteAuthority,
  type TeamMember,
} from "@/lib/domain/team";
import { TeamTable } from "./team-table";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/team",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/loading/loading-context", () => ({
  useLoading: () => ({ trackStart: vi.fn(), trackPromise: <T,>(promise: Promise<T>) => promise }),
}));
vi.mock("@/app/(app)/team/actions", () => ({
  updateTeamMember: vi.fn(),
  updateUserRoles: vi.fn(),
  deleteTeamMember: vi.fn(),
}));

// jsdom lacks what Radix Select needs to render its trigger.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const SUPER = { id: "super-1", role: "superadmin" as const };
const ADMIN = { id: "admin-1", role: "admin" as const };

function member(overrides: Partial<TeamMember> & Pick<TeamMember, "id" | "full_name">): TeamMember {
  const role = overrides.role ?? "coordinator";
  return {
    phone: null,
    role,
    roles: overrides.roles ?? [role],
    created_at: "2026-01-01T00:00:00Z",
    email: `${overrides.id}@bsssolar.test`,
    ...overrides,
  };
}

const TEAM: TeamMember[] = [
  member({ id: "super-1", full_name: "BSS SuperAdmin", role: "superadmin" }),
  member({ id: "admin-1", full_name: "BSS Admin", role: "admin" }),
  member({ id: "admin-2", full_name: "Meera Pillai", role: "admin" }),
  member({ id: "ravee-1", full_name: "Ravee Kumar", email: "ravi@bsssolar.invalid" }),
  member({ id: "eng-1", full_name: "Anil Kumar", role: "service_engineer" }),
  member({ id: "sup-1", full_name: "Shyam Prakash", role: "supervisor" }),
  // Out on a ticket: works as an engineer, also coordinates.
  member({
    id: "faisal-1",
    full_name: "Faisal Hameed",
    role: "service_engineer",
    roles: ["coordinator", "service_engineer"],
  }),
];

function renderTable(viewer: { id: string; role: "admin" | "superadmin" }, profiles = TEAM) {
  return render(
    <TeamTable
      profiles={profiles}
      viewer={viewer}
      server={{ total: profiles.length, page: 1, pageSize: 10 }}
    />,
  );
}

/** The table row for `name`. */
function rowOf(name: string): HTMLElement {
  const row = screen.getAllByRole("row").find((r) => within(r).queryByText(name, { exact: false }));
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe("TeamTable — the Edit control", () => {
  it("offers an admin Edit on everyone but the Super Admin", () => {
    renderTable(ADMIN);

    expect(within(rowOf("Ravee Kumar")).getByRole("button", { name: "Edit Ravee Kumar" })).toBeVisible();
    expect(within(rowOf("Anil Kumar")).getByRole("button", { name: "Edit Anil Kumar" })).toBeVisible();
    expect(within(rowOf("Meera Pillai")).getByRole("button", { name: "Edit Meera Pillai" })).toBeVisible();
    expect(within(rowOf("BSS Admin")).getByRole("button", { name: "Edit BSS Admin" })).toBeVisible();
    // Nothing of the Super Admin's is an admin's to change.
    expect(within(rowOf("BSS SuperAdmin")).queryByRole("button", { name: /^edit /i })).toBeNull();
  });

  it("offers the Super Admin Edit on every row, their own included", () => {
    renderTable(SUPER);
    for (const { full_name } of TEAM) {
      expect(
        within(rowOf(full_name)).getByRole("button", { name: `Edit ${full_name}` }),
      ).toBeVisible();
    }
  });

  it("puts Edit beside the name, in the first column, where a phone can still reach it", () => {
    renderTable(ADMIN);
    const [first] = within(rowOf("Ravee Kumar")).getAllByRole("cell");
    expect(within(first).getByRole("button", { name: "Edit Ravee Kumar" })).toBeInTheDocument();
  });

  it("keeps the Super Admin's seat a locked badge, and offers a roles editor for coordinators and engineers", () => {
    renderTable(ADMIN);
    expect(within(rowOf("BSS SuperAdmin")).getByText("Super Admin")).toBeInTheDocument();
    expect(editorIn("BSS SuperAdmin")).toBeNull();
    expect(editorIn("Ravee Kumar")).toBeInTheDocument();
    expect(editorIn("Anil Kumar")).toBeInTheDocument();
    expect(within(rowOf("Shyam Prakash")).getByText("Supervisor")).toBeInTheDocument();
    expect(editorIn("Shyam Prakash")).toBeInTheDocument();
  });

  it("filters by every role, the supervisor included", async () => {
    const user = userEvent.setup();
    renderTable(ADMIN);
    await user.click(screen.getByRole("combobox", { name: /role/i }));
    expect(await screen.findByRole("option", { name: "Supervisor" })).toBeInTheDocument();
  });
});

/** The pencil that opens the roles editor in `name`'s row. */
const editorIn = (name: string) =>
  within(rowOf(name)).queryByRole("button", { name: `Change roles of ${name}` });

describe("TeamTable — roles", () => {
  it("shows a badge for every role held, marking the one worked in", () => {
    renderTable(ADMIN);
    const row = within(rowOf("Faisal Hameed"));
    expect(row.getByText("Coordinator")).toBeInTheDocument();
    const working = row.getByText("Service Engineer");
    expect(working).toHaveAttribute("title", "Working as Service Engineer now");
    expect(row.getByText("Coordinator")).not.toHaveAttribute("title");
  });

  it("filters by the roles held, not only the role worked in (client mode)", async () => {
    const user = userEvent.setup();
    // Server mode filters in the database (`profilesRepository.page`, roles @> {role}).
    render(<TeamTable profiles={TEAM} viewer={ADMIN} />);
    // The role filter is the first select, in the toolbar.
    const [roleFilter] = screen.getAllByRole("combobox");
    await user.click(roleFilter);
    await user.click(await screen.findByRole("option", { name: "Coordinator" }));
    // Faisal works as an engineer just now, but he coordinates too.
    expect(screen.getByText("Faisal Hameed")).toBeInTheDocument();
    expect(screen.getByText("Ravee Kumar")).toBeInTheDocument();
    expect(screen.queryByText("Anil Kumar")).toBeNull();
  });

  it("shows an admin another admin's role as a plain badge — demoting them would open them to Delete", () => {
    renderTable(ADMIN);
    expect(editorIn("Meera Pillai")).toBeNull();
    const badge = within(rowOf("Meera Pillai")).getByText("Admin");
    expect(badge).toHaveAttribute("title", ADMIN_ROLE_RESERVED);
  });

  it("lets the Super Admin change an admin's roles", () => {
    renderTable(SUPER);
    expect(editorIn("Meera Pillai")).toBeInTheDocument();
    expect(editorIn("BSS Admin")).toBeInTheDocument();
    expect(editorIn("Ravee Kumar")).toBeInTheDocument();
    // Their own seat stays locked.
    expect(editorIn("BSS SuperAdmin")).toBeNull();
  });

  it("offers an editor exactly where roleChangeAuthority allows, for every viewer and row", () => {
    for (const viewer of [ADMIN, SUPER]) {
      const { unmount } = renderTable(viewer);
      for (const target of TEAM) {
        const allowed = roleChangeAuthority(viewer, target).allowed;
        expect(editorIn(target.full_name) !== null, `${viewer.role} → ${target.full_name}`).toBe(
          allowed,
        );
      }
      unmount();
    }
  });

  it("offers no editor at all to a viewer who is not office staff", () => {
    render(
      <TeamTable
        profiles={TEAM}
        viewer={{ id: "c-1", role: "coordinator" }}
        server={{ total: TEAM.length, page: 1, pageSize: 10 }}
      />,
    );
    for (const { full_name } of TEAM) expect(editorIn(full_name), full_name).toBeNull();
    expect(within(rowOf("Ravee Kumar")).getByText("Coordinator")).toBeInTheDocument();
  });

  it("makes the editor big enough to tap", () => {
    renderTable(ADMIN);
    expect(editorIn("Ravee Kumar")).toHaveClass("size-10");
  });
});

describe("TeamTable — the Delete control", () => {
  const deleteIn = (name: string) =>
    within(rowOf(name)).queryByRole("button", { name: /^delete /i });

  it("lets an admin delete coordinators, engineers and supervisors — never another admin, themself or the Super Admin", () => {
    renderTable(ADMIN);
    expect(deleteIn("Faisal Hameed")).toHaveAccessibleName("Delete Faisal Hameed");
    expect(deleteIn("Ravee Kumar")).toHaveAccessibleName("Delete Ravee Kumar");
    expect(deleteIn("Anil Kumar")).toHaveAccessibleName("Delete Anil Kumar");
    expect(deleteIn("Shyam Prakash")).toHaveAccessibleName("Delete Shyam Prakash");
    expect(deleteIn("Meera Pillai")).toBeNull();
    expect(deleteIn("BSS Admin")).toBeNull();
    expect(deleteIn("BSS SuperAdmin")).toBeNull();
  });

  it("lets the Super Admin delete admins too — never themself", () => {
    renderTable(SUPER);
    expect(deleteIn("Ravee Kumar")).toBeVisible();
    expect(deleteIn("Anil Kumar")).toBeVisible();
    expect(deleteIn("Meera Pillai")).toHaveAccessibleName("Delete Meera Pillai");
    expect(deleteIn("BSS Admin")).toHaveAccessibleName("Delete BSS Admin");
    expect(deleteIn("BSS SuperAdmin")).toBeNull();
  });

  it("offers exactly what teamDeleteAuthority allows, for every viewer and row", () => {
    for (const viewer of [ADMIN, SUPER]) {
      const { unmount } = renderTable(viewer);
      for (const target of TEAM) {
        const allowed = teamDeleteAuthority(viewer, target).allowed;
        expect(deleteIn(target.full_name) !== null, `${viewer.role} → ${target.full_name}`).toBe(
          allowed,
        );
      }
      unmount();
    }
  });

  it("keeps Delete separate from Edit, and big enough to tap", () => {
    renderTable(ADMIN);
    const row = within(rowOf("Ravee Kumar"));
    const [first] = row.getAllByRole("cell");
    expect(within(first).queryByRole("button", { name: /^delete /i })).toBeNull();
    expect(row.getByRole("button", { name: "Delete Ravee Kumar" })).toHaveClass("size-10");
  });

  it("asks first, saying what deleting a member does", async () => {
    const user = userEvent.setup();
    renderTable(ADMIN);
    await user.click(within(rowOf("Anil Kumar")).getByRole("button", { name: "Delete Anil Kumar" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Anil Kumar?" });
    expect(dialog).toHaveTextContent(/permanently removes the staff account and its sign-in/);
    expect(within(dialog).getByRole("button", { name: "Delete member" })).toBeInTheDocument();
  });

  it("has no Delete column for a viewer who cannot delete", () => {
    render(
      <TeamTable
        profiles={TEAM}
        viewer={{ id: "c-1", role: "coordinator" }}
        server={{ total: TEAM.length, page: 1, pageSize: 10 }}
      />,
    );
    expect(screen.queryByRole("button", { name: /^delete /i })).toBeNull();
  });

});

describe("TeamTable — names and sign-in", () => {
  it("shows the corrected name as soon as the page hands the table the new row", () => {
    const { rerender } = renderTable(ADMIN);
    expect(screen.getByText("Ravee Kumar")).toBeInTheDocument();

    const fixed = TEAM.map((m) => (m.id === "ravee-1" ? { ...m, full_name: "Ravi Kumar" } : m));
    rerender(
      <TeamTable
        profiles={fixed}
        viewer={ADMIN}
        server={{ total: fixed.length, page: 1, pageSize: 10 }}
      />,
    );

    expect(screen.queryByText("Ravee Kumar")).toBeNull();
    expect(screen.getByText("Ravi Kumar")).toBeInTheDocument();
    // …and the control, and the dialog it opens, are for the new name.
    expect(screen.getByRole("button", { name: "Edit Ravi Kumar" })).toBeInTheDocument();
  });

  it("marks only the accounts that have no sign-in yet", () => {
    renderTable(ADMIN);
    expect(within(rowOf("Ravee Kumar")).getByText("No sign-in yet")).toBeInTheDocument();
    expect(screen.getAllByText("No sign-in yet")).toHaveLength(1);
  });

  it("still marks the signed-in user's own row", () => {
    renderTable(ADMIN);
    expect(within(rowOf("BSS Admin")).getByText("(you)")).toBeInTheDocument();
    expect(within(rowOf("Ravee Kumar")).queryByText("(you)")).toBeNull();
  });

  it("cannot change its own roles: they are shown, not offered", () => {
    renderTable(ADMIN);
    expect(editorIn("BSS Admin")).toBeNull();
    expect(within(rowOf("BSS Admin")).getByText("Admin")).toHaveAttribute(
      "title",
      "You cannot change your own roles.",
    );
  });
});
