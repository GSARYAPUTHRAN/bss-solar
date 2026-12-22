import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectFlash } from "./support/flash";

/**
 * The service desk's supervisor (2026-12-17): every service ticket and the
 * service report, and nothing of sales, money or the team. They raise, assign
 * and move tickets as the office does; only the office deletes one.
 *
 * Seed (supabase/seed.sql): Shyam Prakash is the supervisor; BSS-2606-1001…1004
 * belong to Rahul's, Arun's and Sneha's clients; Anil Kumar and Vineeth Nair are
 * the engineers. The seeded tickets are only read here: the test that changes
 * things raises its own ticket, so the file can run again without a fresh
 * database.
 */

/** Rajesh Babu's project in the seed (Sneha's client). */
const RAJESH_PROJECT_ID = "20000000-0000-0000-0000-000000000007";
const SEEDED_TICKETS = ["BSS-2606-1001", "BSS-2606-1002", "BSS-2606-1003", "BSS-2606-1004"];
const TICKET_NO = /BSS-\d+-\d+/;

const ticketRow = (page: Page, ticketNo: string) =>
  page.getByRole("row").filter({ hasText: ticketNo });

/**
 * An open ticket's age in its list row — the one on screen: the row also
 * carries a phone summary with its own copy, hidden from md up.
 */
const openAge = (page: Page, ticketNo: string) =>
  ticketRow(page, ticketNo).locator('[title^="Open for"], [title="Raised just now"]').filter({ visible: true });

/** The value of one of the ticket page's read-only fields ("Engineer", "Client"…). */
const field = (page: Page, label: string) =>
  page.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");

test.describe("supervisor", () => {
  test("lands on every ticket, with only tickets, the service report, plants and notifications to hand", async ({
    page,
  }) => {
    await signIn(page, ACCOUNTS.supervisor);
    await expect(page.getByRole("heading", { name: "Service Tickets", exact: true })).toBeVisible();

    // The whole navigation: the tickets, the service report and the plants BSS
    // services but did not install. The bell is in the header.
    const nav = page.locator("aside");
    await expect(nav.getByRole("link", { name: "Service Tickets" })).toBeVisible();
    expect(await nav.getByRole("link").allTextContents()).toEqual([
      "Service Tickets",
      "Service report",
      "Service-only plants",
    ]);
    await expect(page.getByRole("button", { name: /^notifications(, \d+ unread)?$/i })).toBeVisible();

    // Every client's tickets — Rahul's, Arun's and Sneha's — each with its age.
    await page.goto("/tickets?q=BSS-2606-100");
    await expect(page.getByRole("columnheader", { name: /^(sort by )?age$/i })).toBeVisible();
    for (const ticketNo of SEEDED_TICKETS) await expect(ticketRow(page, ticketNo)).toBeVisible();
    // An open ticket counts up from when it was raised; a closed one says how long it took.
    await expect(openAge(page, "BSS-2606-1002")).toHaveText(
      /^(\d+m|\d+h( \d+m)?|\d+d( \d+h)?)$/,
    );
    await expect(ticketRow(page, "BSS-2606-1001")).toContainText(/closed (in|the same day)/i);
    // The desk's filters, brands included.
    for (const filter of ["Engineer", "Panel brand", "Inverter brand"]) {
      await expect(page.getByRole("combobox", { name: filter, exact: true })).toBeVisible();
    }

    // The service report is theirs, without the office's other reports.
    await page.locator("aside").getByRole("link", { name: "Service report" }).click();
    await expect(page).toHaveURL(/\/reports\/services/);
    await expect(page.getByRole("heading", { name: "Service report", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Reports" })).toHaveCount(0);
  });

  test("is kept out of sales, money, the team and the monthly report", async ({ page }) => {
    await signIn(page, ACCOUNTS.supervisor);
    for (const path of ["/", "/work-orders", "/projects", "/team", "/onboarding", "/reports"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/tickets(\?|$)/);
    }
  });

  test("raises a ticket, reassigns it and moves it on — but cannot delete it", async ({ page }) => {
    await signIn(page, ACCOUNTS.supervisor);

    // Raised like the office does: for any client, with the engineer who will go.
    await page.goto(`/tickets/new?project_id=${RAJESH_PROJECT_ID}`);
    await page.getByLabel(/service engineer/i).click();
    await page.getByRole("option", { name: /anil kumar/i }).click();
    await page.getByLabel(/^complaint/i).fill(`E2E supervisor visit ${Date.now()}`);
    await page.getByRole("button", { name: /create ticket/i }).click();
    await expectFlash(page, "Ticket created and assigned.");
    const heading = await page.getByRole("heading", { name: TICKET_NO }).first().textContent();
    const ticketNo = heading?.match(TICKET_NO)?.[0];
    if (!ticketNo) throw new Error(`No ticket number in the heading "${heading}"`);
    await expect(field(page, "Engineer")).toHaveText("Anil Kumar");
    await expect(field(page, "Client")).toHaveText("Rajesh Babu");
    // Its age, from the moment it was raised.
    await expect(page.getByText(/^(Raised just now|Open for \d+m)$/)).toBeVisible();

    // Reassigned to Vineeth and under way.
    await page.getByRole("link", { name: /^edit service sheet$/i }).click();
    await expect(page.getByRole("heading", { name: new RegExp(`service sheet — ${ticketNo}`, "i") })).toBeVisible();
    await page.getByLabel(/service engineer/i).click();
    await page.getByRole("option", { name: /vineeth nair/i }).click();
    await page.getByRole("combobox", { name: "Status", exact: true }).click();
    await page.getByRole("option", { name: "In Progress", exact: true }).click();
    await page.getByRole("button", { name: /save service sheet/i }).click();
    await expectFlash(page, "Service sheet saved.");
    await expect(field(page, "Engineer")).toHaveText("Vineeth Nair");
    await expect(
      page.locator('[data-slot="badge"]').filter({ hasText: /^In Progress$/ }).first(),
    ).toBeVisible();

    // Deleting stays the office's.
    await expect(page.getByRole("button", { name: /delete ticket/i })).toHaveCount(0);

    // Back in the list, with its age and its new engineer.
    await page.goto(`/tickets?q=${ticketNo}`);
    await expect(ticketRow(page, ticketNo)).toContainText("Vineeth Nair");
    await expect(openAge(page, ticketNo)).toBeVisible();

    // Closed: the timer stops and says how long it took (and Vineeth's list is
    // left as it was).
    await ticketRow(page, ticketNo).click();
    await page.getByRole("link", { name: /^edit service sheet$/i }).click();
    await page.getByRole("combobox", { name: "Status", exact: true }).click();
    await page.getByRole("option", { name: "Completed", exact: true }).click();
    await page.getByRole("button", { name: /save service sheet/i }).click();
    await expectFlash(page, "Service sheet saved.");
    await expect(page.getByText(/^Closed in (<1m|\d+m)$/)).toBeVisible();
    await expect(page.getByText(/^(Open for |Raised just now)/)).toHaveCount(0);
  });
});
