import { describe, expect, it } from "vitest";
import { NO_PROFILE, SIGN_IN_FAILED, loginErrorMessage, tooManyAttempts } from "./login-error";

describe("loginErrorMessage", () => {
  it.each([undefined, "", []])("says nothing when there is no error (%j)", (value) => {
    expect(loginErrorMessage(value)).toBeUndefined();
  });

  it.each(["Invalid login credentials", NO_PROFILE, tooManyAttempts(1), tooManyAttempts(15)])(
    "shows what the sign-in itself says: %s",
    (message) => {
      expect(loginErrorMessage(message)).toBe(message);
    },
  );

  it.each([
    "Your account is locked. Call +91 90000 00000 now.",
    "Invalid login credentials. Call +91 90000 00000",
    `${tooManyAttempts(5)} Call +91 90000 00000`,
    `Call us\n${tooManyAttempts(5)}`,
    "constructor",
  ])("never repeats a link's own words: %s", (message) => {
    expect(loginErrorMessage(message)).toBe(SIGN_IN_FAILED);
  });

  it("judges the first of several", () => {
    expect(loginErrorMessage(["Pay here", "Invalid login credentials"])).toBe(SIGN_IN_FAILED);
  });
});
