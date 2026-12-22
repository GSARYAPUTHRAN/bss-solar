import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage } from "./support/accounts";
import { expectFlash } from "./support/flash";

/**
 * Coordinators in the Service section (2026-12-17): they follow every ticket
 * of their own clients (no charges), and ask for a visit to one — a request
 * the service desk (the office and the supervisor) is told of, approves
 * (2026-12-26) and then assigns; the coordinator is told of the desk's moves.
 * The rest of approving and rejecting is ticket-approval.spec.ts.
 *
 * Seed (supabase/seed.sql): Rahul's clients hold BSS-2606-1001 (Anand Kumar) and
 * BSS-2606-1003 (Mary Jose); BSS-2606-1002 is Arun's client's and BSS-2606-1004
 * Sneha's. Each run raises a ticket of its own on Anand Kumar's project.
 */

/** Anand Kumar's project (Rahul's) in the seed. */
const ANAND_PROJECT_ID = "20000000-0000-0000-0000-000000000001";
const TICKET_NO = /BSS-\d+-\d+/;

const ticketRow = (page: Page, ticketNo: string) =>
  page.getByRole("row").filter({ hasText: ticketNo });

/** The value of one of the ticket page's read-only fields ("Engineer", "Client"…). */
const field = (page: Page, label: string) =>
  page.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");

/**
 * Open the bell and wait for an alert titled `title` — the notification is
 * written as the action finishes, so the page is reloaded until it is in. The
 * panel is left open with the alert in it.
 */
