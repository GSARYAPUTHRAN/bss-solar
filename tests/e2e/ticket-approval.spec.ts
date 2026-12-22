import { test, expect, type Browser, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage, type Account } from "./support/accounts";
import { expectFlash, flashToast } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * A coordinator only asks for a service visit; a supervisor or the office
 * approves or rejects it (2026-12-26). On a 360px phone: Rahul sends a request,
 * the supervisor approves it from "Needs approval" with an engineer, and the
 * engineer sees the job; another is rejected, and Rahul reads why. Then the
 * office approves one from the list on a PC.
 *
 * Set TICKET_APPROVAL_SHOTS to a folder to keep a picture of each screen.
 */
const ANAND_PROJECT_ID = "20000000-0000-0000-0000-000000000001";
const PHONE = { width: 360, height: 740 };
const TICKET_NO = /BSS-\d+-\d+/;

async function shot(page: Page, name: string, fullPage = true) {
  const dir = process.env.TICKET_APPROVAL_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage, animations: "disabled" });
}

async function phone(browser: Browser, account: Account): Promise<Page> {
  const page = await signedInPage(browser, account);
  await page.setViewportSize(PHONE);
  return page;
}

/** Send a request for Anand Kumar's plant; its ticket number. */
async function sendRequest(page: Page, complaint: string): Promise<string> {
  await page.goto(`/tickets/new?project_id=${ANAND_PROJECT_ID}`);
  await page.getByLabel(/what is the complaint/i).fill(complaint);
  await page.getByRole("button", { name: "Send request" }).click();
  await expectFlash(page, /Request sent\. A supervisor will approve it/);
  const heading = await page.getByRole("heading", { name: TICKET_NO }).first().textContent();
  return heading!.match(TICKET_NO)![0];
}

const card = (page: Page, ticketNo: string) =>
  page
    .getByRole("region", { name: /needs approval/i })
    .getByRole("article", { name: new RegExp(ticketNo) });

