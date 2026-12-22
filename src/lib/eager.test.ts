import { describe, expect, it, vi } from "vitest";
import { eager } from "./eager";

describe("eager", () => {
  it("hands back the same promise, value and all", async () => {
    const read = Promise.resolve(7);
    expect(eager(read)).toBe(read);
    await expect(eager(read)).resolves.toBe(7);
  });

  it("still throws a failed read to whoever awaits it", async () => {
    await expect(eager(Promise.reject(new Error("no rows")))).rejects.toThrow("no rows");
  });

  it("leaves no unhandled rejection when nobody awaits it", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      eager(Promise.reject(new Error("never awaited")));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
