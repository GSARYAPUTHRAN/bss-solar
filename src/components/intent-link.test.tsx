// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { IntentLink } from "./intent-link";

const seen = vi.hoisted(() => ({ prefetch: [] as unknown[] }));
vi.mock("next/link", () => ({
  default: ({ prefetch, href, ...props }: ComponentProps<"a"> & { prefetch?: unknown }) => {
    seen.prefetch.push(prefetch);
    return <a href={String(href)} {...props} />;
  },
}));

const lastPrefetch = () => seen.prefetch.at(-1);

describe("IntentLink", () => {
  it("does not prefetch a card just for being on screen", () => {
    render(<IntentLink href="/projects/1">Anand Kumar</IntentLink>);
    expect(lastPrefetch()).toBe(false);
  });

  it.each([
    ["a pointer over it", (el: HTMLElement) => fireEvent.mouseEnter(el)],
    ["a finger on it", (el: HTMLElement) => fireEvent.touchStart(el)],
    ["keyboard focus", (el: HTMLElement) => fireEvent.focus(el)],
  ])("prefetches as usual once there is %s", (_, show) => {
    const onFocus = vi.fn();
    render(
      <IntentLink href="/projects/1" onFocus={onFocus}>
        Anand Kumar
      </IntentLink>,
    );
    show(screen.getByRole("link", { name: "Anand Kumar" }));
    expect(lastPrefetch()).toBeNull();
  });

  it("keeps the caller's own handlers", () => {
    const onMouseEnter = vi.fn();
    render(
      <IntentLink href="/tickets/1" onMouseEnter={onMouseEnter}>
        T-1001
      </IntentLink>,
    );
    fireEvent.mouseEnter(screen.getByRole("link", { name: "T-1001" }));
    expect(onMouseEnter).toHaveBeenCalledTimes(1);
  });
});
