"use client";

import { useState } from "react";
import type { SystemType } from "@/lib/domain/plant-details";
import {
  SYSTEM_TYPE_LOCKED_ERROR,
  systemTypeChoiceLabel,
  systemTypeChoices,
} from "@/lib/domain/work-order-system-type";
import { cn } from "@/lib/utils";

const HINT = "What was sold — the project takes it when the office approves the sale.";

/**
 * On-grid or Hybrid, for a solar plant (posted as `system_type`). Kept in the
 * page for a custom plan — hidden, its radios disabled so nothing is posted —
 * so flipping back to solar keeps the choice. Required when a solar order is
 * logged (`required`; the server asks the same). When `locked` (a coordinator,
 * once the office has reviewed an order that has one) it is shown, not posted,
 * and the server keeps the stored type.
 */
export function SystemTypeField({
  defaultValue,
  active,
  required = false,
  locked = false,
}: {
  defaultValue: SystemType | null;
  /** The plan is a solar plant. */
  active: boolean;
  required?: boolean;
  locked?: boolean;
}) {
  const [value, setValue] = useState<SystemType | null>(defaultValue);
  const choices = systemTypeChoices(defaultValue);

  if (locked && defaultValue) {
    return active ? (
      <p className="text-sm text-muted-foreground" data-testid="system-type-locked">
        <span className="font-medium text-foreground">System type:</span>{" "}
        {systemTypeChoiceLabel(defaultValue)} — {SYSTEM_TYPE_LOCKED_ERROR}
      </p>
    ) : null;
  }

  return (
    <fieldset
      className={cn("min-w-0 space-y-2", !active && "hidden")}
      aria-describedby="system_type-hint"
      disabled={!active}
    >
      <legend className="mb-2 text-sm leading-none font-medium">
        System type
        {required && (
          <span className="text-destructive" aria-hidden="true">
            {" "}
            *
          </span>
        )}
      </legend>
      <div
        className={cn(
          "grid gap-1 rounded-lg bg-muted p-1",
          choices.length > 2 ? "grid-cols-3" : "grid-cols-2",
        )}
      >
        {choices.map((choice) => (
          <label
            key={choice}
            className="flex min-h-11 cursor-pointer items-center justify-center rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors has-checked:bg-background has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-3 has-focus-visible:ring-ring/50 md:min-h-8"
          >
            <input
              type="radio"
              name="system_type"
              value={choice}
              checked={value === choice}
              onChange={() => setValue(choice)}
              required={required}
              className="sr-only"
            />
            {systemTypeChoiceLabel(choice)}
          </label>
        ))}
      </div>
      <p id="system_type-hint" className="text-xs text-muted-foreground">
        {required ? HINT : `${HINT} Leave it if you do not know.`}
      </p>
    </fieldset>
  );
}
