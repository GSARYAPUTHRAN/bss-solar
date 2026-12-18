import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";

/**
 * The page-level progress bar on a production build (prefetching only runs
 * there). It must show for a page the person asked for and for nothing else:
 * not for Next's prefetches, the bell's unread-count check, analytics or a
 * filter change (which dims its own table), and it must never be left running
 * after a click the router does not handle.
 *
 * A MutationObserver records every time the bar is shown or hidden, so a
 * flash between two looks cannot slip by.
 */

const BAR = '[data-testid="navigation-progress"]';

async function watchBar(page: Page) {
  await page.waitForSelector(BAR, { state: "attached" });
  await page.evaluate((selector) => {
    const bar = document.querySelector(selector)!;
    const log: string[] = [];
    (window as unknown as { __bar: string[] }).__bar = log;
    new MutationObserver(() => log.push(bar.hasAttribute("hidden") ? "hidden" : "shown")).observe(
      bar,
      { attributes: true, attributeFilter: ["hidden"] },
    );
  }, BAR);
}

const barLog = (page: Page) =>
  page.evaluate(() => (window as unknown as { __bar: string[] }).__bar.slice());
const clearBarLog = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __bar: string[] }).__bar.length = 0;
  });

test.describe("navigation progress bar", () => {
  test("shows for a page asked for, never for prefetches or background requests", async ({
    page,
  }) => {
    const prefetches: string[] = [];
    page.on("request", (request) => {
      if (request.headers()["next-router-prefetch"]) prefetches.push(request.url());
    });

    await signIn(page, ACCOUNTS.admin);
    await watchBar(page);
    // The dashboard's tiles and the sidebar prefetch; the bell checks the
    // unread count. None of it is a navigation.
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    expect(prefetches.length, "the build prefetches (production)").toBeGreaterThan(0);
    expect(await barLog(page)).toEqual([]);
    await expect(page.locator(BAR)).toBeHidden();

    // A real navigation: on while the page is on its way, off once it is in.
    await page.getByRole("link", { name: "Work Orders" }).first().click();
    await expect(page).toHaveURL(/\/work-orders$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/work orders/i);
    await expect(page.locator(BAR)).toBeHidden();
    const afterNav = await barLog(page);
    expect(afterNav).toContain("shown");
    expect(afterNav.at(-1)).toBe("hidden");
  });

  test("a filter dims its table and leaves the bar alone", async ({ page }) => {
    await signIn(page, ACCOUNTS.admin);
    await page.goto("/work-orders");
    await watchBar(page);
    await page.waitForLoadState("networkidle");
    await clearBarLog(page);

    await page.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Pending" }).click();
    await expect(page).toHaveURL(/status=pending/);
    await expect(page.getByRole("combobox", { name: "Status" })).toHaveText(/pending/i);
    await page.waitForLoadState("networkidle");
    expect(await barLog(page)).toEqual([]);
  });

  test("never sticks after a Ctrl/Cmd-click or a middle-click", async ({ page, context }) => {
    await signIn(page, ACCOUNTS.admin);
    await watchBar(page);
    await page.waitForLoadState("networkidle");
    await clearBarLog(page);

    const link = page.getByRole("link", { name: "Projects" }).first();
    const opened = context.waitForEvent("page");
    await link.click({ modifiers: ["ControlOrMeta"] });
    (await opened).close();
    await link.click({ button: "middle" });
    await page.waitForTimeout(600);

    // This tab did not navigate, and nothing is left running.
    await expect(page).toHaveURL(ACCOUNTS.admin.landing);
    expect(await barLog(page)).toEqual([]);
    await expect(page.locator(BAR)).toBeHidden();
  });
});
