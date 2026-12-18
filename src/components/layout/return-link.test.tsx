// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { returnViewKey } from "@/lib/domain/return-view";
import { ReturnLink, useRememberView } from "./return-link";

const ME = "me";

function Back() {
  return (
    <ReturnLink section="/projects" viewerId={ME}>
      Back
    </ReturnLink>
  );
}

function Remember({ path, viewerId = ME }: { path: string; viewerId?: string }) {
  useRememberView("/projects", viewerId, path);
  return null;
}

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("ReturnLink", () => {
  it("goes to the plain section when nothing is remembered", () => {
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/projects");
  });

  it("goes back to the view this person last left", () => {
    render(<Remember path="/projects?view=list&status=closed" />);
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute(
      "href",
      "/projects?view=list&status=closed",
    );
  });

  it("follows the view as it changes", () => {
    const { rerender } = render(<Remember path="/projects?status=all" />);
    rerender(<Remember path="/projects?status=all&q=anand" />);
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute(
      "href",
      "/projects?status=all&q=anand",
    );
  });

  it("does not take another person's view", () => {
    render(<Remember path="/projects?view=list" viewerId="someone-else" />);
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/projects");
  });

  it("does not follow a stored path that is not the section's page", () => {
    window.sessionStorage.setItem(returnViewKey("/projects", ME), "//evil.example/projects");
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/projects");
  });

  it("remembers nothing that is not the section's page", () => {
    render(<Remember path="/projects/123" />);
    expect(window.sessionStorage.getItem(returnViewKey("/projects", ME))).toBeNull();
  });

  it("links to the plain section from the server, which knows nothing of the tab", () => {
    window.sessionStorage.setItem(returnViewKey("/projects", ME), "/projects?view=list");
    expect(renderToString(<Back />)).toContain('href="/projects"');
  });

  it("goes to the plain section when the browser refuses storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    render(<Remember path="/projects?view=list" />);
    render(<Back />);
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/projects");
  });
});
