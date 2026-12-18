import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * The collection desk (/collections), on a phone (360 px wide, the narrowest
 * of the team's Android phones): the office finds a sale that owes money,
 * logs a follow-up (a promise to pay), reads it back in the history and
 * records the payment through the ledger's own dialog — and the balance on
 * the card drops by it. Coordinators and engineers never see the desk.
 *
 * Seed: Sreedevi Amma owes ₹32,000 on a live project at its last step; no
 * other spec uses her. The payment here is ₹2,000 (the run is followed by a
 * database reset).
 */
const CLIENT = "Sreedevi Amma";

/** An IST calendar date `days` after today, as the date inputs expect it. */
function istDaysFromNow(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}

const saleCard = (page: Page) => page.getByRole("article", { name: CLIENT });

test.describe("the office works a sale", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  test("finds it, logs a promise, reads the history and records the payment", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, ACCOUNTS.admin);

    await test.step("the desk fits the phone", async () => {
      await page.goto("/collections");
      await expect(page.getByRole("heading", { name: "Collections", level: 1 })).toBeVisible();
      await expect(page.getByText("Still to collect", { exact: true })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });

    await test.step("a search finds the sale, with its balance and the ways to reach the client", async () => {
      await page.getByRole("searchbox", { name: /search client/i }).fill(CLIENT);
      await page.getByRole("button", { name: "Search", exact: true }).click();
      await expect(page).toHaveURL(/[?&]q=Sreedevi/);
      const card = saleCard(page);
      await expect(card).toBeVisible();
      await expect(card.getByTestId("collection-balance")).toHaveText("₹32,000.00");
      const call = card.getByRole("link", { name: `Call ${CLIENT}` });
      await expect(call).toHaveAttribute("href", /^tel:/);
      const remind = card.getByRole("link", { name: `WhatsApp a payment reminder to ${CLIENT}` });
      await expect(remind).toHaveAttribute("href", /wa\.me\/.*Dear%20Sreedevi%20Amma/);
      for (const control of [
        call,
        remind,
        card.getByRole("button", { name: `Log a follow-up for ${CLIENT}` }),
        card.getByRole("button", { name: `Record a payment for ${CLIENT}` }),
      ]) {
        await expectTapTarget(control, 44);
      }
      await expectNoSidewaysScroll(page);
    });

    await test.step("a follow-up: the client promised to pay", async () => {
      await saleCard(page).getByRole("button", { name: `Log a follow-up for ${CLIENT}` }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Promised to pay" }).check();
      await dialog.getByLabel("Promised to pay on").fill(istDaysFromNow(3));
      await dialog.getByLabel("Follow up next on").fill(istDaysFromNow(4));
      await dialog.getByLabel("Note").fill("Will pay after the harvest sale");
      await dialog.getByRole("button", { name: "Save follow-up" }).click();
      await expectFlash(page, "Follow-up saved.");
      await expect(dialog).toBeHidden();
      const followup = saleCard(page).getByTestId("collection-followup");
      await expect(followup).toContainText("Promised to pay");
      await expect(followup).toContainText("Will pay after the harvest sale");
    });

    await test.step("its history, read when opened", async () => {
      await saleCard(page).getByRole("button", { name: /history \(1\)/i }).click();
      const history = saleCard(page).getByTestId("followup-history");
      await expect(history).toContainText("Promised to pay");
      await expect(history).toContainText(ACCOUNTS.admin.fullName);
    });

    await test.step("the payment, through the ledger's own dialog", async () => {
      await saleCard(page).getByRole("button", { name: `Record a payment for ${CLIENT}` }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel(/amount/i).fill("2000");
      await dialog.getByLabel(/reference/i).fill("E2E collections desk");
      await dialog.getByRole("button", { name: /record payment/i }).click();
      await expect(page.locator('[data-sonner-toast][data-type="success"]').filter({ hasText: /recorded/i })).toBeVisible();
      await expect(saleCard(page).getByTestId("collection-balance")).toHaveText("₹30,000.00");
    });

    await test.step("filters work in place", async () => {
      await page.getByRole("combobox", { name: "Follow-up" }).selectOption("broken");
      await expect(page).toHaveURL(/followup=broken/);
      await expect(saleCard(page)).toHaveCount(0);
      await page.getByRole("button", { name: /clear filters/i }).first().click();
      await expect(page).not.toHaveURL(/followup=/);
    });
  });
});

test.describe("only the office", () => {
  for (const [who, account] of [
    ["a coordinator", ACCOUNTS.rahul],
    ["a service engineer", ACCOUNTS.engineer],
    ["the supervisor", ACCOUNTS.supervisor],
  ] as const) {
    test(`${who} has no Collections tab and is sent home from the address`, async ({ page }) => {
      await signIn(page, account);
      await expect(page.getByRole("link", { name: "Collections", exact: true })).toHaveCount(0);
      await page.goto("/collections");
      await expect(page).toHaveURL(account.landing);
      await expect(page).not.toHaveURL(/\/collections/);
      await expect(page.getByRole("heading", { name: "Collections", level: 1 })).toHaveCount(0);
    });
  }
});
