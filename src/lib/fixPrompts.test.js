// Tests for fixPrompts.js (moved from validation.test.js).
import { describe, expect, it } from "vitest";
import { buildFixPrompt, buildRestructurePrompt, getFixTargetCategories } from "./fixPrompts.js";
import { runValidation } from "./validation.js";

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  return type ? { ...c, type } : c;
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

describe("buildFixPrompt", () => {
  it("returns null when there is nothing to fix", () => {
    expect(buildFixPrompt({ findings: [], orderingViolations: [] })).toBeNull();
    expect(buildFixPrompt(null)).toBeNull();
  });

  it("builds a prompt for category_low findings (TUM Mastermodule/Ergänzungen buckets)", () => {
    const c = makeCourse("M1", 10, [1], { category: "mastermodule" });
    const plan = [entry(c, 1)];
    const result = runValidation(plan, {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "mastermodule", label: "Mastermodule", min: 35, max: null }],
    });
    expect(result.findings.some((f) => f.type === "category_low")).toBe(true);
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toContain("Mastermodule");
    expect(prompt).toContain("35");
  });

  it("builds a prompt for category_high findings", () => {
    const c = makeCourse("E1", 30, [1], { category: "ergaenzungen" });
    const plan = [entry(c, 1)];
    const result = runValidation(plan, {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "ergaenzungen", label: "Ergänzungen", min: null, max: 25 }],
    });
    expect(result.findings.some((f) => f.type === "category_high")).toBe(true);
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toContain("Ergänzungen");
    expect(prompt).toContain("25");
  });

  it("builds a removal-instructing prompt for workload_overload findings", () => {
    const result = {
      findings: [
        {
          type: "workload_overload",
          severity: "warning",
          blocking: false,
          items: [{ quarter: 1, ec: 25 }],
        },
      ],
      orderingViolations: [],
    };
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toContain("Q1 (25.0 EC)");
    expect(prompt).toMatch(/remove/i);
    expect(prompt).not.toMatch(/for lighter quarters instead/i); // old add-only wording gone
  });

  it("does not ask the coach to lighten a quarter whose compulsory load alone breaches the ceiling", () => {
    const result = {
      findings: [
        {
          type: "workload_overload",
          severity: "warning",
          blocking: false,
          items: [{ quarter: 2, ec: 23, pinnedEC: 23, remediable: false }],
          data: { threshold: 19 },
        },
      ],
      orderingViolations: [],
    };
    const prompt = buildFixPrompt(result);
    expect(prompt).toMatch(/Do NOT try to lighten Q2/);
    // The whole point: never send the coach after a non-compulsory course that
    // does not exist in that quarter.
    expect(prompt).not.toMatch(/non-compulsory course\(s\) to remove/);
  });

  it("splits a mixed overload into the fixable quarters and the pinned ones", () => {
    const result = {
      findings: [
        {
          type: "workload_overload",
          severity: "warning",
          blocking: false,
          items: [
            { quarter: 1, ec: 25, pinnedEC: 4, remediable: true },
            { quarter: 2, ec: 23, pinnedEC: 23, remediable: false },
          ],
          data: { threshold: 19 },
        },
      ],
      orderingViolations: [],
    };
    const prompt = buildFixPrompt(result);
    expect(prompt).toContain("Q1 (25.0 EC)");
    expect(prompt).toMatch(/non-compulsory course\(s\) to remove/);
    expect(prompt).toMatch(/Do NOT try to lighten Q2/);
    expect(prompt).not.toMatch(/Do NOT try to lighten Q1/);
  });

  it("builds a removal-instructing prompt for total_ec_high findings", () => {
    const c = makeCourse("C1", 130, [1]);
    const plan = [entry(c, 1)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 120, maxTotalECHard: 124 });
    expect(result.findings.some((f) => f.type === "total_ec_high")).toBe(true);
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toMatch(/remove/i);
    expect(prompt).toMatch(/do not suggest adding/i);
  });

  it("builds a removal-instructing prompt for category_high findings, naming the category", () => {
    const c = makeCourse("R1", 20, [1], { category: "forschungspraxis" });
    const plan = [entry(c, 1)];
    const result = runValidation(plan, {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "forschungspraxis", label: "Research practice", min: 11, max: 11 }],
    });
    expect(result.findings.some((f) => f.type === "category_high")).toBe(true);
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toContain("Research practice");
    expect(prompt).toMatch(/remove/i);
    expect(prompt).toMatch(/do not suggest adding more of this category/i);
  });

  it("builds a prompt for prerequisite findings (TUM no-op regression)", () => {
    const result = {
      findings: [
        {
          type: "prerequisite",
          severity: "warning",
          blocking: false,
          items: [{ code: "M2", name: "Advanced Module", issues: ["missing M1"] }],
        },
      ],
      orderingViolations: [],
    };
    const prompt = buildFixPrompt(result);
    expect(prompt).toBeTruthy();
    expect(prompt).toContain("M2");
    expect(prompt).toContain("missing M1");
  });
});

