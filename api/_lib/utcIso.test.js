import { describe, expect, it } from "vitest";
import { utcIso } from "./utcIso.js";

describe("utcIso", () => {
  it("reads a naive Postgres timestamp as UTC", () => {
    expect(utcIso("2026-10-09 07:29:29.35")).toBe("2026-10-09T07:29:29.350Z");
    expect(utcIso("2026-10-09T07:29:29")).toBe("2026-10-09T07:29:29.000Z");
  });

  it("keeps an ISO string that already ends in Z", () => {
    expect(utcIso("2026-10-09T07:29:29.350Z")).toBe("2026-10-09T07:29:29.350Z");
  });

  it("converts an explicit offset to the same instant in UTC", () => {
    expect(utcIso("2026-10-09T09:29:29+02:00")).toBe("2026-10-09T07:29:29.000Z");
    expect(utcIso("2026-10-09 07:29:29.35+00")).toBe("2026-10-09T07:29:29.350Z");
    expect(utcIso("2026-10-09 13:00:00+0530")).toBe("2026-10-09T07:30:00.000Z");
  });

  it("passes a Date through as its ISO string", () => {
    expect(utcIso(new Date("2026-10-09T07:29:29.350Z"))).toBe("2026-10-09T07:29:29.350Z");
  });

  it("treats a date-only value as UTC midnight, not as a -09 offset", () => {
    expect(utcIso("2026-10-09")).toBe("2026-10-09T00:00:00.000Z");
  });

  it("is null-safe", () => {
    expect(utcIso(null)).toBeNull();
    expect(utcIso(undefined)).toBeNull();
    expect(utcIso("")).toBeNull();
    expect(utcIso(new Date("nope"))).toBeNull();
  });

  it("returns an unparseable value unchanged instead of dropping it", () => {
    expect(utcIso("not a date")).toBe("not a date");
  });
});
