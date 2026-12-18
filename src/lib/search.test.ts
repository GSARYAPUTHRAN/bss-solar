import { describe, expect, it } from "vitest";
import { normaliseConsumerNumber } from "@/lib/domain/duplicate-sales";
import {
  CONSUMER_DIGITS_COLUMN,
  ENGINEER_TICKET_SEARCH,
  MIN_SEARCH_DIGITS,
  PHONE_DIGITS_COLUMN,
  PROJECT_SEARCH,
  SITE_SEARCH,
  TICKET_SEARCH,
  WORK_ORDER_SEARCH,
  defineSearch,
  digitsOnly,
  matchesSearch,
  phoneNeedle,
  searchFilter,
  searchHref,
  searchNumbers,
} from "./search";

interface Row {
  client_name: string | null;
  client_phone: string | null;
  consumer_number: string | null;
  address: string | null;
}

const SPEC = defineSearch<Row>({
  text: ["client_name", "client_phone", "consumer_number", "address"],
  consumer: "consumer_number",
  phone: "client_phone",
  placeholder: "Search…",
});

function row(over: Partial<Row> = {}): Row {
  return {
    client_name: "Anand Kumar",
    client_phone: "98470 11111",
    consumer_number: "1156 30-4/012.5",
    address: "TC 12/345, Kowdiar",
    ...over,
  };
}

/** The `or()` filter split into its conditions. */
function conditions(q: string, spec = SPEC): string[] {
  return searchFilter(q, spec)?.split(",") ?? [];
}

describe("digitsOnly — the twin of SQL digits_only()", () => {
  it.each([
    ["98470 11111", "9847011111"],
    ["+91 98470-11111", "919847011111"],
    ["0471-2439322, 98470 11111", "04712439322" + "9847011111"],
    ["no number", null],
    ["", null],
    [null, null],
    [undefined, null],
  ])("%j → %j", (input, digits) => {
    expect(digitsOnly(input)).toBe(digits);
  });
});

describe("phoneNeedle — a typed phone as it sits in a stored one", () => {
  it.each([
    ["9847011111", "9847011111"],
    // Country code and trunk zero, however many of them, while > 10 digits.
    ["919847011111", "9847011111"],
    ["09847011111", "9847011111"],
    ["00919847011111", "9847011111"],
    ["9104712439322", "4712439322"],
    ["04712439322", "4712439322"],
    // Ten digits or fewer are left alone, a landline's trunk 0 included.
    ["0471243932", "0471243932"],
    ["1145678901234", "1145678901234"],
  ])("%s → %s", (digits, needle) => {
    expect(phoneNeedle(digits)).toBe(needle);
  });
});

describe("searchNumbers", () => {
  it(`needs at least ${MIN_SEARCH_DIGITS} digits to be a number search`, () => {
    expect(searchNumbers("Anand")).toBeNull();
    expect(searchNumbers("TC 12")).toBeNull();
    expect(searchNumbers("123")).toBeNull();
    expect(searchNumbers("1234")).toEqual({ consumer: "1234", phone: "1234" });
  });

  it("keeps every digit of a consumer number, and drops a phone's +91 or 0", () => {
    expect(searchNumbers("+91 98470 11111")).toEqual({
      consumer: "919847011111",
      phone: "9847011111",
    });
    // A 13-digit KSEB number starting 11 is not a phone with a country code.
    expect(searchNumbers("11456 7890-1234")).toEqual({
      consumer: "1145678901234",
      phone: "1145678901234",
    });
  });
});

describe("searchFilter — the PostgREST or()", () => {
  it("is null when there is nothing to search for", () => {
    expect(searchFilter("", SPEC)).toBeNull();
    expect(searchFilter("   ", SPEC)).toBeNull();
    expect(searchFilter(",()%*\\\"", SPEC)).toBeNull();
  });

  it("matches the text columns as typed, and nothing else for a word", () => {
    expect(conditions("Anand")).toEqual([
      "client_name.ilike.%Anand%",
      "client_phone.ilike.%Anand%",
      "consumer_number.ilike.%Anand%",
      "address.ilike.%Anand%",
    ]);
  });

  it("finds a consumer number typed with spaces, dashes, slashes and dots by its digits", () => {
    const found = conditions("1156 30-4/012.5");
    expect(found).toContain("consumer_number.ilike.%1156 30-4/012.5%");
    expect(found).toContain(`${CONSUMER_DIGITS_COLUMN}.like.%11563040125%`);
    expect(found).toContain(`${PHONE_DIGITS_COLUMN}.like.%11563040125%`);
    // The same number typed straight finds the same digits.
    expect(conditions("11563040125")).toContain("consumer_digits.like.%11563040125%");
  });

  it.each([
    ["+91 98470 11111"],
    ["+91-98470-11111"],
    ["0 98470 11111"],
    ["98470 11111"],
    ["9847011111"],
  ])("finds the phone %s by its last ten digits", (typed) => {
    expect(conditions(typed)).toContain("client_phone_digits.like.%9847011111%");
  });

  it("finds a landline typed with its STD code's trunk zero", () => {
    expect(conditions("0471 2439322")).toContain("client_phone_digits.like.%4712439322%");
  });

  it("takes out what would break or() — commas, brackets, quotes — and the ilike wildcards", () => {
    const filter = searchFilter('Anand, "Kumar" (Kowdiar) 100%*\\', SPEC)!;
    expect(filter.split(",")).toHaveLength(4);
    for (const bad of ['"', "(", ")", "*", "\\"]) expect(filter).not.toContain(bad);
    // Only the pattern's own wildcards are left.
    expect(filter.match(/%/g)).toHaveLength(8);
  });

  it("leaves out the key a list does not have", () => {
    const textOnly = defineSearch<Row>({ text: ["client_name"], placeholder: "" });
    expect(conditions("98470 11111", textOnly)).toEqual(["client_name.ilike.%98470 11111%"]);
  });
});

