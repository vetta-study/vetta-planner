import { describe, expect, it } from "vitest";
import { validateColumnSuggestions } from "./columnSuggestions.js";

var COLUMNS = [
  { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
  { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
];

var COURSES = [
  { code: "MW1001", category: "mastermodule", ec: 5, tracks: ["GESAMT"] },
  { code: "MW1002", category: "mastermodule", ec: 10, tracks: [] }, // FLEX
  { code: "MW1003", category: "mastermodule", ec: 10, tracks: [] }, // FLEX
];

describe("validateColumnSuggestions", () => {
  it("keeps compliant suggestions with their reason", () => {
    var out = validateColumnSuggestions([{ code: "MW1001", reason: "Good fit" }], COURSES, COLUMNS);
    expect(out).toEqual({ MW1001: "Good fit" });
  });

  it("drops codes not in the mastermodule catalogue", () => {
    var out = validateColumnSuggestions([{ code: "UNKNOWN", reason: "x" }], COURSES, COLUMNS);
    expect(out).toEqual({});
  });

  it("trims further suggestions once a column's max EC is exceeded", () => {
    var out = validateColumnSuggestions(
      [
        { code: "MW1002", reason: "First pick" }, // FLEX, 10 EC — within max 15
        { code: "MW1003", reason: "Second pick" }, // FLEX, +10 EC would be 20 > 15 — dropped
      ],
      COURSES,
      COLUMNS
    );
    expect(out).toEqual({ MW1002: "First pick" });
  });

  it("ignores duplicate codes", () => {
    var out = validateColumnSuggestions(
      [
        { code: "MW1001", reason: "First" },
        { code: "MW1001", reason: "Second" },
      ],
      COURSES,
      COLUMNS
    );
    expect(out).toEqual({ MW1001: "First" });
  });
});
