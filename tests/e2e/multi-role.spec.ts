import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { ACCOUNTS, signIn, type Account } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * Several roles per person (2026-12-18). A person may hold Coordinator,
 * Service Engineer and Supervisor together and works in one of them at a time:
 * the header's "Working as …" menu switches, and a link to a page of another
 * role they hold goes through the /switch confirm page, never switching on the
 * link alone. The office gives the roles from the Team page, where Admin is
 * held on its own.
 *
 * Seed (supabase/seed.sql): Faisal Hameed holds Coordinator and Service
 * Engineer and is seeded working as a coordinator. As a coordinator he owns
 * Noushad Ali's sale; as an engineer he holds BSS-2606-1005 (Deepa Pillai,
 * Arun's client). The role he works in belongs to his account, so the test
 * that switches him always switches him back (`finally`), and puts him back
 * first too, should an earlier run have been cut short.
 */

/** Noushad Ali's sale — Faisal's, as a coordinator. */
const NOUSHAD_WORK_ORDER_ID = "10000000-0000-0000-0000-000000000021";
/** Faisal's engineer job, on another coordinator's client. */
const FAISAL_TICKET = "BSS-2606-1005";
const FAISAL_TICKET_ID = "30000000-0000-0000-0000-000000000005";
const PASSWORD = "Roles-Test@2026";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `text` exactly, ignoring case — for accessible names. */
const exactly = (text: string) => new RegExp(`^${escapeRegExp(text)}$`, "i");

