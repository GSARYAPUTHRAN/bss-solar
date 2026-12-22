// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProjectsSectionNav } from "./projects-section-nav";

describe("ProjectsSectionNav", () => {
  it("links the office's BSS projects and its service-only plants, marking the one open", () => {
    render(<ProjectsSectionNav current="plants" />);
    const nav = screen.getByRole("navigation", { name: "Projects section" });
    expect(nav).toBeInTheDocument();
    const projects = screen.getByRole("link", { name: "BSS projects" });
    const plants = screen.getByRole("link", { name: "Service-only plants" });
    expect(projects).toHaveAttribute("href", "/projects");
    expect(plants).toHaveAttribute("href", "/projects/service-plants");
    expect(plants).toHaveAttribute("aria-current", "page");
    expect(projects).not.toHaveAttribute("aria-current");
    // 40px tabs.
    expect(plants).toHaveClass("h-11");
  });

  it("marks BSS projects on the projects page", () => {
    render(<ProjectsSectionNav current="projects" />);
    expect(screen.getByRole("link", { name: "BSS projects" })).toHaveAttribute("aria-current", "page");
  });
});
