// The AI suggestion card read "Column 2 · Antriebssysteme" and "Master's
// modules" for a German student — found in production QA 2026-10-04.
import { afterEach, describe, expect, it } from "vitest";
import { categoryLabel, pillLabel } from "./courseHelpers.js";
import { setLocale } from "./i18n.js";

afterEach(() => setLocale("en"));

describe("course pill labels", () => {
  it("translates the column prefix for a German student", () => {
    setLocale("de");
    const c = { code: "X1", category: "mastermodule", tracks: ["ANTRIEB"] };
    expect(pillLabel(c, false, false)).toMatch(/^Spalte \d+ · /);
  });

  it("keeps the English column prefix by default", () => {
    const c = { code: "X1", category: "mastermodule", tracks: ["ANTRIEB"] };
    expect(pillLabel(c, false, false)).toMatch(/^Column \d+ · /);
  });

  it("exposes the category label", () => {
    expect(categoryLabel("mastermodule")).toBe("Master's modules");
    expect(categoryLabel(null)).toBeNull();
  });
});
