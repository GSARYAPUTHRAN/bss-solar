import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { readAs } from "./support/db";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";
import { fillFeasibilityDate } from "./support/work-orders";

/**
 * The forms and lists field staff use, on their phone (360 px, a weak signal):
 * what was typed survives a refusal and a dropped connection, and everything
 * they tap is thumb-sized.
 */
test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

const TARGET = 44;

async function fillSale(page: Page, client: string) {
  await page.getByLabel(/client name/i).fill(client);
  await page.getByLabel(/client phone/i).fill("9847000123");
  await page.getByLabel(/^address/i).fill("Thevally, Kollam");
  await page.getByLabel(/plant capacity/i).fill("5kW");
  await fillFeasibilityDate(page);
  await page.getByLabel(/total cost/i).fill("300000");
  await page.getByLabel(/advance collected/i).fill("25000");
  await page.getByRole("combobox", { name: /advance method/i }).click();
  await page.getByRole("option", { name: "UPI" }).click();
  await page.getByRole("combobox", { name: /financing/i }).click();
  await page.getByRole("option", { name: /bank loan/i }).click();
  await page.getByLabel(/loan bank name/i).fill("Federal Bank");
  await page.getByLabel("Notes").fill("Two-storey house");
}

async function expectSaleKept(page: Page, client: string) {
  await expect(page.getByLabel(/client name/i)).toHaveValue(client);
  await expect(page.getByLabel(/^address/i)).toHaveValue("Thevally, Kollam");
  await expect(page.getByRole("radio", { name: "On-grid" })).toBeChecked();
  await expect(page.getByRole("combobox", { name: /advance method/i })).toHaveText("UPI");
  await expect(page.getByRole("combobox", { name: /financing/i })).toHaveText(/bank loan/i);
  await expect(page.getByLabel(/loan bank name/i)).toHaveValue("Federal Bank");
  await expect(page.getByLabel("Notes")).toHaveValue("Two-storey house");
}

test("a work order that is refused, or that never got through, keeps what was typed", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page, ACCOUNTS.rahul);
  await page.goto("/work-orders/new", { waitUntil: "networkidle" });
  const client = `E2E Kept ${Date.now()}`;
  await fillSale(page, client);
  await expectNoSidewaysScroll(page);
  const create = page.getByRole("button", { name: /create work order/i });
  const alert = page.locator("form [role=alert]");

  await test.step("refused by the server", async () => {
    // The browser would stop this itself; the server's answer is what is tested.
    await page.locator("form", { has: create }).evaluate((f: HTMLFormElement) => {
      f.noValidate = true;
    });
    await page.getByLabel(/advance collected/i).fill("400000");
    await create.click();
    await expect(alert).toHaveText("The advance cannot be more than the total cost.");
    await expect(alert).toBeInViewport();
    await expect(page).toHaveURL(/\/work-orders\/new$/);
    await expectSaleKept(page, client);
    await page.getByLabel(/advance collected/i).fill("25000");
  });

  await test.step("no signal", async () => {
    await page.context().setOffline(true);
    await create.click();
    await expect(alert).toContainText("What you typed is still here.");
    await expect(alert).toBeInViewport();
    await expectSaleKept(page, client);
    await page.context().setOffline(false);
  });

  await test.step("sent again: saved once, with all of it", async () => {
    await create.click();
    await expectFlash(page, "Work order created.");
    const db = await readAs(ACCOUNTS.admin);
    const { data } = await db
      .from("work_orders")
      .select("address, advance_method, financing_type, loan_bank_name, notes, system_type")
      .eq("client_name", client);
    await db.auth.signOut({ scope: "local" });
    expect(data).toEqual([
      {
        address: "Thevally, Kollam",
        advance_method: "upi",
        financing_type: "loan",
        loan_bank_name: "Federal Bank",
        notes: "Two-storey house",
        system_type: "on_grid",
      },
    ]);
  });
});

test("adding a member keeps the form when it is refused", async ({ page }) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/team/new", { waitUntil: "networkidle" });
  await page.getByLabel(/full name/i).fill("E2E Kept Member");
  await page.getByLabel(/^email/i).fill(ACCOUNTS.rahul.email);
  await page.getByLabel(/^password/i).fill("a-long-enough-secret");
  await page.getByRole("checkbox", { name: "Supervisor" }).click();
  await page.getByRole("button", { name: "Add Member" }).click();
  await expect(page.locator("form [role=alert]")).toContainText(/already/i);
  await expect(page).toHaveURL(/\/team\/new$/);
  await expect(page.getByLabel(/full name/i)).toHaveValue("E2E Kept Member");
  await expect(page.getByLabel(/^password/i)).toHaveValue("a-long-enough-secret");
  await expect(page.getByRole("checkbox", { name: "Supervisor" })).toBeChecked();
});

test("what a coordinator taps is thumb-sized", async ({ page }) => {
  await signIn(page, ACCOUNTS.rahul);

  await test.step("the header and its menu", async () => {
    await page.goto("/work-orders", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /menu/i }).first().click();
    for (const name of ["Work Orders", "Projects", "Service Tickets"]) {
      await expectTapTarget(page.getByRole("dialog").getByRole("link", { name, exact: true }), TARGET);
    }
    await page.keyboard.press("Escape");
  });

  await test.step("the work-order list", async () => {
    await expectTapTarget(page.getByRole("searchbox", { name: "Search" }), TARGET);
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expectTapTarget(filters, TARGET);
    await expectTapTarget(page.getByRole("button", { name: /next/i }), TARGET);
    await filters.click();
    const status = page.getByRole("combobox", { name: "Status", exact: true });
    await expectTapTarget(status, TARGET);
    await status.click();
    await expectTapTarget(page.getByRole("option", { name: "Pending" }), TARGET);
    await page.keyboard.press("Escape");
    await expectNoSidewaysScroll(page);
  });

  await test.step("the new work-order form", async () => {
    await page.goto("/work-orders/new", { waitUntil: "networkidle" });
    for (const label of [/client name/i, /plant capacity/i, /order date/i, /total cost/i]) {
      await expectTapTarget(page.getByLabel(label), TARGET);
    }
    await expectTapTarget(page.getByRole("combobox", { name: /financing/i }), TARGET);
    await expectTapTarget(page.getByRole("button", { name: /create work order/i }), TARGET);
    await expectTapTarget(page.getByRole("link", { name: "Cancel" }), TARGET);
    await expectNoSidewaysScroll(page);
  });
});

test("another page of a list starts at its top", async ({ page }) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/work-orders?size=10", { waitUntil: "networkidle" });
  const next = page.getByRole("button", { name: /next/i });
  await next.scrollIntoViewIfNeeded();
  await next.click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("searchbox", { name: "Search" })).toBeInViewport();
});
