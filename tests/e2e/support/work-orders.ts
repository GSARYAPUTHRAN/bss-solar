import type { Page } from "@playwright/test";

/** An IST calendar date `days` before today, as the date inputs expect it (YYYY-MM-DD). */
export function istDaysAgo(days: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() - days * 86_400_000),
  );
}

/** Whole days from one calendar date to another (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  );
}

/**
 * Today's IST date as a page may show it (YYYY-MM-DD): the server works it out
 * when it draws the page, so a page drawn just before midnight IST and read
 * just after it still shows yesterday. Matches either.
 */
export function istTodayAsShown(): RegExp {
  return new RegExp(`^(${istDaysAgo(0)}|${istDaysAgo(1)})$`);
}

/** An ISO date (YYYY-MM-DD) as the app prints it (formatDate: "09 Dec 2026", India time). */
export function displayDate(isoDate: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(new Date(isoDate));
}

/**
 * The KSEB feasibility date a spec's new solar sale is logged with: since
 * 2026-12-17 the work order form requires it for a solar plant (KSEB allows 30
 * days from it, never renewed). Five days ago leaves 25 days on the clock, so
 * nothing the spec does next is "expiring". Approving such a sale starts its
 * project at Material Dispatch, with the survey, KSEB registration and
 * feasibility steps already done.
 */
export const DEFAULT_FEASIBILITY_DAYS_AGO = 5;

/**
 * Fill the work order form's "KSEB feasibility date" (a solar sale needs one):
 * a number of days before today, or a fixed ISO date (YYYY-MM-DD) — a spec that
 * asserts on the date later passes the one it worked out once, so a run across
 * midnight IST does not log one date and expect another.
 */
export async function fillFeasibilityDate(
  page: Page,
  daysAgoOrDate: number | string = DEFAULT_FEASIBILITY_DAYS_AGO,
): Promise<void> {
  const date = typeof daysAgoOrDate === "string" ? daysAgoOrDate : istDaysAgo(daysAgoOrDate);
  await page.getByLabel(/kseb feasibility date/i).fill(date);
}