/** A fresh, letters-and-digits token: unique per call, safe in the list's search. */
function stamp(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** The header's "Working as <Role>" menu button. */
const switcher = (page: Page, role: string) =>
  page.getByRole("button", { name: `Working as ${role}. Switch role`, exact: true });

/** The links of the side navigation, in order. */
const navLinks = (page: Page) => page.locator("aside").getByRole("link");

/** Switch from the header's menu to another role held, and wait for its toast. */
async function switchFromHeader(page: Page, from: string, to: string): Promise<void> {
  await switcher(page, from).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^${escapeRegExp(to)}`, "i") }).click();
  await expectFlash(page, `Now working as ${to}.`);
  await expect(switcher(page, to)).toBeVisible();
}

/** Sign in without waiting for a particular home: where it lands depends on the role worked in. */
async function signInAnywhere(page: Page, account: Account): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/**
 * Leave Faisal working as a coordinator, as the seed has him, whatever he was
 * left in: through the confirm page, which either switches him or says he
 * already is one.
 */
async function workAsCoordinator(page: Page): Promise<void> {
  await page.goto("/switch?to=coordinator");
  const button = page.getByRole("button", { name: "Switch to Coordinator", exact: true });
  const already = page.getByText("You are already working as Coordinator.");
  await expect(button.or(already)).toBeVisible();
  if (await button.isVisible()) {
    await button.click();
    await expect(page).toHaveURL(/\/work-orders/);
  }
  await expect(switcher(page, "Coordinator")).toBeVisible();
}

/** Faisal back to coordinator, from a session of its own (the test's page may be anywhere). */
async function restoreFaisal(browser: Browser): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signInAnywhere(page, ACCOUNTS.faisal);
    await workAsCoordinator(page);
  } finally {
    await context.close();
  }
}

test("a coordinator who is also an engineer switches between the two from the header", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAnywhere(page, ACCOUNTS.faisal);
    await workAsCoordinator(page);

    await test.step("as a coordinator: the sales menu, and none of his engineer jobs", async () => {
      await page.goto("/work-orders");
      await expect(page.getByRole("heading", { name: "Work Orders", exact: true })).toBeVisible();
      expect(await navLinks(page).allTextContents()).toEqual([
        "Work Orders",
        "Projects",
        "Service Tickets",
      ]);
      await expect(page.getByText("Noushad Ali").first()).toBeVisible();
      // Only the coordinator's own clients' tickets: his engineer job is another coordinator's client.
      await page.goto(`/tickets?q=${FAISAL_TICKET}`);
      await expect(page.getByRole("heading", { name: "Service Tickets", exact: true })).toBeVisible();
      await expect(page.getByText(`No tickets match “${FAISAL_TICKET}”`)).toBeVisible();
    });

    await test.step("the menu lists both roles and marks the one worked in", async () => {
      await switcher(page, "Coordinator").click();
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitemradio", { name: /^coordinator/i })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(menu.getByRole("menuitemradio", { name: /^service engineer/i })).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await expect(menu.getByRole("menuitemradio")).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    });

    await test.step("as a service engineer: his worklist and only the tickets menu", async () => {
      await switchFromHeader(page, "Coordinator", "Service Engineer");
      await expect(page).toHaveURL(/\/tickets(\?|$)/);
      await expect(page.getByRole("heading", { name: /my service tickets/i })).toBeVisible();
      await expect(page.getByRole("link", { name: new RegExp(`open ${FAISAL_TICKET}`, "i") })).toBeVisible();
      expect(await navLinks(page).allTextContents()).toEqual(["Service Tickets"]);
      // It belongs to the account: a reload (or another device) keeps it.
      await page.reload();
      await expect(switcher(page, "Service Engineer")).toBeVisible();
    });

    await test.step("a link to his sale asks before switching back, then opens it", async () => {
      // As a notification or a WhatsApp message would send him.
      const salePath = `/work-orders/${NOUSHAD_WORK_ORDER_ID}`;
      await page.goto(salePath);
      await expect(page).toHaveURL(/\/switch\?/);
      const url = new URL(page.url());
      expect(url.searchParams.get("to")).toBe("coordinator");
      expect(url.searchParams.get("next")).toBe(salePath);
      await expect(page.getByRole("heading", { name: "Switch to Coordinator?" })).toBeVisible();
      await expect(page.getByText("This page is for Coordinator")).toBeVisible();
      await expect(page.getByRole("link", { name: "Stay as Service Engineer" })).toBeVisible();
      // Opening the page switched nothing.
      await expect(switcher(page, "Service Engineer")).toBeVisible();

      await page.getByRole("button", { name: "Switch to Coordinator", exact: true }).click();
      await expectFlash(page, "Now working as Coordinator.");
      await expect(page).toHaveURL(new RegExp(`${escapeRegExp(salePath)}(\\?|$)`));
      await expect(page.getByRole("heading", { name: "Noushad Ali" })).toBeVisible();
      await expect(switcher(page, "Coordinator")).toBeVisible();
      expect(await navLinks(page).allTextContents()).toEqual([
        "Work Orders",
        "Projects",
        "Service Tickets",
      ]);
    });

    await test.step("a link to his engineer job, opened as a coordinator, offers the engineer's role", async () => {
      // As the "Service ticket assigned" notification would send him: it
      // reaches every role he holds, whichever he is working in.
      const jobPath = `/tickets/${FAISAL_TICKET_ID}`;
      await page.goto(jobPath);
      await expect(page).toHaveURL(/\/switch\?/);
      const url = new URL(page.url());
      expect(url.searchParams.get("to")).toBe("service_engineer");
      expect(url.searchParams.get("next")).toBe(jobPath);
      await expect(page.getByRole("heading", { name: "Switch to Service Engineer?" })).toBeVisible();
      await expect(switcher(page, "Coordinator")).toBeVisible();

      await page.getByRole("button", { name: "Switch to Service Engineer", exact: true }).click();
      await expectFlash(page, "Now working as Service Engineer.");
      await expect(page).toHaveURL(new RegExp(`${escapeRegExp(jobPath)}(\\?|$)`));
      await expect(page.getByRole("heading", { name: FAISAL_TICKET, exact: true })).toBeVisible();
      await expect(switcher(page, "Service Engineer")).toBeVisible();
    });

    await test.step("staying put on the confirm page keeps the role worked in", async () => {
      await page.goto("/projects");
      await expect(page).toHaveURL(/\/switch\?to=coordinator/);
      await page.getByRole("link", { name: "Stay as Service Engineer" }).click();
      await expect(page).toHaveURL(/\/tickets(\?|$)/);
      await expect(switcher(page, "Service Engineer")).toBeVisible();
    });
  } finally {
    await context.close();
    await restoreFaisal(browser);
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("the role switcher fits beside the bell and is easy to tap", async ({ page }) => {
    // Reads only: whichever role Faisal is in, the menu is the same shape.
    await signInAnywhere(page, ACCOUNTS.faisal);
    const button = page.getByRole("button", { name: /^working as .+\. switch role$/i });
    await expect(button).toBeInViewport({ ratio: 1 });
    await expectTapTarget(button);
    await expectNoSidewaysScroll(page);
    // Room to spare: phones' own fonts are wider than this one.
    await page.setViewportSize({ width: 336, height: 740 });
    await expectNoSidewaysScroll(page);
    // And the role's name is not cut short on the narrowest phones in use.
    await page.setViewportSize({ width: 344, height: 740 });
    const label = button.getByText(/^(coordinator|engineer)$/i).filter({ visible: true });
    expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 360, height: 740 });

    await button.click();
    const items = page.getByRole("menu").getByRole("menuitemradio");
    await expect(items).toHaveCount(2);
    for (const item of await items.all()) await expectTapTarget(item);
    await page.keyboard.press("Escape");
  });
});

test.describe("the Team page", () => {
  /** Add a coordinator through Team → Add member and wait for its toast. */
  async function addCoordinator(page: Page, member: { name: string; email: string }) {
    await page.goto("/team/new");
    await page.getByLabel(/full name/i).fill(member.name);
    await page.getByLabel(/^email/i).fill(member.email);
    await page.getByLabel(/^password/i).fill(PASSWORD);
    // A new member starts as a coordinator.
    await expect(page.getByRole("checkbox", { name: exactly("Coordinator") })).toBeChecked();
    await page.getByRole("button", { name: /add member/i }).click();
    await expectFlash(page, /team member added/i);
  }

  const rowOf = (page: Page, name: string): Locator =>
    page.getByRole("row").filter({ hasText: new RegExp(escapeRegExp(name), "i") });

  /** The role badges on a member's row. */
  const badgesOf = (page: Page, name: string): Locator =>
    rowOf(page, name).locator('[data-slot="badge"]');

  async function openRoles(page: Page, name: string): Promise<Locator> {
    await rowOf(page, name)
      .getByRole("button", { name: exactly(`Change roles of ${name}`) })
      .click();
    const dialog = page.getByRole("dialog", { name: exactly(`Roles of ${name}`) });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("an admin gives a coordinator the engineer role too, Admin stays on its own, and the member can switch", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const token = stamp();
    const name = `Roles Test ${token}`;
    const email = `roles-${token}@bsssolar.test`;
    await signIn(page, ACCOUNTS.admin);
    await addCoordinator(page, { name, email });

    await page.goto(`/team?q=${encodeURIComponent(token)}`);
    await expect(badgesOf(page, name)).toHaveText(["Coordinator"]);

    await test.step("Admin unticks the field roles, and a field role unticks Admin", async () => {
      const dialog = await openRoles(page, name);
      const box = (label: string) => dialog.getByRole("checkbox", { name: exactly(label) });
      await expect(box("Coordinator")).toBeChecked();
      // The Super Admin seat is never offered.
      await expect(dialog.getByRole("checkbox", { name: /super admin/i })).toHaveCount(0);

      await box("Service Engineer").check();
      await expect(box("Coordinator")).toBeChecked();
      await box("Admin").check();
      await expect(box("Admin")).toBeChecked();
      await expect(box("Coordinator")).not.toBeChecked();
      await expect(box("Service Engineer")).not.toBeChecked();
      await box("Supervisor").check();
      await expect(box("Admin")).not.toBeChecked();
      await expect(box("Supervisor")).toBeChecked();

      // Nothing ticked: said, and nothing to save.
      await box("Supervisor").uncheck();
      await expect(dialog.getByRole("alert")).toContainText("Choose at least one role.");
      await expect(dialog.getByRole("button", { name: "Save roles" })).toBeDisabled();

      // Nothing was saved by any of that.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      await expect(badgesOf(page, name)).toHaveText(["Coordinator"]);
    });

    await test.step("Coordinator and Service Engineer together are saved", async () => {
      const dialog = await openRoles(page, name);
      const box = (label: string) => dialog.getByRole("checkbox", { name: exactly(label) });
      // Every opening starts from the roles held.
      await expect(box("Coordinator")).toBeChecked();
      await expect(box("Service Engineer")).not.toBeChecked();
      await box("Service Engineer").check();
      await dialog.getByRole("button", { name: "Save roles" }).click();
      await expectFlash(page, `Roles updated for ${name}.`);
      await expect(dialog).toBeHidden();

      // One badge per role held, in rank order.
      await expect(badgesOf(page, name)).toHaveText(["Coordinator", "Service Engineer"]);
      await page.reload();
      await expect(badgesOf(page, name)).toHaveText(["Coordinator", "Service Engineer"]);
    });

    await test.step("the member works as a coordinator and can switch to engineer", async () => {
      const context = await browser.newContext();
      try {
        const member = await context.newPage();
        await signIn(member, { email, password: PASSWORD, fullName: name, landing: /\/work-orders/ });
        await switchFromHeader(member, "Coordinator", "Service Engineer");
        await expect(member).toHaveURL(/\/tickets(\?|$)/);
        await expect(member.getByRole("heading", { name: /my service tickets/i })).toBeVisible();
      } finally {
        await context.close();
      }
    });

    await test.step("the Team list marks the role they now work in", async () => {
      await page.reload();
      await expect(badgesOf(page, name).filter({ hasText: "Service Engineer" })).toHaveAttribute(
        "title",
        "Working as Service Engineer now",
      );
    });
  });

  test("a single-role member has no role switcher", async ({ page }) => {
    await signIn(page, ACCOUNTS.rahul);
    await expect(page.getByRole("button", { name: /^working as /i })).toHaveCount(0);
  });
});
