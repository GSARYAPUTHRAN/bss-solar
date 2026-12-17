import { test, expect, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, signIn, signedInPage } from "./support/accounts";
import { expectFlash } from "./support/flash";

/**
 * Service, as customers call it in (2026-12-18): by their KSEB consumer number,
 * however they read it out, and often for a plant BSS never installed.
 *
 *   - Every list finds a client by consumer number typed with or without its
 *     spaces and dashes — the desk's and a coordinator's alike.
 *   - The desk raises a ticket for a plant that is not on record by recording
 *     it from the ticket form's site picker; it is then listed under Projects →
 *     Service-only plants with its ticket.
 *   - The engineer on its next visit has everything on the ticket: the brands,
 *     the map pin and the earlier visits — and records a brand nobody had.
 *
 * Seed (supabase/seed.sql): Anand Kumar (Rahul's client) has consumer number
 * 1156789012345; the service-only plant Babu Raj is stored as "11456 7890-1234"
 * and has tickets BSS-2606-1006 and BSS-2606-1007. The seed is only read: the
 * plant and its tickets in the second part are this run's own (a stamped name
 * and consumer number), so the file runs again on the same database.
 */

const ANAND = { client: "Anand Kumar", consumer: "1156789012345" };
const BABU_RAJ = { client: "Babu Raj", tickets: ["BSS-2606-1006", "BSS-2606-1007"] };
const TICKET_NO = /BSS-\d+-\d+/;
/** Brands already on record, so the run adds no new spelling to the suggestions. */
const PANEL = "Demo Panels B";
const INVERTER = "Demo Inverters Y";

/** An IST calendar date `days` after today, as the date inputs expect it. */
function istDaysFromNow(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}

const rowWith = (page: Page, text: string) => page.getByRole("row").filter({ hasText: text });

/** The value of one of a page's read-only fields ("Client", "Panel brand"…). */
const field = (scope: Page | Locator, label: string) =>
  scope.locator("dt", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::dd");

/** A section card by its title. */
function card(page: Page, title: string): Locator {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.locator('[data-slot="card-title"]', { hasText: new RegExp(`^${title}$`) }) });
}

/** Type into a list's search box and wait for the server to answer for it. */
async function search(page: Page, typed: string): Promise<void> {
  await page.getByLabel("Search", { exact: true }).fill(typed);
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(page.getByLabel("Search", { exact: true })).toHaveValue(typed);
}

/** The ticket number in the page's heading. */
async function headingTicketNo(page: Page): Promise<string> {
  const heading = await page.getByRole("heading", { name: TICKET_NO }).first().textContent();
  const ticketNo = heading?.match(TICKET_NO)?.[0];
  if (!ticketNo) throw new Error(`No ticket number in the heading "${heading}"`);
  return ticketNo;
}

test.describe("search by consumer number", () => {
  test("the desk finds the BSS project and the service-only plant however the number is typed", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, ACCOUNTS.admin);

    await test.step("a BSS project, typed with spaces and a dash", async () => {
      await page.goto("/projects?view=list");
      await search(page, "1156 7890-12345");
      await expect(rowWith(page, ANAND.client)).toBeVisible();
      await expect(rowWith(page, "Mary Jose")).toHaveCount(0);
    });

    await test.step("the projects board, across every status", async () => {
      await page.goto("/projects");
      await page.getByRole("searchbox", { name: "Search projects" }).fill("11567 89012 345");
      await expect(page.getByText("1 match across all statuses")).toBeVisible();
      await expect(page.getByText(ANAND.client).first()).toBeVisible();
    });

    await test.step("a service-only plant stored with spaces and a dash, typed without", async () => {
      await page.goto("/projects/service-plants");
      await search(page, "1145678901234");
      await expect(rowWith(page, BABU_RAJ.client)).toBeVisible();
      await expect(rowWith(page, "Mohammed Rafi")).toHaveCount(0);
    });

    await test.step("the plant's tickets, typed another way again", async () => {
      await page.goto("/tickets");
      await search(page, "11456-78901234");
      for (const ticketNo of BABU_RAJ.tickets) await expect(rowWith(page, ticketNo)).toBeVisible();
      // Those two and nothing else.
      await expect(page.getByRole("row").filter({ hasText: TICKET_NO })).toHaveCount(
        BABU_RAJ.tickets.length,
      );
    });
  });

  test("a coordinator finds their client by consumer number, and never a plant that is not theirs", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await signIn(page, ACCOUNTS.rahul);

    await page.goto("/work-orders");
    await search(page, "1156-7890-12345");
    await expect(rowWith(page, ANAND.client)).toBeVisible();
    await expect(rowWith(page, "Mary Jose")).toHaveCount(0);

    await page.goto("/tickets");
    await search(page, "11567 890 12345");
    await expect(rowWith(page, ANAND.client).first()).toBeVisible();
    await expect(rowWith(page, "Mary Jose")).toHaveCount(0);

    // Babu Raj's plant is the service desk's, not a coordinator's.
    await search(page, "1145678901234");
    await expect(page.getByText("No tickets match “1145678901234”")).toBeVisible();
  });
});

