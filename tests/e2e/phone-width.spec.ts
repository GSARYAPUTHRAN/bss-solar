import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signIn, type Account } from "./support/accounts";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * A phone-width pass (375 × 812, the size most of the team's Android phones
 * report) over the screens this release touched: the dashboard, the projects
 * list and board, the monthly report and a new service ticket. No page
 * scrolls sideways, and the controls this release added are 40 px targets.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

async function settled(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // Streamed sections (dashboard tiles, report) are in before measuring.
  await page.waitForLoadState("networkidle");
}

async function signedIn(page: Page, account: Account) {
  await signIn(page, account);
}

test("the office's screens fit a phone, with 40 px targets for the new controls", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signedIn(page, ACCOUNTS.admin);

  await test.step("dashboard", async () => {
    await settled(page, "/");
    await expect(page.getByRole("link", { name: /outstanding collections/i })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  await test.step("projects list: the Payment filter", async () => {
    await settled(page, "/projects?view=list");
    await expect(page.getByRole("table")).toBeVisible();
    // The filters are folded away, so the first project is not pushed off the screen.
    await expect(page.getByRole("combobox", { name: "Payment", exact: true })).toBeHidden();
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expectTapTarget(filters);
    await filters.click();
    await expectTapTarget(page.getByRole("combobox", { name: "Payment", exact: true }));
    for (const tab of ["Board", "List"]) {
      await expect(page.getByRole("tab", { name: tab })).toBeVisible();
    }
    await expectNoSidewaysScroll(page);
  });

  await test.step("projects list: No matches and its way out", async () => {
    await settled(page, "/projects?view=list&q=zz-nobody-matches-this&payment=settled");
    await expect(page.getByText("No matches")).toBeVisible();
    await expect(page.getByRole("button", { name: "Filters, 1 on" })).toBeVisible();
    await expectTapTarget(page.getByRole("button", { name: "Clear filters" }));
    await expectNoSidewaysScroll(page);
  });

  await test.step("projects board: search, filters, lanes", async () => {
    await settled(page, "/projects");
    await expect(page.getByRole("region").first()).toBeVisible();
    await expectTapTarget(page.getByRole("searchbox", { name: "Search projects" }));
    for (const name of ["Project status", "Feasibility", "Coordinator"]) {
      await expectTapTarget(page.getByRole("combobox", { name, exact: true }));
    }
    // A capped lane's Show all, when this data has one (board-lanes.spec.ts makes one).
    const more = page.getByRole("button", { name: /^Show all \d/ });
    if (await more.count()) await expectTapTarget(more.first());
    // The lanes scroll inside the board, never the page.
    await expectNoSidewaysScroll(page);
  });

  await test.step("monthly report: still to collect", async () => {
    await settled(page, "/reports");
    const section = page.getByTestId("still-to-collect");
    await expect(section).toBeVisible();
    for (const tile of await section
      .getByRole("link", { name: /still to collect|due now|in progress/i })
      .all()) {
      await expectTapTarget(tile);
    }
    const call = section.getByRole("link", { name: /^Call / });
    if (await call.count()) await expectTapTarget(call.first());
    for (const link of await section.getByRole("link", { name: /awaiting approval|overpaid/i }).all()) {
      await expectTapTarget(link, 40);
    }
    await expectTapTarget(page.getByRole("button", { name: "Still to collect (CSV)" }));
    await expectTapTarget(page.getByRole("combobox", { name: "Month" }));
    await expectNoSidewaysScroll(page);
  });

  await test.step("new service ticket: the site picker", async () => {
    await settled(page, "/tickets/new");
    const picker = page.getByRole("combobox").first();
    await expect(picker).toBeVisible();
    await expectTapTarget(picker);
    await expectNoSidewaysScroll(page);
  });
});

test("a coordinator's projects and new ticket fit a phone", async ({ page }) => {
  await signedIn(page, ACCOUNTS.rahul);
  for (const path of ["/projects?view=list", "/projects", "/tickets/new"]) {
    await test.step(path, async () => {
      await settled(page, path);
      await expectNoSidewaysScroll(page);
    });
  }
  await settled(page, "/projects?view=list");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expectTapTarget(page.getByRole("combobox", { name: "Payment", exact: true }));
});
