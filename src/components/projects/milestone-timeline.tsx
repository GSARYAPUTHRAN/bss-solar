import { CheckCircle2, Circle, Clock, Hourglass } from "lucide-react";
import { updateMilestone } from "@/app/(app)/projects/actions";
import { FormSelect } from "@/components/form-select";
import { SubmitButton } from "@/components/submit-button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { KSEB_FEES } from "@/lib/domain/kseb";
import { stageLabel } from "@/lib/domain/plan";
import { FEASIBILITY_CAPTURE_STAGE } from "@/lib/domain/project-progress";
import { currentStageNote, stageDaysTone } from "@/lib/domain/stage-clock";
import { MILESTONE_STATUS, statusOptions } from "@/lib/domain/status";
import { formatDate } from "@/lib/format";
import type { MilestoneStatus, PlanType, ProjectMilestone } from "@/lib/types";
import { cn } from "@/lib/utils";
import { STAGE_DAYS_TEXT_CLASS } from "./stage-days";

const STATUS_ICON: Record<MilestoneStatus, React.ReactNode> = {
  completed: (
    <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden />
  ),
  in_progress: <Clock className="h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden />,
  pending: <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />,
};

const STATUS_OPTIONS = statusOptions(MILESTONE_STATUS);

/**
 * A project's milestones as a vertical timeline: the nine KSEB/ANERT steps of a
 * solar plant, or the single Handover step of a custom plan. Office staff update
 * each one in place; everyone else reads it. (A cancelled project's page passes
 * `canEdit={false}`: its milestones stay as they were until it is reinstated.)
 *
 * The current milestone (the first not completed) says how long the project
 * has been in it. For the office, the last open milestone of a solar plant
 * whose brands are not on record says they are needed to commission it — or,
 * with every step done but the plant not commissioned, the last milestone.
 */
export function MilestoneTimeline({
  projectId,
  milestones,
  plan,
  canEdit,
  feasibilityCaptured,
  stageDays = null,
  brandsMissing = false,
}: {
  projectId: string;
  /** In sort order. */
  milestones: ProjectMilestone[];
  plan: PlanType;
  canEdit: boolean;
  /** A feasibility date is already recorded (so completing clearance keeps it). */
  feasibilityCaptured: boolean;
  /** Days in the current stage; null once commissioned or cancelled. */
  stageDays?: number | null;
  /**
   * A solar plant without both brands, not commissioned: commissioning must
   * wait for them.
   */
  brandsMissing?: boolean;
}) {
  const current = milestones.findIndex((m) => m.status !== "completed");
  let lastOpen = -1;
  milestones.forEach((m, i) => {
    if (m.status !== "completed") lastOpen = i;
  });
  // Where the brands hint goes: the last open step, else the last step (every
  // step done, the commissioning not finished).
  const brandsHintAt = lastOpen >= 0 ? lastOpen : milestones.length - 1;

  return (
    <ol className="space-y-4">
      {milestones.map((m, i) => {
        const label = stageLabel(m.stage, plan);
        const meta = MILESTONE_STATUS[m.status];
        return (
          <li key={m.id} className="relative pl-8">
            {i < milestones.length - 1 && (
              <span
                aria-hidden
                className="absolute left-[9px] top-7 h-[calc(100%+4px)] w-px bg-border"
              />
            )}
            <span className="absolute left-0 top-0.5">{STATUS_ICON[m.status]}</span>
            <div className="flex flex-col gap-2 rounded-md border p-3">
              <div className="flex items-start justify-between gap-2">
                <p
                  className={cn(
                    "text-sm font-medium",
                    m.status === "completed" && "text-muted-foreground",
                  )}
                >
                  {label}
                </p>
                <Badge className={cn("shrink-0 border-transparent text-xs", meta.badgeClass)}>
                  {meta.label}
                </Badge>
              </div>

              {m.completed_at && (
                <p className="text-xs text-muted-foreground">
                  Completed {formatDate(m.completed_at)}
                </p>
              )}

              {i === current && stageDays !== null && (
                <p
                  className={cn(
                    "flex items-center gap-1 text-xs font-medium",
                    STAGE_DAYS_TEXT_CLASS[stageDaysTone(stageDays)],
                  )}
                >
                  <Hourglass className="h-3.5 w-3.5" aria-hidden />
                  {currentStageNote(stageDays, plan)}
                </p>
              )}

              {canEdit ? (
                <form action={updateMilestone} className="mt-1 flex flex-col gap-2">
                  <input type="hidden" name="project_id" value={projectId} />
                  <input type="hidden" name="milestone_id" value={m.id} />
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <FormSelect
                      name="status"
                      aria-label={`Status for ${label}`}
                      defaultValue={m.status}
                      className="w-full sm:w-44"
                      options={STATUS_OPTIONS}
                    />
                    <Textarea
                      name="notes"
                      aria-label={`Notes for ${label}`}
                      defaultValue={m.notes ?? ""}
                      placeholder="Notes…"
                      rows={1}
                      className="flex-1"
                    />
                    <SubmitButton size="sm" variant="secondary" loadingText="Saving…">
                      Save
                    </SubmitButton>
                  </div>
                  {m.stage === FEASIBILITY_CAPTURE_STAGE &&
                    m.status !== "completed" &&
                    !feasibilityCaptured && (
                      <p className="text-xs text-muted-foreground">
                        Completing this records today as the KSEB feasibility
                        date, which starts its {KSEB_FEES.feasibilityValidityDays}-day
                        validity.
                      </p>
                    )}
                  {brandsMissing && i === brandsHintAt && (
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      Record the panel and inverter brands under Plant equipment before
                      commissioning — a solar plant is commissioned with both on record.
                    </p>
                  )}
                </form>
              ) : (
                m.notes && <p className="text-xs text-muted-foreground">{m.notes}</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
