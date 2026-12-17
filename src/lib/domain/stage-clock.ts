import type { PlanType } from "@/lib/types";
import { diffDays, isIsoDate, istDateOf } from "./dates";
import { TONES } from "./status";

/**
 * How long a project has been in its current stage — the "days stuck in this
 * phase" the office watches on the board, the list and the project page.
 *
 * `projects.stage_entered_at` is restamped by the database whenever the stage
 * changes, and `projects_list.days_in_stage` counts the IST calendar days from
 * it (none once the project is commissioned, cancelled or refunded). The lists
 * read that column; the project page, which reads the project itself, counts
 * the same way with `daysInStage` (tests/integration pins the two together).
 */

/** From a week in one stage the project is flagged (amber). */
export const STAGE_DAYS_WARN = 7;
/** From two weeks it is stuck (red). */
export const STAGE_DAYS_ALERT = 14;

export type StageDaysTone = "neutral" | "warn" | "alert";

/** Neutral under a week, amber from a week, red from two weeks. */
export function stageDaysTone(days: number): StageDaysTone {
  if (days >= STAGE_DAYS_ALERT) return "alert";
  if (days >= STAGE_DAYS_WARN) return "warn";
  return "neutral";
}

/** The badge colours of each tone (the text stays the signifier). */
export const STAGE_DAYS_TONE_CLASS: Record<StageDaysTone, string> = {
  neutral: TONES.gray,
  warn: TONES.amber,
  alert: TONES.red,
};

/**
 * Whole IST days since the project entered its stage at `today` (an IST date),
 * the way `projects_list.days_in_stage` counts them: null once the project is
 * commissioned, cancelled or refunded — or when the instant cannot be read.
 */
export function daysInStage(input: {
  /** timestamptz, ISO. */
  stageEnteredAt: string | null | undefined;
  isCompleted: boolean;
  cancelled: boolean;
  /** YYYY-MM-DD, IST. */
  today: string;
}): number | null {
  if (input.isCompleted || input.cancelled || !input.stageEnteredAt) return null;
  if (!isIsoDate(input.today)) return null;
  const entered = new Date(input.stageEnteredAt);
  if (Number.isNaN(entered.getTime())) return null;
  return diffDays(istDateOf(entered), input.today);
}

/** "today", "1 day", "12 days" (a stamp in the future — clock skew — is today). */
export function formatStageDays(days: number): string {
  if (days <= 0) return "today";
  return days === 1 ? "1 day" : `${days} days`;
}

/** The board's chip: "12 days in stage", "1 day in stage", "In stage since today". */
export function stageDaysChipLabel(days: number): string {
  return days <= 0 ? "In stage since today" : `${formatStageDays(days)} in stage`;
}

/** The list's stage cell suffix: "· 12 days", "· today". */
export function stageDaysSuffix(days: number): string {
  return `· ${formatStageDays(days)}`;
}

/**
 * What the current milestone on the project page says: "In this stage for 12
 * days" — or, for a custom plan (its only step is the handover), "Waiting for
 * handover · 12 days".
 */
export function currentStageNote(days: number, plan: PlanType | null | undefined): string {
  if (plan === "custom") {
    return `Waiting for handover · ${days <= 0 ? "since today" : formatStageDays(days)}`;
  }
  return days <= 0 ? "In this stage since today" : `In this stage for ${formatStageDays(days)}`;
}
