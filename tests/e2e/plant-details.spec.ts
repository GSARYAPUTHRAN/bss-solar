import { test, expect, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll } from "./support/layout";

/**
 * A plant BSS did not install, with its full details, recorded and ticketed in
 * one go from the new-ticket form — and the engineer on the job reading all of
 * it on his phone. Also: picking a client already on record shows the site in
 * full, with the tickets it already has.
 *
 * Seed: Babu Raj is a service-only plant with tickets BSS-2606-1006 and 1007.
 * The plant recorded here is this run's own (a stamped name and number).
 */
const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const digits = String(Date.now()).slice(-8);
const consumer = `11880${digits}`;
const client = `E2E Details ${token}`;
const complaint = `E2E battery not charging ${token}`;

function istDaysFromNow(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}

const field = (scope: Locator, label: string) =>
  scope.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");

function card(page: Page, title: string): Locator {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.locator('[data-slot="card-title"]', { hasText: new RegExp(`^${title}$`) }) });
}

test.describe.serial("a plant BSS did not install, in full", () => {
  let ticketPath = "";

  test("the desk sees a picked site in full, then records a new plant with its details and the ticket in one go", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 780 });
    await signIn(page, ACCOUNTS.supervisor);
    await page.goto("/tickets/new");

    await test.step("picking a client on record shows the site and its earlier tickets", async () => {
      await page.getByRole("combobox", { name: /project \/ site/i }).click();
      const picker = page.getByRole("dialog");
      await picker.getByRole("searchbox", { name: "Search clients and plants" }).fill("Babu Raj");
      await picker.getByRole("option", { name: /Babu Raj/ }).first().click();
      const picked = page.getByTestId("picked-site");
      await expect(picked).toBeVisible();
      await expect(picked).toContainText("Service-only plant");
      await expect(picked).toContainText("BSS-2606-1006");
      await expectNoSidewaysScroll(page);
    });

    await test.step("a plant not on the list: recorded with its details", async () => {
      await page.getByRole("combobox", { name: /project \/ site/i }).click();
      const picker = page.getByRole("dialog");
      await picker.getByRole("searchbox", { name: "Search clients and plants" }).fill(consumer);
      await picker.getByRole("button", { name: "Plant not installed by BSS — record it" }).click();
      await expect(page.getByTestId("picked-site")).toHaveCount(0);

      const plant = page.getByRole("group", { name: "Plant not installed by BSS" });
      await plant.getByLabel("Client name").fill(client);
      await plant.getByLabel("Capacity", { exact: true }).fill("3kW");
      await plant.getByRole("group", { name: "System type" }).getByRole("radio", { name: "Hybrid" }).check();
      await plant.getByLabel(/panel model/i).fill("540 Wp");
      await plant.getByLabel("Number of panels").fill("6");
      await plant.getByLabel(/inverter model/i).fill("3 kW hybrid");
      await plant.getByRole("group", { name: "Battery" }).getByRole("radio", { name: "Yes" }).check();
      await plant.getByLabel("Battery brand").fill("Exide");
      await plant.getByLabel(/battery size/i).fill("150Ah");
      await plant.getByLabel("Number of batteries").fill("4");
      await expect(plant.getByLabel("Number of panels")).toHaveAttribute("inputmode", "numeric");

      await page.getByLabel(/scheduled date/i).fill(istDaysFromNow(2));
      await page.getByLabel(/service engineer/i).click();
      await page.getByRole("option", { name: /anil kumar/i }).click();
      await page.getByLabel(/nature of complaint/i).fill(complaint);
      await page.getByRole("button", { name: /create ticket/i }).click();
      await expectFlash(page, "Plant recorded, and the ticket created and assigned.");
      ticketPath = new URL(page.url()).pathname;
      expect(ticketPath).toMatch(/^\/tickets\/[0-9a-f-]{36}$/);
    });

    await test.step("the ticket's site card carries the details", async () => {
      const site = card(page, "Site");
      await expect(field(site, "System type")).toHaveText("Hybrid");
      await expect(field(site, "Panels")).toHaveText("540 Wp · 6 panels");
      await expect(field(site, "Battery")).toHaveText("Exide · 150Ah · 4 batteries");
    });
  });

  test("the engineer on the job sees the full site card on his phone", async ({ page }) => {
    expect(ticketPath, "the ticket raised by the test before").not.toBe("");
    await page.setViewportSize({ width: 360, height: 780 });
    await signIn(page, ACCOUNTS.engineer);

    await test.step("his worklist line names the system and the battery", async () => {
      await page.goto(`/tickets?q=${encodeURIComponent(client)}`);
      const job = page.getByRole("main").getByRole("listitem").filter({ hasText: client });
      await expect(job).toContainText("3kW Hybrid");
      await expect(job).toContainText("Battery 4 × Exide 150Ah");
    });

    await test.step("the ticket: everything about the site", async () => {
      await page.goto(ticketPath);
      const site = card(page, "Site");
      await expect(field(site, "Client")).toHaveText(client);
      await expect(field(site, "Consumer no.")).toHaveText(consumer);
      await expect(field(site, "System type")).toHaveText("Hybrid");
      await expect(field(site, "Panels")).toHaveText("540 Wp · 6 panels");
      await expect(field(site, "Inverter model")).toHaveText("3 kW hybrid");
      await expect(field(site, "Battery")).toHaveText("Exide · 150Ah · 4 batteries");
      await expectNoSidewaysScroll(page);
    });
  });
});
