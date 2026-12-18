"use client";

import { useEffect, useRef, useState } from "react";
import { FormField } from "@/components/layout";
import { Input } from "@/components/ui/input";
import { isPlanType } from "@/lib/domain/plan";
import { SITE_SURVEY_LOCKED_ERROR } from "@/lib/domain/work-order-feasibility";
import { formatDate } from "@/lib/format";
import type { PlanType } from "@/lib/types";

/** Phone-first: 44 px tall, 16 px text (no zoom on focus). */
const FIELD = "h-11 text-base md:h-8 md:text-sm";
const LOCKED = `${FIELD} bg-muted/50`;

const HINT =
  "The day the site survey was done. Save it on its own if the KSEB feasibility date is not in yet — the office approves a solar sale only with both.";

/**
 * The day the site survey was done, next to the KSEB feasibility date in the
 * work order's KSEB block. Solar plants only (a custom plan has no survey): it
 * watches the form's `plan_type` like the feasibility field does, and is kept
 * hidden and disabled — neither posted nor required — for a custom plan. Never
 * later than `today` (IST). A coordinator may set and correct it while the
 * order is pending; once the office has approved or rejected it, `locked`
 * shows it read-only and leaves it out of the submission.
 */
export function SiteSurveyDateField({
  defaultValue,
  defaultPlan,
  today,
  locked = false,
}: {
  defaultValue?: string | null;
  defaultPlan: PlanType;
  /** IST date from the server — the latest allowed. */
  today: string;
  locked?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [plan, setPlan] = useState<PlanType>(defaultPlan);

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const read = () => {
      const posted = new FormData(form).get("plan_type");
      if (typeof posted === "string" && isPlanType(posted)) setPlan(posted);
    };
    read();
    form.addEventListener("change", read);
    return () => form.removeEventListener("change", read);
  }, []);

  const solar = plan === "solar";
  if (locked) {
    return (
      <div ref={ref} className="contents">
        {solar && (
          <FormField label="Site survey date" htmlFor="site_survey_on" hint={SITE_SURVEY_LOCKED_ERROR}>
            <Input
              id="site_survey_on"
              value={defaultValue ? formatDate(defaultValue) : "Not recorded"}
              readOnly
              className={LOCKED}
            />
          </FormField>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className="contents">
      <FormField
        label="Site survey date"
        htmlFor="site_survey_on"
        hint={HINT}
        className={solar ? undefined : "hidden"}
      >
        <Input
          id="site_survey_on"
          name="site_survey_on"
          type="date"
          max={today}
          defaultValue={defaultValue ?? ""}
          className={FIELD}
          disabled={!solar}
        />
      </FormField>
    </div>
  );
}
