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

  describe("when the page itself was loaded with the flash", () => {
    const FLASH = "Your account is locked. Call +91 90000 00000.";
    let load: ReturnType<typeof vi.spyOn>;
    let referrer: ReturnType<typeof vi.spyOn>;
    function loadedFrom(from: string, address = `/work-orders/wo-1?flash=${encodeURIComponent(FLASH)}`) {
      nav.params = new URLSearchParams({ flash: FLASH, flashType: "error" });
      performance.getEntriesByType ??= () => [];
      load = vi
        .spyOn(performance, "getEntriesByType")
        .mockReturnValue([{ name: `${window.location.origin}${address}` }] as PerformanceEntryList);
      referrer = vi.spyOn(document, "referrer", "get").mockReturnValue(from);
    }
    afterEach(() => {
      load.mockRestore();
      referrer.mockRestore();
    });

    it.each(["", "https://evil.example/", `${window.location.origin}.evil.example/`])(
      "never repeats a link opened from outside (referrer %j), and strips it",
      (from) => {
        loadedFrom(from);
        render(<FlashToast />);
        expect(toast.error).not.toHaveBeenCalled();
        expect(replaceState).toHaveBeenCalledWith(null, "", "/work-orders/wo-1");
      },
    );

    it("shows it when one of the app's own pages led there", () => {
      loadedFrom(`${window.location.origin}/work-orders`);
      render(<FlashToast />);
      expect(toast.error).toHaveBeenCalledWith(FLASH);
    });

    it("shows a later redirect's flash, however the app was first opened", () => {
      loadedFrom("", "/work-orders/wo-1");
      render(<FlashToast />);
      expect(toast.error).toHaveBeenCalledWith(FLASH);
    });
  });

  it("does nothing without a flash (a ?wa= alone is the page's to show)", () => {
    nav.params = new URLSearchParams("wa=started");
    render(<FlashToast />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });
});
