/**
 * Links that put a site one tap away for field staff: dial the customer, open
 * the address in Google Maps (which hands off to the native app on a phone), or
 * open a WhatsApp chat with an update already typed. Return `null` when there
 * is nothing usable to link.
 */

/**
 * A `tel:` URI for a free-text phone number. Keeps a leading `+` and the
 * digits; drops spaces, dashes, brackets and dots that people type.
 */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 3) return null;
  return `tel:${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

/** A Google Maps search for an address (cross-platform "Maps URLs" API). */
export function mapsSearchHref(address: string | null | undefined): string | null {
  const query = address?.replace(/\s+/g, " ").trim();
  if (!query) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** Separators people use between several numbers in one phone field. */
const PHONE_SEPARATORS = /[,/;]|\bor\b/i;

/** An Indian mobile number without its country code: 10 digits, first 6–9. */
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/** An Indian number without its country code (a trunk 0 allowed): `91…` if it is a mobile. */
function indianMobile(national: string): string | null {
  const number =
    national.length === 11 && national.startsWith("0") ? national.slice(1) : national;
  return INDIAN_MOBILE.test(number) ? `91${number}` : null;
}

/**
 * One typed number in WhatsApp's form — the country code and the number, digits
 * only — or null when it cannot take WhatsApp.
 *
 *   - `98470 11111`, `098470 11111`, `91 98470 11111`, `+91 98470 11111`,
 *     `0091-98470-11111` → `919847011111` (an Indian mobile, however typed);
 *   - `+1 415 555 2671`, `00 44 20 7946 0958` → kept as typed (a foreign number
 *     written with its country code, 8 to 15 digits);
 *   - `0471-2439322`, `+91 471 243 9322` → null (a landline cannot take
 *     WhatsApp), and so is anything else: a number written without "+" (or
 *     "00") is only understood when it is an Indian mobile.
 */
function whatsappDigits(candidate: string): string | null {
  const trimmed = candidate.trim();
  let digits = trimmed.replace(/\D/g, "");
  // "+" or the international prefix "00": the country code comes first.
  let international = trimmed.startsWith("+");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
    international = true;
  }

  // No country code starts with 0: "+ 098470 11111" is a national number.
  if (international && !digits.startsWith("0")) {
    // India: a mobile only — any other Indian number is a landline.
    if (digits.startsWith("91")) return indianMobile(digits.slice(2));
    return digits.length >= 8 && digits.length <= 15 ? digits : null;
  }
  // A national number, or India's code typed without the "+".
  return indianMobile(digits) ?? (digits.startsWith("91") ? indianMobile(digits.slice(2)) : null);
}

/**
 * The number WhatsApp knows the customer by (country code and number, digits
 * only, as `wa.me` wants it), or null when none of the numbers typed in a
 * free-text phone field can take WhatsApp. A field may hold several numbers
 * ("0471-2439322, 98470 11111", "98470 11111 or 98470 22222"): the first one
 * that is a mobile number is used — landlines are skipped.
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  for (const candidate of phone.split(PHONE_SEPARATORS)) {
    const digits = whatsappDigits(candidate);
    if (digits) return digits;
  }
  return null;
}

/**
 * A free "click to chat" link: opens WhatsApp (the app on a phone, WhatsApp Web
 * on a PC) in a chat with the customer, the message already typed — the person
 * still presses Send. Null when the phone field holds no WhatsApp number.
 * Render it as a plain `<a target="_blank" rel="noopener noreferrer">`.
 */
export function whatsappHref(phone: string | null | undefined, text: string): string | null {
  const number = whatsappNumber(phone);
  if (!number) return null;
  const chat = `https://wa.me/${number}`;
  return text ? `${chat}?text=${encodeURIComponent(text)}` : chat;
}
