// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));

import { createInstallPromptStore, InstallAppButton } from "./install-app-button";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const register = vi.fn(async () => ({}));

function setUserAgent(ua: string) {
  Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });
}

/** Pretend this page runs (or does not run) as the installed app. */
function setDisplayMode(standalone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: standalone && query === "(display-mode: standalone)",
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

/** Chromium's install offer, as the page receives it. */
function offerInstall(outcome: "accepted" | "dismissed") {
  const event = new Event("beforeinstallprompt", { cancelable: true });
  const prompt = vi.fn(async () => undefined);
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) });
  act(() => {
    window.dispatchEvent(event);
  });
  return { event, prompt };
}

const button = () => screen.getByRole("button", { name: "Install the BSS Ops app" });

beforeEach(() => {
  vi.clearAllMocks();
  setDisplayMode(false);
  setUserAgent(WINDOWS_CHROME);
  Object.defineProperty(window.navigator, "serviceWorker", {
    value: { register },
    configurable: true,
  });
});

afterEach(() => {
  setDisplayMode(false);
});

describe("InstallAppButton", () => {
  it("shows a small labelled icon, and registers the service worker", async () => {
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    expect(button()).toHaveAttribute("title", "Install the app");
    await vi.waitFor(() =>
      expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/", updateViaCache: "none" }),
    );
  });

  it("still renders when the service worker cannot be registered", async () => {
    register.mockRejectedValueOnce(new Error("blocked"));
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    await vi.waitFor(() => expect(register).toHaveBeenCalled());
    expect(button()).toBeInTheDocument();
  });

  it("shows the browser's own install prompt when it offered one", async () => {
    const user = userEvent.setup();
    const store = createInstallPromptStore(window);
    render(<InstallAppButton store={store} />);
    const { event, prompt } = offerInstall("accepted");
    // Android's own mini-banner is held back in favour of this button.
    expect(event.defaultPrevented).toBe(true);

    await user.click(button());
    expect(prompt).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Installing BSS Ops…"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("leaves Chrome's own install banner alone when no button is on screen", () => {
    createInstallPromptStore(window);
    const { event } = offerInstall("accepted");
    expect(event.defaultPrevented).toBe(false);
  });

  it("puts focus back on the icon when the steps are closed", async () => {
    const user = userEvent.setup();
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    button().focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Install BSS Ops" });
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(button()).toHaveFocus();
  });

  it("says nothing when the prompt is dismissed, and explains the steps on the next click", async () => {
    const user = userEvent.setup();
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    const { prompt } = offerInstall("dismissed");

    await user.click(button());
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The offer is used up: the next click explains how to install instead.
    await user.click(button());
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("dialog", { name: "Install BSS Ops" })).toBeInTheDocument();
  });

  it("explains Share → Add to Home Screen on an iPhone, where there is no prompt", async () => {
    const user = userEvent.setup();
    setUserAgent(IPHONE);
    render(<InstallAppButton store={createInstallPromptStore(window)} />);

    await user.click(button());
    const dialog = await screen.findByRole("dialog", { name: "Install BSS Ops" });
    const steps = within(dialog).getAllByRole("listitem").map((li) => li.textContent);
    expect(steps.join(" ")).toMatch(/Share.*Add to Home Screen/);

    await user.click(within(dialog).getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("explains the address-bar install on a computer without an offer yet", async () => {
    const user = userEvent.setup();
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    await user.click(button());
    const dialog = await screen.findByRole("dialog", { name: "Install BSS Ops" });
    expect(dialog).toHaveTextContent("install icon at the right end of the address bar");
  });

  it("disappears once the app is installed", () => {
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    expect(button()).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(screen.queryByRole("button", { name: "Install the BSS Ops app" })).not.toBeInTheDocument();
  });

  it("is not shown inside the installed app", () => {
    setDisplayMode(true);
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    expect(screen.queryByRole("button", { name: "Install the BSS Ops app" })).not.toBeInTheDocument();
  });

  it("is hidden by CSS too in standalone mode, before any script runs", () => {
    render(<InstallAppButton store={createInstallPromptStore(window)} />);
    expect(button().className).toContain("[@media(display-mode:standalone)]:hidden");
  });
});
