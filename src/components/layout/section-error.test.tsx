// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SectionError } from "./section-error";

function Broken({ digest }: { digest?: string }): never {
  throw Object.assign(new Error("duplicate key value violates unique constraint"), { digest });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("SectionError", () => {
  it("names the section, gives the reference, and never the error's own words", () => {
    render(
      <>
        <p>The rest of the page</p>
        <SectionError what="The figures">
          <Broken digest="9131" />
        </SectionError>
      </>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The figures could not be loaded.");
    expect(alert).toHaveTextContent("Reference: 9131");
    expect(alert).not.toHaveTextContent(/duplicate key/);
    expect(screen.getByText("The rest of the page")).toBeInTheDocument();
  });

  it("leaves the reference out when there is none, and offers to try again at tap size", () => {
    render(
      <SectionError what="The incentive totals">
        <Broken />
      </SectionError>,
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("Reference");
    expect(screen.getByRole("button", { name: "Try again" })).toHaveClass("h-11");
  });

  it("shows the section when nothing went wrong", () => {
    render(
      <SectionError what="The figures">
        <p>14 active projects</p>
      </SectionError>,
    );
    expect(screen.getByText("14 active projects")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
