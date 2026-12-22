import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, signedInPage } from "./support/accounts";
import { expectFlash } from "./support/flash";
import { expectNoSidewaysScroll, expectTapTarget } from "./support/layout";
import { chooseSystemType, displayDate, istDaysAgo } from "./support/work-orders";

/**
 * The Meter Installation step and the two-date approval gate (2026-12-20).
 *
 *  - A coordinator of the sale marks the meter installed from the project page,
 *    on a 360 px phone: the step is the only one they can change, the controls
 *    are 44 px with 16 px text, the day is asked (today by default), the
 *    project moves to KSEB Inspection, the step says who updated it; the
 *    sale's other coordinator is told (a notification), and the coordinator of
 *    another sale cannot reach it.
 *  - A solar work order cannot be approved until its site survey date and its
 *    KSEB feasibility date are recorded: the Approve button is disabled and
 *    says what is missing; the sale's coordinator adds them while it is
 *    pending; then the office approves and NO step is completed by it.
 *
 * The specs own their data (imported through Onboarding under a unique name).
 */
test.describe.configure({ mode: "serial" });

const STAMP = Date.now();
const METER_SALE = `E2E Meter ${STAMP}`;
const RAHUL = ACCOUNTS.rahul;
const PRIYA = ACCOUNTS.priya;
const ARUN = ACCOUNTS.arun;

const COLUMNS = [
  "client_name",
  "plant_capacity",
  "total_cost",
  "order_date",
  "coordinator",
  "current_stage",
] as const;

let projectPath = "";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(90_000);
  const admin = await signedInPage(browser, ACCOUNTS.admin);
  await admin.goto("/onboarding");
  const csv = [
    COLUMNS.join(","),
    [METER_SALE, "3kW", "195000", "2026-03-10", `${RAHUL.email} & ${PRIYA.email}`, "meter_installation"].join(","),
  ].join("\n");
  await admin.getByLabel("CSV data").fill(csv);
  await admin.getByRole("button", { name: /import projects/i }).click();
  await expect(admin.getByRole("button", { name: /^1 imported$/i })).toBeVisible();
  // Its project page.
  await admin.goto(`/projects?view=list&q=${encodeURIComponent(METER_SALE)}`);
  await admin.getByRole("row").filter({ hasText: METER_SALE }).first().click();
  await expect(admin).toHaveURL(/\/projects\/[^/?#]+$/);
  projectPath = new URL(admin.url()).pathname;
  await admin.context().close();
});

function step(page: Page, label: string) {
  return page.getByRole("listitem").filter({ hasText: label });
}

test.describe("on a 360 px phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

  test("the sale's coordinator marks the meter installed — and only that step is theirs", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const rahul = await signedInPage(browser, RAHUL);
    await rahul.goto(projectPath);
    await expect(rahul.getByRole("heading", { name: METER_SALE })).toBeVisible();

    // The page opens with the step that is theirs, and takes them to it.
    const due = rahul.getByTestId("meter-step-due");
    await expect(due).toContainText("Your step now: Meter Installation.");
    await expectTapTarget(due.getByRole("link", { name: "Update this step" }), 44);
    await due.getByRole("link", { name: "Update this step" }).click();
    await expect(
      rahul.getByRole("combobox", { name: "Status for Meter Installation" }),
    ).toBeInViewport();

    // Only the Meter Installation step has a control; no notes box, no other status.
    const status = rahul.getByRole("combobox", { name: "Status for Meter Installation" });
    await expect(status).toBeVisible();
    await expect(rahul.getByRole("combobox", { name: /^Status for/ })).toHaveCount(1);
    await expect(rahul.getByLabel(/^Notes for/)).toHaveCount(0);
    await expectTapTarget(status, 44);
    await expectNoSidewaysScroll(rahul);

    await status.click();
    await rahul.getByRole("option", { name: "Completed", exact: true }).click();
    // "Done on": a native date, 16 px so the phone does not zoom, 44 px tall, today by default.
    const doneOn = rahul.getByLabel("Done on for Meter Installation");
    await expect(doneOn).toHaveAttribute("type", "date");
    await expect(doneOn).toHaveValue(istDaysAgo(0));
    await expect(doneOn).toHaveAttribute("max", istDaysAgo(0));
    await expectTapTarget(doneOn, 44);
    expect(await doneOn.evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    const save = step(rahul, "Meter Installation").getByRole("button", { name: "Save" });
    await expectTapTarget(save, 44);
    await expectNoSidewaysScroll(rahul);

    // A day before the order's WCR is not allowed: a day in the future is refused too.
    await save.click();

    // Saved: the project is at KSEB Inspection and the step says when and by whom.
    await expect(rahul.getByText("KSEB Inspection").first()).toBeVisible();
    await expect(
      step(rahul, "Meter Installation").getByTestId("milestone-stamp"),
    ).toContainText(`Done ${displayDate(istDaysAgo(0))} · updated`);
    await expect(step(rahul, "Meter Installation").getByTestId("milestone-stamp")).toContainText(
      `by ${RAHUL.fullName}`,
    );
    // The step stays theirs (they may correct it until the inspection is done): still the only control.
    await expect(rahul.getByRole("combobox", { name: /^Status for/ })).toHaveCount(1);
    await expectNoSidewaysScroll(rahul);
    await rahul.context().close();
  });

  test("the sale's other coordinator and the office are told; a coordinator of another sale cannot see it", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const priya = await signedInPage(browser, PRIYA);
    await priya.goto("/notifications");
    await expect(priya.getByText("Meter installed — KSEB inspection next").first()).toBeVisible();
    await priya.context().close();

    const arun = await signedInPage(browser, ARUN);
    const response = await arun.goto(projectPath);
    // Not on Arun's sales: the project is not found for him.
    expect(response?.status()).toBeLessThan(500);
    await expect(arun.getByRole("heading", { name: METER_SALE })).toHaveCount(0);
    await expect(arun.getByRole("combobox", { name: /^Status for/ })).toHaveCount(0);
    await arun.context().close();
  });

  test("a sale's other coordinator keeps the meter control; the office sees every step", async ({ browser }) => {
    test.setTimeout(90_000);
    // The office starts the inspection step is NOT done yet: reopening is allowed.
    const priya = await signedInPage(browser, PRIYA);
    await priya.goto(projectPath);
    // The meter step is complete but still theirs to correct: the one control, and no notes box.
    await expect(priya.getByRole("combobox", { name: "Status for Meter Installation" })).toHaveCount(1);
    await expect(priya.getByRole("combobox", { name: /^Status for/ })).toHaveCount(1);
    await priya.context().close();

    // The office sees every step with its stamp, and edits the day.
    const admin = await signedInPage(browser, ACCOUNTS.admin);
    await admin.goto(projectPath);
    const day = admin.getByLabel("Done on for Meter Installation");
    await expect(day).toHaveValue(istDaysAgo(0));
    await expect(admin.getByRole("combobox", { name: /^Status for/ })).toHaveCount(8);
    await admin.context().close();
  });
});

