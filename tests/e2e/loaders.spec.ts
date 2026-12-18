import { expect, test, type Page, type Route } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { flashToast } from "./support/flash";

/**
 * What waiting looks like (the loader policy, DESIGN-3 D4), with the server's
 * answer held back so the in-between state can be looked at:
 * - a filter shows its new value at once and keeps the old rows on screen,
 *   dimmed and marked busy, until the new ones arrive — no page bar, no
 *   overlay, never an empty table;
 * - a background refresh (an action, then `router.refresh()`) blocks only its
 *   own button: no top bar and nothing laid over the screen.
 */

const BAR = '[data-testid="navigation-progress"]';

/** Record every show/hide of the top bar from now on. */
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

/**
 * Anything shown over most of the screen (the old global loader dimmed and
 * blurred the whole page): fixed or absolute, visible, covering at least 80% of
 * the viewport both ways.
 */
async function overlays(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return [...document.body.querySelectorAll<HTMLElement>("*")]
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.position !== "fixed" && style.position !== "absolute") return false;
        if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
          return false;
        }
        const box = el.getBoundingClientRect();
        return box.width >= vw * 0.8 && box.height >= vh * 0.8;
      })
      .map((el) => `${el.tagName}.${el.className}`);
  });
}

/** Hold matching requests until `release()`; `held` counts those caught. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  const state = { held: 0 };
  return {
    state,
    release: () => open(),
    async hold(route: Route) {
      state.held += 1;
      await opened;
      await route.continue().catch(() => {});
    },
  };
}

test("a filter shows its pick at once and keeps the old rows, dimmed, until the new ones come", async ({
  page,
}) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/projects?view=list");
  // The table's box: marked busy (and dimmed) while new rows are on their way.
  const busy = page.locator('[aria-busy="true"]').filter({ has: page.getByRole("table") });
  const firstRow = page.getByRole("row").nth(1);
  await expect(firstRow).toBeVisible();
  const oldFirst = (await firstRow.textContent()) ?? "";
  await watchBar(page);
  await page.waitForLoadState("networkidle");

  // The list's own read for the new filter (a navigation, not a prefetch).
  const g = gate();
  await page.route(
    (url) => url.pathname === "/projects" && url.searchParams.get("payment") === "settled",
    (route) =>
      route.request().headers()["rsc"] === "1" && !route.request().headers()["next-router-prefetch"]
        ? g.hold(route)
        : route.continue(),
  );

  const payment = page.getByRole("combobox", { name: "Payment", exact: true });
  await payment.click();
  await page.getByRole("option", { name: "Paid in full", exact: true }).click();

  await test.step("while the server answers", async () => {
    await expect.poll(() => g.state.held).toBeGreaterThan(0);
    // The pick shows straight away…
    await expect(payment).toHaveText(/paid in full/i);
    // …over the old rows, dimmed and busy: no empty table, no "No matches".
    await expect(busy.first()).toBeVisible();
    await expect(page.getByRole("row").nth(1)).toHaveText(oldFirst);
    await expect(page.getByText("No matches")).toHaveCount(0);
    expect(await overlays(page)).toEqual([]);
    expect(await barLog(page)).toEqual([]);
  });

  g.release();
  await expect(page).toHaveURL(/payment=settled/);
  await expect(busy).toHaveCount(0);
  await expect(payment).toHaveText(/paid in full/i);
  expect(await barLog(page)).toEqual([]);
});

test("a background refresh blocks its own button only: no bar, no overlay", async ({ page }) => {
  // Sneha's inbox: no other spec reads her notifications.
  await signIn(page, ACCOUNTS.sneha);
  await page.goto("/notifications");
  const clear = page.getByRole("button", { name: "Clear read" });
  await expect(clear).toBeEnabled();
  await watchBar(page);
  await page.waitForLoadState("networkidle");

  // The action's POST (and the refresh after it) wait for the gate.
  const g = gate();
  await page.route(
    (url) => url.pathname === "/notifications",
    (route) =>
      route.request().method() === "POST" || route.request().headers()["rsc"] === "1"
        ? g.hold(route)
        : route.continue(),
  );

  await clear.click();
  await test.step("while it runs", async () => {
    await expect.poll(() => g.state.held).toBeGreaterThan(0);
    await expect(clear).toBeDisabled();
    expect(await overlays(page)).toEqual([]);
    expect(await barLog(page)).toEqual([]);
  });

  g.release();
  await expect(flashToast(page, "Read notifications cleared.")).toBeVisible();
  await expect(clear).toBeEnabled();
  expect(await overlays(page)).toEqual([]);
  expect(await barLog(page)).toEqual([]);
});
