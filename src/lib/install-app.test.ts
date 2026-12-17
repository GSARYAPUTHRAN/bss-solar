import { describe, expect, it } from "vitest";
import { installHelp, installPlatform, isRunningAsApp, type InstallPlatform } from "./install-app";

const UA = {
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1",
  // iPadOS asks for the desktop site: a Mac user agent, but a touch screen.
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  macChrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-A146B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0",
  windowsChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  windowsEdge:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  windowsFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0",
  linuxChrome:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; SM-A146B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 340.0.0.22.109",
  androidFacebook:
    "Mozilla/5.0 (Linux; Android 14; SM-A146B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 [FBAN/EMA;FBLC/en_GB;FBAV/400.0.0.0;]",
};

describe("installPlatform", () => {
  it.each<[keyof typeof UA, number, InstallPlatform]>([
    ["iphoneSafari", 5, "ios"],
    ["iphoneChrome", 5, "ios"],
    ["ipad", 5, "ios"],
    ["macSafari", 0, "mac-safari"],
    ["macChrome", 0, "desktop"],
    ["androidChrome", 5, "android"],
    ["androidSamsung", 5, "android"],
    ["androidFirefox", 5, "android"],
    ["windowsChrome", 0, "desktop"],
    ["windowsEdge", 0, "desktop"],
    ["windowsFirefox", 0, "firefox-desktop"],
    ["linuxChrome", 0, "desktop"],
    ["androidWebView", 5, "in-app"],
    ["iphoneInstagram", 5, "in-app"],
    ["androidFacebook", 5, "in-app"],
  ])("%s → %s", (name, touchPoints, expected) => {
    expect(installPlatform(UA[name], touchPoints)).toBe(expected);
  });

  it("treats an unknown browser as a desktop one", () => {
    expect(installPlatform("")).toBe("desktop");
  });
});

describe("installHelp", () => {
  it.each<InstallPlatform>(["in-app", "ios", "android", "mac-safari", "firefox-desktop", "desktop"])(
    "gives %s at least one step",
    (platform) => {
      expect(installHelp(platform, "app.bss-solar.com").steps.length).toBeGreaterThan(0);
    },
  );

  it("tells iPhone users to use Share → Add to Home Screen", () => {
    expect(installHelp("ios", "x").steps.join(" ")).toMatch(/Share.*Add to Home Screen/);
  });

  it("sends an in-app browser (WhatsApp, Facebook, Instagram) to a real browser first", () => {
    const help = installHelp("in-app", "x");
    expect(help.steps[0]).toMatch(/Open in browser/);
    expect(help.note).toMatch(/cannot be installed/);
  });

  it("covers Samsung Internet and Edge on Android, not only Chrome", () => {
    const steps = installHelp("android", "x").steps.join(" ");
    expect(steps).toMatch(/Samsung Internet/);
    expect(steps).toMatch(/Edge/);
  });

  it("does not tie the iPhone Share button to one place on screen", () => {
    expect(installHelp("ios", "x").steps[0]).toMatch(/iPad.*top right/);
  });

  it("names this site when Firefox cannot install it", () => {
    const help = installHelp("firefox-desktop", "app.bss-solar.com");
    expect(help.steps[0]).toContain("app.bss-solar.com");
    expect(help.note).toMatch(/cannot install/);
  });

  it("points Mac Safari to Add to Dock, with its version limit", () => {
    const help = installHelp("mac-safari", "x");
    expect(help.steps[0]).toContain("Add to Dock");
    expect(help.note).toMatch(/Safari 17/);
  });
});

describe("isRunningAsApp", () => {
  const win = (matching: string | null, standalone?: boolean) =>
    ({
      matchMedia: (query: string) => ({ matches: matching !== null && query.includes(matching) }),
      navigator: { standalone },
    }) as unknown as Window;

  it.each(["standalone", "fullscreen", "minimal-ui", "window-controls-overlay"])(
    "is true in %s display mode",
    (mode) => {
      expect(isRunningAsApp(win(mode))).toBe(true);
    },
  );

  it("is true for an iOS home-screen app (navigator.standalone)", () => {
    expect(isRunningAsApp(win(null, true))).toBe(true);
  });

  it("is false in an ordinary browser tab", () => {
    expect(isRunningAsApp(win("browser"))).toBe(false);
  });

  it("copes with a browser without matchMedia", () => {
    expect(isRunningAsApp({ navigator: {} } as unknown as Window)).toBe(false);
  });
});
