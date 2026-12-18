import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { Profile } from "@/lib/types";

/**
 * The signed-in shell. Its two reads — who is signed in (the guard) and the
 * bell's unread count — do not depend on each other, so they go out together:
 * the shell waits for the slower one, not for both in a row.
 */

const { requireProfile, unreadCount } = vi.hoisted(() => ({
  requireProfile: vi.fn(),
  unreadCount: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireProfile }));
vi.mock("@/server/data", () => ({ notificationsRepository: { unreadCount } }));
vi.mock("@/server/notifications/config", () => ({ pushConfig: () => null }));
vi.mock("@/app/login/actions", () => ({ signOut: vi.fn() }));
vi.mock("@/components/notifications/notifications-provider", () => ({
  NotificationsProvider: (props: { children: unknown }) => props.children,
}));
vi.mock("@/components/sidebar-nav", () => ({ SidebarNav: () => null }));
vi.mock("@/components/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/components/bss-logo", () => ({ BssLogo: () => null }));

import AppLayout from "./layout";

const RAHUL = { id: "rahul-1", role: "coordinator", roles: ["coordinator"], full_name: "Rahul" } as Profile;

beforeEach(() => {
  requireProfile.mockReset().mockResolvedValue(RAHUL);
  unreadCount.mockReset().mockResolvedValue(3);
});

type ProviderProps = { userId: string; role: string; initialUnread: number };

describe("AppLayout", () => {
  it("hands the bell the signed-in person's unread count", async () => {
    const shell = (await AppLayout({ children: null })) as ReactElement<ProviderProps>;
    expect(shell.props).toMatchObject({ userId: "rahul-1", role: "coordinator", initialUnread: 3 });
  });

  it("asks for the unread count while the profile is being read, not after it", async () => {
    let admit!: (profile: Profile) => void;
    requireProfile.mockReturnValue(new Promise<Profile>((resolve) => (admit = resolve)));
    const rendering = AppLayout({ children: null });
    await Promise.resolve();
    // The guard has not answered yet, and the count is already on its way.
    expect(unreadCount).toHaveBeenCalledTimes(1);
    admit(RAHUL);
    const shell = (await rendering) as ReactElement<ProviderProps>;
    expect(shell.props.initialUnread).toBe(3);
  });

  it("stops at the guard for someone who is not signed in", async () => {
    requireProfile.mockRejectedValue(new Error("REDIRECT:/login"));
    await expect(AppLayout({ children: null })).rejects.toThrow("REDIRECT:/login");
  });
});
