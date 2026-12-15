import { describe, expect, it } from "vitest";
import { addCourses, applyPatch, countI18nDe, integrityReport, parseSetArg } from "./catalogue-patch.mjs";

function catalogue() {
  return {
    courses: [
      { code: "AAA", ec: 6, prereqs: [], i18n: { de: { name: "Alpha" } } },
      { code: "BBB", ec: 3, prereqs: ["AAA"], i18n: { de: { name: "Beta" } } },
    ],
  };
}

describe("countI18nDe", () => {
  it("counts total German i18n keys across courses", () => {
    expect(countI18nDe(catalogue().courses)).toBe(2);
  });
  it("ignores courses without an i18n.de block", () => {
    expect(countI18nDe([{ code: "X" }])).toBe(0);
  });
});

describe("integrityReport", () => {
  it("finds no problems on a clean catalogue", () => {
    expect(integrityReport(catalogue().courses)).toEqual([]);
  });
  it("flags duplicate course codes", () => {
    const courses = [
      { code: "AAA", prereqs: [] },
      { code: "AAA", prereqs: [] },
    ];
    expect(integrityReport(courses)[0]).toMatch(/duplicate course code "AAA"/);
  });
  it("flags dangling prereqs", () => {
    const courses = [{ code: "AAA", prereqs: ["MISSING"] }];
    expect(integrityReport(courses)[0]).toMatch(/prereq "MISSING" does not exist/);
  });
});

describe("parseSetArg", () => {
  it("parses a numeric value", () => {
    expect(parseSetArg("AAA.ec=6")).toEqual({ code: "AAA", fieldParts: ["ec"], value: 6 });
  });
  it("parses a nested dotted path", () => {
    expect(parseSetArg("AAA.i18n.de.name=Masterarbeit")).toEqual({
      code: "AAA",
      fieldParts: ["i18n", "de", "name"],
      value: "Masterarbeit",
    });
  });
  it("throws on missing '='", () => {
    expect(() => parseSetArg("AAA.ec")).toThrow();
  });
  it("throws on missing field path", () => {
    expect(() => parseSetArg("AAA=6")).toThrow();
  });
});

describe("applyPatch", () => {
  it("patches a top-level field without mutating the input", () => {
    const cat = catalogue();
    const { patched, before } = applyPatch(cat, "AAA", ["ec"], 8);
    expect(before).toBe(6);
    expect(patched.courses.find((c) => c.code === "AAA").ec).toBe(8);
    expect(cat.courses.find((c) => c.code === "AAA").ec).toBe(6); // original untouched
  });

  it("patches a nested i18n field, creating intermediate objects as needed", () => {
    const cat = { courses: [{ code: "CCC", prereqs: [] }] };
    const { patched } = applyPatch(cat, "CCC", ["i18n", "de", "name"], "Gamma");
    expect(patched.courses[0].i18n.de.name).toBe("Gamma");
  });

  it("throws when the course code does not exist", () => {
    expect(() => applyPatch(catalogue(), "ZZZ", ["ec"], 1)).toThrow(/no course with code "ZZZ"/);
  });
});

describe("addCourses", () => {
  const fresh = (code) => ({
    code,
    name: "New",
    ec: 5,
    quarters: [1, 3],
    span: 1,
    type: "elective",
    tracks: [],
    prereqs: [],
    category: "mastermodule",
    i18n: { de: { name: "Neu" } },
  });

  it("appends new entries and leaves existing ones (and the input) untouched", () => {
    const cat = catalogue();
    const patched = addCourses(cat, [fresh("NEW1")]);
    expect(patched.courses.map((c) => c.code)).toEqual(["AAA", "BBB", "NEW1"]);
    expect(patched.courses[0]).toEqual(cat.courses[0]);
    expect(cat.courses).toHaveLength(2);
    expect(countI18nDe(patched.courses)).toBe(3);
  });

  it("refuses a code that already exists", () => {
    expect(() => addCourses(catalogue(), [fresh("AAA")])).toThrow(/already exists/);
  });

  it("refuses a code repeated inside the batch", () => {
    expect(() => addCourses(catalogue(), [fresh("N1"), fresh("N1")])).toThrow(/appears twice/);
  });

  it("refuses an entry missing a required field", () => {
    const { ec: _ec, ...noEc } = fresh("N2");
    expect(() => addCourses(catalogue(), [noEc])).toThrow(/missing ec/);
  });

  it("refuses an empty batch", () => {
    expect(() => addCourses(catalogue(), [])).toThrow(/non-empty/);
  });
});
