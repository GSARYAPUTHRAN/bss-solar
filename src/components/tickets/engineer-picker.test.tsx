// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { EngineerPicker } from "./engineer-picker";

describe("EngineerPicker with no service engineer to offer", () => {
  it("points the office to the team page to add one", () => {
    render(<EngineerPicker engineers={[]} canAddEngineer />);
    expect(
      screen.getByText("No service engineers yet. Add one to the team to assign tickets."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /add engineer/i })).toHaveAttribute(
      "href",
      "/team/new",
    );
  });

  it("tells anyone else (a supervisor) to ask the office — no link to a page they cannot open", () => {
    render(<EngineerPicker engineers={[]} />);
    expect(
      screen.getByText("No service engineers yet. Ask the office to add one to the team."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("offers the current assignee who is no longer an engineer instead of the empty state", () => {
    render(
      <EngineerPicker
        engineers={[]}
        defaultValue="u9"
        current={{ id: "u9", full_name: "Old Hand" }}
      />,
    );
    expect(screen.queryByText(/No service engineers yet/)).not.toBeInTheDocument();
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });
});
