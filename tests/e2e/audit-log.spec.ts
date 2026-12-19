import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { ACCOUNTS, signIn } from "./support/accounts";
import { readAs } from "./support/db";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";

/**
 * The audit log (/audit), Super Admin only, on a phone (360 px). The office
 * admin changes a payment through the API, exactly as the app's ledger would;
 * the Super Admin finds who did it, from what to what, opens the payment's
 * history, and downloads the CSV. An admin is sent away from /audit and never
 * sees it in the menu.
 *
 * Seed: Mary Jose's ₹1,00,000 payment (no other spec reads its amount). It is
 * put back at the end; the run is followed by a database reset anyway.
 */
const CLIENT = "Mary Jose";

test.describe("the Super Admin's audit log", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  test("finds who changed a payment, and downloads the CSV", async ({ page }) => {
    const admin = await readAs(ACCOUNTS.admin);
    const { data: sale } = await admin.from("work_orders").select("id").eq("client_name", CLIENT).single();
    const { data: payment } = await admin
      .from("payments")
      .select("id, amount")
      .eq("work_order_id", sale!.id)
      .eq("amount", 100000)
      .single();
    expect(payment, "seeded payment").toBeTruthy();

    try {
      const { data: changed, error } = await admin
        .from("payments")
        .update({ amount: 105000 })
        .eq("id", payment!.id)
        .select("id");
      expect(error).toBeNull();
      expect(changed).toHaveLength(1);

      await signIn(page, ACCOUNTS.superadmin);
      await page.goto("/audit");
      await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
      await expectNoSidewaysScroll(page);

      // Narrow to payments and the client's name.
      await page.getByLabel("Area").selectOption("payment");
      await page.getByRole("searchbox", { name: /search client/i }).fill(CLIENT);
      await page.getByRole("button", { name: "Search" }).click();
      await expect(page).toHaveURL(/area=payment/);
      await expect(page).toHaveURL(/q=Mary/);

      const entry = page
        .getByTestId("audit-entry")
        .filter({ hasText: `${ACCOUNTS.admin.fullName} changed Payment of ${CLIENT}: amount ₹1,00,000 → ₹1,05,000` });
      await expect(entry).toHaveCount(1);
      await expect(entry.getByText(/admin · through the app/)).toBeVisible();
      await expect(entry.locator("time")).toHaveText(/\d{2} \w{3} \d{4},? \d{2}:\d{2}:\d{2}/);

      // The technical detail opens in place: old and new JSON, the transaction.
      await entry.getByText("Technical details").click();
      await expect(entry.locator("pre")).toContainText('"new": 105000');
      await expect(entry.getByText("Transaction")).toBeVisible();

      // The payment's own history.
      const history = entry.getByRole("link", { name: /history of this payment/i });
      await expectTapTarget(history);
      await history.click();
      await expect(page).toHaveURL(new RegExp(`record=${payment!.id}`));
      await expect(page.getByTestId("audit-drill")).toBeVisible();
      await expect(page.getByTestId("audit-entry").first()).toContainText("amount ₹1,00,000 → ₹1,05,000");

      // The CSV of this view: a UTF-8 file with the change, safe for Excel.
      const downloading = page.waitForEvent("download");
      await page.getByTestId("audit-csv").click();
      const download = await downloading;
      expect(download.suggestedFilename()).toMatch(/^bss-audit-\d{4}-\d{2}-\d{2}\.csv$/);
      const csv = await readFile(await download.path(), "utf8");
      expect(csv.charCodeAt(0)).toBe(0xfeff);
      expect(csv).toContain("Time (IST),Time (UTC),Who");
      expect(csv).toContain(`${ACCOUNTS.admin.fullName} changed Payment of ${CLIENT}: amount ₹1,00,000 → ₹1,05,000`);
      // The payment's history: its seeded insert and this change.
      expect(csv).toMatch(/# Summary,2 entries,complete,SHA-256 [0-9a-f]{64}/);

      // The evidence report of this view opens in a new tab from a posted form:
      // nothing of the filters is in its URL, and it names the window searched.
      const opening = page.waitForEvent("popup");
      await page.getByTestId("audit-report").click();
      const report = await opening;
      await report.waitForLoadState();
      expect(new URL(report.url()).pathname).toBe("/audit/report");
      expect(new URL(report.url()).search).toBe("");
      await expect(report.getByRole("heading", { name: /audit evidence report/i })).toBeVisible();
      await expect(report.locator("table.meta")).toContainText("All time");
      await report.close();

      // The download is itself in the log.
      await page.goto("/audit?area=system");
      await expect(
        page.getByTestId("audit-entry").filter({ hasText: "Finished a CSV download of the audit log" }).first(),
      ).toBeVisible();
    } finally {
      await admin.from("payments").update({ amount: 100000 }).eq("id", payment!.id);
      await admin.auth.signOut({ scope: "local" });
    }
  });

  test("an admin is sent away from /audit and never sees it in the menu", async ({ page }) => {
    await signIn(page, ACCOUNTS.admin);
    await expect(page.getByRole("link", { name: "Audit log" })).toHaveCount(0);
    await page.goto("/audit");
    await expect(page).toHaveURL(ACCOUNTS.admin.landing);
    await expect(page.getByRole("heading", { name: "Audit log" })).toHaveCount(0);
  });
});
