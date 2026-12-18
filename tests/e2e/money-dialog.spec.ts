import { test, expect, type Page, type Route } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { fillFeasibilityDate } from "./support/work-orders";

/**
 * A money dialog cannot record the same payment twice (DESIGN-3 D5): while it
 * saves it stays open (Escape and a tap outside do nothing) and a second tap or
 * Enter sends nothing; and when the answer is lost on the way back (a dropped
 * phone connection after the server saved), sending it again records nothing
 * new — the server knows the form's request id.
 *
 * The spec owns its data: a fresh ₹3,00,000 sale with a ₹50,000 advance,
 * approved into a project.
 */

const SERVER_UNREACHABLE = "Couldn't reach the server — check your connection and try again.";

/** A server action's POST (Next sends the action id in a header). */
const isAction = (route: Route) =>
  route.request().method() === "POST" && !!route.request().headers()["next-action"];

async function newProject(page: Page): Promise<void> {
  const client = `E2E Money ${Date.now()}`;
  await page.goto("/work-orders/new");
  await page.getByLabel(/client name/i).fill(client);
  await page.getByLabel(/plant capacity/i).fill("5kW");
  await page.getByLabel(/total cost/i).fill("300000");
  await page.getByLabel(/advance collected/i).fill("50000");
  await fillFeasibilityDate(page);
  await page.getByRole("button", { name: /create work order/i }).click();
  await expectFlash(page, "Work order created.");

  await page.goto(`/work-orders?q=${encodeURIComponent(client)}`);
  await page.getByRole("row").filter({ hasText: client }).click();
  await page.getByRole("button", { name: /approve & create project/i }).click();
  await expectFlash(page, "Work order approved — project created.");
  await page.getByRole("link", { name: /view project/i }).click();
  await expect(page).toHaveURL(/\/projects\/[^/?#]+/);
}

function balanceDue(page: Page) {
  return page
    .locator("#payments")
    .locator("dt", { hasText: /^Balance due$/ })
    .locator("xpath=following-sibling::dd");
}

async function openPaymentDialog(page: Page, amount: string, reference: string) {
  await page.locator("#payments").getByRole("button", { name: /record payment/i }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/amount/i).fill(amount);
  await dialog.getByLabel(/reference/i).fill(reference);
  return dialog;
}

function ledgerEntries(page: Page, reference: string) {
  return page.locator("#payments").getByRole("table").getByText(reference, { exact: true });
}

test("a payment dialog cannot be closed or sent twice while it saves", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ACCOUNTS.admin);
  await newProject(page);
  await expect(balanceDue(page)).toHaveText("₹2,50,000.00");

  const reference = `E2E ONCE ${Date.now()}`;
  const dialog = await openPaymentDialog(page, "10000", reference);
  // By type: its label changes while it saves.
  const submit = dialog.locator('button[type="submit"]');

  // Hold the save until everything below has been tried.
  let sends = 0;
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/projects/**", async (route) => {
    if (!isAction(route)) return route.continue();
    sends += 1;
    await released;
    await route.continue().catch(() => {});
  });

  await submit.click();
  await expect.poll(() => sends).toBe(1);

  await test.step("while it saves: the button is busy, and nothing closes or resends it", async () => {
    await expect(submit).toBeDisabled();
    // A second tap, an Enter, and a submit the disabled button cannot stop.
    await submit.click({ force: true });
    await dialog.getByLabel(/reference/i).press("Enter");
    await dialog.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
    // Escape and a tap outside.
    await page.keyboard.press("Escape");
    await page.mouse.click(5, 5);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/amount/i)).toHaveValue("10000");
    await page.waitForTimeout(500);
    expect(sends).toBe(1);
  });

  release();
  await expect(dialog).toBeHidden();
  await expect(ledgerEntries(page, reference)).toHaveCount(1);
  await expect(balanceDue(page)).toHaveText("₹2,40,000.00");
  expect(sends).toBe(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("sent again after its answer was lost, a payment is recorded once", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ACCOUNTS.admin);
  await newProject(page);

  const reference = `E2E RETRY ${Date.now()}`;
  const dialog = await openPaymentDialog(page, "20000", reference);

  // The first send reaches the server and is saved; its answer never arrives.
  let sends = 0;
  await page.route("**/projects/**", async (route) => {
    if (!isAction(route)) return route.continue();
    sends += 1;
    if (sends > 1) return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });

  await dialog.getByRole("button", { name: /record payment/i }).click();
  await test.step("the dialog stays open with what was typed and says why", async () => {
    await expect(dialog.getByRole("alert")).toContainText(SERVER_UNREACHABLE);
    await expect(dialog.getByLabel(/amount/i)).toHaveValue("20000");
    await expect(dialog.getByLabel(/reference/i)).toHaveValue(reference);
  });

  await test.step("trying again answers with the payment already saved", async () => {
    await dialog.getByRole("button", { name: /record payment/i }).click();
    await expect(dialog).toBeHidden();
    expect(sends).toBe(2);
    await expect(ledgerEntries(page, reference)).toHaveCount(1);
    await expect(balanceDue(page)).toHaveText("₹2,30,000.00");
  });

  // And a reload agrees: one row.
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.reload();
  await expect(ledgerEntries(page, reference)).toHaveCount(1);
  await expect(balanceDue(page)).toHaveText("₹2,30,000.00");
});
