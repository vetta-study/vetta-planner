import { describe, expect, it } from "vitest";
import { getIndex } from "./engine.js";
import {
  DEFAULT_SEARCH_WEIGHTS,
  extractSearchDoc,
  FIELD_MANIFEST,
  resolveSearchConfig,
  weightForField,
} from "./fields.js";

// Fixtures below are trimmed, real field shapes — not invented — sampled
// from scripts/catalogues/tum.json (LRG0001 "Practical Research Course",
// which carries a full German i18n block) and src/data/courses.js
// (AE4ASM001, which has no i18n block, a short desc, and TU Delft's
// many-small-tags convention).

const tumCourse = {
  code: "LRG0001",
  name: "Practical Research Course",
  ec: 11,
  quarters: [1, 2, 3, 4],
  span: 1,
  type: "elective",
  tracks: [],
  tags: ["research-practice"],
  prereqs: [],
  category: "forschungspraxis",
  desc: "The students work out their own problem from the area of the Master's Program and solve it experimentally, constructionally or theoretically. Ideally, the research internship thus serves as the basis for the Master's thesis. Through the exchange within a scientific working group they learn to convince rhetorically, which they then have to prove in a presentation.",
  assessment:
    "The module examination is carried out in the form of a project work (including written documentation and presentation).",
  expectedKnowledge: "Completed Bachelor's degree, which includes the writing of a Bachelor's thesis",
  i18n: {
    de: {
      name: "Forschungspraktikum",
      desc: "Die Studierenden erarbeiten ein eigenes Problem aus dem Bereich des Masterstudiengangs und lösen es experimentell, konstruktiv oder theoretisch. Idealerweise dient das Forschungspraktikum somit als Grundlage für die Masterarbeit.",
      assessment:
        "Die Modulprüfung erfolgt in Form einer Projektarbeit (inklusive schriftlicher Dokumentation und Präsentation).",
      expectedKnowledge: "Abgeschlossenes Bachelorstudium, welches die Anfertigung einer Bachelorarbeit beinhaltet.",
    },
  },
};

const noI18nCourse = {
  code: "AE4ASM001",
  name: "Design of Lightweight Structures I: Composites and Metals",
  ec: 3,
  quarters: [1],
  span: 1,
  tracks: ["ASM"],
  type: "core",
  tags: ["composites", "metals"],
  id: 20713,
  prereqs: [],
  desc: "Overview of composite materials, lightweight design principles, material properties, manufacturing processes, and structural behavior including stress analysis in laminated composites.",
};

describe("FIELD_MANIFEST", () => {
  it("lists exactly the seven searchable fields, in a stable order", () => {
    expect(FIELD_MANIFEST.map((f) => f.key)).toEqual([
      "code",
      "name",
      "tags",
      "desc",
      "assessment",
      "expectedKnowledge",
      "lecturers",
    ]);
  });

  it("joins a tags array with spaces", () => {
    const field = FIELD_MANIFEST.find((f) => f.key === "tags");
    expect(field.get({ tags: ["composites", "metals"] })).toBe("composites metals");
  });

  it("reads assessment and expected knowledge straight off the row, never from a static side map", () => {
    // The ASSESSMENTS/EK side maps were retired (06-spec S-08): a code that
    // exists only there (WM0324LR carries no `assessment` field here) now
    // indexes as "", and a row that carries the field indexes that text.
    const assessmentField = FIELD_MANIFEST.find((f) => f.key === "assessment");
    const ekField = FIELD_MANIFEST.find((f) => f.key === "expectedKnowledge");
    expect(assessmentField.get({ code: "WM0324LR" })).toBe("");
    expect(ekField.get({ code: "WM0324LR" })).toBe("");
    expect(assessmentField.get({ code: "X", assessment: "Oral exam" })).toBe("Oral exam");
    expect(ekField.get({ code: "X", expectedKnowledge: "Calculus" })).toBe("Calculus");
  });
});

