import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "@/lib/types";

vi.mock("@/lib/auth", () => ({ requireProfile: vi.fn() }));
vi.mock("@/server/data", () => ({
  notificationsRepository: { unreadCount: vi.fn() },
}));

import { requireProfile } from "@/lib/auth";
import { notificationsRepository } from "@/server/data";
import { getUnreadCount } from "./actions";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(notificationsRepository.unreadCount).mockResolvedValue(4);
});

describe("getUnreadCount", () => {
  it("answers the bell's count with the role the person works in now and the roles they hold, read fresh", async () => {
    vi.mocked(requireProfile).mockResolvedValue({
      id: "faisal-1",
      role: "service_engineer",
      roles: ["coordinator", "service_engineer"],
    } as Profile);
    await expect(getUnreadCount()).resolves.toEqual({
      ok: true,
      data: { count: 4, role: "service_engineer", roles: ["coordinator", "service_engineer"] },
    });
    expect(requireProfile).toHaveBeenCalledTimes(1);
  });

  it("stops at the guard when nobody is signed in: the count is never answered", async () => {
    vi.mocked(requireProfile).mockRejectedValue(new Error("REDIRECT:/login"));
    await expect(getUnreadCount()).rejects.toThrow("REDIRECT:/login");
  });

  it("reads the count while the profile is read, not after it", async () => {
    let admit!: (profile: Profile) => void;
    vi.mocked(requireProfile).mockReturnValue(new Promise<Profile>((resolve) => (admit = resolve)));
    const answer = getUnreadCount();
    await Promise.resolve();
    // The profile is still being read, and the count has already been asked for.
    expect(notificationsRepository.unreadCount).toHaveBeenCalledTimes(1);
    admit({ id: "rahul-1", role: "coordinator", roles: ["coordinator"] } as Profile);
    await expect(answer).resolves.toEqual({
      ok: true,
      data: { count: 4, role: "coordinator", roles: ["coordinator"] },
    });
  });
});
