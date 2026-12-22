import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

/**
 * Buttons are 44px on a phone and compact from md. The compact size is an `md:`
 * class, so a screen that wants another height on a PC has to say `md:` too: a
 * bare `h-10` changes the phone only.
 */
describe("button sizes", () => {
  it.each(["default", "sm", "lg", "icon", "icon-sm", "icon-lg"] as const)("%s is 44px on a phone, smaller on a PC", (size) => {
    const classes = buttonVariants({ size }).split(" ");
    expect(classes.some((c) => c === "h-11" || c === "size-11")).toBe(true);
    expect(classes.some((c) => /^md:(h|size)-[7-9]$/.test(c))).toBe(true);
  });

  it("a screen's own md: height replaces the compact one", () => {
    const classes = cn(buttonVariants(), "md:h-10").split(" ");
    expect(classes).toContain("md:h-10");
    expect(classes).not.toContain("md:h-8");
  });
});