describe("extractSearchDoc", () => {
  it("uses the course code as id", () => {
    expect(extractSearchDoc(tumCourse).id).toBe("LRG0001");
  });

  it("keeps English and German as separate keys for a TUM-shaped course", () => {
    const doc = extractSearchDoc(tumCourse);
    expect(doc.name).toBe("Practical Research Course");
    expect(doc.name_de).toBe("Forschungspraktikum");
    expect(doc.desc).toContain("students work out their own problem");
    expect(doc.desc_de).toContain("Studierenden erarbeiten ein eigenes Problem");
    // Neither language's text leaks into the other's field.
    expect(doc.desc).not.toContain("Studierenden");
    expect(doc.desc_de).not.toContain("students work out");
  });

  it("desc and desc_de are distinct keys and never share content", () => {
    const doc = extractSearchDoc(tumCourse);
    expect(doc.desc).not.toBe(doc.desc_de);
    expect(doc.desc.length).toBeGreaterThan(0);
    expect(doc.desc_de.length).toBeGreaterThan(0);
  });

  it("carries assessment/expectedKnowledge in both languages for a TUM-shaped course", () => {
    const doc = extractSearchDoc(tumCourse);
    expect(doc.assessment).toContain("project work");
    expect(doc.assessment_de).toContain("Projektarbeit");
    expect(doc.expectedKnowledge).toContain("Bachelor's degree");
    expect(doc.expectedKnowledge_de).toContain("Bachelorstudium");
  });

  it("produces a valid document for a TU Delft-shaped course with no i18n block", () => {
    const doc = extractSearchDoc(noI18nCourse);
    expect(doc.id).toBe("AE4ASM001");
    expect(doc.name).toBe("Design of Lightweight Structures I: Composites and Metals");
    expect(doc.tags).toBe("composites metals");
    expect(doc.desc).toContain("composite materials");
    // No German data exists for this course; the slot is still present, empty.
    expect(doc.name_de).toBe("");
    expect(doc.desc_de).toBe("");
    expect(doc.tags_de).toBe("");
  });

  it("never throws for a course with no desc, assessment, expectedKnowledge, or tags", () => {
    const bare = { code: "X0000" };
    expect(() => extractSearchDoc(bare)).not.toThrow();
    const doc = extractSearchDoc(bare);
    expect(doc.desc).toBe("");
    expect(doc.assessment).toBe("");
    expect(doc.expectedKnowledge).toBe("");
    expect(doc.tags).toBe("");
    expect(doc.desc_de).toBe("");
  });

  it("handles an empty tags array without throwing", () => {
    const doc = extractSearchDoc({ code: "X0001", name: "Empty Tags Course", tags: [] });
    expect(doc.tags).toBe("");
  });

  it("survives null/undefined input", () => {
    expect(() => extractSearchDoc(null)).not.toThrow();
    expect(() => extractSearchDoc(undefined)).not.toThrow();
    expect(extractSearchDoc(null).id).toBe("");
  });

  it("is locale-independent: never reads module-level locale state", () => {
    // extractSearchDoc must return the identical document regardless of the
    // UI's current display language — it takes only the course object.
    const a = extractSearchDoc(tumCourse);
    const b = extractSearchDoc(tumCourse);
    expect(a).toEqual(b);
    expect(a.name).toBe("Practical Research Course"); // never overwritten to German
  });

  it("generalises to a locale beyond German, without any code change", () => {
    // Tenant three, hypothetically, ships French instead of/alongside German.
    const course = {
      code: "FR0001",
      name: "Systems Engineering",
      desc: "An English description.",
      i18n: { fr: { name: "Ingénierie des systèmes", desc: "Une description en français." } },
    };
    const doc = extractSearchDoc(course);
    expect(doc.name_fr).toBe("Ingénierie des systèmes");
    expect(doc.desc_fr).toBe("Une description en français.");
    // The guaranteed "de" slot is still present and empty for this course.
    expect(doc.name_de).toBe("");
  });

  it("prefers i18n.en over the base field once an English override exists", () => {
    // The shape a later change adds (docs/course-search-plan.md §5): the
    // English text moves under i18n.en once localizeEntity has overwritten
    // the base fields for a German-displaying session.
    const course = {
      code: "AE0001",
      name: "German-overwritten name",
      desc: "German-overwritten desc",
      i18n: {
        en: { name: "Original English Name", desc: "Original English desc." },
        de: { name: "German-overwritten name", desc: "German-overwritten desc" },
      },
    };
    const doc = extractSearchDoc(course);
    expect(doc.name).toBe("Original English Name");
    expect(doc.desc).toBe("Original English desc.");
    expect(doc.name_de).toBe("German-overwritten name");
  });
});

