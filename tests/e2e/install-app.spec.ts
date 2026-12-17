import { test, expect } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * The "install the app" icon on the sign-in screen, and the service worker
 * behind it: it registers on the sign-in page, keeps loading every page from
 * the network, and only shows /offline.html when there is no connection.
 *
 * Headless Chromium never fires `beforeinstallprompt` (no engagement), so the
 * one-click prompt is covered by the unit tests; here the button falls back to
 * the steps for this browser.
 */

const installButton = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Install the BSS Ops app" });

/** Wait until the service worker is active and controls this page. */
async function serviceWorkerInControl(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
}

test("the sign-in screen offers the app, and explains how to install it", async ({ page }) => {
  await page.goto("/login");
  const button = installButton(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute("title", "Install the app");
  // Beside the theme toggle, top right.
  await expect(page.getByRole("button", { name: /toggle.*theme/i })).toBeVisible();

  await button.click();
  const dialog = page.getByRole("dialog", { name: "Install BSS Ops" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/install icon at the right end of the address bar/i);
  await dialog.getByRole("button", { name: "Got it" }).click();
  await expect(dialog).toBeHidden();
});

test("the service worker registers on the sign-in page and shows the offline page without a connection", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await serviceWorkerInControl(page);
  // The offline page was cached when the worker installed.
  await expect
    .poll(() =>
      page.evaluate(async () => Boolean(await caches.match("/offline.html", { cacheName: "bss-offline-v2" }))),
    )
    .toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: /you.re offline/i })).toBeVisible();

  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

  // Back online, the page reloads by itself (as Chrome's own error page does).
  await context.setOffline(false);
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});

test("signed-in pages still come from the network with the worker in control", async ({ page }) => {
  await page.goto("/login");
  await serviceWorkerInControl(page);
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/work-orders");
  await expect(page.getByRole("heading", { level: 1, name: "Work Orders" })).toBeVisible();
  // Signing out still lands on the sign-in page (redirects pass straight through).
  await page.context().clearCookies();
  await page.goto("/work-orders");
  await expect(page).toHaveURL(/\/login/);
});

test("the offline page is served to anyone, never redirected to sign in", async ({ request }) => {
  const response = await request.get("/offline.html", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain("offline");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the icon is easy to tap and the screen does not scroll sideways", async ({ page }) => {
    await page.goto("/login");
    await expect(installButton(page)).toBeVisible();
    await expectTapTarget(installButton(page));
    await expectNoSidewaysScroll(page);
  });
});
