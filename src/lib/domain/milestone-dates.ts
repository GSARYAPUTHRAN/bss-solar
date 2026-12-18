import { formatDate } from "@/lib/format";
import type { MilestoneStatus } from "@/lib/types";

/**
 * What a milestone says about itself: the day it was really done and when it
 * was last changed, and by whom — "Done 12 Dec · updated 18 Dec by Anu".
 *
 * `completed_on` is the day the person recording it gave (never in the future);
 * a step completed without one (imported projects) says so rather than
 * guessing. `updated_by_name` is whoever the viewer may read: a coordinator
 * cannot read office staff's profiles, so a change by someone they cannot name
 * reads "by the office" (only the office and the sale's own coordinators can
 * change a step).
 */

export interface MilestoneDates {
  status: MilestoneStatus;
  completed_at: string | null;
  completed_on?: string | null;
  updated_at?: string | null;
  updated_by?: string | null;
  updated_by_name?: string | null;
}

/** "Done 12 Dec 2026", or — completed with no day on record — "Done (day not recorded)". */
export function milestoneDoneLine(m: MilestoneDates): string | null {
  if (m.status !== "completed") return null;
  const day = m.completed_on ?? null;
  return day ? `Done ${formatDate(day)}` : "Done (day not recorded)";
}

/** "updated 18 Dec 2026 by Anu"; null when nobody has changed it since it was created. */
export function milestoneUpdatedLine(m: MilestoneDates): string | null {
  if (!m.updated_at) return null;
  const by = m.updated_by_name ? ` by ${m.updated_by_name}` : m.updated_by ? " by the office" : "";
  return `updated ${formatDate(m.updated_at)}${by}`;
}

/** Both, as one line: "Done 12 Dec 2026 · updated 18 Dec 2026 by Anu" ("Updated …" for an open step). */
export function milestoneStamp(m: MilestoneDates): string | null {
  const done = milestoneDoneLine(m);
  const updated = milestoneUpdatedLine(m);
  if (done && updated) return `${done} · ${updated}`;
  if (done) return done;
  return updated ? `${updated.charAt(0).toUpperCase()}${updated.slice(1)}` : null;
}
