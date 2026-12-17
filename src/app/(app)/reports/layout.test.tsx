// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

/**
 * The Reports shell: the office gets one heading, the tabs, then the page; a
 * supervisor their one report, without tabs. Nobody else.
 */

const { requireTicketManager } = vi.hoisted(() => ({ requireTicketManager: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireTicketManager }));
vi.mock("next/navigation", () => ({ usePathname: () => "/reports/services" }));

import ReportsLayout from "./layout";

beforeEach(() => {
  requireTicketManager.mockReset().mockResolvedValue({ id: "admin", role: "admin" });
});

describe("ReportsLayout", () => {
  it("heads every Reports page and links between them", async () => {
    render(await ReportsLayout({ children: <p>the page</p> }));
    expect(screen.getByRole("heading", { level: 1, name: "Reports" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Monthly report" })).toHaveAttribute("href", "/reports");
    expect(screen.getByRole("link", { name: "Services" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("the page")).toBeInTheDocument();
  });

  it("gives a supervisor the service report alone, with no tabs to the office's reports", async () => {
    requireTicketManager.mockResolvedValue({ id: "sup", role: "supervisor" });
    render(await ReportsLayout({ children: <p>the page</p> }));
    expect(screen.getByRole("heading", { level: 1, name: "Service report" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Reports" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Monthly report" })).not.toBeInTheDocument();
    expect(screen.getByText("the page")).toBeInTheDocument();
  });

  it("turns away anyone outside the office and the service desk", async () => {
    requireTicketManager.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(ReportsLayout({ children: <p>the page</p> })).rejects.toThrow("NEXT_REDIRECT");
  });
});
