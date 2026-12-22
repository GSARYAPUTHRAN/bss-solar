import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * The supervisor's day on a 360px phone: find the open tickets nobody holds in
 * one tap, put an engineer on one from its page, find their own jobs, and fill
 * the service sheet without losing it to a refusal or a dropped connection.
 * The tests raise their own tickets.
 *
 * Set TICKET_DESK_SHOTS to a folder to keep a picture of each screen.
 */
const PHONE = { width: 360, height: 740 };
const ANAND_PROJECT_ID = "20000000-0000-0000-0000-000000000001";
const RAJESH_PROJECT_ID = "20000000-0000-0000-0000-000000000007";
const TICKET_NO = /BSS-\d+-\d+/;

async function shot(page: Page, name: string, fullPage = true) {
  const dir = process.env.TICKET_DESK_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage, animations: "disabled" });
}

/** The same screen as the office sees it on a PC. */
async function pcShot(page: Page, name: string) {
  if (!process.env.TICKET_DESK_SHOTS) return;
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, name);
  await page.setViewportSize(PHONE);
}

async function ticketNoOf(page: Page): Promise<string> {
  const heading = await page.getByRole("heading", { name: TICKET_NO }).first().textContent();
  return heading!.match(TICKET_NO)![0];
}

async function supervisorOnPhone(browser: Browser): Promise<Page> {
  const page = await signedInPage(browser, ACCOUNTS.supervisor);
  await page.setViewportSize(PHONE);
  return page;
}

const row = (page: Page, ticketNo: string) => page.getByRole("row").filter({ hasText: ticketNo });
const field = (page: Page, label: string) =>
  page.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");

/** Raised by the desk for Rajesh Babu, held by `engineer`. */
async function raise(page: Page, engineer: RegExp, complaint: string): Promise<string> {
  await page.goto(`/tickets/new?project_id=${RAJESH_PROJECT_ID}`);
  await page.getByLabel(/service engineer/i).click();
  await page.getByRole("option", { name: engineer }).click();
  await page.getByLabel(/^complaint/i).fill(complaint);
  await shot(page, "360-new-ticket");
  await page.getByRole("button", { name: /create ticket/i }).click();
  await expectFlash(page, "Ticket created and assigned.");
  return ticketNoOf(page);
}

