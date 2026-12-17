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

/**
 * Separators people put between several numbers in one phone field: a comma,
 * slash, semicolon, "&", "|", "or", a new line, or a note in brackets ("(wife)",
 * "(office)"). Brackets around digits alone — "(0484) 236-1234" — belong to the
 * number.
 */
const PHONE_SEPARATORS = /[,/;&|\r\n]|\bor\b|\([^)]*[a-z][^)]*\)/i;

/**
 * Looser separators, tried only when a piece between the ones above is not one
 * number as a whole: a spaced dash ("98470 11111 - 98470 22222") or a run of
 * two or more spaces.
 */
const SOFT_SEPARATORS = /\s-\s|\s{2,}/;

/**
 * A mobile-shaped run inside other text ("98470 11111 98470 22222", "Wife
 * 9847011111"): an optional +91, 0091, 91 or trunk 0, then ten digits starting
 * 6–9, written whole or as 5 and 5. Never the tail of a longer number.
 */
const MOBILE_SHAPED = /(?:(?:\+|00)\s*91[\s-]*|91[\s-]*|0)?[6-9]\d{4}[\s-]{0,3}\d{5}(?!\d)/g;

/** An Indian mobile number without its country code: 10 digits, first 6–9. */
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/**
 * Why a phone field gives no WhatsApp number:
 *   - `missing`: nothing typed;
 *   - `country_code`: a "+" (or "00") straight before what reads as a 10-digit
 *     Indian mobile — "+98470 11111" would open a chat with a number in Iran
 *     (+98), so it is not guessed either way;
 *   - `unreadable`: no number in it can take WhatsApp (a landline, a number of
 *     the wrong length, words).
 */
export type WhatsappNumberProblem = "missing" | "country_code" | "unreadable";

export type WhatsappNumberReading =
  | { number: string; problem: null }
  | { number: null; problem: WhatsappNumberProblem };

/** One piece of the field, read: a number, a country code to check, or nothing. */
type PieceReading = { number: string } | { countryCode: true } | null;

const COUNTRY_CODE: PieceReading = { countryCode: true };

/** An Indian number without its country code (a trunk 0 allowed): `91…` if it is a mobile. */
function indianMobile(national: string): string | null {
  const number =
    national.length === 11 && national.startsWith("0") ? national.slice(1) : national;
  return INDIAN_MOBILE.test(number) ? `91${number}` : null;
}

function asReading(number: string | null): PieceReading {
  return number ? { number } : null;
}

/**
 * Whether the country code was written apart from the number after "+" / "00":
 * a first group of one to three digits with more after it ("+65 9123 4567").
 */
function countryCodeApart(groups: string[], viaZeros: boolean): boolean {
  const rest = [...groups];
  if (viaZeros && rest.length > 0) {
    if (rest[0] === "00") rest.shift();
    else rest[0] = rest[0].slice(2);
  }
  return rest.length > 1 && rest[0].length >= 1 && rest[0].length <= 3;
}

/**
 * One typed number in WhatsApp's form — the country code and the number, digits
 * only — or null when it cannot take WhatsApp.
 *
 *   - `98470 11111`, `098470 11111`, `91 98470 11111`, `+91 98470 11111`,
 *     `0091-98470-11111` → `919847011111` (an Indian mobile, however typed);
 *   - `+1 415 555 2671`, `00 44 20 7946 0958`, `+65 9123 4567` → kept as typed
 *     (a foreign number written with its country code, 8 to 15 digits);
 *   - `+98470 11111`, `+9847011111` → the country code must be checked: ten
 *     digits that read as an Indian mobile with a "+" before them and no
 *     country code of their own;
 *   - `0471-2439322`, `+91 471 243 9322` → null (a landline cannot take
 *     WhatsApp), and so is anything else: a number written without "+" (or
 *     "00") is only understood when it is an Indian mobile.
 */
function readPiece(piece: string): PieceReading {
  const trimmed = piece.trim();
  const groups = trimmed.match(/\d+/g) ?? [];
  let digits = groups.join("");
  // "+" or the international prefix "00": the country code comes first.
  let international = trimmed.startsWith("+");
  const viaZeros = digits.startsWith("00");
  if (viaZeros) {
    digits = digits.slice(2);
    international = true;
  }

  // No country code starts with 0: "+ 098470 11111" is a national number.
  if (international && !digits.startsWith("0")) {
    if (INDIAN_MOBILE.test(digits) && !countryCodeApart(groups, viaZeros)) return COUNTRY_CODE;
    // India: a mobile only — any other Indian number is a landline.
    if (digits.startsWith("91")) return asReading(indianMobile(digits.slice(2)));
    return digits.length >= 8 && digits.length <= 15 ? { number: digits } : null;
  }
  // A national number, or India's code typed without the "+".
  return asReading(
    indianMobile(digits) ?? (digits.startsWith("91") ? indianMobile(digits.slice(2)) : null),
  );
}

/**
 * The first Indian mobile written somewhere inside `text` — between words, or
 * next to another number with a single space. Never one with a bare "+" (or
 * "00") before it: that is the country-code question, not a mobile.
 */
function scanForMobile(text: string): string | null {
  for (const match of text.matchAll(MOBILE_SHAPED)) {
    const before = text.slice(0, match.index);
    // The tail of a longer number, or after a bare "+" / "00".
    if (/\d$/.test(before) || /(?:\+|(?:^|\D)00)\s*$/.test(before)) continue;
    const reading = readPiece(match[0]);
    if (reading && "number" in reading) return reading.number;
  }
  return null;
}

/**
 * The number WhatsApp knows the customer by, or why there is none. A free-text
 * phone field may hold several numbers ("0471-2439322, 98470 11111", "98470
 * 11111 (wife) 98470 22222", one per line …): the first that can take WhatsApp
 * is used — landlines are skipped. Each piece is read whole first, then split
 * at a spaced dash or a run of spaces, then searched for a mobile number.
 */
export function readWhatsappNumber(phone: string | null | undefined): WhatsappNumberReading {
  if (!phone?.trim()) return { number: null, problem: "missing" };

  let countryCode = false;
  const take = (reading: PieceReading): string | null => {
    if (reading && "countryCode" in reading) countryCode = true;
    return reading && "number" in reading ? reading.number : null;
  };

  for (const piece of phone.split(PHONE_SEPARATORS)) {
    if (!piece.trim()) continue;
    const whole = take(readPiece(piece));
    if (whole) return { number: whole, problem: null };

    const parts = piece.split(SOFT_SEPARATORS);
    if (parts.length > 1) {
      for (const part of parts) {
        const number = take(readPiece(part));
        if (number) return { number, problem: null };
      }
    }

    const found = scanForMobile(piece);
    if (found) return { number: found, problem: null };
  }
  return { number: null, problem: countryCode ? "country_code" : "unreadable" };
}

/**
 * The number WhatsApp knows the customer by (country code and number, digits
 * only, as `wa.me` wants it), or null when none of the numbers typed in a
 * free-text phone field can take WhatsApp (`readWhatsappNumber` says why).
 */
export function whatsappNumber(phone: string | null | undefined): string | null {
  return readWhatsappNumber(phone).number;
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
