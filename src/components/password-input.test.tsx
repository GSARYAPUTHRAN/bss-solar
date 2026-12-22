// @vitest-environment jsdom
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordInput } from "./password-input";

it("hides the password until asked, and never sends the form when asked", async () => {
  const user = userEvent.setup();
  let sent = 0;
  render(
    <form onSubmit={() => (sent += 1)}>
      <label htmlFor="password">Password</label>
      <PasswordInput id="password" name="password" />
    </form>,
  );
  const box = screen.getByLabelText("Password");
  await user.type(box, "secret");
  expect(box).toHaveAttribute("type", "password");
  await user.click(screen.getByRole("button", { name: "Show password" }));
  expect(box).toHaveAttribute("type", "text");
  expect(box).toHaveValue("secret");
  await user.click(screen.getByRole("button", { name: "Hide password" }));
  expect(box).toHaveAttribute("type", "password");
  expect(sent).toBe(0);
});
