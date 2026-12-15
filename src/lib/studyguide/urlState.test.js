import { describe, expect, it } from "vitest";
import { readYearParam, withYearParam } from "./urlState.js";

describe("readYearParam (S3)", () => {
  it("reads a well-formed year", () => {
    expect(readYearParam("?year=2025-26")).toBe("2025-26");
    expect(readYearParam("?q=ai&year=2025-26&sort=relevance")).toBe("2025-26");
  });

  it.each([
    "",
    "?",
    "?year=",
    "?year=2025",
    "?year=2025-27",
    "?year=2025-2026",
    "?year=<script>",
    "?year=2025-26%0A",
  ])("drops %j", (search) => {
    expect(readYearParam(search)).toBeNull();
  });

  it("tolerates a missing search string", () => {
    expect(readYearParam(undefined)).toBeNull();
  });
});

describe("withYearParam (S3)", () => {
  it("sets the year and keeps every other parameter", () => {
    expect(withYearParam("", "2025-26")).toBe("?year=2025-26");
    expect(withYearParam("?q=ai", "2025-26")).toBe("?q=ai&year=2025-26");
    expect(withYearParam("?year=2024-25&q=ai", "2025-26")).toBe("?year=2025-26&q=ai");
  });

  it("removes the year, leaving no dangling '?'", () => {
    expect(withYearParam("?year=2025-26", null)).toBe("");
    expect(withYearParam("?q=ai&year=2025-26", null)).toBe("?q=ai");
  });
});
