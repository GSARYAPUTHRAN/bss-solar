import { describe, expect, it } from "vitest";
import {
  TICKET_AGE_ALERT_HOURS,
  TICKET_AGE_WARN_HOURS,
  formatTicketDuration,
  ticketAge,
  ticketAgeTone,
} from "./ticket-age";
import type { TicketStatus } from "@/lib/types";

const RAISED = "2026-12-10T04:30:00Z"; // 10:00 IST
const at = (minutesAfter: number) => new Date(RAISED).getTime() + minutesAfter * 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

describe("formatTicketDuration", () => {
  it.each<[number, string]>([
    [0, "<1m"],
    [0.9, "<1m"],
    [1, "1m"],
    [45, "45m"],
    [59, "59m"],
    [60, "1h"],
    [61, "1h 1m"],
    [3 * HOUR + 10, "3h 10m"],
    [23 * HOUR + 59, "23h 59m"],
    [DAY, "1d"],
    [DAY + 59, "1d"],
    [2 * DAY + 5 * HOUR, "2d 5h"],
    [2 * DAY + 5 * HOUR + 59, "2d 5h"],
    [40 * DAY, "40d"],
  ])("%d minutes read %s", (minutes, label) => {
    expect(formatTicketDuration(minutes)).toBe(label);
  });

  it("never shows a negative span (a clock running behind)", () => {
    expect(formatTicketDuration(-5)).toBe("<1m");
  });
});

describe("ticketAgeTone", () => {
  it("is neutral under a day, amber from a day, red from three days", () => {
    expect(TICKET_AGE_WARN_HOURS).toBe(24);
    expect(TICKET_AGE_ALERT_HOURS).toBe(72);
    expect(ticketAgeTone(0)).toBe("neutral");
    expect(ticketAgeTone(DAY - 1)).toBe("neutral");
    expect(ticketAgeTone(DAY)).toBe("warn");
    expect(ticketAgeTone(3 * DAY - 1)).toBe("warn");
    expect(ticketAgeTone(3 * DAY)).toBe("alert");
    expect(ticketAgeTone(30 * DAY)).toBe("alert");
  });
});

describe("ticketAge — an active ticket", () => {
  it.each<TicketStatus>(["open", "scheduled", "in_progress"])(
    "a %s ticket counts the time since it was raised",
    (status) => {
      expect(ticketAge({ status, createdAt: RAISED }, at(2 * DAY + 5 * HOUR + 7))).toEqual({
        kind: "open",
        label: "2d 5h",
        minutes: 2 * DAY + 5 * HOUR + 7,
        tone: "warn",
      });
    },
  );

  it("ticks over by the minute and changes tone at a day and three days", () => {
    const age = (m: number) => ticketAge({ status: "open", createdAt: RAISED }, at(m));
    expect(age(45)).toMatchObject({ label: "45m", tone: "neutral" });
    expect(age(3 * HOUR + 10)).toMatchObject({ label: "3h 10m", tone: "neutral" });
    expect(age(DAY)).toMatchObject({ label: "1d", tone: "warn" });
    expect(age(3 * DAY)).toMatchObject({ label: "3d", tone: "alert" });
  });

  it("ignores closed_at and the service date while the ticket is open", () => {
    expect(
      ticketAge(
        { status: "open", createdAt: RAISED, closedAt: "2026-12-11T04:30:00Z", serviceDate: "2026-12-10" },
        at(30),
      ),
    ).toMatchObject({ kind: "open", label: "30m" });
  });

  it("reads a raise time in the future (clock skew) as just raised", () => {
    expect(ticketAge({ status: "open", createdAt: RAISED }, at(-10))).toMatchObject({
      label: "<1m",
      minutes: 0,
      tone: "neutral",
    });
  });

  it("shows nothing when the raise time cannot be read", () => {
    expect(ticketAge({ status: "open", createdAt: "not a date" }, at(0))).toBeNull();
    expect(ticketAge({ status: "open", createdAt: "" }, at(0))).toBeNull();
  });
});

describe("ticketAge — a closed ticket", () => {
  it.each<TicketStatus>(["completed", "cancelled"])(
    "a %s ticket says how long it took, from raised to closed",
    (status) => {
      expect(
        ticketAge(
          { status, createdAt: RAISED, closedAt: new Date(at(3 * DAY + 2 * HOUR)).toISOString() },
          at(100 * DAY),
        ),
      ).toEqual({ kind: "closed", label: "Closed in 3d 2h" });
    },
  );

  it("falls back to the service date, in whole days, for a ticket closed before the timer existed", () => {
    expect(
      ticketAge({ status: "completed", createdAt: RAISED, closedAt: null, serviceDate: "2026-12-13" }, at(0)),
    ).toEqual({ kind: "closed", label: "Closed in 3d" });
    expect(
      ticketAge({ status: "completed", createdAt: RAISED, serviceDate: "2026-12-10" }, at(0)),
    ).toEqual({ kind: "closed", label: "Closed the same day" });
  });

  it("counts the raised day in India time", () => {
    // 20:00 UTC on the 9th is 01:30 IST on the 10th: the same day as a visit on the 10th.
    expect(
      ticketAge(
        { status: "completed", createdAt: "2026-12-09T20:00:00Z", serviceDate: "2026-12-10" },
        at(0),
      ),
    ).toEqual({ kind: "closed", label: "Closed the same day" });
  });

  it("shows nothing rather than a guess: no closed time and no usable service date", () => {
    expect(ticketAge({ status: "completed", createdAt: RAISED }, at(0))).toBeNull();
    expect(ticketAge({ status: "cancelled", createdAt: RAISED, serviceDate: "garbage" }, at(0))).toBeNull();
    // A visit dated before the ticket was raised is a typo, not a duration.
    expect(
      ticketAge({ status: "completed", createdAt: RAISED, serviceDate: "2026-12-01" }, at(0)),
    ).toBeNull();
  });
});
