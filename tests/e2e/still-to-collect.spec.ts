import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signIn, signedInPage } from "./support/accounts";
import { readAll, readAs } from "./support/db";

/**
 * "Still to collect" on the monthly report (/reports), against the rows behind
 * it: every figure on screen is what the database holds right now (the seed,
 * plus whatever earlier specs added), each tile and coordinator row opens the
 * projects list on exactly the projects it counts, and only the office sees it.
 *
 * The expected figures are worked out here from `projects_list`, read as the
 * office through RLS (lib/domain/to-collect.ts is the app's own count): a live
 * project (not cancelled or refunded) with a balance above zero is owed —
 * "commissioned · due now" once commissioned, "in progress" before. Sums are
 * in paise, like the app's.
 */

interface Owed {
  count: number;
  /** Paise. */
  paise: number;
}

interface Expected {
  total: Owed;
  commissioned: Owed;
  inProgress: Owed;
  /** Client names of the commissioned projects with a balance, the largest first. */
  largestCommissioned: { client: string; paise: number }[];
  /** Live projects with a balance, per coordinator id (a shared sale counts for each). */
  perCoordinator: Map<string, number>;
}

const paise = (value: number | string | null) => Math.round(Number(value ?? 0) * 100);

async function expectedFigures(): Promise<Expected> {
  const db = await readAs(ACCOUNTS.admin);
  const rows = await readAll((from, to) =>
    db
      .from("projects_list")
      .select("id, client_name, balance_due, cancellation, is_completed, coordinator_ids")
      .order("id")
      .range(from, to),
  );
  // Only this client's session: a global sign-out would end the browser's too.
  await db.auth.signOut({ scope: "local" });

  const zero = (): Owed => ({ count: 0, paise: 0 });
  const figures: Expected = {
    total: zero(),
    commissioned: zero(),
    inProgress: zero(),
    largestCommissioned: [],
    perCoordinator: new Map(),
  };
  for (const row of rows) {
    const owed = paise(row.balance_due);
    if (row.cancellation !== null || owed <= 0) continue;
    const part = row.is_completed ? figures.commissioned : figures.inProgress;
    for (const t of [figures.total, part]) {
      t.count += 1;
      t.paise += owed;
    }
    if (row.is_completed) {
      figures.largestCommissioned.push({ client: row.client_name ?? "", paise: owed });
    }
    for (const id of row.coordinator_ids ?? []) {
      figures.perCoordinator.set(id, (figures.perCoordinator.get(id) ?? 0) + 1);
    }
  }
  figures.largestCommissioned.sort((a, b) => b.paise - a.paise);
  return figures;
}

/** ₹1,84,32,500.50 → 1843250050 (paise). */
function paiseOf(text: string | null): number {
  return Math.round(Number((text ?? "").replace(/[^\d.]/g, "")) * 100);
}

/** The first whole number in a text ("3 live projects" → 3). */
function countOf(text: string | null): number {
  const m = /(\d[\d,]*)/.exec(text ?? "");
  return m ? Number(m[1].replaceAll(",", "")) : NaN;
}

function section(page: Page) {
  return page.getByTestId("still-to-collect");
}

function tile(page: Page, name: RegExp) {
  return section(page).getByRole("link", { name });
}

/** A tile's amount (paise) and the count in its hint. */
async function tileFigures(page: Page, name: RegExp): Promise<Owed> {
  const t = tile(page, name);
  await expect(t).toBeVisible();
  return {
    paise: paiseOf(await t.locator("p").nth(1).textContent()),
    count: countOf(await t.locator("p").nth(2).textContent()),
  };
}

/** The list's own total: "Showing 1–10 of 23 projects". */
async function listTotal(page: Page): Promise<number> {
  const footer = page.getByText(/^Showing \d+–\d+ of \d+ projects$/);
  await expect(footer).toBeVisible();
  return Number(/of (\d+) projects/.exec((await footer.textContent()) ?? "")![1]);
}

const TOTAL = /^still to collect/i;
const COMMISSIONED = /commissioned · due now/i;
const IN_PROGRESS = /^in progress/i;