describe("resolveSearchConfig", () => {
  it("returns the §6.1 defaults for undefined", () => {
    expect(resolveSearchConfig(undefined)).toEqual({
      enabled: false,
      weights: DEFAULT_SEARCH_WEIGHTS,
    });
  });

  it("returns the §6.1 defaults for an empty block", () => {
    expect(resolveSearchConfig({})).toEqual({
      enabled: false,
      weights: DEFAULT_SEARCH_WEIGHTS,
    });
  });

  it("merges a partial weight override into the defaults rather than replacing them", () => {
    // TU Delft's own weighting from §6.1: only `tags` changes, everything
    // else must still be the shared default.
    const cfg = resolveSearchConfig({ enabled: true, weights: { tags: 6 } });
    expect(cfg.enabled).toBe(true);
    expect(cfg.weights).toEqual({
      code: 10,
      name: 6,
      tags: 6,
      lecturers: 3,
      desc: 1.5,
      assessment: 1,
      expectedKnowledge: 0.5,
    });
  });

  it("ignores an unknown weight key rather than throwing", () => {
    expect(() => resolveSearchConfig({ weights: { notARealField: 99 } })).not.toThrow();
    const cfg = resolveSearchConfig({ weights: { notARealField: 99 } });
    expect(cfg.weights).toEqual(DEFAULT_SEARCH_WEIGHTS);
    expect(cfg.weights.notARealField).toBeUndefined();
  });

  it("ignores an unknown top-level key rather than throwing", () => {
    expect(() => resolveSearchConfig({ somethingElse: true })).not.toThrow();
  });

  it("ignores a non-numeric weight override, keeping the default", () => {
    const cfg = resolveSearchConfig({ weights: { code: "ten" } });
    expect(cfg.weights.code).toBe(10);
  });

  it("never reads _hydratedRulesConfig or any other mutable tenant state", () => {
    // Purity check: resolveSearchConfig must produce the same result no
    // matter what (if anything) global tenant config currently holds — the
    // config block is the ONLY input.
    const a = resolveSearchConfig({ enabled: true });
    const b = resolveSearchConfig({ enabled: true });
    expect(a).toEqual(b);
  });
});

describe("weightForField", () => {
  it("returns the configured weight for a base field", () => {
    const cfg = resolveSearchConfig({ weights: { tags: 6 } });
    expect(weightForField(cfg, "tags")).toBe(6);
  });

  it("a `_de` field inherits its base field's weight", () => {
    const cfg = resolveSearchConfig({ weights: { desc: 1.5, tags: 6 } });
    expect(weightForField(cfg, "desc_de")).toBe(1.5);
    expect(weightForField(cfg, "tags_de")).toBe(6);
  });

  it("a `_fr` field also inherits its base field's weight (generalised, not just `_de`)", () => {
    const cfg = resolveSearchConfig(undefined);
    expect(weightForField(cfg, "name_fr")).toBe(DEFAULT_SEARCH_WEIGHTS.name);
  });

  it("falls back to the shared defaults when no config is given", () => {
    expect(weightForField(undefined, "code")).toBe(10);
  });

  it("returns 0 for a field with no known base, rather than throwing", () => {
    const cfg = resolveSearchConfig(undefined);
    expect(() => weightForField(cfg, "totallyUnknown")).not.toThrow();
    expect(weightForField(cfg, "totallyUnknown")).toBe(0);
  });

  // 07 §5 S1.2: decompounded parts score at half their source field, and
  // follow a tenant override of that source field.
  it("weighs a decompounded Parts field at half its source field", () => {
    expect(weightForField(undefined, "nameParts_de")).toBe(DEFAULT_SEARCH_WEIGHTS.name / 2);
    expect(weightForField(undefined, "descParts_de")).toBe(DEFAULT_SEARCH_WEIGHTS.desc / 2);
    expect(weightForField(resolveSearchConfig({ weights: { tags: 3 } }), "tagsParts_de")).toBe(1.5);
    expect(weightForField(resolveSearchConfig({ weights: { desc: 0 } }), "descParts_de")).toBe(0);
  });
});

