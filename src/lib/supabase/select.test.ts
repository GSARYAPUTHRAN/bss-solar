import { describe, expect, expectTypeOf, it } from "vitest";
import { selectColumns } from "./select";

describe("selectColumns", () => {
  it("joins the columns the way PostgREST reads a select", () => {
    expect(selectColumns(["id", "client_name", "open_tickets"] as const)).toBe(
      "id, client_name, open_tickets",
    );
    expect(selectColumns(["id"] as const)).toBe("id");
  });

  it("is typed as the very string, so the rows are typed too", () => {
    expectTypeOf(selectColumns(["id", "kind"] as const)).toEqualTypeOf<"id, kind">();
  });
});