test("every still-to-collect figure is what the database holds", async ({ page }) => {
  await signIn(page, ACCOUNTS.admin);
  await page.goto("/reports");
  await expect(section(page).getByRole("heading", { name: /^Still to collect · as of / })).toBeVisible();
  // Read the rows after the page, so nothing an earlier spec wrote is missed.
  const expected = await expectedFigures();

  expect(await tileFigures(page, TOTAL)).toEqual({
    count: expected.total.count,
    paise: expected.total.paise,
  });
  expect(await tileFigures(page, COMMISSIONED)).toEqual({
    count: expected.commissioned.count,
    paise: expected.commissioned.paise,
  });
  expect(await tileFigures(page, IN_PROGRESS)).toEqual({
    count: expected.inProgress.count,
    paise: expected.inProgress.paise,
  });

  await test.step("the per-coordinator table's footer is the tiles again, each sale once", async () => {
    const footer = section(page)
      .getByRole("table", { name: "Still to collect per coordinator" })
      .locator("tfoot tr");
    const cells = footer.getByRole("cell");
    expect(countOf(await cells.nth(1).textContent())).toBe(expected.total.count);
    expect(paiseOf(await cells.nth(2).textContent())).toBe(expected.commissioned.paise);
    expect(paiseOf(await cells.nth(3).textContent())).toBe(expected.inProgress.paise);
    expect(paiseOf(await cells.nth(4).textContent())).toBe(expected.total.paise);
  });

  await test.step("the largest commissioned balances are the largest, biggest first", async () => {
    const largest = section(page).getByRole("table", {
      name: "Largest balances on commissioned plants",
    });
    const rows = largest.locator("tbody tr");
    const shown = Math.min(10, expected.largestCommissioned.length);
    await expect(rows).toHaveCount(shown);
    for (let i = 0; i < shown; i++) {
      expect(paiseOf(await rows.nth(i).getByRole("cell").nth(1).textContent())).toBe(
        expected.largestCommissioned[i].paise,
      );
    }
    if (shown > 0) {
      // Ties can swap names, never amounts: the top name is one of the top amount's.
      const top = expected.largestCommissioned
        .filter((l) => l.paise === expected.largestCommissioned[0].paise)
        .map((l) => l.client);
      const name = (await rows.first().getByRole("link").first().textContent())?.trim() ?? "";
      expect(top).toContain(name);
    }
  });
});

test("each tile and coordinator row opens exactly the projects it counts", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, ACCOUNTS.admin);
  const expected = await expectedFigures();

  for (const [name, owed, url] of [
    [TOTAL, expected.total, /\/projects\?view=list&payment=pending/],
    [COMMISSIONED, expected.commissioned, /\/projects\?view=list&status=payment_pending/],
    [IN_PROGRESS, expected.inProgress, /\/projects\?view=list&status=active&payment=pending/],
  ] as const) {
    await test.step(`${name.source}: ${owed.count} projects`, async () => {
      await page.goto("/reports");
      await tile(page, name).click();
      await expect(page).toHaveURL(url);
      if (owed.count === 0) {
        await expect(page.getByText("No matches")).toBeVisible();
      } else {
        expect(await listTotal(page)).toBe(owed.count);
      }
    });
  }

  await test.step("the largest balance heads the list the commissioned tile opens", async () => {
    if (expected.largestCommissioned.length === 0) return;
    await page.goto("/reports");
    await tile(page, COMMISSIONED).click();
    await expect(page).toHaveURL(/sort=balance_due/);
    const top = expected.largestCommissioned
      .filter((l) => l.paise === expected.largestCommissioned[0].paise)
      .map((l) => l.client);
    const first = page.getByRole("row").nth(1);
    await expect(first).toBeVisible();
    const text = (await first.textContent()) ?? "";
    expect(top.some((client) => text.includes(client))).toBe(true);
  });

  await test.step("a coordinator's row opens their live sales with a balance", async () => {
    await page.goto("/reports");
    const rows = section(page)
      .getByRole("table", { name: "Still to collect per coordinator" })
      .locator("tbody tr");
    const named = rows.filter({ has: page.getByRole("link") });
    const links = Math.min(2, await named.count());
    for (let i = 0; i < links; i++) {
      await page.goto("/reports");
      const row = named.nth(i);
      const projects = countOf(await row.getByRole("cell").nth(1).textContent());
      await row.getByRole("link").click();
      await expect(page).toHaveURL(/payment=pending&coordinator=/);
      const id = new URL(page.url()).searchParams.get("coordinator")!;
      expect(projects).toBe(expected.perCoordinator.get(id));
      expect(await listTotal(page)).toBe(projects);
    }
  });
});

test("still to collect is the office's: the Super Admin sees it, nobody else reaches it", async ({
  browser,
}) => {
  const superadmin = await signedInPage(browser, ACCOUNTS.superadmin);
  await superadmin.goto("/reports");
  await expect(section(superadmin)).toBeVisible();
  await expect(superadmin.getByRole("button", { name: "Still to collect (CSV)" })).toBeVisible();
  await superadmin.context().close();

  for (const [account, home] of [
    [ACCOUNTS.priya, /\/work-orders/],
    [ACCOUNTS.supervisor, /\/tickets/],
    [ACCOUNTS.vineeth, /\/tickets/],
  ] as const) {
    const page = await signedInPage(browser, account);
    await page.goto("/reports");
    await expect(page).toHaveURL(home);
    await expect(page.getByTestId("still-to-collect")).toHaveCount(0);
    await page.context().close();
  }
});
