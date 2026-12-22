import type { NotificationEvent } from "./notifications";
import { deriveProjectStage, type StageMilestone } from "./project";
import type { MilestoneStatus, PlanType, ProjectStage } from "@/lib/types";

/**
 * What a milestone change implies beyond the milestone itself — decided here,
 * purely, so the server actions only carry it out:
 *   - completion timestamps that survive re-saves;
 *   - which notifications the change announces.
 */

/** The step a coordinator of the sale may update (the rest are the office's). */
export const COORDINATOR_STAGE: ProjectStage = "meter_installation";

/**
 * Whether the step the sale's coordinator updates is the one the project waits
 * on: the first step not completed, or one already under way.
 */
export function coordinatorStepDue(
  milestones: readonly StageMilestone[],
): boolean {
  const step = milestones.find((m) => m.stage === COORDINATOR_STAGE);
  if (!step || step.status === "completed") return false;
  return step.status === "in_progress" || step === milestones.find((m) => m.status !== "completed");
}

/** Completing this step means the meter is due. */
export const METER_DUE_AFTER_STAGE: ProjectStage = "wcr_submitted";

/**
 * The completion instant a record should carry: `now` only on a real transition
 * into completed. A record that was already completed keeps exactly what it
 * had — its original instant, or none. Re-saving a milestone note must not move
 * the instant (a project's `completed_at` is what stops the feasibility clock),
 * and must not invent one: an imported commissioned project is completed with
 * the date "not recorded" (the import never invents dates), and saving a note
 * on it must not turn that into the day of the edit.
 */
export function completionStamp(input: {
  /** Whether the record was completed before this change. */
  wasCompleted: boolean;
  /** The instant it carried before (null when none was recorded). */
  previous: string | null;
  /** Whether it is completed after this change. */
  completed: boolean;
  now: string;
}): string | null {
  if (!input.completed) return null;
  return input.wasCompleted ? input.previous : input.now;
}

/**
 * Whether setting milestone `milestoneId` to `status` would commission a
 * project that is not commissioned yet: every milestone completed once the
 * change is applied. Worked out BEFORE anything is written, so a change that
 * may not commission (a solar plant without its brands) is refused whole —
 * never a completed milestone on a project that could not follow it.
 */
export function commissionsProject(input: {
  milestones: readonly (StageMilestone & { id: string })[];
  milestoneId: string;
  status: MilestoneStatus;
  /** The project is commissioned already (re-saving its last step is no change). */
  isCompleted: boolean;
}): boolean {
  if (input.isCompleted) return false;
  const after = input.milestones.map((m) =>
    m.id === input.milestoneId ? { ...m, status: input.status } : m,
  );
  return deriveProjectStage(after)?.isCompleted ?? false;
}

export function isNewlyCompleted(
  before: MilestoneStatus,
  after: MilestoneStatus,
): boolean {
  return before !== "completed" && after === "completed";
}

export interface ProgressChange {
  actorId: string;
  /** `coordinatorIds`: everyone on the sale; `planType` words the finish ("handed over"). */
  project: {
    id: string;
    coordinatorIds: readonly string[];
    clientName: string;
    planType: PlanType;
  };
  /** The stage whose milestone was just completed, or null. */
  completedStage: ProjectStage | null;
  /** The project has just become commissioned (was not before). */
  commissioned: boolean;
  /** The day the completed step was done (YYYY-MM-DD), when known. */
  doneOn?: string | null;
}

/**
 * The notifications a progress change announces. Commissioning supersedes the
 * final milestone's own notice, and WCR submitted and the meter installed say
 * what comes next instead of the generic "milestone completed" (and reach the
 * office too), so one click never tells anyone the same news twice.
 */
export function progressEvents(change: ProgressChange): NotificationEvent[] {
  const { actorId, project } = change;
  const base = {
    actorId,
    coordinatorIds: project.coordinatorIds,
    projectId: project.id,
    clientName: project.clientName,
  };
  if (change.commissioned) {
    return [{ ...base, type: "project.commissioned", planType: project.planType }];
  }
  if (change.completedStage === METER_DUE_AFTER_STAGE) {
    return [{ ...base, type: "project.meter_due" }];
  }
  if (change.completedStage === COORDINATOR_STAGE) {
    return [{ ...base, type: "project.meter_installed", doneOn: change.doneOn ?? null }];
  }
  if (change.completedStage) {
    return [
      { ...base, type: "project.milestone_completed", stage: change.completedStage },
    ];
  }
  return [];
}
