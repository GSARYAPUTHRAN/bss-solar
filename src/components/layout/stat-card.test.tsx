// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { Wallet } from "lucide-react";
import { StatCard } from "./stat-card";

vi.mock("next/link", () => ({
  default: ({ href, ...props }: ComponentProps<"a"> & { prefetch?: unknown }) => {
    const { prefetch, ...rest } = props;
    void prefetch;
    return <a href={String(href)} {...rest} />;
  },
}));

const HINT = "12 commissioned plants with a balance still to collect from their clients";

/**
 * A tile sits in a grid. Its hint is two lines, then an ellipsis, so the
 * tile (the grid item: the link, or the card when there is none) must be
 * allowed to shrink below the hint's width — else a long hint widens the
 * whole page on a phone (the dashboard did, by 110 px at 375 px).
 */
describe("StatCard", () => {
  it("lets a linked tile shrink below its hint's width", () => {
    render(<StatCard label="Outstanding" value="₹1,80,000.00" icon={Wallet} hint={HINT} href="/x" />);
    const link = screen.getByRole("link");
    expect(link).toHaveClass("min-w-0");
    expect(link.firstElementChild).toHaveClass("min-w-0");
    expect(screen.getByText(HINT)).toHaveClass("line-clamp-2");
  });

  it("lets a tile without a link shrink too", () => {
    const { container } = render(
      <StatCard label="Outstanding" value="₹1,80,000.00" icon={Wallet} hint={HINT} />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.firstElementChild).toHaveClass("min-w-0");
  });
});