test("on a phone: a request is approved with an engineer, who then sees the job; another is rejected with a reason", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const rahul = await phone(browser, ACCOUNTS.rahul);
  const supervisor = await phone(browser, ACCOUNTS.supervisor);
  const engineer = await phone(browser, ACCOUNTS.engineer);
  const run = Date.now();
  let approved = "";
  let rejected = "";

  await test.step("the coordinator sends a request, which says it waits for approval", async () => {
    await rahul.goto(`/tickets/new?project_id=${ANAND_PROJECT_ID}`);
    await expect(rahul.getByText(/goes to the supervisor for approval first/)).toBeVisible();
    await expectTapTarget(rahul.getByRole("button", { name: "Send request" }), 44);
    await expectNoSidewaysScroll(rahul);
    await shot(rahul, "360-coordinator-form");
    approved = await sendRequest(rahul, `E2E no generation since Monday ${run}`);
    await expect(rahul.getByText("Waiting for approval")).toBeVisible();
    await expect(rahul.getByText("Awaiting approval").first()).toBeVisible();
    await expect(rahul.getByRole("button", { name: /approve|reject/i })).toHaveCount(0);
    await expectNoSidewaysScroll(rahul);
    await expect(flashToast(rahul, /Request sent/)).toHaveCount(0);
    await shot(rahul, "360-coordinator-waiting");
  });

  await test.step("raising another for the same plant links to the one waiting", async () => {
    await rahul.goto(`/tickets/new?project_id=${ANAND_PROJECT_ID}`);
    await expect(rahul.getByText(/already has a request waiting for approval/)).toBeVisible();
    await shot(rahul, "360-coordinator-repeat-warning");
    await rahul.getByRole("link", { name: `View ${approved}` }).click();
    await expect(rahul.getByRole("heading", { name: new RegExp(approved) })).toBeVisible();
    // A warning, not a wall.
    rejected = await sendRequest(rahul, `E2E the app shows a wrong reading ${run}`);
  });

  await test.step("the engineer sees neither", async () => {
    await engineer.goto("/tickets?view=all");
    await expect(engineer.getByRole("heading", { name: "Service Tickets" }).first()).toBeVisible();
    await expect(engineer.getByText(approved)).toHaveCount(0);
    await expect(engineer.getByText(rejected)).toHaveCount(0);
  });

  await test.step("the supervisor approves one from Needs approval, with the engineer", async () => {
    await supervisor.goto("/tickets");
    const request = card(supervisor, approved);
    await expect(request).toContainText(`E2E no generation since Monday ${run}`);
    await expect(request).toContainText(ACCOUNTS.rahul.fullName);
    await expect(request.getByRole("link", { name: /call|\d{5}/i }).first()).toHaveAttribute("href", /^tel:/);
    // The other request for the plant is on the card: a repeat is seen.
    await expect(request).toContainText(rejected);
    const approve = request.getByRole("button", { name: `Approve: ${approved}` });
    await expectTapTarget(approve, 44);
    await expectTapTarget(request.getByRole("button", { name: `Reject: ${approved}` }), 44);
    await expectNoSidewaysScroll(supervisor);
    await shot(supervisor, "360-needs-approval");

    await approve.click();
    const dialog = supervisor.getByRole("dialog");
    await dialog.getByLabel(/who will go/i).click();
    await supervisor.getByRole("option", { name: /anil kumar/i }).click();
    await shot(supervisor, "360-approve-dialog", false);
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    await expectFlash(supervisor, `${approved} approved and assigned to Anil Kumar.`);
    await expect(card(supervisor, approved)).toHaveCount(0);
  });

  await test.step("the engineer sees the job", async () => {
    await engineer.goto("/tickets?view=all");
    await expect(engineer.getByText(approved).first()).toBeVisible();
    await expect(engineer.getByText(rejected)).toHaveCount(0);
  });

  await test.step("the supervisor rejects the other, and must say why", async () => {
    await card(supervisor, rejected).getByRole("button", { name: `Reject: ${rejected}` }).click();
    const dialog = supervisor.getByRole("dialog");
    await dialog.getByRole("button", { name: "Reject request" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/reason/i).fill("I called the client. The reading is correct.");
    await shot(supervisor, "360-reject-dialog", false);
    await dialog.getByRole("button", { name: "Reject request" }).click();
    await expectFlash(supervisor, new RegExp(`${rejected} rejected`));
    await expect(card(supervisor, rejected)).toHaveCount(0);

    // Not among the service jobs; under its own filter.
    await supervisor.goto("/tickets?status=rejected");
    await expect(supervisor.getByText(rejected).first()).toBeVisible();
    await supervisor.goto("/tickets?status=cancelled");
    await expect(supervisor.getByText(rejected)).toHaveCount(0);
  });

  await test.step("the coordinator is told why, in the bell, the list and on the request", async () => {
    await expect(async () => {
      await rahul.goto("/notifications");
      await expect(rahul.getByText(`Service request ${rejected} rejected`)).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    await expect(rahul.getByText(/Reason: I called the client\. The reading is correct\./).first()).toBeVisible();

    await rahul.goto(`/tickets?q=${rejected}`);
    await expect(rahul.getByText("Rejected", { exact: true }).first()).toBeVisible();
    await expect(rahul.getByText("I called the client. The reading is correct.").first()).toBeVisible();
    await expectNoSidewaysScroll(rahul);
    await shot(rahul, "360-coordinator-list");
    await rahul.getByText(rejected).first().click();
    await expect(rahul.getByText("Reason: I called the client. The reading is correct.")).toBeVisible();
    await shot(rahul, "360-coordinator-rejected");
  });

  for (const page of [rahul, supervisor, engineer]) await page.context().close();
});

test("on a PC the office approves one from the list, seeing how many of theirs were rejected before", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);
  const office = await signedInPage(browser, ACCOUNTS.admin);
  await office.setViewportSize({ width: 1440, height: 900 });
  const run = Date.now();
  const first = await sendRequest(rahul, `E2E meter display is blank ${run}`);
  const second = await sendRequest(rahul, `E2E inverter alarm at night ${run}`);
  const third = await sendRequest(rahul, `E2E panel cleaning asked ${run}`);

  await test.step("the dashboard says how many wait", async () => {
    await office.goto("/");
    const tile = office.getByRole("link", { name: /service requests to approve/i });
    await expect(tile).toBeVisible();
    await shot(office, "1440-dashboard");
    await tile.click();
    await expect(office).toHaveURL(/\/tickets\?requests=all$/);
  });

  await test.step("rejects one, and approves another, without leaving the list", async () => {
    await card(office, first).getByRole("button", { name: `Reject: ${first}` }).click();
    await office.getByRole("dialog").getByLabel(/reason/i).fill("Not a service job.");
    await office.getByRole("dialog").getByRole("button", { name: "Reject request" }).click();
    await expect(card(office, first)).toHaveCount(0);

    await expect(card(office, second)).toContainText(/earlier requests? by Rahul Menon (was|were) rejected/);
    await expectNoSidewaysScroll(office);
    await shot(office, "1440-needs-approval");
    await card(office, second).getByRole("button", { name: `Approve: ${second}` }).click();
    await office.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await expectFlash(office, new RegExp(`${second} approved`));
    await expect(card(office, second)).toHaveCount(0);
    await expect(office).toHaveURL(/\/tickets\?requests=all$/);
    // It is an ordinary ticket in the table below now.
    await expect(office.getByRole("row").filter({ hasText: second })).toContainText("Open");
  });

  await test.step("someone else decides one first: the reason typed stays, and says so", async () => {
    await card(office, third).getByRole("button", { name: `Reject: ${third}` }).click();
    const dialog = office.getByRole("dialog");
    await dialog.getByLabel(/reason/i).fill("Asked twice.");

    const supervisor = await signedInPage(browser, ACCOUNTS.supervisor);
    await supervisor.goto("/tickets");
    await card(supervisor, third).getByRole("button", { name: `Approve: ${third}` }).click();
    await supervisor.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await expectFlash(supervisor, new RegExp(`${third} approved`));
    await supervisor.context().close();

    await dialog.getByRole("button", { name: "Reject request" }).click();
    await expect(dialog.getByText(/already approved by/)).toBeVisible();
    await expect(dialog.getByLabel(/reason/i)).toHaveValue("Asked twice.");
  });

  await test.step("a rejected one can be approved after all, from its page", async () => {
    await office.goto(`/tickets?q=${first}`);
    await office.getByRole("row").filter({ hasText: first }).click();
    await expect(office.getByText("Reason: Not a service job.")).toBeVisible();
    await shot(office, "1440-rejected-detail");
    await office.getByRole("button", { name: /^approve after all/i }).click();
    await office.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click();
    await expectFlash(office, new RegExp(`${first} approved`));
    await expect(office.getByRole("link", { name: /^edit service sheet$/i })).toBeVisible();
  });

  await rahul.context().close();
  await office.context().close();
});
