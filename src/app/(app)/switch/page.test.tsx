// @vitest-environment jsdom
// The confirm page a guard sends someone to when a page is for a role they
// hold but are not working in: it only asks — the switch is the button's POST.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Profile } from "@/lib/types";

const { requireProfile, switchRole } = vi.hoisted(() => ({
  requireProfile: vi.fn(),
  switchRole: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireProfile }));
vi.mock("./actions", () => ({ switchRole }));

import SwitchRolePage from "./page";

const FAISAL_ON_A_TICKET = {
  id: "faisal-1",
  full_name: "Faisal Hameed",
  role: "service_engineer",
  roles: ["coordinator", "service_engineer"],
} as Profile;

async function renderPage(params: Record<string, string>, profile: Profile = FAISAL_ON_A_TICKET) {
  requireProfile.mockResolvedValue(profile);
  return render(await SwitchRolePage({ searchParams: Promise.resolve(params) }));
}

/** The hidden fields the switch button posts. */
function posted(): Record<string, string> {
  const form = screen.getByRole("button", { name: /^switch to/i }).closest("form");
  if (!form) throw new Error("no form");
  return Object.fromEntries(new FormData(form).entries()) as Record<string, string>;
}

beforeEach(() => vi.clearAllMocks());

describe("the switch page", () => {
  it("asks before switching, naming the role the page is for and the one worked in", async () => {
    await renderPage({ to: "coordinator", next: "/work-orders/abc" });
    expect(screen.getByRole("heading", { name: "Switch to Coordinator?" })).toBeInTheDocument();
    expect(screen.getByText("This page is for Coordinator")).toBeInTheDocument();
    expect(screen.getByText(/You are working as Service Engineer now\./)).toBeInTheDocument();
    // Opening the page switches nothing.
    expect(switchRole).not.toHaveBeenCalled();
  });

  it("posts the role and the way back to the switch action", async () => {
    await renderPage({ to: "coordinator", next: "/work-orders/abc?tab=payments" });
    expect(posted()).toEqual({ role: "coordinator", next: "/work-orders/abc?tab=payments" });
    const button = screen.getByRole("button", { name: "Switch to Coordinator" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toHaveClass("h-10");
  });

  it("offers to stay, going home in the role worked in", async () => {
    await renderPage({ to: "coordinator" });
    expect(screen.getByRole("link", { name: "Stay as Service Engineer" })).toHaveAttribute(
      "href",
      "/tickets",
    );
  });

  it("drops a way back that would leave the app", async () => {
    await renderPage({ to: "coordinator", next: "https://evil.example" });
    expect(posted()).toEqual({ role: "coordinator" });
  });

  it("says so, and offers nothing to switch, for a role the person does not hold", async () => {
    await renderPage({ to: "supervisor", next: "/reports/services" });
    expect(
      screen.getByText(/That page is for Supervisor, a role you do not hold\. Ask the office if you need it\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^switch to/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Go to your home page" })).toHaveAttribute("href", "/tickets");
  });

  it("refuses a link that names no role at all", async () => {
    await renderPage({ to: "owner" });
    expect(screen.getByText(/That link does not name a role you can switch to\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^switch to/i })).toBeNull();
  });

  it("just continues when the person already works in that role", async () => {
    await renderPage(
      { to: "coordinator", next: "/projects" },
      { ...FAISAL_ON_A_TICKET, role: "coordinator" } as Profile,
    );
    expect(screen.getByText("You are already working as Coordinator.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/projects");
    expect(screen.queryByRole("button", { name: /^switch to/i })).toBeNull();
  });

  it("never continues to another site through a path that parses to //host", async () => {
    await renderPage(
      { to: "coordinator", next: "/.//evil.example/login" },
      { ...FAISAL_ON_A_TICKET, role: "coordinator" } as Profile,
    );
    expect(screen.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/work-orders");
  });

  it("continues home when there is no way back", async () => {
    await renderPage({ to: "coordinator" }, { ...FAISAL_ON_A_TICKET, role: "coordinator" } as Profile);
    expect(screen.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/work-orders");
  });
});
