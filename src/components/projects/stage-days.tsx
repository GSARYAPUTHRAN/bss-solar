import { Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  STAGE_DAYS_TONE_CLASS,
  formatStageDays,
  stageDaysChipLabel,
  stageDaysSuffix,
  stageDaysTone,
  type StageDaysTone,
} from "@/lib/domain/stage-clock";
import { cn } from "@/lib/utils";

/** Text colours of each tone, for a line of text rather than a badge. */
export const STAGE_DAYS_TEXT_CLASS: Record<StageDaysTone, string> = {
  neutral: "text-muted-foreground",
  warn: "text-amber-700 dark:text-amber-300",
  alert: "text-red-700 dark:text-red-300",
};

/**
 * "12 days in stage" with a clock — the board card's chip, amber from a week,
 * red from two. Nothing once the project is commissioned or cancelled (the
 * view's `days_in_stage` is null).
 */
export function StageDaysChip({
  days,
  className,
}: {
  days: number | null | undefined;
  className?: string;
}) {
  if (days == null) return null;
  return (
    <Badge
      className={cn("border-transparent", STAGE_DAYS_TONE_CLASS[stageDaysTone(days)], className)}
    >
      <Clock aria-hidden />
      {stageDaysChipLabel(days)}
    </Badge>
  );
}

/** The list's "In stage" cell: "12 days", "Today", or a dash. */
export function StageDaysCell({ days }: { days: number | null | undefined }) {
  if (days == null) return <span className="text-muted-foreground">—</span>;
  const label = formatStageDays(days);
  return (
    <Badge className={cn("border-transparent", STAGE_DAYS_TONE_CLASS[stageDaysTone(days)])}>
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </Badge>
  );
}

/** "· 12 days" after the stage name in the list's stage cell. */
export function StageDaysSuffix({ days }: { days: number | null | undefined }) {
  if (days == null) return null;
  return (
    <span className={cn("text-xs whitespace-nowrap", STAGE_DAYS_TEXT_CLASS[stageDaysTone(days)])}>
      {stageDaysSuffix(days)}
    </span>
  );
}