test.describe.serial("a plant BSS did not install", () => {
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const digits = String(Date.now()).slice(-8);
  /** A fresh 13-digit consumer number, as the caller reads it out. */
  const consumerTyped = `11990 ${digits.slice(0, 4)}-${digits.slice(4)}`;
  const client = `E2E Plant ${token}`;
  const installer = `E2E Installers ${token}`;
  const mapLink = `https://maps.google.com/?q=9.49${digits.slice(0, 2)},76.33${digits.slice(2, 4)}`;
  const firstComplaint = `E2E first visit ${token}`;
  let plantPath = "";
  let firstTicketNo = "";

  test("the desk raises a ticket for it by recording it from the site picker, and finds it under Projects", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signIn(page, ACCOUNTS.admin);

    await test.step("the number is on no list, so the desk raises a ticket for it", async () => {
      await page.goto("/tickets");
      await search(page, consumerTyped);
      await expect(page.getByText(`No tickets match “${consumerTyped}”`)).toBeVisible();
      await page.getByRole("link", { name: `Raise a ticket for “${consumerTyped}”` }).click();
      await expect(page).toHaveURL(/\/tickets\/new\?q=/);
      await expect(page.getByText(`No client or plant on the list matches “${consumerTyped}”.`)).toBeVisible();
    });

    await test.step("the picker searches with it, and offers to record the plant", async () => {
      await page.getByRole("combobox", { name: /project \/ site/i }).click();
      const picker = page.getByRole("dialog");
      await expect(picker.getByRole("searchbox", { name: "Search clients and plants" })).toHaveValue(
        consumerTyped,
      );
      await expect(picker.getByText(`No client or plant matches “${consumerTyped}”.`)).toBeVisible();
      await picker.getByRole("button", { name: "Plant not installed by BSS — record it" }).click();
      await expect(page.getByRole("combobox", { name: /project \/ site/i })).toHaveText(
        /new plant — its details are below/i,
      );
    });

    await test.step("its details and the visit go in one form", async () => {
      const plant = page.getByRole("group", { name: "Plant not installed by BSS" });
      // Started with what was searched for.
      await expect(plant.getByLabel("KSEB consumer number")).toHaveValue(consumerTyped);
      await plant.getByLabel("Client name").fill(client);
      await plant.getByLabel("Address").fill("Near the boat jetty, Alappuzha, Kerala");
      await plant.getByLabel("Google Maps link").fill(mapLink);
      await plant.getByLabel("Capacity").fill("4kW");
      await plant.getByLabel("Panel brand").fill(PANEL);
      // The inverter brand is left for the engineer to read off the label.
      await plant.getByRole("radio", { name: "Another installer" }).check();
      await plant.getByLabel("Installer's name").fill(installer);

      // A plant BSS did not install is an ad-hoc visit unless told otherwise.
      await expect(page.getByRole("combobox", { name: "Ticket type" })).toHaveText(/ad-hoc/i);
      await page.getByLabel(/scheduled date/i).fill(istDaysFromNow(2));
      await page.getByLabel(/service engineer/i).click();
      await page.getByRole("option", { name: /anil kumar/i }).click();
      await page.getByLabel(/nature of complaint/i).fill(firstComplaint);
      await page.getByRole("button", { name: /create ticket/i }).click();
      await expectFlash(page, "Plant recorded, and the ticket created and assigned.");
    });

    await test.step("the ticket is the plant's", async () => {
      firstTicketNo = await headingTicketNo(page);
      const site = card(page, "Site");
      await expect(site.getByText("Service-only plant", { exact: true })).toBeVisible();
      await expect(site.getByText(`Installed by ${installer}`, { exact: true })).toBeVisible();
      await expect(field(site, "Client")).toHaveText(client);
      await expect(field(site, "Consumer no.")).toHaveText(consumerTyped);
      await expect(field(site, "Panel brand")).toHaveText(PANEL);
      await expect(page.getByRole("link", { name: /open plant/i })).toBeVisible();
    });

    await test.step("Projects → Service-only plants lists it with its open ticket", async () => {
      await page.goto("/projects");
      await page
        .getByRole("navigation", { name: "Projects section" })
        .getByRole("link", { name: "Service-only plants" })
        .click();
      await expect(page).toHaveURL(/\/projects\/service-plants(\?|$)/);
      await expect(page.getByRole("heading", { name: "Service-only plants", exact: true })).toBeVisible();
      await search(page, token);
      const row = rowWith(page, client);
      await expect(row).toBeVisible();
      await expect(row).toContainText("1 open");
      await expect(row).toContainText(installer);

      await row.click();
      await expect(page).toHaveURL(/\/projects\/service-plants\/[0-9a-f-]{36}$/);
      plantPath = new URL(page.url()).pathname;
      await expect(page.getByRole("heading", { name: client })).toBeVisible();
      await expect(card(page, "Service tickets and history")).toContainText(firstTicketNo);
      await expect(card(page, "Service tickets and history")).toContainText(firstComplaint);
    });
  });

  test("the engineer on the next visit sees its brands, map pin and earlier visit, and records the missing brand", async ({
    browser,
    page,
  }) => {
    test.setTimeout(120_000);
    expect(plantPath, "the plant recorded by the test before").not.toBe("");

    // The desk raises the next visit from the plant's page.
    await signIn(page, ACCOUNTS.supervisor);
    await page.goto(plantPath);
    await page.getByRole("link", { name: "Raise a ticket" }).first().click();
    await expect(page).toHaveURL(/\/tickets\/new\?service_plant_id=/);
    await expect(page.getByRole("combobox", { name: /project \/ site/i })).toHaveText(
      new RegExp(`${client} — 4kW`),
    );
    await page.getByLabel(/scheduled date/i).fill(istDaysFromNow(3));
    await page.getByLabel(/service engineer/i).click();
    await page.getByRole("option", { name: /anil kumar/i }).click();
    await page.getByLabel(/nature of complaint/i).fill(`E2E second visit ${token}`);
    await page.getByRole("button", { name: /create ticket/i }).click();
    await expectFlash(page, "Ticket created and assigned.");
    const ticketPath = new URL(page.url()).pathname;
    const ticketNo = await headingTicketNo(page);

    // Anil, on his phone.
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const engineer = await context.newPage();
      await signIn(engineer, ACCOUNTS.engineer);

      await test.step("his worklist card says what the plant is", async () => {
        await engineer.goto(`/tickets?q=${ticketNo}`);
        const job = engineer.getByRole("main").getByRole("listitem").filter({ hasText: ticketNo });
        await expect(job).toContainText(PANEL);
        await expect(job).toContainText(installer);
      });

      await engineer.goto(ticketPath);
      await expect(engineer.getByRole("heading", { name: ticketNo })).toBeVisible();
      const site = card(engineer, "Site");

      await test.step("the site: who installed it, its brands and where it is", async () => {
        await expect(site.getByText("Service-only plant", { exact: true })).toBeVisible();
        await expect(site.getByText(`Installed by ${installer}`, { exact: true })).toBeVisible();
        await expect(field(site, "Client")).toHaveText(client);
        await expect(field(site, "System")).toHaveText("4kW");
        await expect(field(site, "Panel brand")).toHaveText(PANEL);
        await expect(field(site, "Inverter brand")).toHaveText("Not recorded");
        // The saved pin, not a search for the address.
        await expect(engineer.getByRole("link", { name: /in google maps/i })).toHaveAttribute(
          "href",
          mapLink,
        );
      });

      await test.step("the visit before this one, without its charges", async () => {
        const visits = card(engineer, "Previous visits");
        await expect(visits).toContainText(firstTicketNo);
        await expect(visits).toContainText(firstComplaint);
        await expect(visits).toContainText("Anil Kumar");
        // Text, not a link: an engineer opens only their own tickets.
        await expect(visits.getByRole("link")).toHaveCount(0);
        await expect(visits).not.toContainText("₹");
      });

      await test.step("he records the inverter brand off its label", async () => {
        await site.getByRole("button", { name: "Inverter brand not recorded — add it" }).click();
        const form = engineer.getByRole("form", { name: "Record the plant's brands" });
        // Only the missing brand is asked for.
        await expect(form.getByLabel("Panel brand")).toHaveCount(0);
        await form.getByLabel("Inverter brand").fill(INVERTER);
        await form.getByRole("button", { name: "Save brands" }).click();
        await expectFlash(engineer, "Brands recorded.");
        await expect(field(site, "Inverter brand")).toHaveText(INVERTER);
        await expect(field(site, "Panel brand")).toHaveText(PANEL);
        await expect(site.getByRole("button", { name: /not recorded — add/i })).toHaveCount(0);
      });
    } finally {
      await context.close();
    }

    // The plant itself now has it, for every later visit.
    await page.goto(plantPath);
    await expect(field(page, "Inverter brand")).toHaveText(INVERTER);
    const desk = await signedInPage(browser, ACCOUNTS.admin);
    await desk.goto(`/tickets?q=${encodeURIComponent(token)}`);
    await expect(rowWith(desk, ticketNo)).toBeVisible();
    await desk.context().close();
  });
});
