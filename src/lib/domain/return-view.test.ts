import { describe, expect, it } from "vitest";
import { returnViewKey, returnViewPath } from "./return-view";

describe("returnViewPath", () => {
  it("goes back to the section's page with its view, filters and search", () => {
    expect(returnViewPath("/projects", "/projects?view=list&status=closed&q=anand")).toBe(
      "/projects?view=list&status=closed&q=anand",
    );
    expect(returnViewPath("/projects", "/projects?status=all")).toBe("/projects?status=all");
    expect(returnViewPath("/projects", "/projects")).toBe("/projects");
  });

  it("drops what belonged to the visit, not the view", () => {
    expect(returnViewPath("/projects", "/projects?view=list&flash=Saved&_rsc=1")).toBe(
      "/projects?view=list",
    );
  });

  it("refuses another page, even one under the section", () => {
    expect(returnViewPath("/projects", "/work-orders?status=pending")).toBeNull();
    expect(returnViewPath("/projects", "/projects/123")).toBeNull();
    expect(returnViewPath("/projects", "/projects/service-plants")).toBeNull();
    expect(returnViewPath("/projects", "/projectsx")).toBeNull();
  });

  it("refuses anything that could leave the app", () => {
    for (const stored of [
      "//evil.example/projects",
      "https://evil.example/projects",
      "/\\evil.example",
      "/.//evil.example",
      "javascript:alert(1)",
      "projects",
    ]) {
      expect(returnViewPath("/projects", stored)).toBeNull();
    }
  });

  it("refuses nothing stored", () => {
    expect(returnViewPath("/projects", null)).toBeNull();
    expect(returnViewPath("/projects", undefined)).toBeNull();
    expect(returnViewPath("/projects", "")).toBeNull();
    expect(returnViewPath("/projects", 42)).toBeNull();
  });
});

describe("returnViewKey", () => {
  it("is kept per section and per person", () => {
    expect(returnViewKey("/projects", "a")).not.toBe(returnViewKey("/projects", "b"));
    expect(returnViewKey("/projects", "a")).not.toBe(returnViewKey("/work-orders", "a"));
  });
});
