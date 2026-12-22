import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, signIn, type Account } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";
import { chooseSystemType, fillFeasibilityDate } from "./support/work-orders";

/**
 * The system type on the sale and who handles the loan (2026-12-23), on a
 * 360 px phone — how the team uses the app:
 *   - a coordinator logging a solar sale must say On-grid or Hybrid; the
 *     project takes it when the office approves;
 *   - the office names who in the office looks after the loan (the names
 *     already used are suggested), filters the list by that person, and the
 *     coordinator sees the name read-only.
 * The sale is created here, so no seeded row is touched.
 */
const PHONE = { viewport: { width: 360, height: 800 }, hasTouch: true };

async function onPhone(browser: Browser, account: Account): Promise<Page> {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  await signIn(page, account);
  return page;
}

async function openSale(page: Page, client: string) {
  await page.goto(`/work-orders?q=${encodeURIComponent(client)}`);
  await page.getByRole("row").filter({ hasText: client }).click();
  await expect(page.getByRole("heading", { name: client })).toBeVisible();
}

/** A field on a details page: its label's row, holding the value. */
function field(page: Page, label: string) {
  return page.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=..");
}

test("a coordinator logs a Hybrid sale on a phone; the office names the loan handler and filters by them", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const client = `E2E Hybrid ${stamp}`;
  const handler = `Loan Desk ${stamp}`;

  const rahul = await onPhone(browser, ACCOUNTS.rahul);

  await test.step("the coordinator must say On-grid or Hybrid, and chooses Hybrid", async () => {
    await rahul.goto("/work-orders/new");
    await rahul.getByLabel(/client name/i).fill(client);
    await rahul.getByLabel(/plant capacity/i).fill("5kW");
    await rahul.getByLabel(/total cost/i).fill("350000");
    await rahul.getByRole("combobox", { name: /financing/i }).click();
    await rahul.getByRole("option", { name: /bank loan/i }).click();
    await rahul.getByLabel(/loan bank name/i).fill("Federal Bank");
    // Only the office names who handles the loan.
    await expect(rahul.getByLabel("Loan handled by")).toHaveCount(0);

    const group = rahul.getByRole("group", { name: /system type/i });
    await expect(group).toBeVisible();
    await expect(rahul.getByRole("radio", { name: "On-grid" })).toHaveAttribute("required", "");
    await expect(rahul.getByRole("radio", { name: "Off-grid" })).toHaveCount(0);
    await expectTapTarget(rahul.locator("label").filter({ hasText: /^Hybrid$/ }));

    // Nothing chosen yet: the browser would refuse the submit (no round trip).
    expect(
      await rahul
        .getByRole("radio", { name: "Hybrid" })
        .evaluate((el) => (el as HTMLInputElement).validity.valueMissing),
    ).toBe(true);
    await chooseSystemType(rahul, "Hybrid");
    await fillFeasibilityDate(rahul);
    await expect(rahul.getByRole("radio", { name: "Hybrid" })).toBeChecked();
    await expect(rahul.getByRole("radio", { name: "On-grid" })).not.toBeChecked();
    await expectNoSidewaysScroll(rahul);

    await rahul.getByRole("button", { name: /create work order/i }).click();
    await expectFlash(rahul, "Work order created.");

    await openSale(rahul, client);
    await expect(field(rahul, "System type")).toContainText("Hybrid");
    await expect(field(rahul, "Loan handled by")).toContainText("Not assigned yet");
  });

  const admin = await onPhone(browser, ACCOUNTS.admin);

  await test.step("the office approves: the project takes Hybrid", async () => {
    await openSale(admin, client);
    await admin.getByRole("button", { name: /approve & create project/i }).click();
    await expectFlash(admin, /work order approved/i);
    await admin.getByRole("link", { name: /view project/i }).click();
    await expect(admin).toHaveURL(/\/projects\/[^/?#]+/);
    await expect(field(admin, "System type")).toContainText("Hybrid");
  });

  await test.step("the office names who handles the loan", async () => {
    await openSale(admin, client);
    // Straight from the page …
    const assign = admin.getByRole("button", { name: "Assign loan handler" });
    await expectTapTarget(assign);
    await assign.click();
    const dialog = admin.getByRole("dialog", { name: "Loan handled by" });
    await dialog.getByLabel("Name").fill("Somebody Else");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(field(admin, "Loan handled by")).toContainText("Somebody Else");

    // … or on the edit form.
    await admin.getByRole("link", { name: /^edit$/i }).click();
    const input = admin.getByLabel("Loan handled by");
    await expect(input).toBeVisible();
    await expectTapTarget(input);
    await input.fill(handler);
    await admin.getByRole("button", { name: /save changes/i }).click();
    await expectFlash(admin, "Work order updated.");
    await expect(field(admin, "Loan handled by")).toContainText(handler);
    await expectNoSidewaysScroll(admin);
  });

  await test.step("the office filters the list by that person", async () => {
    await admin.goto(`/work-orders?q=${encodeURIComponent(client)}`);
    await admin.getByRole("button", { name: "Filters", exact: true }).click();
    const filter = admin.getByRole("combobox", { name: "Loan handled by" });
    await expectTapTarget(filter);

    await filter.click();
    await admin.getByRole("option", { name: handler }).click();
    await expect(admin).toHaveURL(/[?&]handler=/);
    await expect(admin.getByRole("row").filter({ hasText: client })).toBeVisible();

    await filter.click();
    await admin.getByRole("option", { name: "Loan · not assigned" }).click();
    await expect(admin.getByRole("row").filter({ hasText: client })).toHaveCount(0);
    await expectNoSidewaysScroll(admin);
  });

  await test.step("the coordinator sees the name, read-only", async () => {
    await openSale(rahul, client);
    await expect(field(rahul, "Loan handled by")).toContainText(handler);
    await rahul.getByRole("link", { name: /^edit$/i }).click();
    await expect(rahul.getByLabel("Loan handled by")).toHaveValue(handler);
    await expect(rahul.getByLabel("Loan handled by")).toHaveAttribute("readonly", "");
  });
});
