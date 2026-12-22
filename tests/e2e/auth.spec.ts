import { test, expect } from "@playwright/test";

const ADMIN = { email: "admin@bsssolar.test", password: "Admin@12345" };
const COORD = { email: "coord@bsssolar.test", password: "Coord@12345" };
const SUPERVISOR = { email: "supervisor@bsssolar.test", password: "Supervisor@12345" };

async function signIn(page: import("@playwright/test").Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
}

test("unauthenticated visit redirects to login", async ({ page }) => {
  await page.goto("/work-orders");
  await expect(page).toHaveURL(/\/login/);
});

test("admin signs in and lands on the dashboard", async ({ page }) => {
  await signIn(page, ADMIN.email, ADMIN.password);
  await expect(page).toHaveURL(/\/$|\/\?/);
  // The heading itself: Next's route announcer repeats it after a client navigation.
  await expect(page.getByRole("heading", { level: 1, name: /welcome/i })).toBeVisible();
});

test("coordinator signs in and lands on work orders", async ({ page }) => {
  await signIn(page, COORD.email, COORD.password);
  await expect(page).toHaveURL(/\/work-orders/);
});

test("supervisor signs in and lands on the service tickets", async ({ page }) => {
  await signIn(page, SUPERVISOR.email, SUPERVISOR.password);
  await expect(page).toHaveURL(/\/tickets$/);
  await expect(page.getByRole("heading", { name: "Service Tickets", exact: true })).toBeVisible();
});

test("invalid credentials show an error and stay on login", async ({ page }) => {
  await signIn(page, COORD.email, "wrong-password");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText("Wrong email or password. Check them and try again.")).toBeVisible();
  // Nothing to type again but what was wrong, and never in the address.
  await expect(page.getByLabel("Email address")).toHaveValue(COORD.email);
  await expect(page.getByLabel("Password")).toHaveValue("wrong-password");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Password").fill(COORD.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/work-orders/);
});

test("a link cannot put its own words on the sign-in page, or in a toast", async ({ page }) => {
  const bait = "Your account is locked. Call +91 90000 00000";
  await page.goto(`/login?error=${encodeURIComponent(bait)}`);
  await expect(page.getByText("Could not sign you in. Please try again.")).toBeVisible();
  await expect(page.getByText(/90000/)).toHaveCount(0);

  await signIn(page, COORD.email, COORD.password);
  await expect(page).toHaveURL(/\/work-orders/);
  await page.goto(`/work-orders?flash=${encodeURIComponent(bait)}&flashType=error`);
  // The address is tidied once the page has dealt with the flash.
  await expect(page).toHaveURL(/\/work-orders$/);
  await expect(page.getByText(/90000/)).toHaveCount(0);
});
