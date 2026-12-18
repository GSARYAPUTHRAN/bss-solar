import { fail, ok, type ActionResult } from "@/lib/result";
import { isUuid } from "./notification-input";

/**
 * One submission of a money form — record a payment, KSEB fee or refund, write
 * a balance off, pay an incentive instalment. The browser makes the id when the
 * dialog opens and sends it with every submit of that form, so a double tap, or
 * a retry after a response lost on a weak mobile signal, carries the same id.
 * The database keeps one ledger row per id (payments.request_id and
 * coordinator_incentive_payments.request_id, unique when set), and the server
 * answers a repeat with the entry the first send recorded.
 */

/** The hidden field a money form carries its request id in. */
export const REQUEST_ID_FIELD = "request_id";

/** A form whose id was already used for a different entry (another sale or person). */
export const REQUEST_ID_REUSED =
  "This form was already used for another entry — close it and open it again.";

/** A request id that is not one the browser makes (a tampered or broken page). */
export const REQUEST_ID_INVALID =
  "This form could not be checked — close it and open it again.";

/**
 * A fresh request id: a random (version 4) UUID. `crypto.randomUUID` exists only
 * in secure contexts (HTTPS, localhost); `getRandomValues` everywhere, so a page
 * opened over a plain-http LAN address still gets one.
 */
export function newRequestId(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The request id a submitted form carries. `null` when there is none — a page
 * from before request ids, which records as it always did, without the repeat
 * check. Refused when it is not a UUID: server actions are public endpoints,
 * and a malformed id would otherwise only fail in the database.
 */
export function parseRequestId(value: FormDataEntryValue | null): ActionResult<string | null> {
  if (value === null) return ok(null);
  if (typeof value !== "string") return fail(REQUEST_ID_INVALID);
  const raw = value.trim();
  if (!raw) return ok(null);
  return isUuid(raw) ? ok(raw.toLowerCase()) : fail(REQUEST_ID_INVALID);
}

/**
 * A form sent again with different values — the first send landed, its answer
 * was lost, and the person then corrected the amount, kind or date before
 * sending again. That is not a repeat: answering it as one would report the
 * correction as saved while the ledger keeps the first entry. Refused, naming
 * what was saved, so the dialog stays open and the person edits that entry.
 */
export function alreadySavedAs(what: string, date: string): string {
  return `This form was already saved as ${what} on ${date}. Close it and edit that entry instead.`;
}
