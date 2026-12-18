import { afterEach, describe, expect, it, vi } from "vitest";
import {
  newRequestId,
  parseRequestId,
  REQUEST_ID_INVALID,
} from "./request-id";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("newRequestId", () => {
  it("is a fresh random UUID every time", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newRequestId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(V4);
  });

  it("still makes one where crypto.randomUUID is missing (a plain-http address)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes),
    });
    const id = newRequestId();
    expect(id).toMatch(V4);
    expect(parseRequestId(id)).toEqual({ ok: true, data: id });
  });
});

describe("parseRequestId", () => {
  it("takes a UUID, lower-cased, so one submission always has one spelling", () => {
    expect(parseRequestId(" 6F1C2D3E-4B5A-4C6D-8E7F-9A0B1C2D3E4F ")).toEqual({
      ok: true,
      data: "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f",
    });
  });

  it("reads no id as none — a page from before request ids records as it did", () => {
    expect(parseRequestId(null)).toEqual({ ok: true, data: null });
    expect(parseRequestId("")).toEqual({ ok: true, data: null });
    expect(parseRequestId("   ")).toEqual({ ok: true, data: null });
  });

  it.each([
    "not-a-uuid",
    "6f1c2d3e4b5a4c6d8e7f9a0b1c2d3e4f",
    "6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f'; drop table payments; --",
  ])("refuses %j", (value) => {
    expect(parseRequestId(value)).toEqual({ ok: false, error: REQUEST_ID_INVALID });
  });

  it("refuses a file in place of the field", () => {
    expect(parseRequestId(new File(["x"], "id.txt"))).toEqual({
      ok: false,
      error: REQUEST_ID_INVALID,
    });
  });
});
