import { describe, expect, it } from "vitest";
import { clientInfoFrom, clientInfoHeaders, firstHop, headerSafe } from "./client-info";

describe("the visitor's address and browser, for the audit log", () => {
  it("takes the first hop of x-forwarded-for, else x-real-ip", () => {
    expect(firstHop("203.0.113.9, 10.0.0.1")).toBe("203.0.113.9");
    expect(firstHop(null, "198.51.100.7")).toBe("198.51.100.7");
    expect(firstHop("", null)).toBe("");
  });

  it("keeps header values plain ASCII and short, so a request never fails on them", () => {
    expect(headerSafe("Mozillaé/5.0\r\n(evil)", 300)).toBe("Mozilla/5.0(evil)");
    expect(headerSafe("x".repeat(400), 300)).toHaveLength(300);
    expect(headerSafe(undefined, 10)).toBe("");
  });

  it("sends only the headers it has", () => {
    const headers: Record<string, string> = { "x-forwarded-for": "203.0.113.9", "user-agent": "UA" };
    const info = clientInfoFrom((name) => headers[name]);
    expect(info).toEqual({ ip: "203.0.113.9", userAgent: "UA" });
    expect(clientInfoHeaders(info)).toEqual({ "x-bss-client-ip": "203.0.113.9", "x-bss-client-ua": "UA" });
    expect(clientInfoHeaders({ ip: "", userAgent: "" })).toEqual({});
  });
});
