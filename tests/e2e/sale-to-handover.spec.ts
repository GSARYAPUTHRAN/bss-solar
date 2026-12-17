import { test, expect, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage } from "./support/accounts";
import { expectFlash } from "./support/flash";
import {
  daysBetween,
  displayDate,
  fillFeasibilityDate,
  istDaysAgo,
  istTodayAsShown,
} from "./support/work-orders";

/**
 * One solar sale from the work order to the customer's documents, the way the
 * team-feedback release (2026-12-17) runs it:
 *   - the coordinator logs it with its KSEB feasibility date (required: KSEB
 *     allows 30 days from it and never renews it), and the order counts down;
 *   - approval starts the project at Material Dispatch, the survey, KSEB
 *     registration and feasibility steps already done; the board shows how long
 *     it has been in its stage;
 *   - commissioning asks for the panel and inverter brands, which Plant
 *     equipment shows and the service desk filters tickets by;
 *   - once paid in full the invoices and certificates are handed over, and the
 *     office is offered a ready-written WhatsApp message for the customer.
 *
 * The tests run in order on one sale the file logs itself (unique to the run),
 * so it needs no fresh database. Everything that counts days is worked out when
 * it is checked, and allows for a page drawn just before midnight IST, so a run
 * across midnight still passes.
 */
test.describe.configure({ mode: "serial" });

const STAMP = Date.now();
const CLIENT = `E2E Handover ${STAMP}`;
/** A Kerala mobile: WhatsApp links go to 91 + its ten digits. */
const PHONE = "+91 98470 12345";
const WHATSAPP_NUMBER = "919847012345";
const PANEL = `E2E Panels ${STAMP}`;
const INVERTER = `E2E Inverters ${STAMP}`;
/** Eight days before the run (fixed once): 22 of KSEB's 30 days left on the day. */
const FEASIBILITY_DATE = istDaysAgo(8);

/**
 * The countdown badge as a page may show it now: the days left to the deadline
 * today, or one more on a page drawn before midnight IST.
 */
function validBadge(): RegExp {
  const left = 30 - daysBetween(FEASIBILITY_DATE, istDaysAgo(0));
  return new RegExp(`Feasibility valid · (${left}|${left + 1}) days left`);
}

/** A project that entered its stage today — or yesterday, when midnight IST came between. */
const STAGE_NOTE_TODAY = /In this stage (since today|for 1 day)/;
const STAGE_CHIP_TODAY = /^(In stage since today|1 day in stage)$/;

/** Shared between the steps: where the sale and its project live. */
const sale = { workOrder: "", project: "" };

/** An IST date `days` from `isoDate` (YYYY-MM-DD). */
function plusDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A section card on the page, by its title. */
function card(page: Page, title: string): Locator {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.locator('[data-slot="card-title"]', { hasText: new RegExp(`^${title}$`) }) });
}

/** The project summary card's value for `label` ("Current stage", "Status"…). */
function summaryRow(page: Page, label: string): Locator {
  return page.locator("dt", { hasText: new RegExp(`^${label}$`, "i") }).locator("xpath=..");
}

/** One step of the project's milestone timeline. */
function milestone(page: Page, label: string): Locator {
  return card(page, "KSEB / ANERT Milestones").getByRole("listitem").filter({ hasText: label });
}

