// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense, startTransition, use, useEffect, useState } from "react";
import {
  announceNavigation,
  navigateInPlace,
  type NavigationKind,
} from "@/lib/loading/navigation-events";
import { holdRouteSkeleton } from "@/lib/loading/route-skeletons";
import { NavigationProgress, SLOW_NAVIGATION_MS, retryNavigation } from "./navigation-progress";

/**
 * A stand-in for the App Router. A navigation is what Next.js does: inside one
 * transition it calls `onRouterTransitionStart` (instrumentation-client.ts
 * forwards that to `announceNavigation`) and sets the next page, a promise the
 * page `use`s — so the transition commits only when the "server" has answered
 * and the page has rendered.
 */
let navigate: (
  url: string,
  options?: { kind?: NavigationKind; inPlace?: boolean },
) => Promise<(content?: string) => void>;

function FakeRouter() {
  const [page, setPage] = useState<Promise<string>>(() => Promise.resolve("Home page"));
  useEffect(() => {
    navigate = async (url, { kind = "push", inPlace = false } = {}) => {
      let answer!: (content: string) => void;
      const next = new Promise<string>((resolve) => {
        answer = resolve;
      });
      const go = () =>
        startTransition(() => {
          announceNavigation(url, kind);
          setPage(next);
        });
      await act(async () => (inPlace ? navigateInPlace(go) : go()));
      return (content = `Page ${url}`) => answer(content);
    };
  }, []);
  return (
    <Suspense fallback={<p>Route skeleton</p>}>
      <Page page={page} />
    </Suspense>
  );
}

function Page({ page }: { page: Promise<string> }) {
  return <main>{use(page)}</main>;
}

async function renderApp(extra?: React.ReactNode, slowAfterMs?: number) {
  await act(async () => {
    render(
      <>
        <FakeRouter />
        <NavigationProgress slowAfterMs={slowAfterMs} />
        {extra}
      </>,
    );
  });
  expect(screen.getByText("Home page")).toBeInTheDocument();
}

