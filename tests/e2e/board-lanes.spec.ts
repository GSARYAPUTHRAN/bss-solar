import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage } from "./support/accounts";
import { expectTapTarget } from "./support/layout";

/**
 * A long lane on the projects board: it draws its first 25 cards and offers
 * "Show all N" (the lane's count is always the whole count), the opened lane
 * stays open while the search is the same, and Back from a project returns to
 * the board or list the person came from.
 *
 * The spec owns its data: the office imports 27 projects under a name unique
 * to the run (all at the first stage), and the board is narrowed to them by
 * its search, which looks across every status.
 */
test.describe.configure({ mode: "serial" });

const PREFIX = `E2E Lane ${Date.now()}`;
const COUNT = 27;
const CAP = 25;
const LANE = "KSEB Portal Registration / PM Surya Ghar";
const client = (i: number) => `${PREFIX} ${String(i).padStart(2, "0")}`;

const CSV = [
  "client_name,plant_capacity,total_cost,order_date,coordinator",
  ...Array.from(
    { length: COUNT },
    (_, i) => `${client(i + 1)},3kW,180000,2026-03-${String((i % 28) + 1).padStart(2, "0")},${ACCOUNTS.rahul.email}`,
  ),
].join("\n");

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto("/onboarding");
  await admin.getByLabel("CSV data").fill(CSV);
  await admin.getByRole("button", { name: /import projects/i }).click();
  await expect(admin.getByRole("button", { name: new RegExp(`^${COUNT} imported$`, "i") })).toBeVisible({
    timeout: 60_000,
  });
  await admin.context().close();
});

function lane(page: Page) {
  return page.getByRole("region", { name: LANE });
}

function cards(page: Page) {
  return lane(page).getByRole("link").filter({ hasText: PREFIX });
}

test("a long lane shows 25 cards, Show all opens the rest, and Back returns to the board", async ({
  browser,
}) => {
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto(`/projects?q=${encodeURIComponent(PREFIX)}`);

  await test.step(`${CAP} of ${COUNT} cards, with the whole count`, async () => {
    await expect(admin.getByRole("searchbox", { name: "Search projects" })).toHaveValue(PREFIX);
    await expect(admin.getByText(`${COUNT} matches across all statuses`)).toBeVisible();
    await expect(cards(admin)).toHaveCount(CAP);
    await expect(lane(admin).getByText(String(COUNT), { exact: true })).toBeVisible();
    const more = lane(admin).getByRole("button", { name: `Show all ${COUNT} in ${LANE}` });
    await expect(more).toHaveText(`Show all ${COUNT}`);
    await expectTapTarget(more);
  });

  await test.step("Show all draws the rest, from the keyboard too", async () => {
    const more = lane(admin).getByRole("button", { name: `Show all ${COUNT} in ${LANE}` });
    await more.focus();
    await admin.keyboard.press("Enter");
    await expect(cards(admin)).toHaveCount(COUNT);
    await expect(lane(admin).getByRole("button", { name: /^Show all/ })).toHaveCount(0);
  });

  await test.step("a card past the cap opens its project; Back returns to the board, searched", async () => {
    // The oldest imports sort last: one of the two cards that were hidden.
    const last = cards(admin).nth(COUNT - 1);
    const name = ((await last.textContent()) ?? "").match(new RegExp(`${PREFIX} \\d{2}`))![0];
    await last.click();
    await expect(admin.getByRole("heading", { name })).toBeVisible();
    await admin.getByRole("link", { name: "Back" }).click();
    await expect(admin).toHaveURL(/\/projects\?q=/);
    await expect(admin.getByRole("tab", { name: "Board" })).toHaveAttribute("aria-selected", "true");
    await expect(admin.getByRole("searchbox", { name: "Search projects" })).toHaveValue(PREFIX);
    // A fresh board: the lane is capped again.
    await expect(cards(admin)).toHaveCount(CAP);
  });

  await test.step("from the List tab, Back returns to the list", async () => {
    await admin.getByRole("tab", { name: "List" }).click();
    await expect(admin).toHaveURL(/view=list/);
    // The list is paged and sorted by days in stage: open whichever of this run's rows comes first.
    const first = admin.getByRole("row").filter({ hasText: PREFIX }).first();
    const opened = (await first.getByRole("cell").first().innerText()).trim();
    await first.click();
    await expect(admin.getByRole("heading", { name: opened })).toBeVisible();
    await admin.getByRole("link", { name: "Back" }).click();
    await expect(admin).toHaveURL(/\/projects\?.*view=list/);
    await expect(admin.getByRole("tab", { name: "List" })).toHaveAttribute("aria-selected", "true");
    await expect(admin.getByRole("row").filter({ hasText: opened })).toBeVisible();
  });
  await admin.context().close();
});

test("a search that matches nothing says so and clears in one tap", async ({ browser }) => {
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto(`/projects?q=${encodeURIComponent(`${PREFIX} nobody`)}`);
  await expect(admin.getByText("No matches")).toBeVisible();
  await expect(admin.getByText(/no projects yet/i)).toHaveCount(0);
  await admin.getByRole("button", { name: "Clear search" }).click();
  await expect(admin.getByRole("searchbox", { name: "Search projects" })).toHaveValue("");
  await expect(lane(admin)).toBeVisible();
  await admin.context().close();
});
