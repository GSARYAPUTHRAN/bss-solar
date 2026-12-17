// @vitest-environment jsdom
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EngineerTicketScope } from "@/lib/domain/ticket-workflow";

// The GET search form: a plain form is enough to read what it submits.
vi.mock("next/form", () => ({
  default: ({ children, ...props }: { children: ReactNode; action: string }) => (
    <form {...props}>{children}</form>
  ),
}));

import { EngineerTicketList } from "./engineer-ticket-list";

const NOW = Date.parse("2026-12-17T06:30:00Z");

function renderList(scope: EngineerTicketScope, q: string, total = 0) {
  return render(
    <EngineerTicketList
      result={{ rows: [], total, page: 1, pageSize: 10 }}
      scope={scope}
      q={q}
      today="2026-12-17"
      now={NOW}
    />,
  );
}

describe("EngineerTicketList — search", () => {
  it("says it searches the phone and consumer number too", () => {
    renderList("active", "");
    const box = screen.getByRole("searchbox", { name: "Search your tickets" });
    expect(box).toHaveAttribute("placeholder", "Ticket no., client, phone, consumer no.");
    expect(box).toHaveAttribute("name", "q");
  });

  it("offers to search every ticket when the Active tab finds nothing — a finished visit hides there", () => {
    renderList("active", "11456 7890-1234");
    expect(screen.getByText("No matching tickets")).toBeInTheDocument();
    expect(
      screen.getByText("No active ticket matches “11456 7890-1234”. A finished visit may be under All."),
    ).toBeInTheDocument();
    const all = screen.getByRole("link", { name: "Search all tickets" });
    expect(all).toHaveAttribute("href", "/tickets?show=all&q=11456+7890-1234");
    expect(all).toHaveClass("h-10");
    expect(screen.getByRole("link", { name: "Clear search" })).toHaveAttribute(
      "href",
      "/tickets?show=active",
    );
  });

  it("offers the same from the Completed tab", () => {
    renderList("completed", "98470 11111");
    expect(
      screen.getByText("No completed ticket matches “98470 11111”. An open job may be under All."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Search all tickets" })).toHaveAttribute(
      "href",
      "/tickets?show=all&q=98470+11111",
    );
  });

  it("on the All tab, says what can be searched instead", () => {
    renderList("all", "Rafi");
    expect(
      screen.getByText("Nothing matches “Rafi”. Search by ticket no., client, phone or consumer no."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Search all tickets" })).toBeNull();
    expect(screen.getByRole("link", { name: "Clear search" })).toHaveAttribute(
      "href",
      "/tickets?show=all",
    );
  });

  it("says the worklist is clear, not that a search failed, when nothing was searched", () => {
    renderList("active", "");
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Search all tickets" })).toBeNull();
  });

  it("offers the first page, not a search, past the last page", () => {
    renderList("active", "Anand", 3);
    expect(screen.getByText("Nothing on this page")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Search all tickets" })).toBeNull();
  });
});