const bar = () => screen.getByTestId("navigation-progress");

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("NavigationProgress — what starts it", () => {
  it("shows for a navigation to another page, and only until that page has rendered", async () => {
    await renderApp();
    expect(bar()).not.toBeVisible();

    const answer = await navigate("/projects");
    expect(bar()).toBeVisible();
    // The old page stays, usable, while the new one is on its way.
    expect(screen.getByText("Home page")).toBeInTheDocument();

    await act(async () => answer());
    expect(await screen.findByText("Page /projects")).toBeInTheDocument();
    expect(bar()).not.toBeVisible();
  });

  it("never shows for a prefetch, a server action or any other background request", async () => {
    // Every request Next.js (and the bell, and analytics) makes goes through
    // fetch; none of them may light the bar, even one that never answers.
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    await renderApp();

    void window.fetch("/projects?_rsc=1", {
      headers: { RSC: "1", "Next-Router-Prefetch": "1" },
    });
    void window.fetch("/projects", { method: "POST", headers: { "Next-Action": "abc" } });
    void window.fetch("/_vercel/insights/view", { method: "POST" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(fetch).toHaveBeenCalledTimes(3);
    // The app no longer wraps fetch at all.
    expect(window.fetch).toBe(fetch);
    expect(bar()).not.toBeVisible();
  });

  it("does not start (or stick) on a Ctrl/Cmd/Shift/middle-click or a download", async () => {
    // Next's <Link> leaves these to the browser and never navigates: no
    // router transition, so nothing can start the bar — and nothing is left
    // waiting for a page that is not coming.
    await renderApp(
      <>
        {/* A plain anchor: what the browser gets when <Link> stands aside. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/projects">Projects</a>
        <a href="blob:http://localhost:3000/report" download="report.csv">
          Download CSV
        </a>
      </>,
    );
    const link = screen.getByText("Projects");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      fireEvent.click(link, modifier);
    }
    fireEvent.click(link, { button: 1 });
    fireEvent.click(screen.getByText("Download CSV"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(bar()).not.toBeVisible();

    // And a real navigation afterwards still ends cleanly.
    const answer = await navigate("/projects");
    expect(bar()).toBeVisible();
    await act(async () => answer());
    expect(bar()).not.toBeVisible();
  });

  it("ignores a push to the page already showing", async () => {
    await renderApp();
    const answer = await navigate("/");
    expect(bar()).not.toBeVisible();
    await act(async () => answer("Home page"));
  });

  it("ends when a navigation is answered with the page it left (a redirect back)", async () => {
    await renderApp();
    const answer = await navigate("/projects/123");
    expect(bar()).toBeVisible();
    // The server redirected back here: the address never changes.
    await act(async () => answer("Home page"));
    expect(bar()).not.toBeVisible();
  });

  it("ends with the newest page when a second navigation replaces the first", async () => {
    await renderApp();
    await navigate("/projects");
    const second = await navigate("/tickets");
    expect(bar()).toBeVisible();
    await act(async () => second());
    expect(await screen.findByText("Page /tickets")).toBeInTheDocument();
    expect(bar()).not.toBeVisible();
  });

  it("shows for back and forward", async () => {
    await renderApp();
    // On popstate the address has already moved when the router starts.
    window.history.replaceState(null, "", "/projects");
    const answer = await navigate("http://localhost:3000/projects", { kind: "traverse" });
    expect(bar()).toBeVisible();
    await act(async () => answer());
    expect(bar()).not.toBeVisible();
  });

  it("stays out of in-place updates (filters, tabs, the month): they dim their own content", async () => {
    await renderApp();
    const answer = await navigate("/work-orders?status=pending", { inPlace: true, kind: "replace" });
    expect(bar()).not.toBeVisible();
    await act(async () => answer());
  });

  it("keeps going while a route skeleton stands in for the page", async () => {
    await renderApp();
    const answer = await navigate("/projects/123");
    await act(async () => answer());
    let release!: () => void;
    act(() => {
      release = holdRouteSkeleton();
    });
    expect(bar()).toBeVisible();
    act(() => release());
    expect(bar()).not.toBeVisible();
    // Releasing twice cannot hide another skeleton's bar.
    let other!: () => void;
    act(() => {
      other = holdRouteSkeleton();
    });
    act(() => release());
    expect(bar()).toBeVisible();
    act(() => other());
    expect(bar()).not.toBeVisible();
  });

  it("covers nothing: no overlay, no dimming, no blur", async () => {
    await renderApp();
    await navigate("/projects");
    expect(bar()).toHaveClass("pointer-events-none", "fixed");
    expect(document.querySelector(".backdrop-blur-\\[1px\\]")).toBeNull();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("NavigationProgress — a slow connection", () => {
  it(`says so after ${SLOW_NAVIGATION_MS / 1000} s, with a Retry`, async () => {
    await renderApp();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await navigate("/projects");

    act(() => vi.advanceTimersByTime(SLOW_NAVIGATION_MS - 100));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Still loading — check your connection.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("also covers a filter that hangs (the bar does not)", async () => {
    await renderApp();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await navigate("/work-orders?q=1146552", { inPlace: true, kind: "replace" });
    act(() => vi.advanceTimersByTime(SLOW_NAVIGATION_MS + 10));
    expect(bar()).not.toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(/still loading/i);
  });

  it("goes away once the page arrives", async () => {
    await renderApp(undefined, 50);
    const answer = await navigate("/projects");
    expect(await screen.findByRole("status")).toHaveTextContent(/still loading/i);
    await act(async () => answer());
    expect(screen.getByText("Page /projects")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(bar()).not.toBeVisible();
  });

  it("does not show for a quick page", async () => {
    await renderApp(undefined, 150);
    const answer = await navigate("/projects");
    await act(async () => answer());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("counts from the click, not from the skeleton that followed it", async () => {
    await renderApp(undefined, 200);
    const answer = await navigate("/projects/123");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    // The page committed with its skeleton; the server is still silent.
    await act(async () => answer());
    let release!: () => void;
    act(() => {
      release = holdRouteSkeleton();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    // 240 ms since the click, 120 ms since the skeleton: the note is due.
    expect(screen.getByRole("status")).toHaveTextContent(/still loading/i);
    act(() => release());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("retryNavigation", () => {
  function fakeLocation(href: string) {
    const url = new URL(href);
    return {
      href: url.href,
      origin: url.origin,
      assign: vi.fn(),
      reload: vi.fn(),
    } as unknown as Location & { assign: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> };
  }

  it("loads the page that was asked for afresh", () => {
    const location = fakeLocation("https://app.bss-solar.com/work-orders");
    retryNavigation("/projects/123?view=list", location);
    expect(location.assign).toHaveBeenCalledWith(
      "https://app.bss-solar.com/projects/123?view=list",
    );
  });

  it("reloads the page in the address bar when nothing else is on its way", () => {
    const location = fakeLocation("https://app.bss-solar.com/projects/123");
    retryNavigation(null, location);
    expect(location.assign).toHaveBeenCalledWith("https://app.bss-solar.com/projects/123");
  });

  it("never sends anyone to another site", () => {
    const location = fakeLocation("https://app.bss-solar.com/projects");
    retryNavigation("https://evil.example/login", location);
    retryNavigation("//evil.example/login", location);
    expect(location.assign).not.toHaveBeenCalled();
    expect(location.reload).toHaveBeenCalledTimes(2);
  });
});

describe("Retry button", () => {
  it("is a real, reachable button (40 px on phones)", async () => {
    await renderApp();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await navigate("/projects");
    act(() => vi.advanceTimersByTime(SLOW_NAVIGATION_MS + 10));
    vi.useRealTimers();
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry).toHaveClass("h-11");
    expect(retry).not.toBeDisabled();
    // Focusable from the keyboard.
    await userEvent.setup().tab();
  });
});