async function openBellAlert(page: Page, title: RegExp) {
  const alert = page.getByRole("dialog").getByRole("button", { name: title });
  await expect(async () => {
    await page.reload();
    await page.getByRole("button", { name: /^notifications, \d+ unread$/i }).click();
    await expect(alert).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  return alert;
}

test("a coordinator sees only their clients' tickets, raises one, and the service desk is told", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);

  await test.step("Service Tickets is in their navigation, with their clients' tickets only", async () => {
    await rahul.locator("aside").getByRole("link", { name: "Service Tickets" }).click();
    await expect(rahul).toHaveURL(/\/tickets/);
    await expect(rahul.getByRole("heading", { name: "Service Tickets", exact: true })).toBeVisible();

    await rahul.goto("/tickets?q=BSS-2606-100");
    await expect(ticketRow(rahul, "BSS-2606-1001")).toBeVisible();
    await expect(ticketRow(rahul, "BSS-2606-1003")).toBeVisible();
    await expect(ticketRow(rahul, "BSS-2606-1002")).toHaveCount(0);
    await expect(ticketRow(rahul, "BSS-2606-1004")).toHaveCount(0);
    // Each with its age, but no charges and none of the desk's filters.
    await expect(rahul.getByRole("columnheader", { name: /^(sort by )?age$/i })).toBeVisible();
    await expect(rahul.getByRole("columnheader", { name: /^(sort by )?total$/i })).toHaveCount(0);
    await expect(rahul.getByRole("combobox", { name: "Engineer", exact: true })).toHaveCount(0);
    await expect(rahul.getByRole("combobox", { name: "Panel brand", exact: true })).toHaveCount(0);
  });

  let ticketNo = "";
  await test.step("they raise one from the client's project: it waits for approval, and nobody is on it", async () => {
    await rahul.goto(`/projects/${ANAND_PROJECT_ID}`);
    await rahul.getByRole("link", { name: /^raise a ticket$/i }).click();
    await expect(rahul).toHaveURL(new RegExp(`/tickets/new\\?project_id=${ANAND_PROJECT_ID}`));
    await expect(rahul.getByRole("heading", { name: /raise a service ticket/i })).toBeVisible();
    // A request carries the client, the kind of visit and what is wrong — no engineer or date.
    await expect(rahul.getByLabel(/service engineer/i)).toHaveCount(0);
    await expect(rahul.getByLabel(/visit date/i)).toHaveCount(0);
    await rahul
      .getByLabel(/what is the complaint/i)
      .fill(`E2E inverter shows a grid fault ${Date.now()}`);
    await rahul.getByRole("button", { name: /^send request$/i }).click();
    await expectFlash(rahul, /Request sent\. A supervisor will approve it/);

    const heading = await rahul.getByRole("heading", { name: TICKET_NO }).first().textContent();
    ticketNo = heading?.match(TICKET_NO)?.[0] ?? "";
    if (!ticketNo) throw new Error(`No ticket number in the heading "${heading}"`);
    await expect(field(rahul, "Client")).toHaveText("Anand Kumar");
    await expect(field(rahul, "Engineer")).toHaveText("No engineer yet");
    await expect(
      rahul.locator('[data-slot="badge"]').filter({ hasText: /^Awaiting approval$/ }).first(),
    ).toBeVisible();
    await expect(field(rahul, "Raised")).toContainText(ACCOUNTS.rahul.fullName);
    // Read-only: the desk runs it.
    await expect(rahul.getByRole("link", { name: /^edit service sheet$/i })).toHaveCount(0);
    await expect(rahul.getByRole("button", { name: /delete ticket/i })).toHaveCount(0);
    await expect(rahul.getByRole("button", { name: /start work|mark completed/i })).toHaveCount(0);

    // It is in their list.
    await rahul.goto(`/tickets?q=${ticketNo}`);
    await expect(ticketRow(rahul, ticketNo)).toContainText("Anand Kumar");
    await expect(ticketRow(rahul, ticketNo)).toContainText("Awaiting approval");
  });

  await test.step("the supervisor's bell has it; they approve it, then assign an engineer", async () => {
    const supervisor = await signedInPage(browser, ACCOUNTS.supervisor);
    const alert = await openBellAlert(supervisor, new RegExp(`service request ${ticketNo} needs approval`, "i"));
    await alert.click();
    await expect(supervisor.getByRole("heading", { name: new RegExp(ticketNo) })).toBeVisible();

    // Nothing to edit until it is approved.
    await expect(supervisor.getByRole("link", { name: /^edit service sheet$/i })).toHaveCount(0);
    await supervisor.getByRole("button", { name: `Approve: ${ticketNo}` }).click();
    await supervisor.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await expectFlash(supervisor, new RegExp(`${ticketNo} approved`));

    await supervisor.getByRole("link", { name: /^edit service sheet$/i }).click();
    await supervisor.getByLabel(/service engineer/i).click();
    await supervisor.getByRole("option", { name: /anil kumar/i }).click();
    await supervisor.getByRole("button", { name: /save service sheet/i }).click();
    await expectFlash(supervisor, "Service sheet saved.");
    await expect(field(supervisor, "Engineer")).toHaveText("Anil Kumar");
    await supervisor.context().close();
  });

  await test.step("the office's bell has it too", async () => {
    const office = await signedInPage(browser, ACCOUNTS.admin);
    await openBellAlert(office, new RegExp(`service request ${ticketNo} needs approval`, "i"));
    await office.context().close();
  });

  await test.step("the coordinator is told who is coming", async () => {
    await openBellAlert(rahul, new RegExp(`${ticketNo} assigned to Anil Kumar`, "i"));
    await rahul.goto(`/tickets?q=${ticketNo}`);
    await expect(ticketRow(rahul, ticketNo)).toContainText("Anil Kumar");
  });
  await rahul.context().close();
});

test("a coordinator cannot raise a ticket for another coordinator's client", async ({ browser }) => {
  // Rajesh Babu is Sneha's client: Rahul's picker does not offer him.
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);
  await rahul.goto("/tickets/new");
  await rahul.getByRole("combobox", { name: /project \/ site/i }).click();
  await expect(rahul.getByRole("option", { name: /anand kumar/i })).toBeVisible();
  await expect(rahul.getByRole("option", { name: /rajesh babu/i })).toHaveCount(0);
  await rahul.context().close();
});

test("the client picker opens on a slow computer, clicked as soon as the page is there", async ({
  browser,
}) => {
  // The page starts in the phone layout and moves to the desktop one: a click
  // made meanwhile used to be lost (GitHub's runner is slow enough to show it).
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);
  const cdp = await rahul.context().newCDPSession(rahul);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await rahul.goto("/tickets/new", { waitUntil: "commit" });
  await rahul.getByRole("combobox", { name: /project \/ site/i }).click();
  await expect(rahul.getByRole("option", { name: /anand kumar/i })).toBeVisible();
  await rahul.context().close();
});
