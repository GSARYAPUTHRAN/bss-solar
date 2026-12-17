import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "@/lib/types";

// redirect() throws in Next; emulate that so the target (and its type) can be asserted.
vi.mock("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: vi.fn((url: string, type?: string) => {
    throw new Error(`REDIRECT:${url}${type ? ` (${type})` : ""}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireProfile: vi.fn() }));
vi.mock("@/server/data/profiles.repository", () => ({
  profilesRepository: { switchRole: vi.fn() },
}));

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { profilesRepository } from "@/server/data";
import { switchRole } from "./actions";

const profiles = vi.mocked(profilesRepository);

const FAISAL = {
  id: "faisal-1",
  full_name: "Faisal Hameed",
  role: "coordinator",
  roles: ["coordinator", "service_engineer"],
} as Profile;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const flash = (path: string, message: string, type = "success") =>
  `${path}${path.includes("?") ? "&" : "?"}flash=${encodeURIComponent(message)}&flashType=${type}`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireProfile).mockResolvedValue(FAISAL);
  profiles.switchRole.mockResolvedValue({ error: null, notHeld: false });
});

describe("switchRole", () => {
  it("switches through the database, refreshes every page and lands on the new role's home", async () => {
    await expect(switchRole(form({ role: "service_engineer" }))).rejects.toThrow(
      `REDIRECT:${flash("/tickets", "Now working as Service Engineer.")} (replace)`,
    );
    expect(profiles.switchRole).toHaveBeenCalledWith("service_engineer");
    // The menu and header live in the layout: the whole tree is revalidated.
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("goes back to the page that asked for the role, from the confirm page", async () => {
    vi.mocked(requireProfile).mockResolvedValue({ ...FAISAL, role: "service_engineer" });
    await expect(
      switchRole(form({ role: "coordinator", next: "/work-orders/abc?tab=payments" })),
    ).rejects.toThrow(
      `REDIRECT:${flash("/work-orders/abc?tab=payments", "Now working as Coordinator.")} (replace)`,
    );
    expect(profiles.switchRole).toHaveBeenCalledWith("coordinator");
  });

  it("never follows a way back that leaves the app", async () => {
    await expect(
      switchRole(form({ role: "service_engineer", next: "https://evil.example" })),
    ).rejects.toThrow(`REDIRECT:${flash("/tickets", "Now working as Service Engineer.")} (replace)`);
  });

  it("refuses a role the person does not hold, without asking the database", async () => {
    await expect(switchRole(form({ role: "supervisor" }))).rejects.toThrow(
      `REDIRECT:${flash("/work-orders", "You do not hold that role.", "error")} (replace)`,
    );
    await expect(switchRole(form({ role: "admin" }))).rejects.toThrow(/You%20do%20not%20hold/);
    await expect(switchRole(form({ role: "owner" }))).rejects.toThrow(/You%20do%20not%20hold/);
    await expect(switchRole(form({}))).rejects.toThrow(/You%20do%20not%20hold/);
    expect(profiles.switchRole).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("judges by the roles the database holds now, not by what the page showed", async () => {
    vi.mocked(requireProfile).mockResolvedValue({ ...FAISAL, roles: ["coordinator"] });
    await expect(switchRole(form({ role: "service_engineer" }))).rejects.toThrow(/You%20do%20not%20hold/);
    expect(profiles.switchRole).not.toHaveBeenCalled();
  });

  it("says so when the office took the role away while the switch was on its way", async () => {
    profiles.switchRole.mockResolvedValue({ error: "You do not hold that role", notHeld: true });
    await expect(switchRole(form({ role: "service_engineer" }))).rejects.toThrow(
      `REDIRECT:${flash(
        "/work-orders",
        "You no longer hold that role — the office has changed your roles.",
        "error",
      )} (replace)`,
    );
    // The person's roles changed under them: show them as they are now.
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
  });

  it("reports any other failure plainly", async () => {
    profiles.switchRole.mockResolvedValue({ error: "connection reset", notHeld: false });
    await expect(switchRole(form({ role: "service_engineer" }))).rejects.toThrow(
      /Could%20not%20switch%20role%3A%20connection%20reset/,
    );
  });

  it("needs no database call to 'switch' to the role already worked in", async () => {
    await expect(switchRole(form({ role: "coordinator", next: "/projects" }))).rejects.toThrow(
      `REDIRECT:${flash("/projects", "Now working as Coordinator.")} (replace)`,
    );
    expect(profiles.switchRole).not.toHaveBeenCalled();
  });

  it("stops at the guard when nobody is signed in", async () => {
    vi.mocked(requireProfile).mockRejectedValue(new Error("REDIRECT:/login"));
    await expect(switchRole(form({ role: "service_engineer" }))).rejects.toThrow("REDIRECT:/login");
    expect(profiles.switchRole).not.toHaveBeenCalled();
  });
});