// ── getFixTargetCategories — narrows the AI elective pool to just the
// deficient category so a large catalogue (TUM's 567 electives) doesn't bury
// the relevant courses and cause the AI to return no suggestions ──────────

describe("getFixTargetCategories", () => {
  it("returns [] when there are no findings", () => {
    expect(getFixTargetCategories({ findings: [] })).toEqual([]);
    expect(getFixTargetCategories(null)).toEqual([]);
  });

  it("collects categories from category_low/category_high findings, deduplicated", () => {
    const v = {
      findings: [
        { type: "category_low", data: { category: "ergaenzungen", label: "Ergänzungen", ec: 5, min: 9 } },
        { type: "category_high", data: { category: "ergaenzungen", label: "Ergänzungen", ec: 30, max: 25 } },
        { type: "category_low", data: { category: "schluesselkompetenzen", label: "Key skills", ec: 0, min: 2 } },
        { type: "total_ec_low", data: { total: 10, required: 60 } },
      ],
    };
    expect(getFixTargetCategories(v)).toEqual(["ergaenzungen", "schluesselkompetenzen"]);
  });
});

// ── pickDeterministicFixCourses ────────────────────────────────────────────
// Fallback used by App.jsx's "Ask AI to fix" flow when the model returns
// reasoning but no resolvable course codes — must always produce real,
// addable courses from the pool it's given, with no dependency on the model.

describe("buildRestructurePrompt", () => {
  // The tenant formatter (tenantFlags qLabel) is passed in, not imported.
  const semLabel = (q) => `Sem ${q}`;
  // The i18n t() shape: plain {param} substitution, no ICU.
  const de = (str, params) =>
    (str === "I lengthened my plan from {from} to {to} semesters, so there is more room now."
      ? "DE-LANG {from}->{to}"
      : str
    ).replace(/\{(\w+)\}/g, (_, k) => String(params?.[k] ?? ""));
  const moves = [
    { code: "AE1", name: "Fatigue", from: 7, to: 3, moved: true },
    { code: "AE2", name: "Aeroelasticity", from: 2, to: 2, moved: false },
  ];

  it("returns null when nothing actually moved", () => {
    expect(buildRestructurePrompt([{ code: "AE1", from: 1, to: 1, moved: false }], 8, 4, semLabel)).toBeNull();
    expect(buildRestructurePrompt([], 8, 4, semLabel)).toBeNull();
    expect(buildRestructurePrompt(null, 8, 4, semLabel)).toBeNull();
  });

  it("names only the moved courses, in the tenant's period vocabulary", () => {
    const prompt = buildRestructurePrompt(moves, 8, 4, semLabel);
    expect(prompt).toContain("Fatigue (Sem 7 → Sem 3)");
    expect(prompt).not.toContain("Aeroelasticity");
  });

  it("says shortened when shrinking and lengthened when growing", () => {
    expect(buildRestructurePrompt(moves, 8, 4, semLabel)).toMatch(/shortened my plan from 8 to 4/);
    expect(buildRestructurePrompt([{ code: "TH", from: 7, to: 11, moved: true }], 8, 12, semLabel)).toMatch(
      /lengthened my plan from 8 to 12/
    );
  });

  // The prompt is DISPLAYED in the refine input, unlike buildFixPrompt which
  // only ever goes to the model — so a German UI must not show English text.
  it("routes every sentence through the injected translator", () => {
    const prompt = buildRestructurePrompt([{ code: "TH", from: 7, to: 11, moved: true }], 8, 12, semLabel, de);
    expect(prompt).toContain("DE-LANG 8->12");
  });

  it("asks about the two things a fold actually breaks", () => {
    const prompt = buildRestructurePrompt(moves, 8, 4, semLabel);
    expect(prompt).toMatch(/prerequisite/i);
    expect(prompt).toMatch(/heavier or emptier/i);
  });
});
