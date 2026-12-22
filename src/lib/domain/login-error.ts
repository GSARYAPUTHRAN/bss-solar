/**
 * What the sign-in page may say. A message can also arrive in the address
 * (`/login?error=…`), which anyone can write and send as a link, so the page
 * shows only the sentences the sign-in itself produces and a plain fallback
 * for everything else — never the address's own words.
 */

/** Shown to an account that signs in but has no staff profile. */
export const NO_PROFILE =
  "This account is not set up for the console. Contact the office.";

/** Anything the page does not recognise. */
export const SIGN_IN_FAILED = "Could not sign you in. Please try again.";

/** Supabase Auth's "Invalid login credentials", in words staff use. */
export const WRONG_PASSWORD = "Wrong email or password. Check them and try again.";

const KNOWN: ReadonlySet<string> = new Set([
  NO_PROFILE,
  WRONG_PASSWORD,
  // Supabase Auth's own wording.
  "Email not confirmed",
  "User is banned",
  "Request rate limit reached",
]);

export function tooManyAttempts(minutes: number): string {
  return `Too many failed sign-in attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}
const TOO_MANY = /^Too many failed sign-in attempts\. Please try again in \d{1,3} minutes?\.$/;

/** The sentence to show for an `?error=` value; `undefined` when there is none. */
export function loginErrorMessage(value: string | string[] | undefined): string | undefined {
  const message = Array.isArray(value) ? value[0] : value;
  if (!message) return undefined;
  if (message === "Invalid login credentials") return WRONG_PASSWORD;
  return KNOWN.has(message) || TOO_MANY.test(message) ? message : SIGN_IN_FAILED;
}
