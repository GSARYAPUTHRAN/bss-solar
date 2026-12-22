import { CheckCircle2, Circle, Clock, Hourglass } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { milestoneStamp } from "@/lib/domain/milestone-dates";
import { stageLabel } from "@/lib/domain/plan";
import { COORDINATOR_STAGE } from "@/lib/domain/project-progress";
import { currentStageNote, stageDaysTone } from "@/lib/domain/stage-clock";
import { MILESTONE_STATUS } from "@/lib/domain/status";
import type { MilestoneStatus, PlanType, ProjectMilestone } from "@/lib/types";
import { cn } from "@/lib/utils";
import { MilestoneForm } from "./milestone-form";
import { STAGE_DAYS_TEXT_CLASS } from "./stage-days";

const STATUS_ICON: Record<MilestoneStatus, React.ReactNode> = {
  completed: (
    <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden />
  ),
  in_progress: <Clock className="h-5 w-5 text-indigo-600 dark:text-indigo-400" aria-hidden />,
  pending: <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />,
};

/** Where the page's "update the meter step" link lands. */
export const METER_STEP_ID = "meter-step";

/**
 * A project's milestones as a vertical timeline: the eight steps of a solar
 * plant, or the single Handover step of a custom plan. Each says when it was
 * done and when, and by whom, it was last updated. Office staff update each
 * one in place; a coordinator of the sale updates the Meter Installation step
 * only (`meterEditable`); everyone else reads it. (A cancelled project's page
 * passes neither: its milestones stay as they were until it is reinstated.)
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
  meterEditable = false,
  today,
  stageDays = null,
  brandsMissing = false,
}: {
  projectId: string;
  /** In sort order. */
  milestones: ProjectMilestone[];
  plan: PlanType;
  canEdit: boolean;
  /** A coordinator of the sale on a live solar project: the meter step only. */
  meterEditable?: boolean;
  /** IST date from the server: the latest "Done on" day. */
  today: string;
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
        const stamp = milestoneStamp(m);
        const mode = canEdit ? "office" : meterEditable && m.stage === COORDINATOR_STAGE ? "meter" : null;
        return (
          <li
            key={m.id}
            id={m.stage === COORDINATOR_STAGE ? METER_STEP_ID : undefined}
            className="relative scroll-mt-20 pl-8"
          >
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

              {stamp && (
                <p className="text-xs text-muted-foreground" data-testid="milestone-stamp">
                  {stamp}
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

              {mode ? (
                <>
                  <MilestoneForm
                    mode={mode}
                    projectId={projectId}
                    milestoneId={m.id}
                    label={label}
                    status={m.status}
                    completedOn={m.completed_on ?? null}
                    notes={m.notes}
                    today={today}
                  />
                  {mode === "meter" && m.notes && (
                    <p className="text-xs text-muted-foreground">{m.notes}</p>
                  )}
                  {mode === "office" && brandsMissing && i === brandsHintAt && (
                    <p className="text-xs text-amber-800 dark:text-amber-300">
                      Record the panel and inverter brands under Plant equipment before
                      commissioning — a solar plant is commissioned with both on record.
                    </p>
                  )}
                </>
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
