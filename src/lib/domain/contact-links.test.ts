import { describe, it, expect } from "vitest";
import { mapsSearchHref, telHref, whatsappHref, whatsappNumber } from "./contact-links";

describe("telHref", () => {
  it("strips the formatting people type, keeping the country code", () => {
    expect(telHref("+91 98470 20001")).toBe("tel:+919847020001");
    expect(telHref(" (0484) 236-1234 ")).toBe("tel:04842361234");
    expect(telHref("98470.20001")).toBe("tel:9847020001");
  });

  it("returns null when there is no dialable number", () => {
    expect(telHref(null)).toBeNull();
    expect(telHref(undefined)).toBeNull();
    expect(telHref("")).toBeNull();
    expect(telHref("n/a")).toBeNull();
    expect(telHref("+1")).toBeNull();
  });
});

describe("mapsSearchHref", () => {
  it("builds an encoded Google Maps search, collapsing whitespace", () => {
    expect(mapsSearchHref("12/3, MG Road,\n  Kochi & Ernakulam")).toBe(
      "https://www.google.com/maps/search/?api=1&query=12%2F3%2C%20MG%20Road%2C%20Kochi%20%26%20Ernakulam",
    );
  });

  it("returns null for a blank address", () => {
    expect(mapsSearchHref(null)).toBeNull();
    expect(mapsSearchHref("   ")).toBeNull();
  });
});

describe("whatsappNumber", () => {
  it("reads an Indian mobile however it was typed, adding the country code", () => {
    for (const typed of [
      "9847011111",
      "98470 11111",
      "98470-11111",
      "984-701-1111",
      "(98470) 11111",
      "098470 11111",
      "0 98470 11111",
      "+ 098470 11111",
      "+91 98470 11111",
      "+91-98470-11111",
      "+919847011111",
      "91 98470 11111",
      "919847011111",
      "0091 98470 11111",
      "+91 0 98470 11111",
      " Mob: 98470 11111 (wife) ",
    ]) {
      expect(whatsappNumber(typed), typed).toBe("919847011111");
    }
  });

  it("takes every mobile series, 6 to 9", () => {
    expect(whatsappNumber("6238011111")).toBe("916238011111");
    expect(whatsappNumber("7012345678")).toBe("917012345678");
    expect(whatsappNumber("8086123456")).toBe("918086123456");
    // A mobile that happens to start with 91 is still a 10-digit mobile.
    expect(whatsappNumber("9123456789")).toBe("919123456789");
  });

  it("uses the first number that can take WhatsApp when the field holds several", () => {
    expect(whatsappNumber("98470 11111, 98470 22222")).toBe("919847011111");
    expect(whatsappNumber("98470 11111 / 98470 22222")).toBe("919847011111");
    expect(whatsappNumber("98470 11111; 98470 22222")).toBe("919847011111");
    expect(whatsappNumber("98470 11111 or 98470 22222")).toBe("919847011111");
    expect(whatsappNumber("98470 11111 OR 98470 22222")).toBe("919847011111");
    // The office's own line comes first: a landline is skipped.
    expect(whatsappNumber("0471-2439322, 9048001332, 7736999199")).toBe("919048001332");
    expect(whatsappNumber("0471 2439322 or 98470 22222")).toBe("919847022222");
  });

  it("refuses landlines, which cannot take WhatsApp", () => {
    expect(whatsappNumber("0471-2439322")).toBeNull();
    expect(whatsappNumber("04712439322")).toBeNull();
    expect(whatsappNumber("(0484) 236-1234")).toBeNull();
    expect(whatsappNumber("2439322")).toBeNull();
    expect(whatsappNumber("+91 471 243 9322")).toBeNull();
    expect(whatsappNumber("914712439322")).toBeNull();
    expect(whatsappNumber("0091 471 243 9322")).toBeNull();
    expect(whatsappNumber("0471-2439322, 0484-2361234")).toBeNull();
  });

  it("keeps a foreign number written with its country code", () => {
    expect(whatsappNumber("+1 (415) 555-2671")).toBe("14155552671");
    expect(whatsappNumber("+44 20 7946 0958")).toBe("442079460958");
    expect(whatsappNumber("+971 50 123 4567")).toBe("971501234567");
    expect(whatsappNumber("00971 50 123 4567")).toBe("971501234567");
    // Ten digits from 6 to 9 after a "+" are a country code and a number, not
    // an Indian mobile: Singapore, New Zealand.
    expect(whatsappNumber("+65 9123 4567")).toBe("6591234567");
    expect(whatsappNumber("+64 21 123 456")).toBe("6421123456");
  });

  it("refuses a foreign-looking number without its country code, or one of the wrong length", () => {
    expect(whatsappNumber("14155552671")).toBeNull();
    expect(whatsappNumber("971501234567")).toBeNull();
    expect(whatsappNumber("+1234567")).toBeNull();
    expect(whatsappNumber("+1234567890123456")).toBeNull();
    expect(whatsappNumber("984701111")).toBeNull();
    expect(whatsappNumber("98470111112")).toBeNull();
    expect(whatsappNumber("5847011111")).toBeNull();
  });

  it("returns null for nothing at all", () => {
    expect(whatsappNumber(null)).toBeNull();
    expect(whatsappNumber(undefined)).toBeNull();
    expect(whatsappNumber("")).toBeNull();
    expect(whatsappNumber("   ")).toBeNull();
    expect(whatsappNumber("n/a")).toBeNull();
    expect(whatsappNumber(", / ;")).toBeNull();
  });
});

describe("whatsappHref", () => {
  it("opens a chat with the customer, the message typed and encoded", () => {
    expect(whatsappHref("98470 11111", "Dear Anand,\n\nWork has started & more — BSS Solar")).toBe(
      "https://wa.me/919847011111?text=Dear%20Anand%2C%0A%0AWork%20has%20started%20%26%20more%20%E2%80%94%20BSS%20Solar",
    );
  });

  it("opens a plain chat when there is no message", () => {
    expect(whatsappHref("+44 20 7946 0958", "")).toBe("https://wa.me/442079460958");
  });

  it("is null when the phone cannot take WhatsApp", () => {
    expect(whatsappHref("0471-2439322", "Hello")).toBeNull();
    expect(whatsappHref(null, "Hello")).toBeNull();
    expect(whatsappHref("", "Hello")).toBeNull();
  });
});