test("a solar sale needs its KSEB feasibility date, and the order counts down from it", async ({
  browser,
}) => {
  const rahul = await signedInPage(browser, ACCOUNTS.rahul);
  await rahul.goto("/work-orders/new");
  await rahul.getByLabel(/client name/i).fill(CLIENT);
  await rahul.getByLabel(/client phone/i).fill(PHONE);
  await rahul.getByLabel(/plant capacity/i).fill("3kW");
  await rahul.getByLabel(/total cost/i).fill("200000");
  await rahul.getByLabel(/advance collected/i).fill("50000");

  // Required for a solar plant, and never later than today.
  const date = rahul.getByLabel(/kseb feasibility date/i);
  await expect(date).toHaveAttribute("required", "");
  await expect(date).toHaveAttribute("max", istTodayAsShown());
  await rahul.getByRole("button", { name: /create work order/i }).click();
  await expect(rahul).toHaveURL(/\/work-orders\/new$/);
  expect(await date.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await expect(rahul.getByLabel(/client name/i)).toHaveValue(CLIENT);

  await fillFeasibilityDate(rahul, FEASIBILITY_DATE);
  await rahul.getByRole("button", { name: /create work order/i }).click();
  await expectFlash(rahul, "Work order created.");

  // The clock runs from the sale, before the office has approved it.
  await rahul.goto(`/work-orders?q=${encodeURIComponent(CLIENT)}`);
  const row = rahul.getByRole("row").filter({ hasText: CLIENT });
  await expect(row).toContainText(validBadge());
  await row.click();
  await expect(rahul.getByRole("heading", { name: CLIENT })).toBeVisible();
  const feasibility = rahul
    .locator("dt", { hasText: /^KSEB feasibility date$/ })
    .locator("xpath=following-sibling::dd");
  await expect(feasibility).toContainText(displayDate(FEASIBILITY_DATE));
  await expect(feasibility).toContainText(`deadline ${displayDate(plusDays(FEASIBILITY_DATE, 30))}`);
  await expect(feasibility).toContainText(validBadge());
  sale.workOrder = new URL(rahul.url()).pathname;
  await rahul.context().close();
});

test("approval starts the project at Material Dispatch with the feasibility steps done, and the board counts its days", async ({
  browser,
}) => {
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto(sale.workOrder);
  await admin.getByRole("button", { name: /approve & create project/i }).click();
  await expectFlash(
    admin,
    `Work order approved — project created. The survey, KSEB registration and feasibility steps are marked done (${displayDate(FEASIBILITY_DATE)}); it starts at material dispatch.`,
  );
  await admin.getByRole("link", { name: /view project/i }).click();
  await expect(admin).toHaveURL(/\/projects\/[^/?#]+/);
  await expect(admin.getByRole("heading", { name: CLIENT })).toBeVisible();
  sale.project = new URL(admin.url()).pathname;

  await expect(summaryRow(admin, "Current stage")).toContainText("Material Dispatch");
  // The three steps before it, done on the feasibility day.
  for (const step of [
    "Site Feasibility Survey",
    "KSEB Portal Registration / PM Surya Ghar",
    "KSEB Feasibility Clearance",
  ]) {
    await expect(milestone(admin, step)).toContainText(`Completed ${displayDate(FEASIBILITY_DATE)}`);
  }
  await expect(milestone(admin, "Material Dispatch")).toContainText(STAGE_NOTE_TODAY);
  // The deadline carries over from the work order.
  await expect(admin.getByText(validBadge()).first()).toBeVisible();

  // The board: a chip with the days in the stage on every live card.
  await admin.goto("/projects");
  const boardCard = admin
    .getByRole("region", { name: "Material Dispatch (Panels & Structure)" })
    .getByRole("link")
    .filter({ hasText: CLIENT });
  await expect(boardCard.getByText(STAGE_CHIP_TODAY)).toBeVisible();
  // A seeded plant that has sat in Structure Fabrication for days says how many.
  await expect(
    admin
      .getByRole("region", { name: "Structure Fabrication" })
      .getByRole("link")
      .filter({ hasText: "Vijay Menon" }),
  ).toContainText(/\d+ days? in stage/);
  await admin.context().close();
});

test("commissioning asks for the panel and inverter brands; Plant equipment shows them and tickets filter by them", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto(sale.project);

  const equipment = card(admin, "Plant equipment");
  await expect(equipment).toContainText("Both are needed before the plant is commissioned.");
  await expect(equipment.getByText("Not recorded")).toHaveCount(2);

  // Work through to the last step.
  for (const next of [
    "Structure Fabrication",
    "Panel Installation",
    "WCR Submitted to KSEB",
    "KSEB Inspection & Bi-directional Meter",
    "Plant Commissioning",
  ]) {
    await admin.getByRole("button", { name: /complete next milestone/i }).click();
    await expect(summaryRow(admin, "Current stage")).toContainText(next);
  }
  await expect(milestone(admin, "Plant Commissioning")).toContainText(
    /record the panel and inverter brands under plant equipment before commissioning/i,
  );

  // Completing it now asks for both brands.
  await admin.getByRole("button", { name: /complete next milestone/i }).click();
  const dialog = admin.getByRole("dialog", { name: "Commission the plant" });
  await expect(dialog).toBeVisible();
  const panel = dialog.getByLabel(/panel brand/i);
  const inverter = dialog.getByLabel(/inverter brand/i);
  await expect(panel).toHaveAttribute("required", "");
  await expect(inverter).toHaveAttribute("required", "");
  // Neither, then only the panel: the form is not sent.
  await dialog.getByRole("button", { name: "Commission plant" }).click();
  expect(await panel.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await panel.fill(PANEL);
  await dialog.getByRole("button", { name: "Commission plant" }).click();
  expect(await inverter.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await expect(dialog).toBeVisible();
  await expect(summaryRow(admin, "Status")).not.toContainText(/commissioned/i);

  await inverter.fill(INVERTER);
  await dialog.getByRole("button", { name: "Commission plant" }).click();
  await expectFlash(admin, "Plant commissioned.");
  await expect(dialog).toBeHidden();
  await expect(summaryRow(admin, "Status")).toContainText(/commissioned/i);
  // The office is offered the news for the customer.
  await expect(admin.getByRole("status", { name: "WhatsApp update" })).toContainText(
    `Let ${CLIENT} know on WhatsApp`,
  );

  // Plant equipment shows both; the documents wait for the money still due.
  await expect(equipment).toContainText(PANEL);
  await expect(equipment).toContainText(INVERTER);
  await expect(equipment.getByText("Not recorded")).toHaveCount(0);
  await expect(card(admin, "Invoices & certificates")).toContainText(
    /waiting for full payment — ₹1,50,000(\.00)? due/i,
  );

  // A service ticket at the plant: the desk finds it by either brand.
  const projectId = sale.project.split("/").at(-1);
  await admin.goto(`/tickets/new?project_id=${projectId}`);
  await admin.getByLabel(/service engineer/i).click();
  await admin.getByRole("option", { name: /anil kumar/i }).click();
  await admin.getByLabel(/nature of complaint/i).fill("E2E inverter trips at noon");
  await admin.getByRole("button", { name: /create ticket/i }).click();
  await expectFlash(admin, "Ticket created and assigned.");
  await expect(admin.locator("dt", { hasText: /^Panel brand$/ }).locator("xpath=following-sibling::dd")).toHaveText(PANEL);
  const heading = await admin.getByRole("heading", { name: /BSS-\d+-\d+/ }).first().textContent();
  const ticketNo = heading?.match(/BSS-\d+-\d+/)?.[0];
  if (!ticketNo) throw new Error(`No ticket number in the heading "${heading}"`);

  const ticketRow = admin.getByRole("row").filter({ hasText: ticketNo });
  const seededRow = admin.getByRole("row").filter({ hasText: "BSS-2606-1001" });
  for (const [filter, brand, param] of [
    ["Panel brand", PANEL, /panel_brand=/],
    ["Inverter brand", INVERTER, /inverter_brand=/],
  ] as const) {
    await admin.goto("/tickets");
    await admin.getByRole("combobox", { name: filter, exact: true }).click();
    await admin.getByRole("option", { name: brand, exact: true }).click();
    await expect(admin).toHaveURL(param);
    await expect(ticketRow).toBeVisible();
    await expect(seededRow).toHaveCount(0);
  }
  await admin.context().close();
});

test("paid in full, the invoices and certificates are handed over and the customer can be told on WhatsApp", async ({
  browser,
}) => {
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto(sale.project);
  const documents = card(admin, "Invoices & certificates");

  // The last ₹1,50,000 comes in.
  await admin.locator("#payments").getByRole("button", { name: /record payment/i }).click();
  const payment = admin.getByRole("dialog");
  await payment.getByLabel(/amount/i).fill("150000");
  await payment.getByLabel(/reference/i).fill(`UTR ${STAMP}`);
  await payment.getByRole("button", { name: /record payment/i }).click();
  await expect(payment).toBeHidden();
  await expect(documents).toContainText("Ready to hand over");

  await documents.getByRole("button", { name: "Mark as handed over" }).click();
  const dialog = admin.getByRole("dialog", { name: /invoices & certificates handed over/i });
  const handedOverOn = dialog.getByLabel(/handed over on/i);
  await expect(handedOverOn).toHaveValue(istTodayAsShown());
  const handedOverDate = await handedOverOn.inputValue();
  await dialog.getByLabel(/note/i).fill("Invoices, warranty cards and the KSEB certificate");
  await dialog.getByRole("button", { name: "Mark handed over" }).click();
  await expectFlash(admin, "Documents marked handed over.");
  await expect(dialog).toBeHidden();
  await expect(documents).toContainText(
    `Handed over on ${displayDate(handedOverDate)} by ${ACCOUNTS.admin.fullName}`,
  );
  await expect(documents).toContainText("Invoices, warranty cards and the KSEB certificate");
  await expect(documents.getByRole("button", { name: /undo/i })).toBeVisible();

  // The nudge: one tap opens the customer's chat with the message typed.
  const nudge = admin.getByRole("status", { name: "WhatsApp update" });
  await expect(nudge).toContainText(`Let ${CLIENT} know on WhatsApp`);
  const send = nudge.getByRole("link", { name: "Send on WhatsApp" });
  await expect(send).toHaveAttribute(
    "href",
    new RegExp(`^https://wa\\.me/${WHATSAPP_NUMBER}\\?text=`),
  );
  await expect(send).toHaveAttribute("target", "_blank");
  const text = new URL((await send.getAttribute("href")) ?? "").searchParams.get("text") ?? "";
  expect(text).toContain(`Dear ${CLIENT},`);
  expect(text).toContain("invoices and certificates");

  // The header's menu offers it too, beside the commissioning news.
  await admin.getByRole("button", { name: "WhatsApp client" }).click();
  const item = admin.getByRole("menuitem", { name: "Documents handed over" });
  await expect(item).toHaveAttribute("href", new RegExp(`^https://wa\\.me/${WHATSAPP_NUMBER}\\?text=`));
  await expect(admin.getByRole("menuitem", { name: "Plant commissioned" })).toBeVisible();
  await admin.keyboard.press("Escape");

  // Dismissed, it goes.
  await nudge.getByRole("link", { name: "Dismiss" }).click();
  await expect(nudge).toHaveCount(0);
  await admin.context().close();
});