describe("matchesSearch — the same rows in the browser", () => {
  it("matches every row when there is nothing to search for", () => {
    expect(matchesSearch(row(), "", SPEC)).toBe(true);
    expect(matchesSearch(row(), " , ", SPEC)).toBe(true);
  });

  it("matches text in any case", () => {
    expect(matchesSearch(row(), "anand", SPEC)).toBe(true);
    expect(matchesSearch(row(), "KOWDIAR", SPEC)).toBe(true);
    expect(matchesSearch(row(), "Meera", SPEC)).toBe(false);
  });

  it.each([
    "11563040125",
    "1156-3040-125",
    "1156 30 40 125",
    "30-4/012",
  ])("finds the consumer number 1156 30-4/012.5 typed as %s", (typed) => {
    expect(matchesSearch(row(), typed, SPEC)).toBe(true);
  });

  it.each([
    "1,145,459,024,941",
    "11,45,45,90,24,941",
    "1145\u2013459024941",
    "1145_459024941",
    "1145459024941,,,,,",
  ])("finds a consumer number stored as %j by its digits", (stored) => {
    const imported = row({ consumer_number: stored, client_phone: null });
    expect(matchesSearch(imported, "1145459024941", SPEC)).toBe(true);
    expect(matchesSearch(imported, "1145 4590 24941", SPEC)).toBe(true);
  });

  it.each(["+91 98470 11111", "098470-11111", "9847011111", "98470"])(
    "finds the phone 98470 11111 typed as %s",
    (typed) => {
      expect(matchesSearch(row(), typed, SPEC)).toBe(true);
    },
  );

  it("finds one of two numbers in a phone field", () => {
    const twoNumbers = row({ client_phone: "0471-2439322, 98470 22222", consumer_number: null });
    expect(matchesSearch(twoNumbers, "+91 98470 22222", SPEC)).toBe(true);
    expect(matchesSearch(twoNumbers, "0471 2439322", SPEC)).toBe(true);
    expect(matchesSearch(twoNumbers, "98470 11111", SPEC)).toBe(false);
  });

  it("never matches through a placeholder consumer number", () => {
    for (const placeholder of ["NA", "N/A", "Nil", "Applied", "0", "000"]) {
      const none = row({ consumer_number: placeholder, client_phone: null });
      expect(normaliseConsumerNumber(placeholder)).toBeNull();
      expect(matchesSearch(none, "0000", SPEC)).toBe(false);
    }
  });

  it("ignores rows' missing fields", () => {
    const bare = row({ client_phone: null, consumer_number: null, address: null });
    expect(matchesSearch(bare, "1156 3040", SPEC)).toBe(false);
    expect(matchesSearch(bare, "anand", SPEC)).toBe(true);
  });

  it("sees the search as the server does: what or() cannot take is a space", () => {
    expect(matchesSearch(row(), "Anand,", SPEC)).toBe(true);
    expect(matchesSearch(row(), '"Anand"', SPEC)).toBe(true);
  });

  it("reads '_' as ILIKE does — any one character — so the board and the list agree", () => {
    expect(matchesSearch(row(), "An_nd", SPEC)).toBe(true);
    expect(matchesSearch(row(), "_", SPEC)).toBe(true);
    expect(matchesSearch(row(), "Anand_X", SPEC)).toBe(false);
    // Everything else in the needle is literal.
    expect(matchesSearch(row(), "An.nd", SPEC)).toBe(false);
    expect(matchesSearch(row({ client_name: "a_b [x]" }), "a_b [x]", SPEC)).toBe(true);
  });
});

describe("searchHref", () => {
  it("opens the full list with the search", () => {
    expect(searchHref("/work-orders", "98470 11111")).toBe("/work-orders?q=98470+11111");
    expect(searchHref("/projects?view=list", " Anand ")).toBe("/projects?view=list&q=Anand");
    expect(searchHref("/tickets/new", "1156 30-4/012.5")).toBe(
      "/tickets/new?q=1156+30-4%2F012.5",
    );
  });

  it("drops an empty search", () => {
    expect(searchHref("/projects?view=list&q=old", "  ")).toBe("/projects?view=list");
  });
});

describe("every list's spec", () => {
  const SPECS = {
    "work orders": WORK_ORDER_SEARCH,
    projects: PROJECT_SEARCH,
    tickets: TICKET_SEARCH,
    "an engineer's tickets": ENGINEER_TICKET_SEARCH,
    "sites and service-only plants": SITE_SEARCH,
  } as const;

  it.each(Object.entries(SPECS))("%s: searched by consumer no. and phone, and says so", (_list, spec) => {
    expect(spec.placeholder).toMatch(/consumer no\./);
    expect(spec.placeholder).toMatch(/phone/);
    expect(spec.consumer).toBe("consumer_number");
    expect(spec.phone).toBe("client_phone");
    expect(spec.text).toEqual(
      expect.arrayContaining(["client_name", "client_phone", "consumer_number", "address"]),
    );
  });

  it("tickets are found by their number too, and sales by any coordinator", () => {
    expect(TICKET_SEARCH.text).toContain("ticket_no");
    expect(ENGINEER_TICKET_SEARCH.text).toContain("ticket_no");
    expect(WORK_ORDER_SEARCH.text).toContain("coordinator_name");
    expect(PROJECT_SEARCH.text).toContain("coordinator_name");
  });
});
