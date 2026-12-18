"use client";

import { useEffect, useState } from "react";

/**
 * How long a save may go unanswered before the person is told and the dialog
 * around it lets go. Chrome sets no timeout of its own on a server action, and
 * on a weak mobile signal a request can hang for minutes.
 */
export const SAVE_NO_ANSWER_MS = 20_000;

/** What a form shows once its save has gone unanswered that long. */
export const SAVE_NO_ANSWER_MESSAGE =
  "No answer from the server yet — check your connection. You can close this and try again.";

/** The same, for a money form: its request id makes a resend safe. */
export const MONEY_NO_ANSWER_MESSAGE =
  "No answer from the server yet — check your connection. You can close this and send it again: it will not be recorded twice.";

/**
 * Whether a save that is still pending has gone unanswered for
 * `SAVE_NO_ANSWER_MS` — never a spinner the person cannot get away from
 * (D0). Back to false as soon as the save settles.
 */
export function useNoAnswer(pending: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setLate(true), SAVE_NO_ANSWER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [pending]);
  return pending && late;
}
