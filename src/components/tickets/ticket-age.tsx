"use client";

import { useSyncExternalStore } from "react";
import { Timer } from "lucide-react";
import { ticketAge, type TicketAgeInput, type TicketAgeTone } from "@/lib/domain/ticket-age";
import { cn } from "@/lib/utils";

const MINUTE = 60_000;

const TONE: Record<TicketAgeTone, string> = {
  neutral: "text-muted-foreground",
  warn: "font-medium text-amber-700 dark:text-amber-300",
  alert: "font-medium text-red-700 dark:text-red-300",
};

/** Checked a few times a minute; React re-renders only when the minute turns. */
function subscribe(onChange: () => void): () => void {
  const id = setInterval(onChange, 15_000);
  return () => clearInterval(id);
}

function currentMinute(): number {
  return Math.floor(Date.now() / MINUTE);
}

/**
 * The time now, to the minute, kept live. Server rendering and hydration use
 * the server's `serverNow`, so the first paint matches; from then on the
 * browser's clock takes over.
 */
export function useMinuteClock(serverNow: number): number {
  const minute = useSyncExternalStore(subscribe, currentMinute, () =>
    Math.floor(serverNow / MINUTE),
  );
  return minute * MINUTE;
}

/**
 * A ticket's age, updated every minute: how long an active ticket has waited
 * since it was raised ("2d 5h", amber from a day, red from three days), or how
 * long a closed one took ("Closed in 3d 2h"). `now` is the server's time
 * (epoch ms) when the page was rendered. `verbose` spells it out for a page
 * header ("Open for 2d 5h", "Raised just now" in its first minute); the compact form suits tables and cards.
 */
export function TicketAge({
  ticket,
  now,
  verbose = false,
  className,
}: {
  ticket: TicketAgeInput;
  now: number;
  verbose?: boolean;
  className?: string;
}) {
  const clock = useMinuteClock(now);
  const age = ticketAge(ticket, clock);
  if (!age) return null;

  if (age.kind === "closed") {
    return (
      <span className={cn("inline-flex items-center gap-1.5 text-sm text-muted-foreground", className)}>
        <Timer className="h-4 w-4 shrink-0" aria-hidden />
        {age.label}
      </span>
    );
  }

  // A request is not an open ticket yet: it waits.
  const verb = ticket.approval === "pending" ? "Waiting" : "Open";
  const justNow = age.minutes < 1;
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 text-sm tabular-nums", TONE[age.tone], className)}
      title={justNow ? "Raised just now" : `${verb} for ${age.label} since it was raised`}
    >
      <Timer className="h-4 w-4 shrink-0" aria-hidden />
      {justNow
        ? verbose
          ? "Raised just now"
          : "Just now"
        : verbose
          ? `${verb} for ${age.label}`
          : age.label}
    </span>
  );
}
