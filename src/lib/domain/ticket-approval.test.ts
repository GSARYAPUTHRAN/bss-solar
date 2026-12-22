import { describe, expect, it } from "vitest";
import {
  canDecideRequest,
  isApprovedTicket,
  parseRejectionReason,
  rejectedBeforeLabel,
  requestLockedReason,
} from "./ticket-approval";

describe("where a request stands", () => {
  it("a ticket with no approval on it is an approved one", () => {
    expect(isApprovedTicket({})).toBe(true);
    expect(isApprovedTicket({ approval: "approved" })).toBe(true);
    expect(isApprovedTicket({ approval: "pending" })).toBe(false);
    expect(isApprovedTicket({ approval: "rejected" })).toBe(false);
  });

  it("says why nothing on it may be changed yet", () => {
    expect(requestLockedReason({ approval: "approved" })).toBeNull();
    expect(requestLockedReason({ approval: "pending" })).toMatch(/waiting for approval/);
    expect(requestLockedReason({ approval: "rejected" })).toMatch(/was rejected/);
  });
});

describe("canDecideRequest", () => {
  it("keeps a supervisor from their own request, never the office", () => {
    expect(canDecideRequest({ id: "s", role: "supervisor" }, "c")).toBe(true);
    expect(canDecideRequest({ id: "s", role: "supervisor" }, "s")).toBe(false);
    expect(canDecideRequest({ id: "s", role: "supervisor" }, null)).toBe(true);
    expect(canDecideRequest({ id: "a", role: "admin" }, "a")).toBe(true);
    expect(canDecideRequest({ id: "a", role: "superadmin" }, "a")).toBe(true);
  });
});

describe("parseRejectionReason", () => {
  it("trims it, and counts line breaks and emoji as the database does", () => {
    expect(parseRejectionReason(" a\r\nb ")).toEqual({ ok: true, data: "a\nb" });
    expect(parseRejectionReason("\u{1F600}".repeat(500))).toMatchObject({ ok: true });
  });

  it("refuses none, and one over 500 characters", () => {
    expect(parseRejectionReason(null)).toMatchObject({ ok: false });
    expect(parseRejectionReason(" \n ")).toMatchObject({ ok: false });
    expect(parseRejectionReason("x".repeat(501))).toMatchObject({ ok: false });
  });
});

describe("rejectedBeforeLabel", () => {
  it("counts in words, and says nothing for none", () => {
    expect(rejectedBeforeLabel(0, "Rahul")).toBeNull();
    expect(rejectedBeforeLabel(1, "Rahul")).toBe("1 earlier request by Rahul was rejected");
    expect(rejectedBeforeLabel(2, null)).toBe("2 earlier requests were rejected");
  });
});
