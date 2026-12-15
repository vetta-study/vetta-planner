import { describe, expect, it } from "vitest";
import { intParam } from "./shared.js";

// CTL-50: a malformed ?limit=/?offset= must never reach Postgres.
describe("intParam", () => {
  it("falls back on anything that is not an integer >= min", () => {
    for (const raw of [undefined, "", "abc", "-5", "NaN", "Infinity"]) expect(intParam(raw, 7)).toBe(7);
    expect(intParam("0", 100, { min: 1 })).toBe(100);
  });

  it("caps at max, including a 20-digit offset (default max 1e6)", () => {
    expect(intParam("5000", 100, { max: 1000 })).toBe(1000);
    expect(intParam("99999999999999999999", 0)).toBe(1_000_000);
    expect(intParam("2.7", 0)).toBe(2);
  });
});
