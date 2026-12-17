// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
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

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FlashToast", () => {
  it("toasts the flash and strips only its own parameters — the WhatsApp offer stays", () => {
    nav.params = new URLSearchParams(
      `flash=${encodeURIComponent("Work order approved — project created.")}&flashType=success&wa=started`,
    );
    render(<FlashToast />);
    expect(toast.success).toHaveBeenCalledWith("Work order approved — project created.");
    expect(nav.replace).toHaveBeenCalledWith("/work-orders/wo-1?wa=started", { scroll: false });
  });

  it("shows an error flash as an error, and leaves a clean URL", () => {
    nav.params = new URLSearchParams("flash=Nope&flashType=error");
    render(<FlashToast />);
    expect(toast.error).toHaveBeenCalledWith("Nope");
    expect(nav.replace).toHaveBeenCalledWith("/work-orders/wo-1", { scroll: false });
  });

  it("does nothing without a flash (a ?wa= alone is the page's to show)", () => {
    nav.params = new URLSearchParams("wa=started");
    render(<FlashToast />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