test("an unassigned ticket is found in one tap and assigned from its page", async ({ browser }) => {
  test.setTimeout(120_000);
  // The way a ticket comes to have nobody: a request approved with "Decide later".
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);
  await rahul.goto(`/tickets/new?project_id=${ANAND_PROJECT_ID}`);
  await rahul.getByLabel(/what is the complaint/i).fill(`E2E nobody on it ${Date.now()}`);
  await rahul.getByRole("button", { name: "Send request" }).click();
  await expectFlash(rahul, /Request sent/);
  const ticketNo = await ticketNoOf(rahul);
  await rahul.context().close();

  const page = await supervisorOnPhone(browser);
  await page.goto("/tickets?requests=all");
  await page.getByRole("button", { name: `Approve: ${ticketNo}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
  await expectFlash(page, new RegExp(`${ticketNo} approved`));

  await page.goto("/tickets");
  const unassigned = page.getByRole("button", { name: "Unassigned", exact: true });
  await expect(unassigned).toHaveAttribute("aria-pressed", "false");
  await expectTapTarget(unassigned, 44);
  await shot(page, "360-list");
  await pcShot(page, "1440-list");
  await unassigned.click();
  await expect(page).toHaveURL(/engineer=unassigned/);
  await expect(unassigned).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, ticketNo)).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: /Completed|Cancelled|Closed in/ })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await shot(page, "360-list-unassigned");

  await row(page, ticketNo).click();
  await expect(field(page, "Engineer")).toHaveText("Unassigned");
  await expectNoSidewaysScroll(page);
  await shot(page, "360-ticket");
  await pcShot(page, "1440-ticket");

  // The header keeps the sheet; the rest is under More.
  await expect(page.getByRole("link", { name: "Edit service sheet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Move to another site" })).toBeHidden();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expectTapTarget(page.getByRole("menuitem", { name: "Move to another site" }), 44);
  await shot(page, "360-ticket-more", false);
  await page.keyboard.press("Escape");

  const open = page.getByRole("button", { name: "Assign engineer" });
  await expectTapTarget(open, 44);
  await open.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/service engineer/i).click();
  await page.getByRole("option", { name: /anil kumar/i }).click();
  await dialog.getByLabel(/visit date/i).fill("2027-01-04");
  await shot(page, "360-assign-dialog", false);

  // No signal: said in the dialog, the choice kept; then it goes through.
  await page.context().setOffline(true);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(/couldn't reach the server/i);
  await expect(dialog.getByLabel(/service engineer/i)).toContainText("Anil Kumar");
  await expect(dialog.getByLabel(/visit date/i)).toHaveValue("2027-01-04");
  await page.context().setOffline(false);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expectFlash(page, `${ticketNo} assigned to Anil Kumar.`);
  await expect(dialog).toHaveCount(0);
  await expect(field(page, "Engineer")).toHaveText("Anil Kumar");
  await expect(field(page, "Visit date")).toHaveText("04 Jan 2027");
  await expect(page.getByRole("button", { name: "Change engineer or date" })).toBeVisible();

  await page.goto("/tickets?engineer=unassigned");
  await expect(page.getByRole("button", { name: "Unassigned", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, ticketNo)).toHaveCount(0);
  await page.context().close();
});

test("a supervisor finds their own job in one tap", async ({ browser }) => {
  const page = await supervisorOnPhone(browser);
  const mine = await raise(page, /shyam prakash/i, `E2E mine ${Date.now()}`);
  const other = await raise(page, /vineeth nair/i, `E2E not mine ${Date.now()}`);
  await page.goto("/tickets");
  const toggle = page.getByRole("button", { name: "Assigned to me", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/engineer=[0-9a-f-]{36}/);
  await expect(row(page, mine)).toBeVisible();
  await expect(row(page, other)).toHaveCount(0);
  await shot(page, "360-list-mine");
  // A second tap shows everyone's again.
  await toggle.click();
  await expect(page).not.toHaveURL(/engineer=/);
  await expect(row(page, other)).toBeVisible();
  await page.context().close();
});

test("a refused or dropped service sheet keeps what was typed", async ({ browser }) => {
  test.setTimeout(90_000);
  const page = await supervisorOnPhone(browser);
  const ticketNo = await raise(page, /vineeth nair/i, `E2E sheet ${Date.now()}`);
  await page.getByRole("link", { name: "Edit service sheet" }).click();
  await expect(page.getByRole("heading", { name: `Service sheet — ${ticketNo}` })).toBeVisible();

  const volts = page.getByLabel("String 1 voltage (V)");
  await expect(volts).toHaveAttribute("inputmode", "decimal");
  await volts.fill("231.5");
  await page.getByLabel("MPPT 1 In volt").fill("310");
  await page.getByLabel("Defects found").fill("Loose MC4 connector");
  await page.getByLabel("Service charge").fill("750");
  await expect(page.getByRole("status", { name: "Total charges" })).toContainText("750");
  await expectNoSidewaysScroll(page);
  await shot(page, "360-service-sheet");
  await pcShot(page, "1440-service-sheet");

  const expectKept = async () => {
    await expect(volts).toHaveValue("231.5");
    await expect(page.getByLabel("MPPT 1 In volt")).toHaveValue("310");
    await expect(page.getByLabel("Defects found")).toHaveValue("Loose MC4 connector");
    await expect(page.getByLabel("Service charge")).toHaveValue("750");
    await expect(page.getByLabel(/service engineer/i)).toContainText("Vineeth Nair");
  };
  const save = page.getByRole("button", { name: "Save service sheet" });
  const alert = page.getByRole("alert").filter({ hasText: /\S/ });

  // The connection drops.
  await page.context().setOffline(true);
  await save.click();
  await expect(alert).toContainText(/couldn't reach the server/i);
  await expect(alert).toBeInViewport();
  await expectKept();
  await page.context().setOffline(false);

  // The server refuses: the engineer posted cannot hold tickets.
  await page.locator('select[name="assigned_to"]').evaluate((el) => {
    const select = el as HTMLSelectElement;
    select.selectedOptions[0].value = "00000000-0000-0000-0000-000000000000";
  });
  await save.click();
  await expect(alert).toContainText(/can only be assigned to a service engineer or a supervisor/i);
  await expect(alert).toBeInViewport();
  await expectKept();
  await shot(page, "360-service-sheet-refused", false);

  // Put right, it saves once, with everything typed. (Completed: Vineeth's list is left as it was.)
  await page.getByLabel(/service engineer/i).click();
  await page.getByRole("option", { name: /anil kumar/i }).click();
  await page.getByRole("combobox", { name: "Status", exact: true }).click();
  await page.getByRole("option", { name: "Completed", exact: true }).click();
  await save.click();
  await expectFlash(page, "Service sheet saved.");
  await expect(field(page, "Defects found")).toHaveText("Loose MC4 connector");
  await expect(field(page, "Engineer")).toHaveText("Anil Kumar");
  await expect(page.getByRole("cell", { name: "231.5" })).toBeVisible();
  // A closed ticket is put right on its sheet, not reassigned from the page.
  await expect(page.getByRole("button", { name: /change engineer/i })).toHaveCount(0);
  await page.context().close();
});
