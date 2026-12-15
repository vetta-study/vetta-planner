import { describe, expect, it } from "vitest";
import { buildIdeDetails, mapSqillRecord, planFill, SOURCE_URL_BASE } from "./lib/ideCourseDetails.mjs";

// U+2709, the glyph sqill appends to every lecturer name.
const ENVELOPE = String.fromCharCode(0x2709);
const html = (s) => {
  const v = `<div class="document attr-fam-id-82" >${s}</div> `;
  return { nl: v, en: v };
};
const empty = { nl: "", en: "" };

function record(over = {}) {
  return {
    item_id: 29453,
    code: "IDEM402",
    studiepunten_ects: 6,
    vakbeschrijving: html("<p>About the course.</p>"),
    leerdoelen: html("<p>Students can:</p><ul><li><p>design</p></li></ul>"),
    toetsing: html("<p>Mail j.doe@tudelft.nl for the rubric.</p>"),
    cr_expected_prior_knowledge_nld: empty,
    toelichting_onderwijsmethode: html("<p>Studio work.</p>"),
    onderwijs_activiteiten: { nl: ["Hoorcollege"], en: ["Lecture", "Self-study"] },
    contacturen_per_week_nederlands: html("<p>4</p>"),
    literatuur_en_studiemateriaal: empty,
    toelatingseisen_nld: empty,
    cr_enrolment_nld_1: html("<p>Register via MyTUDelft.</p>"),
    cr_more_information_on_requirements_and_registration_nld: html("<p>Only for IPD.</p>"),
    voertaal: { nl: ["Engels"], en: ["English"] },
    verantwoordelijk_docent_1: "",
    verantwoordelijk_docent_2: "",
    verantwoordelijk_docent_3: `<a href="mailto:s.colombo@tudelft.nl">Dr. S. Colombo  ${ENVELOPE}</a>`,
    verantwoordelijk_docent_4: [
      `<a href="mailto:x@tudelft.nl">Dr. S. Colombo ${ENVELOPE}</a>`,
      `<a href="mailto:y@tudelft.nl">P. Jones</a>`,
    ],
    ...over,
  };
}

describe("mapSqillRecord", () => {
  const m = mapSqillRecord(record(), { retrievedAt: "2026-09-23T10:00:00.000Z" });

  it("keeps lecturer names only, deduped, in slot order", () => {
    expect(m.details.lecturers).toEqual([
      { name: "Dr. S. Colombo", role: null },
      { name: "P. Jones", role: null },
    ]);
  });

  it("never carries an email anywhere", () => {
    expect(JSON.stringify(m)).not.toContain("@");
    expect(m.fieldSources.assessment.emailsRemoved).toBe(1);
  });

  it("maps text fields to plain + blocks with official provenance", () => {
    expect(m.course.desc).toBe("About the course.");
    expect(m.details.objectives).toBe("Students can:\n\n- design");
    expect(m.blocks.objectives[1]).toEqual({ type: "ul", items: [[{ t: "text", v: "design" }]] });
    expect(m.fieldSources.objectives).toEqual({
      url: `${SOURCE_URL_BASE}29453`,
      kind: "official",
      retrievedAt: "2026-09-23T10:00:00.000Z",
    });
    expect(m.course.expectedKnowledge).toBeUndefined();
    expect(m.blocks.priorKnowledge).toBeUndefined();
  });

  it("appends teaching activities as a list and joins the registration fields", () => {
    expect(m.details.teachingMethod).toBe("Studio work.\n\n- Lecture\n- Self-study");
    expect(m.details.registration).toBe("Register via MyTUDelft.\n\nOnly for IPD.");
  });

  it("maps contact hours and languages", () => {
    expect(m.details.contactHours).toBe("4");
    expect(m.details.languages).toEqual(["en"]);
    expect(m.sourceUrl).toBe(`${SOURCE_URL_BASE}29453`);
  });
});

describe("buildIdeDetails", () => {
  it("dedupes placements (lowest item_id wins), matches codes and reports EC drift", () => {
    const recs = [record({ item_id: 38000 }), record(), record({ code: "IDEM1231 ", item_id: 5 })];
    const catalogue = [
      { code: "IDEM402", ec: 5 },
      { code: "IDEM1231", ec: 6 },
      { code: "IDEM3102", ec: 6 },
    ];
    const out = buildIdeDetails(recs, catalogue, { retrievedAt: "t" });
    expect(out.courses.IDEM402.itemId).toBe(29453);
    expect(out.courses.IDEM1231.rule).toBe("punctuation-insensitive");
    expect(out.unmatched).toEqual(["IDEM3102"]);
    expect(out.report).toEqual([{ code: "IDEM402", field: "ec", ours: 5, guide: 6 }]);
  });
});

describe("planFill", () => {
  const opts = { retrievedAt: "2026-09-23T10:00:00.000Z" };
  const entry = mapSqillRecord(record(), opts);
  const course = {
    code: "IDEM402",
    name: "X",
    ec: 6,
    quarters: [1],
    span: 1,
    desc: null,
    assessment: "G0 text",
    expectedKnowledge: null,
    i18n: null,
  };

  it("creates an official row and fills only empty course columns", () => {
    const p = planFill(course, null, entry, opts);
    expect(p.changed).toBe(true);
    expect(p.courseSet).toEqual({ desc: "About the course." });
    expect(p.details.sourceKind).toBe("official");
    expect(p.details.lecturers).toHaveLength(2);
    expect(p.details.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never overwrites existing values, blocks keys or provenance", () => {
    const existing = {
      objectives: "Hand-written",
      lecturers: [{ name: "Admin Name", role: "responsible" }],
      languages: [],
      assessmentTypes: ["project"],
      blocks: { objectives: [{ type: "p", c: [{ t: "text", v: "Hand-written" }] }] },
      fieldSources: { objectives: { kind: "manual" } },
      sourceKind: "manual",
      sourceUrl: null,
      retrievedAt: null,
    };
    const p = planFill(course, existing, entry, opts);
    expect(p.details.objectives).toBe("Hand-written");
    expect(p.details.lecturers).toEqual([{ name: "Admin Name", role: "responsible" }]);
    expect(p.details.assessmentTypes).toEqual(["project"]);
    expect(p.details.blocks.objectives).toEqual(existing.blocks.objectives);
    expect(p.details.fieldSources.objectives).toEqual({ kind: "manual" });
    expect(p.details.sourceKind).toBe("manual");
    expect(p.details.languages).toEqual(["en"]);
    expect(p.details.blocks.teaching).toBeDefined();
  });

  it("is a no-op on the second run, whatever key order jsonb returns", () => {
    const first = planFill(course, null, entry, opts);
    const courseAfter = { ...course, ...first.courseSet };
    const reorder = (o) =>
      Object.fromEntries(
        Object.keys(o)
          .sort()
          .reverse()
          .map((k) => [k, o[k]])
      );
    const stored = {
      ...first.details,
      blocks: reorder(first.details.blocks),
      fieldSources: reorder(first.details.fieldSources),
    };
    const second = planFill(courseAfter, stored, entry, opts);
    expect(second.changed).toBe(false);
    expect(second.courseSet).toEqual({});
  });
});
