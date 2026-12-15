import { describe, expect, it } from "vitest";
import { buildCourseView, SECTION_ORDER } from "./courseView.js";

// A translator that marks what went through it, so the tests see the keys.
const tr = (str, params) =>
  `«${params ? Object.keys(params).reduce((s, k) => s.split(`{${k}}`).join(String(params[k])), str) : str}»`;

const para = (v) => ({ blocks: [{ type: "p", c: [{ t: "text", v }] }] });

const BASE = {
  code: "IDEM305",
  name: "Designing Responsible AI",
  ec: 5,
  runsIn: [1],
  tracks: [
    { code: "DFI", name: "MSc DfI" },
    { code: "IPD", name: "MSc IPD" },
  ],
  sections: {},
};

const view = (over, opts = {}) =>
  buildCourseView({ ...BASE, ...over }, { tr, tenantName: "TU Delft IDE", universityName: "TU Delft", ...opts });

describe("buildCourseView", () => {
  it("keeps the fixed section order and drops empty sections", () => {
    const v = view({
      sections: {
        literature: para("Books"),
        description: para("About"),
        assessment: { blocks: [] },
        objectives: para("Goals"),
      },
    });
    expect(v.sections.map((s) => s.key)).toEqual(["description", "objectives", "literature"]);
    expect(v.sections[0]).toMatchObject({ anchor: "description", heading: "«Description»" });
    expect(SECTION_ORDER.map((s) => s.key)).toEqual([
      "description",
      "objectives",
      "assessment",
      "teaching",
      "priorKnowledge",
      "literature",
    ]);
    expect(v.noText).toBe(false);
  });

  it("no sections → noText", () => {
    expect(view({}).noText).toBe(true);
  });

  it("builds the breadcrumb from the first track", () => {
    expect(view({}).breadcrumb).toEqual([
      { label: "TU Delft IDE", to: "" },
      { label: "MSc DfI", to: "track/DFI" },
      { label: "IDEM305" },
    ]);
  });

  it("Lecturers: responsible first, marked; plural label", () => {
    const v = view({
      lecturers: [
        { name: "Dr. R. Bendor", role: null },
        { name: "Dr. S. Colombo", role: "responsible" },
      ],
    });
    expect(v.atAGlance[0]).toEqual({
      key: "lecturers",
      label: "«Lecturers»",
      value: "«Dr. S. Colombo (responsible)», Dr. R. Bendor",
    });
  });

  it("a single lecturer uses the singular label; none → no row", () => {
    expect(view({ lecturers: [{ name: "Dr. A", role: null }] }).atAGlance[0].label).toBe("«Lecturer»");
    expect(view({ lecturers: [] }).atAGlance.some((r) => r.key === "lecturers")).toBe(false);
  });

  it("folds At a glance into the meta row below two rows", () => {
    expect(view({ regRequired: true }).atAGlanceFolded).toBe(true);
    const two = view({ regRequired: true, assessmentTypes: ["project", "oral"] });
    expect(two.atAGlanceFolded).toBe(false);
    expect(two.atAGlance.find((r) => r.key === "assessmentType").value).toBe("«Project», «Oral exam»");
  });

  it("uses the localised title and sections when the locale has them", () => {
    const v = view(
      {
        i18n: { de: { name: "Verantwortungsvolle KI" } },
        sections: { description: para("About") },
        sectionsI18n: { de: { description: { blocks: para("Über").blocks, lang: "de" } } },
      },
      { locale: "de" }
    );
    expect(v.title).toBe("Verantwortungsvolle KI");
    expect(v.sections[0]).toMatchObject({ lang: "de" });
    expect(v.sections[0].blocks[0].c[0].v).toBe("Über");
  });

  it("source line, official link, discontinued and replacements", () => {
    const v = view({
      source: { retrievedAt: "2026-09-29T10:00:00.000Z" },
      officialUrl: "https://example.org/IDEM305",
      discontinued: true,
      replacedBy: [{ code: "IDEM306", name: "New" }],
    });
    expect(v.source.text).toBe("«From the TU Delft study guide · retrieved 2026-09-29»");
    expect(v.official).toBe("https://example.org/IDEM305");
    expect(v.discontinued).toBe(true);
    expect(v.replacedBy).toEqual([{ code: "IDEM306", name: "New" }]);
  });

  it("carries the year view only when the server sent one (S3)", () => {
    expect(view({}).asOf).toBeNull();
    expect(view({}).years).toBeNull();
    const asOf = { year: "2025-26", status: "reconstructed" };
    const v = view({}, { asOf, years: ["2026-27", "2025-26"] });
    expect(v.asOf).toBe(asOf);
    expect(v.years).toEqual(["2026-27", "2025-26"]);
    expect(view({}, { years: "nope" }).years).toBeNull();
  });
});
