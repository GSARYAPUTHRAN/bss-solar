import { expect, test } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";

/** A list's rows on a PC: links to the browser, still one click to open. */
test("a row opens in place on a click and in a new tab on Ctrl- or middle-click", async ({
  page,
  context,
}) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/work-orders", { waitUntil: "networkidle" });
  const row = page.getByRole("row").nth(1);
  const link = row.getByRole("link").first();
  const href = await link.getAttribute("href");
  expect(href).toMatch(/^\/work-orders\/[0-9a-f-]+$/);

  for (const open of [
    () => link.click({ modifiers: ["ControlOrMeta"] }),
    () => link.click({ button: "middle" }),
    () => row.getByRole("cell").last().click({ modifiers: ["ControlOrMeta"] }),
    () => row.getByRole("cell").last().click({ button: "middle" }),
  ]) {
    const opened = context.waitForEvent("page");
    await open();
    const tab = await opened;
    await expect(tab).toHaveURL(new RegExp(`${href}$`));
    await tab.close();
    expect(context.pages()).toHaveLength(1);
    await expect(page).toHaveURL(/\/work-orders$/);
  }

  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await page.goBack();
  await page.getByRole("row").nth(1).getByRole("cell").last().click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
});
