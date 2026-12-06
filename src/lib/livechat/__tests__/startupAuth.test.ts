import { describe, expect, it } from "@jest/globals";
import { resolveStartupAuthFailure } from "../startupAuth";

describe("resolveStartupAuthFailure", () => {
  it("returns login for 401", () => {
    expect(resolveStartupAuthFailure(401, true)).toBe("login");
    expect(resolveStartupAuthFailure(401, false)).toBe("login");
  });

  it("returns login for 403", () => {
    expect(resolveStartupAuthFailure(403, true)).toBe("login");
    expect(resolveStartupAuthFailure(403, false)).toBe("login");
  });

  it("returns continue for non-auth errors when cached auth exists", () => {
    expect(resolveStartupAuthFailure(500, true)).toBe("continue");
    expect(resolveStartupAuthFailure(0, true)).toBe("continue");
  });

  it("returns login for non-auth errors when no cached auth exists", () => {
    expect(resolveStartupAuthFailure(500, false)).toBe("login");
    expect(resolveStartupAuthFailure(0, false)).toBe("login");
  });

  it("returns continue for undefined/network status when cached auth exists", () => {
    expect(resolveStartupAuthFailure(undefined, true)).toBe("continue");
  });

  it("returns login for undefined/network status when no cached auth exists", () => {
    expect(resolveStartupAuthFailure(undefined, false)).toBe("login");
  });
});
