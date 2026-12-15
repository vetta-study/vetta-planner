import { describe, expect, it } from "vitest";
import { isDivisionByZero, isUndefinedTable } from "./pgErrors.js";

describe("isDivisionByZero", () => {
  it("matches 22012 on the error or on drizzle's wrapped cause", () => {
    expect(isDivisionByZero({ code: "22012" })).toBe(true);
    expect(isDivisionByZero({ cause: { code: "22012" } })).toBe(true);
  });

  it("falls back to the message when the driver drops the code", () => {
    expect(isDivisionByZero(new Error("ERROR: Division by zero"))).toBe(true);
  });

  it("rejects other errors and nullish values", () => {
    expect(isDivisionByZero({ code: "42P01" })).toBe(false);
    expect(isDivisionByZero(new Error("boom"))).toBe(false);
    expect(isDivisionByZero(null)).toBe(false);
    expect(isDivisionByZero(undefined)).toBe(false);
  });
});

describe("isUndefinedTable", () => {
  it("matches 42P01 on the error or its cause", () => {
    expect(isUndefinedTable({ code: "42P01" })).toBe(true);
    expect(isUndefinedTable({ cause: { code: "42P01" } })).toBe(true);
    expect(isUndefinedTable({ code: "22012" })).toBe(false);
  });
});
