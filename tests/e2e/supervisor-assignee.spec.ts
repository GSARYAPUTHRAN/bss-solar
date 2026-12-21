import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { expectFlash } from "./support/flash";

/**
 * A supervisor sent on a job (2026-12-24): the desk's engineer list offers the
 * supervisors too, labelled as such; the supervisor hears the job is theirs,
 * finds it with "Assigned to me" and works it from their phone like an
 * engineer — Start work, then Mark completed.
 *
 * Seed: Shyam Prakash is the supervisor (not an engineer); Rajesh Babu's
 * project is Sneha's client. The test raises its own ticket, so it can run
 * again without a fresh database.
 */

const RAJESH_PROJECT_ID = "20000000-0000-0000-0000-000000000007";
const TICKET_NO = /BSS-\d+-\d+/;
const PHONE = { viewport: { width: 360, height: 740 }, hasTouch: true } as const;

const named = (text: string) => new RegExp(text, "i");
const ticketRow = (page: Page, ticketNo: string) =>
  page.getByRole("row").filter({ hasText: ticketNo });

test.describe("a supervisor as a ticket's assignee, on a phone", () => {
  test.use(PHONE);

  test("the office assigns a ticket to the supervisor, who finds it and completes it", async ({
    browser,
    page,
  }) => {
    // The office raises it, picking the supervisor from the engineer list.
    const officeContext = await browser.newContext(PHONE);
    const office = await officeContext.newPage();
    await signIn(office, ACCOUNTS.admin);
    await office.goto(`/tickets/new?project_id=${RAJESH_PROJECT_ID}`);
    await office.getByLabel(/service engineer/i).click();
    await expect(office.getByRole("option", { name: "Anil Kumar", exact: true })).toBeVisible();
    await office
      .getByRole("option", { name: `${ACCOUNTS.supervisor.fullName} (Supervisor)`, exact: true })
      .click();
    await office.getByLabel(/nature of complaint/i).fill(`E2E supervisor on the job ${Date.now()}`);
    await office.getByRole("button", { name: /create ticket/i }).click();
    await expectFlash(office, "Ticket created and assigned.");
    const heading = await office.getByRole("heading", { name: TICKET_NO }).first().textContent();
    const ticketNo = heading?.match(TICKET_NO)?.[0];
    if (!ticketNo) throw new Error(`No ticket number in the heading "${heading}"`);
    await officeContext.close();

    // The supervisor hears the job is theirs, and the alert opens it.
    await signIn(page, ACCOUNTS.supervisor);
    await page.getByRole("button", { name: /^notifications, \d+ unread$/i }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: named(`new service ticket ${ticketNo}`) })
      .click();
    await expect(page.getByRole("heading", { name: named(ticketNo) })).toBeVisible();

    // And finds it on the list with "Assigned to me".
    await page.goto("/tickets");
    await page.getByRole("combobox", { name: "Engineer", exact: true }).click();
    await page.getByRole("option", { name: "Assigned to me", exact: true }).click();
    await expect(page).toHaveURL(/engineer=/);
    await expect(ticketRow(page, ticketNo)).toBeVisible();
    await ticketRow(page, ticketNo).click();
    await expect(page.getByRole("heading", { name: named(ticketNo) })).toBeVisible();

    // Worked like an engineer's job: start, then complete (confirmed first).
    await expect(page.getByText("This job is assigned to you")).toBeVisible();
    await page.getByRole("button", { name: /start work/i }).click();
    await expect(page.getByText(named(`work started on ${ticketNo}`))).toBeVisible();
    await expect(page.getByRole("button", { name: /start work/i })).toHaveCount(0);

    await page.getByRole("button", { name: /mark completed/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(named(`mark ${ticketNo} completed\\?`))).toBeVisible();
    await dialog.getByRole("button", { name: /^mark completed$/i }).click();
    await expect(page.getByText(named(`${ticketNo} marked completed`))).toBeVisible();
    await expect(page.getByRole("button", { name: /mark completed/i })).toHaveCount(0);
    await expect(
      page.locator('[data-slot="badge"]').filter({ hasText: /^Completed$/ }).first(),
    ).toBeVisible();
    // Nothing on the page is wider than the phone.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
