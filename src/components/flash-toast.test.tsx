// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
  usePathname: () => "/work-orders/wo-1",
  useRouter: () => ({ replace: nav.replace }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { FlashToast } from "./flash-toast";

let replaceState: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  replaceState = vi.spyOn(window.history, "replaceState");
});

afterEach(() => {
  replaceState.mockRestore();
});

describe("FlashToast", () => {
  it("toasts the flash and strips only its own parameters — the WhatsApp offer stays", () => {
    nav.params = new URLSearchParams(
      `flash=${encodeURIComponent("Work order approved — project created.")}&flashType=success&wa=started`,
    );
    render(<FlashToast />);
    expect(toast.success).toHaveBeenCalledWith("Work order approved — project created.");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/work-orders/wo-1?wa=started");
  });

  it("shows an error flash as an error, and leaves a clean URL", () => {
    nav.params = new URLSearchParams("flash=Nope&flashType=error");
    render(<FlashToast />);
    expect(toast.error).toHaveBeenCalledWith("Nope");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/work-orders/wo-1");
  });

  it("tidies the address without asking the server for the page again", () => {
    nav.params = new URLSearchParams("flash=Saved&flashType=success");
    render(<FlashToast />);
    // router.replace would render the whole page on the server a second time.
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("does nothing without a flash (a ?wa= alone is the page's to show)", () => {
    nav.params = new URLSearchParams("wa=started");
    render(<FlashToast />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });
});
