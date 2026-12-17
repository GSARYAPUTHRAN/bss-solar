"use client";

import { useEffect, useRef, useState } from "react";
import { FormField } from "@/components/layout";
import { Input } from "@/components/ui/input";
import { KSEB_FEES } from "@/lib/domain/kseb";
import { isPlanType } from "@/lib/domain/plan";
import { FEASIBILITY_LOCKED_ERROR } from "@/lib/domain/work-order-feasibility";
import { formatDate } from "@/lib/format";
import type { PlanType } from "@/lib/types";
import { TOUCH_INPUT } from "./touch";

const RULE = `Valid ${KSEB_FEES.feasibilityValidityDays} days from this date and never renewed — commission the plant before then.`;
const LOCKED_INPUT = `${TOUCH_INPUT} bg-muted/50`;

/**
 * The KSEB feasibility date in the work order's KSEB block. Solar plants only:
 * the plan is chosen in a sibling (PlanFields), so this watches the form's
 * `plan_type` and steps aside for a custom plan, which has no KSEB process (the
 * server drops a date posted with one anyway).
 *
 * Required when a solar order is logged (`required`) and when an order that
 * started as a custom plan is switched to solar (the server asks the same), and
 * never later than `today`. When `locked` (a coordinator, once the office has
 * reviewed the order and the date is set) it is shown read-only and left out of
 * the submission; the server keeps the stored date.
 */
export function FeasibilityDateField({
  defaultValue,
  defaultPlan,
  today,
  required = false,
  locked = false,
}: {
  defaultValue?: string | null;
  /** The plan the form starts with (a new order: solar). */
  defaultPlan: PlanType;
  /** IST date from the server — the latest allowed. */
  today: string;
  required?: boolean;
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
  // A custom plan turned into a solar plant is a new solar sale: it needs its date.
  const mustFill = required || (solar && defaultPlan !== "solar");
  if (locked) {
    return (
      <div ref={ref} className="contents">
        {solar && (
          <FormField
            label="KSEB feasibility date"
            htmlFor="feasibility_date"
            hint={FEASIBILITY_LOCKED_ERROR}
          >
            <Input
              id="feasibility_date"
              value={formatDate(defaultValue ?? null)}
              readOnly
              className={LOCKED_INPUT}
            />
          </FormField>
        )}
      </div>
    );
  }

  // Kept in the page for a custom plan, hidden and disabled (so neither posted
  // nor required): flipping back to solar keeps what was typed.
  return (
    <div ref={ref} className="contents">
      <FormField
        label="KSEB feasibility date"
        htmlFor="feasibility_date"
        required={mustFill}
        hint={mustFill ? RULE : `${RULE} Leave blank if KSEB has not issued it yet.`}
        className={solar ? undefined : "hidden"}
      >
        <Input
          id="feasibility_date"
          name="feasibility_date"
          type="date"
          max={today}
          defaultValue={defaultValue ?? ""}
          className={TOUCH_INPUT}
          required={mustFill}
          disabled={!solar}
        />
      </FormField>
    </div>
  );
}
