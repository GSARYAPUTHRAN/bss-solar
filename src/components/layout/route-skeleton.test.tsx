// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { NavigationProgress } from "@/components/navigation-progress";
import { RouteSkeleton, ShellSkeleton, skeletonFor } from "./route-skeleton";

const nav = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

describe("skeletonFor — the page's own shape and width", () => {
  it.each([
    ["/", "dashboard", "full"],
    ["/projects", "tracker", "full"],
    ["/projects/service-plants", "list", "full"],
    ["/work-orders", "list", "full"],
    ["/work-orders/duplicates", "list", "full"],
    ["/tickets", "list", "full"],
    ["/team", "list", "full"],
    ["/notifications", "list", "narrow"],
    ["/work-orders/7f1c", "detail", "narrow"],
    ["/projects/7f1c", "detail", "wide"],
    ["/projects/service-plants/7f1c", "detail", "wide"],
    ["/tickets/7f1c", "detail", "wide"],
    ["/work-orders/new", "form", "narrow"],
    ["/work-orders/7f1c/edit", "form", "narrow"],
    ["/tickets/7f1c/edit", "form", "wide"],
    ["/tickets/7f1c/move", "form", "tight"],
    ["/tickets/new", "form", "tight"],
    ["/team/new", "form", "tight"],
    ["/projects/service-plants/new", "form", "tight"],
    ["/projects/service-plants/7f1c/edit", "form", "tight"],
    ["/reports", "report", "full"],
    ["/reports/services", "report", "full"],
    ["/switch", "form", "tight"],
  ])("%s is a %s page (%s)", (path, shape, size) => {
    expect(skeletonFor(path)).toEqual({ shape, size });
  });
});

describe("RouteSkeleton", () => {
  it("is announced as loading, with the outline hidden from screen readers", () => {
    nav.pathname = "/work-orders";
    render(<RouteSkeleton />);
    const skeleton = screen.getByRole("status");
    expect(skeleton).toHaveTextContent("Loading…");
    expect(skeleton).toHaveAttribute("data-shape", "list");
    expect(skeleton).toHaveClass("max-w-7xl");
  });

  it("keeps the progress bar up until the page replaces it", () => {
    nav.pathname = "/tickets/7f1c";
    const { rerender } = render(
      <>
        <NavigationProgress />
        <RouteSkeleton />
      </>,
    );
    expect(screen.getByTestId("navigation-progress")).toBeVisible();
    rerender(
      <>
        <NavigationProgress />
        <p>The ticket</p>
      </>,
    );
    expect(screen.getByTestId("navigation-progress")).not.toBeVisible();
  });

  it("outlines only the report under the Reports heading and tabs", () => {
    nav.pathname = "/reports/services";
    render(<RouteSkeleton shape="report-body" />);
    expect(screen.getByRole("status")).toHaveAttribute("data-shape", "report-body");
    expect(screen.getByRole("status")).not.toHaveClass("max-w-7xl");
  });
});

describe("ShellSkeleton — the root loading state", () => {
  it("draws the app's frame around the page's outline", () => {
    nav.pathname = "/";
    const { container } = render(<ShellSkeleton />);
    expect(screen.getByTestId("route-skeleton")).toHaveAttribute("data-shape", "dashboard");
    // A sidebar from md up, a 56 px header: what the app itself draws.
    expect(container.querySelector(".md\\:flex.w-64")).not.toBeNull();
    expect(container.querySelector(".h-14")).not.toBeNull();
  });

  it("draws the sign-in screen, not the app, on the way to sign-in", () => {
    nav.pathname = "/login";
    render(<ShellSkeleton />);
    expect(screen.queryByTestId("route-skeleton")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });

  it("holds the bar on the way to sign-in too", async () => {
    nav.pathname = "/login";
    const { unmount } = render(
      <>
        <NavigationProgress />
        <ShellSkeleton />
      </>,
    );
    expect(screen.getByTestId("navigation-progress")).toBeVisible();
    await act(async () => unmount());
  });
});
