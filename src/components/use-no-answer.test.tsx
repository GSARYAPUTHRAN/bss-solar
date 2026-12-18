// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { SAVE_NO_ANSWER_MS, useNoAnswer } from "./use-no-answer";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useNoAnswer", () => {
  it("turns true only once a pending save has gone unanswered that long", () => {
    const { result } = renderHook(({ pending }) => useNoAnswer(pending), {
      initialProps: { pending: true },
    });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(SAVE_NO_ANSWER_MS - 1));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("is false again as soon as the save settles, and starts over on the next one", () => {
    const { result, rerender } = renderHook(({ pending }) => useNoAnswer(pending), {
      initialProps: { pending: true },
    });
    act(() => vi.advanceTimersByTime(SAVE_NO_ANSWER_MS));
    expect(result.current).toBe(true);
    rerender({ pending: false });
    expect(result.current).toBe(false);
    rerender({ pending: true });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(SAVE_NO_ANSWER_MS - 1));
    expect(result.current).toBe(false);
  });

  it("never fires for a save that is answered in time", () => {
    const { result, rerender } = renderHook(({ pending }) => useNoAnswer(pending), {
      initialProps: { pending: true },
    });
    act(() => vi.advanceTimersByTime(1000));
    rerender({ pending: false });
    act(() => vi.advanceTimersByTime(SAVE_NO_ANSWER_MS * 2));
    expect(result.current).toBe(false);
  });
});
