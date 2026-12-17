/**
 * Installing BSS Ops as an app (the icon on the sign-in screen).
 *
 * Chrome, Edge and Android browsers can show their own install prompt, which
 * the button triggers in one click. Safari (iPhone, iPad, Mac) and Firefox have
 * no such prompt, so the button explains the steps for that browser instead.
 */

export type InstallPlatform = "ios" | "android" | "mac-safari" | "firefox-desktop" | "desktop";

/**
 * Which set of install steps fits this browser. `maxTouchPoints` tells an iPad
 * (which reports a Mac user agent) from a Mac.
 */
export function installPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  const ua = userAgent;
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
    case "ios":
      return {
        steps: [
          "Tap the Share button — the square with an arrow, at the bottom of Safari (in Chrome, at the top).",
          "Scroll down and tap “Add to Home Screen”.",
          "Tap “Add”. BSS Ops appears on your Home Screen with your other apps.",
        ],
      };
    case "android":
      return {
        steps: [
          "Open the browser menu (⋮) at the top right.",
          "Tap “Install app” or “Add to Home screen”.",
          "Tap “Install”. BSS Ops appears with your other apps.",
        ],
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