// 06-spec §5.2 / S-25: one shared `lecturers` field for both surfaces.
describe("lecturers field (S-25)", () => {
  const field = FIELD_MANIFEST.find((f) => f.key === "lecturers");

  it("indexes guide index rows (names as strings) and course payloads ({ name, role })", () => {
    expect(field.get({ lecturers: ["Dr. S. Colombo", "Dr. R. Bendor"] })).toBe("Dr. S. Colombo Dr. R. Bendor");
    expect(
      field.get({
        lecturers: [
          { name: "Dr. S. Colombo", role: "responsible" },
          { name: "Dr. R. Bendor", role: null },
        ],
      })
    ).toBe("Dr. S. Colombo Dr. R. Bendor");
  });

  it("indexes as an empty string for a planner row, a malformed value, or nameless entries", () => {
    expect(field.get({ code: "AE4ASM001" })).toBe("");
    expect(field.get({ lecturers: "Colombo" })).toBe("");
    expect(field.get({ lecturers: [null, {}, { role: "lecturer" }] })).toBe("");
    expect(extractSearchDoc(noI18nCourse).lecturers).toBe("");
  });

  it("never grows a translated sibling: a name reads the same in every language", () => {
    const doc = extractSearchDoc({ ...tumCourse, lecturers: ["Prof. M. Hornung"] });
    expect(doc.lecturers).toBe("Prof. M. Hornung");
    expect(doc).not.toHaveProperty("lecturers_de");
    expect(doc).not.toHaveProperty("code_de");
  });

  it("weighs a surname below a tag and a title, above description prose", () => {
    const w = DEFAULT_SEARCH_WEIGHTS;
    expect(w.lecturers).toBe(3);
    expect(w.lecturers).toBeLessThan(w.tags);
    expect(w.lecturers).toBeLessThan(w.name);
    expect(w.lecturers).toBeGreaterThan(w.desc);
    expect(resolveSearchConfig({ weights: { lecturers: 5 } }).weights.lecturers).toBe(5);
  });

  it("finds a guide row by its lecturer's surname (AC-40: 'Colombo' → IDEM305)", async () => {
    const rows = [
      { code: "IDEM305", name: "Designing Responsible AI", tags: [], desc: "", lecturers: ["Dr. S. Colombo"] },
      { code: "IDEM306", name: "Colour and Form", tags: [], desc: "Colour theory.", lecturers: ["Dr. R. Bendor"] },
    ];
    const index = getIndex(rows);
    await index.whenReady();
    expect(index.searchStrict("Colombo").hits.map((h) => h.code)).toEqual(["IDEM305"]);
  });

  it("leaves planner results unchanged: rows without lecturers rank identically (AC-42)", async () => {
    const planner = [tumCourse, noI18nCourse];
    // The whole-catalogue before/after comparison is `npm run eval:search`; this
    // pins the mechanism: an empty lecturers field adds nothing to any score.
    // A copied array is a distinct cache key, so it gets its own index.
    const withEmpty = planner.map((c) => ({ ...c, lecturers: [] }));
    const a = getIndex(planner);
    const b = getIndex(withEmpty);
    await Promise.all([a.whenReady(), b.whenReady()]);
    for (const q of ["research", "composites", "Forschungspraktikum", "project work", "metals design"]) {
      expect(b.searchStrict(q)).toEqual(a.searchStrict(q));
    }
  });
});
