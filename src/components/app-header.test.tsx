// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/components/notifications/notification-bell", () => ({ NotificationBell: () => null }));
vi.mock("@/components/notifications/push-device", () => ({ forgetThisDevice: vi.fn() }));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/app/(app)/switch/actions", () => ({ switchRole: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/work-orders" }));

import { navForRole } from "@/config/navigation";
import type { Profile } from "@/lib/types";
import { AppHeader } from "./app-header";

function renderHeader(profile: Profile) {
  return render(
    <AppHeader items={navForRole(profile.role)} profile={profile} signOutAction={vi.fn()} />,
  );
}

const person = (role: Profile["role"], roles: Profile["roles"] = [role]): Profile => ({
  id: `${role}-1`,
  full_name: "Faisal Hameed",
  phone: null,
  role,
  roles,
  created_at: "2026-12-01T00:00:00Z",
});

describe("AppHeader — the role switcher", () => {
  it("shows the role worked in to someone who holds several", () => {
    renderHeader(person("coordinator", ["coordinator", "service_engineer"]));
    expect(screen.getByRole("button", { name: "Working as Coordinator. Switch role" })).toBeVisible();
  });

  it.each(["coordinator", "service_engineer", "supervisor", "admin", "superadmin"] as const)(
    "is absent for a %s who holds only that role",
    (role) => {
      renderHeader(person(role));
      expect(screen.queryByRole("button", { name: /^working as/i })).toBeNull();
    },
  );
});
