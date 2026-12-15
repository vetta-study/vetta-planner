import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { de } from "../i18n/de.js";
import { findingReasonText } from "./findingText.js";
import { resetLocaleToEnglish, setLocale } from "./i18n.js";

// Every finding type runValidation() can emit, read from its source so a type
// added there later cannot slip past these tests unnoticed. The AI apply-guard
// toasts used to print these ids to the student verbatim
// ("It would create: total_ec_high").
const ALL_TYPES = [
  ...new Set(
    [...readFileSync(new URL("./validation.js", import.meta.url), "utf8").matchAll(/\btype: "([a-z_]+)"/g)].map(
      (m) => m[1]
    )
  ),
];
const GENERIC_EN = "a problem with your plan's requirements";
const GENERIC_DE = "ein Problem mit den Anforderungen Ihres Studienplans";
const RAW_ID = /[a-z]+(_[a-z]+)+/;

afterEach(() => resetLocaleToEnglish());

describe("findingReasonText", () => {
  it("found the finding types in validation.js (the source grep itself still works)", () => {
    expect(ALL_TYPES.length).toBeGreaterThanOrEqual(19);
    expect(ALL_TYPES).toContain("total_ec_high");
  });

  // ec_summary is the always-present bookkeeping row, not a rule a student can
  // break, so it has no phrase of its own and reads as the generic one.
  const RULE_TYPES = ALL_TYPES.filter((type) => type !== "ec_summary");

  it.each(RULE_TYPES)("%s has its own phrase, translated into German", (type) => {
    const en = findingReasonText([{ type }]);
    expect(en).not.toBe(GENERIC_EN);
    expect(en).not.toMatch(RAW_ID);
    // A German entry that is missing, or equal to the English, is an untranslated phrase.
    expect(de[en]).toBeTruthy();
    expect(de[en]).not.toBe(en);
    setLocale("de");
    expect(findingReasonText([{ type }])).toBe(de[en]);
  });

  it("ec_summary reads as the generic problem, never its id", () => {
    expect(findingReasonText([{ type: "ec_summary" }])).toBe(GENERIC_EN);
  });

  it("the generic sentence is translated", () => {
    expect(de[GENERIC_EN]).toBe(GENERIC_DE);
  });

  it("reuses the wording the findings list already shows", () => {
    expect(findingReasonText([{ type: "total_ec_high" }])).toBe("credits above the permitted maximum");
    expect(findingReasonText([{ type: "prerequisite" }])).toBe("prerequisite sequence violations");
  });

  it("gives the exact German sentence for the common blockers", () => {
    setLocale("de");
    expect(findingReasonText([{ type: "total_ec_high" }])).toBe("EC über dem zulässigen Maximum");
    expect(findingReasonText([{ type: "total_ec_low" }])).toBe("Gesamt-EC unter dem erforderlichen Minimum");
  });

  // "It would create: {reason}" — a column over its max reads as a sentence, not
  // as the advisory list's "EC above a column maximum that do not count".
  it("column_high reads grammatically after 'It would create:'", () => {
    expect(findingReasonText([{ type: "column_high" }])).toBe("credits above a column maximum that would not count");
    setLocale("de");
    expect(findingReasonText([{ type: "column_high" }])).toBe(
      "EC über einem Spaltenmaximum, die nicht angerechnet würden"
    );
  });

  it("accepts bare type strings and joins distinct reasons once each", () => {
    expect(findingReasonText(["total_ec_low", { type: "total_ec_low" }, "category_low"])).toBe(
      "total credits below the required minimum, a credit category below its minimum"
    );
  });

  it("falls back to a generic sentence for an unknown id, never the id", () => {
    expect(findingReasonText([{ type: "some_future_rule" }])).toBe(GENERIC_EN);
    setLocale("de");
    expect(findingReasonText([{ type: "some_future_rule" }])).toBe(GENERIC_DE);
  });

  it("an unknown id is named alongside the known ones, not hidden by them", () => {
    expect(findingReasonText([{ type: "total_ec_low" }, { type: "some_future_rule" }])).toBe(
      `total credits below the required minimum, ${GENERIC_EN}`
    );
    // ec_summary counts as unknown, and several unknowns add the sentence once.
    expect(
      findingReasonText([
        { type: "ec_summary" },
        { type: "some_future_rule" },
        { type: "total_ec_high" },
        "another_one",
      ])
    ).toBe(`credits above the permitted maximum, ${GENERIC_EN}`);
    setLocale("de");
    expect(findingReasonText([{ type: "total_ec_low" }, { type: "some_future_rule" }])).toBe(
      `Gesamt-EC unter dem erforderlichen Minimum, ${GENERIC_DE}`
    );
  });

  it("falls back to the generic sentence for an empty or malformed list", () => {
    expect(findingReasonText([])).toBe(GENERIC_EN);
    expect(findingReasonText(undefined)).toBe(GENERIC_EN);
    expect(findingReasonText([null, {}])).toBe(GENERIC_EN);
  });

  // The "Master's modules" category and the SPO column total are the same 60 EC
  // over the same courses, so one missing module raises both. The findings list
  // already shows it once (collapseDuplicateShortfalls); the toast must too.
  it("names one gap once when a category and the column total describe the same shortfall", () => {
    const category = {
      type: "category_low",
      data: { category: "mastermodule", label: "Master's modules", ec: 50, min: 60 },
    };
    const columnTotal = { type: "column_total_low", data: { ec: 50, min: 60 } };
    expect(findingReasonText([category, columnTotal])).toBe("master's-module credits below the required total");
    // Different gaps stay two problems.
    const other = { type: "category_low", data: { category: "elective", label: "Electives", ec: 5, min: 10 } };
    expect(findingReasonText([other, columnTotal])).toBe(
      "a credit category below its minimum, master's-module credits below the required total"
    );
  });
});
