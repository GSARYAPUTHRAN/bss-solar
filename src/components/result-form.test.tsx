// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SubmitButton } from "@/components/submit-button";
import { FormSelect } from "@/components/form-select";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import { refuse, type FormRefusal } from "@/lib/result";
import { ResultForm } from "./result-form";

const scrollIntoView = vi.fn();
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = scrollIntoView;
});
beforeEach(() => scrollIntoView.mockClear());

/** An action answered by hand. */
function held() {
  const answers: { resolve: (r: FormRefusal | void) => void; reject: (e: unknown) => void }[] = [];
  const action = vi.fn(
    (data: FormData) =>
      new Promise<FormRefusal | void>((resolve, reject) => {
        void data;
        answers.push({ resolve, reject });
      }),
  );
  return { action, answers };
}

function setup(action: (data: FormData) => Promise<FormRefusal | void>, error?: string) {
  const { container } = render(
    <ResultForm action={action} error={error}>
      <input aria-label="name" name="name" defaultValue="" />
      <input type="radio" aria-label="solar" name="plan" value="solar" defaultChecked />
      <input type="radio" aria-label="custom" name="plan" value="custom" />
      <FormSelect
        name="method"
        aria-label="method"
        defaultValue="cash"
        options={[
          { value: "cash", label: "Cash" },
          { value: "upi", label: "UPI" },
        ]}
      />
      <SubmitButton loadingText="Saving…">Save</SubmitButton>
    </ResultForm>,
  );
  return container.querySelector("form")!;
}

async function fill() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("name"), "Meera Nair");
  await user.click(screen.getByLabelText("custom"));
  await user.click(screen.getByRole("combobox", { name: "method" }));
  await user.click(await screen.findByRole("option", { name: "UPI" }));
}

function expectKept(form: HTMLFormElement) {
  const data = new FormData(form);
  expect(data.get("name")).toBe("Meera Nair");
  expect(data.get("plan")).toBe("custom");
  expect(data.get("method")).toBe("upi");
}

describe("ResultForm", () => {
  it("keeps what was typed and picked when refused, and puts the focus on the message", async () => {
    const { action, answers } = held();
    const form = setup(action);
    await fill();
    fireEvent.submit(form);
    expect(action.mock.calls[0][0].get("method")).toBe("upi");

    await act(async () => answers[0].resolve(refuse("Capacity must be in kW.")));
    const message = screen.getByRole("alert");
    expect(message).toHaveTextContent("Capacity must be in kW.");
    expect(message.parentElement).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalled();
    expectKept(form);
  });

  it("keeps it when the request never got through, and can be sent again", async () => {
    const { action, answers } = held();
    const form = setup(action);
    await fill();
    fireEvent.submit(form);
    await act(async () => answers[0].reject(new TypeError("Failed to fetch")));
    expect(screen.getByRole("alert")).toHaveTextContent(SERVER_UNREACHABLE_MESSAGE);
    expectKept(form);

    fireEvent.submit(form);
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    await act(async () => answers[1].resolve(refuse("Still wrong.")));
    expect(screen.getByRole("alert")).toHaveTextContent("Still wrong.");
  });

  it("drops a second send while the first is on its way, and says it is saving", async () => {
    const { action, answers } = held();
    const form = setup(action);
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    fireEvent.submit(form);
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => answers[0].resolve(refuse("No.")));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("does not let React's reset empty the fields", async () => {
    const form = setup(async () => {});
    await fill();
    act(() => form.reset());
    expectKept(form);
  });

  it("shows the message the page arrived with until the form has its own", async () => {
    const form = setup(async () => refuse("New."), "Old.");
    expect(screen.getByRole("alert")).toHaveTextContent("Old.");
    fireEvent.submit(form);
    expect(await screen.findByText("New.")).toBeInTheDocument();
    expect(screen.queryByText("Old.")).not.toBeInTheDocument();
  });
});