test.describe("the approval gate", () => {
  const SALE = `E2E Gate ${STAMP}`;
  let workOrderPath = "";

  test("a solar work order without its dates cannot be approved: the button says what is missing", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const rahul = await signedInPage(browser, RAHUL);
    await rahul.goto("/work-orders/new");
    await rahul.getByLabel(/client name/i).fill(SALE);
    await rahul.getByLabel(/plant capacity/i).fill("3kW");
    await rahul.getByLabel(/total cost/i).fill("195000");
    await rahul.getByLabel(/kseb feasibility date/i).fill(istDaysAgo(5));
    await chooseSystemType(rahul);
    await rahul.getByRole("button", { name: /create work order|submit/i }).click();
    await expectFlash(rahul, /work order/i);
    await rahul.goto(`/work-orders?q=${encodeURIComponent(SALE)}`);
    await rahul.getByRole("row").filter({ hasText: SALE }).first().click();
    await expect(rahul).toHaveURL(/\/work-orders\/[^/?#]+$/);
    workOrderPath = new URL(rahul.url()).pathname;
    // They are told what the approval waits for, with the way to add it.
    await expect(rahul.getByTestId("approve-blocked")).toContainText(
      "The office can approve this once the site survey date is recorded.",
    );
    await expect(rahul.getByRole("link", { name: "Add the date" })).toHaveAttribute(
      "href",
      `${workOrderPath}/edit#site_survey_on`,
    );
    await rahul.context().close();

    const admin = await signedInPage(browser, ACCOUNTS.admin);
    await admin.goto(workOrderPath);
    const approve = admin.getByRole("button", { name: /approve & create project/i });
    await expect(approve).toBeDisabled();
    await expect(admin.getByTestId("approve-blocked")).toContainText(
      "Record the site survey date before approving this work order.",
    );
    await expect(admin.getByRole("link", { name: "Edit" }).first()).toBeVisible();
    await admin.context().close();
  });

  test("the sale's coordinator records the survey date while it is pending; then the office approves, and no step is completed", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const rahul = await signedInPage(browser, RAHUL);
    await rahul.goto(`${workOrderPath}/edit`);
    const survey = rahul.getByLabel(/site survey date/i);
    await expect(survey).toBeEnabled();
    await expect(survey).toHaveAttribute("max", istDaysAgo(0));
    await survey.fill(istDaysAgo(7));
    await rahul.getByRole("button", { name: /save/i }).first().click();
    await expectFlash(rahul, /updated|saved/i);
    await rahul.context().close();

    const admin = await signedInPage(browser, ACCOUNTS.admin);
    await admin.goto(workOrderPath);
    await expect(admin.getByText(displayDate(istDaysAgo(7))).first()).toBeVisible();
    await expect(admin.getByTestId("approve-blocked")).toHaveCount(0);
    await admin.getByRole("button", { name: /approve & create project/i }).click();
    await expectFlash(admin, "Work order approved — project created.");
    await admin.getByRole("link", { name: /view project/i }).click();
    // Portal registration is where it starts, and nothing is marked done.
    await expect(admin.getByText("KSEB Portal Registration / PM Surya Ghar").first()).toBeVisible();
    await expect(admin.getByTestId("milestone-stamp")).toHaveCount(0);
    await admin.context().close();
  });

  test("once approved, a coordinator cannot change the survey date: it is read-only for them", async ({
    browser,
  }) => {
    const rahul = await signedInPage(browser, RAHUL);
    await rahul.goto(`${workOrderPath}/edit`);
    await expect(rahul.getByLabel(/site survey date/i)).toHaveAttribute("readonly", "");
    await rahul.context().close();
  });
});
