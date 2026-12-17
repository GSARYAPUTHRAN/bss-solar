/**
 * Installing BSS Ops as an app (the icon on the sign-in screen).
 *
 * Chrome, Edge and Android browsers can show their own install prompt, which
 * the button triggers in one click. Safari (iPhone, iPad, Mac) and Firefox have
 * no such prompt, so the button explains the steps for that browser instead.
 */

export type InstallPlatform =
  | "in-app"
  | "ios"
  | "android"
  | "mac-safari"
  | "firefox-desktop"
  | "desktop";

/**
 * Browsers built into another app (WhatsApp, Facebook, Instagram, LINE, an
 * Android WebView): none of them can install a web app.
 */
const IN_APP_BROWSER = /FBAN|FBAV|Instagram|Line\/|; wv\)/i;

/**
 * Which set of install steps fits this browser. `maxTouchPoints` tells an iPad
 * (which reports a Mac user agent) from a Mac.
 */
export function installPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  const ua = userAgent;
  if (IN_APP_BROWSER.test(ua)) return "in-app";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Macintosh/i.test(ua) && maxTouchPoints > 1) return "ios";
  if (/Android/i.test(ua)) return "android";
  if (/Firefox\//i.test(ua)) return "firefox-desktop";
  if (/Macintosh/i.test(ua) && /Safari\//i.test(ua) && !/Chrome|Chromium|Edg\/|OPR\//i.test(ua)) {
    return "mac-safari";
  }
  return "desktop";
}

export interface InstallHelp {
  steps: string[];
  /** A short extra line under the steps, if this browser needs one. */
  note?: string;
}

/** The install steps for a platform. `host` names this site, e.g. app.bss-solar.com. */
export function installHelp(platform: InstallPlatform, host: string): InstallHelp {
  switch (platform) {
    case "in-app":
      return {
        steps: [
          "Open the menu (⋮ or •••) and choose “Open in browser” — or “Open in Chrome” / “Open in Safari”.",
          "In the browser, tap the install icon again.",
        ],
        note: "A page opened inside another app (WhatsApp, Facebook, Instagram) cannot be installed.",
      };
    case "ios":
      return {
        steps: [
          "Tap the Share button (a square with an arrow). On iPhone it is at the bottom of Safari, or in the ••• menu; on iPad and in Chrome it is at the top right.",
          "Scroll down and tap “Add to Home Screen”.",
          "Tap “Add”. BSS Ops appears on your Home Screen with your other apps.",
        ],
      };
    case "android":
      return {
        steps: [
          "Open the browser menu: ⋮ at the top right in Chrome, ≡ at the bottom right in Samsung Internet, … at the bottom in Edge.",
          "Tap “Install app” or “Add to Home screen” (Samsung Internet: “Add page to” → “Home screen”).",
          "Confirm. BSS Ops appears with your other apps.",
        ],
        note: "Don’t see the option? Open this page in Chrome.",
      };
    case "mac-safari":
      return {
        steps: ["In the menu bar, choose File → Add to Dock.", "Click “Add”."],
        note: "Needs Safari 17 or later. On an older Mac, open this page in Chrome or Edge.",
      };
    case "firefox-desktop":
      return {
        steps: [
          `Open ${host} in Chrome or Edge.`,
          "Click the install icon at the right end of the address bar, then “Install”.",
        ],
        note: "Firefox on a computer cannot install web apps.",
      };
    case "desktop":
      return {
        steps: [
          "Click the install icon at the right end of the address bar.",
          "Or open the browser menu (⋮ or …) and choose “Install BSS Ops” — in Edge, Apps → “Install this site as an app”.",
          "Click “Install”. BSS Ops opens in its own window and gets a desktop shortcut.",
        ],
      };
  }
}

/**
 * True when this page is already running as the installed app. Chromium and
 * Safari report it through the `display-mode` media query; older iOS through
 * `navigator.standalone`.
 */
export function isRunningAsApp(win: Pick<Window, "matchMedia" | "navigator">): boolean {
  const modes = ["standalone", "fullscreen", "minimal-ui", "window-controls-overlay"];
  if (modes.some((mode) => win.matchMedia?.(`(display-mode: ${mode})`)?.matches)) return true;
  return (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
}
