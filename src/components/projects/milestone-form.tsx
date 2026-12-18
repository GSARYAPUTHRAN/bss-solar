"use client";

import { useState } from "react";
import { setMeterInstallation, updateMilestone } from "@/app/(app)/projects/actions";
import { FormSelect } from "@/components/form-select";
import { SubmitButton } from "@/components/submit-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MILESTONE_STATUS, statusOptions } from "@/lib/domain/status";
import type { MilestoneStatus } from "@/lib/types";

const STATUS_OPTIONS = statusOptions(MILESTONE_STATUS);

/** Phone-first: 44 px controls and 16 px text (no zoom on focus) below `md`. */
const CONTROL = "h-11 md:h-8";

/**
 * One step's form on the project page. `office`: status, the day it was done,
 * notes (the office updates every step). `meter`: a coordinator of the sale
 * updating the Meter Installation step — status and the day, nothing else (the
 * database's `set_meter_installation` decides; no other step is theirs).
 *
 * Choosing "Completed" asks "Done on" — today (IST) unless a day is typed,
 * never later than `today`. A step that is already completed shows the day it
 * was done and lets it be corrected; a completed step with no day on record
 * (imported) leaves it blank, and saving a note keeps it blank.
 */
export function MilestoneForm({
  mode,
  projectId,
  milestoneId,
  label,
  status: initialStatus,
  completedOn,
  notes,
  today,
}: {
  mode: "office" | "meter";
  projectId: string;
  milestoneId: string;
  label: string;
  status: MilestoneStatus;
  /** The day it was done (YYYY-MM-DD); null when open or never recorded. */
  completedOn: string | null;
  notes: string | null;
  /** IST date from the server: the latest day allowed, and the default. */
  today: string;
}) {
  const [status, setStatus] = useState<MilestoneStatus>(initialStatus);
  // An open step is being completed now: it was done today unless said otherwise.
  const [day, setDay] = useState(initialStatus === "completed" ? (completedOn ?? "") : today);

  return (
    <form
      action={mode === "meter" ? setMeterInstallation : updateMilestone}
      className="mt-1 flex flex-col gap-2"
      data-testid={`milestone-form-${mode}`}
    >
      <input type="hidden" name="project_id" value={projectId} />
      {mode === "office" && <input type="hidden" name="milestone_id" value={milestoneId} />}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        <FormSelect
          name="status"
          aria-label={`Status for ${label}`}
          value={status}
          onValueChange={(next) => {
            setStatus(next as MilestoneStatus);
            // Reopened and completed again in the same visit: back to today.
            if (next === "completed" && initialStatus !== "completed") setDay(today);
          }}
          className="w-full data-[size=default]:h-11 sm:w-44 md:data-[size=default]:h-8"
          options={STATUS_OPTIONS}
        />
        {status === "completed" && (
          <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:w-44">
            <span>Done on</span>
            <Input
              type="date"
              name="completed_on"
              aria-label={`Done on for ${label}`}
              value={day}
              max={today}
              onChange={(event) => setDay(event.target.value)}
              className={`${CONTROL} text-base md:text-sm`}
            />
          </label>
        )}
        {mode === "office" && (
          <Textarea
            name="notes"
            aria-label={`Notes for ${label}`}
            defaultValue={notes ?? ""}
            placeholder="Notes…"
            rows={1}
            className="min-h-11 flex-1 sm:min-w-40"
          />
        )}
        <SubmitButton className="h-11 w-full sm:w-auto md:h-8" variant="secondary" loadingText="Saving…">
          Save
        </SubmitButton>
      </div>
    </form>
  );
}
