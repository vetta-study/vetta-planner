// Tests for planConstraints.js (moved from validation.test.js).
import { describe, expect, it } from "vitest";
import {
  computeCategoryTargets,
  computeEcTarget,
  computePlanConstraints,
  computeSuggestionFloorDeficit,
  isAtEcCeiling,
  reconcileToBand,
} from "./planConstraints.js";
// Imported through validation.js on purpose: this test is the only consumer of
// that re-export, and knip would otherwise flag it as unused.
import { trimOverCapSuggestions } from "./validation.js";

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  return type ? { ...c, type } : c;
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

const MODULE_COLUMNS = [
  { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
  { key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null },
  { key: "STUDSPEZ", n: 6, track: "STUDSPEZ", label: "Degree Program-specific Selection", min: 0, max: 35 },
  { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
];

function mmCourse(code, ec, tracks, quarters = [1]) {
  return { code, name: code, ec, quarters, span: 1, prereqs: [], category: "mastermodule", tracks };
}

describe("computePlanConstraints — happy path", () => {
  it("returns correct totalEC for a well-formed plan", () => {
    const plan = [
      entry(makeCourse("C1", 15, [1]), 1),
      entry(makeCourse("C2", 15, [2]), 2),
      entry(makeCourse("C3", 15, [3]), 3),
      entry(makeCourse("C4", 15, [4]), 4),
    ];
    const result = computePlanConstraints(plan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(result.totalEC).toBe(60);
    expect(result.ecRemainingToMin).toBe(0);
    expect(result.ecRemainingToMax).toBe(5);
  });

  it("targetTotal reflects the rules config", () => {
    const result = computePlanConstraints([], { minTotalEC: 50, maxTotalEC: 70 });
    // adviceMax falls back to hardMax for a tenant with no maxTotalECAdvice.
    expect(result.targetTotal).toEqual({ min: 50, max: 70, hardMax: 70, adviceMax: 70 });
  });

  it("ppdTarget is null when ppdMin and ppdMax are both null", () => {
    const result = computePlanConstraints([], { minTotalEC: 60, maxTotalEC: 65 });
    expect(result.ppdTarget).toBeNull();
  });

  it("ppdTarget is set when ppdMin and ppdMax are provided", () => {
    const result = computePlanConstraints([], { ppdMin: 4, ppdMax: 12 });
    expect(result.ppdTarget).toEqual({ min: 4, max: 12 });
  });

  it("missingCompulsory lists codes absent from the plan", () => {
    const plan = [entry(makeCourse("AE1110", 15, [1]), 1)];
    const result = computePlanConstraints(plan, { expectedCompulsoryCodes: ["AE1110", "AE1205", "AE2111"] });
    expect(result.missingCompulsory).toEqual(["AE1205", "AE2111"]);
  });

  it("quarterHeadroom has an entry for each quarter with correct fields", () => {
    const plan = [entry(makeCourse("C1", 14, [1]), 1)];
    const result = computePlanConstraints(plan);
    expect(result.quarterHeadroom).toHaveLength(4);
    const q1 = result.quarterHeadroom.find((q) => q.quarter === 1);
    expect(q1.ec).toBe(14);
    expect(q1.headroomTo19).toBe(5);
    expect(q1.belowMin).toBe(false); // 14 >= 12 → not below the minimum workload threshold
  });

  it("belowMin is true for quarters with 1–11 EC, false at 0 or ≥12", () => {
    const plan = [
      entry(makeCourse("LOW", 8, [1]), 1), // belowMin true
      entry(makeCourse("OK", 15, [2]), 2), // belowMin false
      // Q3 empty (0 EC) → belowMin false (the ec>0 guard)
    ];
    const result = computePlanConstraints(plan);
    const q1 = result.quarterHeadroom.find((q) => q.quarter === 1);
    const q2 = result.quarterHeadroom.find((q) => q.quarter === 2);
    const q3 = result.quarterHeadroom.find((q) => q.quarter === 3);
    expect(q1.belowMin).toBe(true);
    expect(q2.belowMin).toBe(false);
    expect(q3.belowMin).toBe(false);
  });

  it("electivesWithUnmetPrereqs lists electives whose prereqs are not in the plan", () => {
    const planEntry = entry(makeCourse("AE1110", 10, [1]), 1);
    const allCourses = [
      { code: "AE2000", type: "elective", prereqs: ["AE1110"] }, // prereq satisfied
      { code: "AE3000", type: "elective", prereqs: ["AE9999"] }, // prereq NOT in plan
    ];
    const result = computePlanConstraints([planEntry], {}, allCourses);
    const unmet = result.electivesWithUnmetPrereqs;
    expect(unmet.some((e) => e.code === "AE3000")).toBe(true);
    expect(unmet.some((e) => e.code === "AE2000")).toBe(false);
  });
});

// ── computePlanConstraints — overload/over-max removal support ────────────────

describe("computePlanConstraints — removal-candidate fields", () => {
  it("quarterHeadroom.overBy is 0 within the ceiling, positive above it", () => {
    const plan = [entry(makeCourse("C1", 15, [1]), 1), entry(makeCourse("C2", 10, [2]), 2)];
    const result = computePlanConstraints(plan, { quarterOverloadEC: 19 });
    const q1 = result.quarterHeadroom.find((q) => q.quarter === 1);
    const q2 = result.quarterHeadroom.find((q) => q.quarter === 2);
    expect(q1.overBy).toBe(0); // 15 <= 19
    expect(q2.overBy).toBe(0); // 10 <= 19
  });

  it("quarterHeadroom.overBy reports the exact EC over the ceiling", () => {
    const plan = [entry(makeCourse("C1", 25, [1]), 1)];
    const result = computePlanConstraints(plan, { quarterOverloadEC: 19 });
    const q1 = result.quarterHeadroom.find((q) => q.quarter === 1);
    expect(q1.overBy).toBe(6);
    expect(q1.headroomTo19).toBe(0); // headroom clamps to 0 once over
  });

  it("categoryHeadroom.ecOverMax is 0 under the max, positive above it", () => {
    const plan = [entry(makeCourse("R1", 15, [1], { category: "forschungspraxis" }), 1)];
    const rulesConfig = {
      categoryMinimums: [{ category: "forschungspraxis", label: "Research practice", min: 11, max: 11 }],
    };
    const result = computePlanConstraints(plan, rulesConfig);
    const cat = result.categoryHeadroom.find((c) => c.category === "forschungspraxis");
    expect(cat.ec).toBe(15);
    expect(cat.ecOverMax).toBe(4); // 15 - 11
  });

  it("categoryHeadroom.ecOverMax is 0 when the category has no max", () => {
    const plan = [entry(makeCourse("M1", 60, [1], { category: "mastermodule" }), 1)];
    const rulesConfig = { categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 60 }] };
    const result = computePlanConstraints(plan, rulesConfig);
    const cat = result.categoryHeadroom.find((c) => c.category === "mastermodule");
    expect(cat.ecOverMax).toBe(0);
  });

  it("removableEntries lists only non-compulsory (elective) entries", () => {
    const core = { ...entry(makeCourse("THESIS", 30, [1, 2, 3, 4], { span: 4 }), 1), displayType: "core" };
    const profileLocked = { ...entry(makeCourse("PROF1", 4, [2]), 2), displayType: "profile" };
    const elective = { ...entry(makeCourse("EL1", 5, [1]), 1), displayType: "elective" };
    const result = computePlanConstraints([core, profileLocked, elective]);
    const codes = result.removableEntries.map((e) => e.code);
    expect(codes).toEqual(["EL1"]);
  });

  it("removableEntries falls back to course.type when displayType is absent (Mode B / server plan shape)", () => {
    const thesis = { course: { code: "THESIS", ec: 30, category: "thesis", type: "core" }, assignedQ: 4 };
    const elective = { course: { code: "EL1", ec: 5, category: "elective", type: "elective" }, assignedQ: 1 };
    const result = computePlanConstraints([thesis, elective]);
    const codes = result.removableEntries.map((e) => e.code);
    expect(codes).toEqual(["EL1"]);
  });

  it("removableEntries carries quarter/category/ec plus safety-check fields for each candidate", () => {
    const plan = [{ ...entry(makeCourse("EL1", 5, [2], { category: "ergaenzungen" }), 2), displayType: "elective" }];
    const result = computePlanConstraints(plan, { minTotalEC: 0 });
    expect(result.removableEntries).toEqual([
      {
        code: "EL1",
        name: "EL1 Course",
        tags: [],
        ec: 5,
        ecInAssignedQ: 5,
        contributionToChecked: 5,
        gateEc: 5,
        quarter: 2,
        category: "ergaenzungen",
        column: null,
        prereqForInPlan: [],
        dropsCategoryBelowMin: false,
        dropsColumnBelowMin: false,
        dropsTotalBelowMin: false,
        safeToRemove: true,
      },
    ]);
  });

  it("safeToRemove is false when another in-plan course depends on it as a prerequisite", () => {
    const base = makeCourse("BASE", 5, [1]);
    const dependent = { ...makeCourse("DEP", 5, [2]), prereqs: ["BASE"] };
    const plan = [
      { ...entry(base, 1), displayType: "elective" },
      { ...entry(dependent, 2), displayType: "elective" },
    ];
    const result = computePlanConstraints(plan);
    const baseEntry = result.removableEntries.find((e) => e.code === "BASE");
    expect(baseEntry.prereqForInPlan).toEqual(["DEP"]);
    expect(baseEntry.safeToRemove).toBe(false);
  });

  it("safeToRemove is false when removing it would drop its own category below the minimum", () => {
    const c = makeCourse("E1", 10, [1], { category: "ergaenzungen" });
    const plan = [{ ...entry(c, 1), displayType: "elective" }];
    const rulesConfig = { categoryMinimums: [{ category: "ergaenzungen", label: "Ergänzungen", min: 9 }] };
    const result = computePlanConstraints(plan, rulesConfig);
    const e = result.removableEntries.find((x) => x.code === "E1");
    expect(e.dropsCategoryBelowMin).toBe(true); // 10 - 10 = 0 < 9
    expect(e.safeToRemove).toBe(false);
  });

  // A plan normally sits at or just above the minimum, so treating "drops the
  // total below the minimum" as unsafe made EVERY candidate unsafe and the AI
  // was told nothing could be removed. Such a removal is now offered as a swap
  // (paired with an add that restores the total): still safe to OFFER, with
  // the flag reported for the prompt and the verifier to act on.
  it("dropping the plan total below the minimum is reported but does not make a removal unsafe", () => {
    const c = makeCourse("E1", 65, [1]);
    const plan = [{ ...entry(c, 1), displayType: "elective" }];
    const result = computePlanConstraints(plan, { minTotalEC: 60, maxTotalEC: 65 });
    const e = result.removableEntries.find((x) => x.code === "E1");
    expect(e.dropsTotalBelowMin).toBe(true); // 65 - 65 = 0 < 60
    expect(e.safeToRemove).toBe(true);
  });

  it("safeToRemove is true for a clean elective that trips none of the safety checks", () => {
    const c = makeCourse("E1", 5, [1], { category: "ergaenzungen" });
    const plan = [{ ...entry(c, 1), displayType: "elective" }];
    const rulesConfig = { minTotalEC: 0, maxTotalEC: 999, categoryMinimums: [{ category: "ergaenzungen", min: 0 }] };
    const result = computePlanConstraints(plan, rulesConfig);
    const e = result.removableEntries.find((x) => x.code === "E1");
    expect(e.safeToRemove).toBe(true);
  });
});

// ── computePlanConstraints — gate-basis totals (y1Only + span spill) ──────────

describe("computePlanConstraints — gate-basis EC totals", () => {
  it("y1Only: Q3 entry has gateEc 0, is excluded from both totals, and is not flagged dropsTotalBelowMin", () => {
    const plan = [
      { ...entry(makeCourse("Q1A", 10, [1]), 1), displayType: "elective" },
      { ...entry(makeCourse("Q2A", 10, [2]), 2), displayType: "elective" },
      { ...entry(makeCourse("Q3A", 5, [3]), 3), displayType: "elective" },
    ];
    // min 15: removing a 10-EC Q1 course drops the gate total (20) below min,
    // but removing the Q3 course does not change gateTotalEC at all.
    const result = computePlanConstraints(plan, { minTotalEC: 15, maxTotalEC: 65, y1Only: true });
    expect(result.totalEC).toBe(20); // Q3 excluded from quarter slice
    expect(result.gateTotalEC).toBe(20); // Q3 excluded from gate too (assignedQ > 2)
    const q3 = result.removableEntries.find((e) => e.code === "Q3A");
    expect(q3.gateEc).toBe(0);
    expect(q3.dropsTotalBelowMin).toBe(false); // 20 - 0 = 20 >= 15
    const q1 = result.removableEntries.find((e) => e.code === "Q1A");
    expect(q1.gateEc).toBe(10);
    expect(q1.dropsTotalBelowMin).toBe(true); // 20 - 10 = 10 < 15
  });

  it("y1Only span course spilling past Q2: ecRemainingToMin uses the gate basis (full EC), not the quarter slice", () => {
    // [2,3] span-2 assigned Q2: slice counts only the Q2 half (5), the gate
    // counts the full 10 (start quarter inside the checked range).
    const c = makeCourse("SPAN23", 10, [2, 3], { span: 2 });
    const plan = [{ ...entry(c, 2), displayType: "elective" }];
    const result = computePlanConstraints(plan, { minTotalEC: 20, maxTotalEC: 65, y1Only: true });
    expect(result.totalEC).toBe(5); // quarter slice: Q2 portion only
    expect(result.gateTotalEC).toBe(10); // gate: full EC
    expect(result.ecRemainingToMin).toBe(10); // 20 - 10, not 20 - 5
    expect(result.ecRemainingToMax).toBe(55); // 65 - 10
  });
});

// ── computeRemovalPlan — surgical removal selection ────────────────────────────

describe("computePlanConstraints — ecOverHardMax", () => {
  it("exposes ecOverHardMax and targetTotal.hardMax, falling back to maxTotalEC", () => {
    const plan = [
      { ...entry(makeCourse("A", 40, [1]), 1), displayType: "elective" },
      { ...entry(makeCourse("B", 30, [2]), 2), displayType: "elective" },
    ];
    const hc = computePlanConstraints(plan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(hc.targetTotal.hardMax).toBe(65);
    expect(hc.ecOverHardMax).toBe(5); // 70 - 65
  });

  it("uses maxTotalECHard as the ceiling when configured (TUM: soft 120, hard 124)", () => {
    const plan = [{ ...entry(makeCourse("A", 122, [1]), 1), displayType: "elective" }];
    const hc = computePlanConstraints(plan, { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124 });
    expect(hc.targetTotal.hardMax).toBe(124);
    expect(hc.ecOverHardMax).toBe(0); // 122 <= 124: soft-over only, not blocking
  });

  it("tudelft-ide: AI advice cap (120) stays separate from the 125 EC hard blocking cap", () => {
    const hc = computePlanConstraints([], {
      minTotalEC: 120,
      maxTotalEC: 120,
      maxTotalECAdvice: 120,
      maxTotalECHard: 125,
    });
    expect(hc.targetTotal).toMatchObject({ hardMax: 125, adviceMax: 120 });
  });

  it("is 0 for an in-band plan", () => {
    const plan = [{ ...entry(makeCourse("A", 62, [1]), 1), displayType: "elective" }];
    const hc = computePlanConstraints(plan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(hc.ecOverHardMax).toBe(0);
  });

  it("marks dropsColumnBelowMin when removing the sole course of a min-bound column", () => {
    const mm = { ...makeCourse("MM1", 5, [1], { category: "mastermodule" }), tracks: ["ASM"] };
    const plan = [{ ...entry(mm, 1), displayType: "elective" }];
    const rules = { minTotalEC: 0, maxTotalEC: 999, moduleColumns: [{ key: "c1", track: "ASM", label: "C1", min: 5 }] };
    const e = computePlanConstraints(plan, rules).removableEntries.find((x) => x.code === "MM1");
    expect(e.dropsColumnBelowMin).toBe(true); // 5 - 5 = 0 < 5
    expect(e.safeToRemove).toBe(false);
  });
});

// ── computeRemovalPlan — whole-plan "total" scope (total_ec_high) ─────────────

describe("computePlanConstraints — edge cases", () => {
  it("handles null plan without throwing (safePlan guard)", () => {
    expect(() => computePlanConstraints(null)).not.toThrow();
    const result = computePlanConstraints(null);
    expect(result.totalEC).toBe(0);
    expect(result.missingCompulsory).toEqual([]);
  });

  it("handles undefined plan without throwing", () => {
    expect(() => computePlanConstraints(undefined)).not.toThrow();
  });

  it("handles empty plan", () => {
    const result = computePlanConstraints([]);
    expect(result.totalEC).toBe(0);
    expect(result.ecRemainingToMin).toBeGreaterThan(0);
  });

  it("ecRemainingToMax is 0 when plan is over the max", () => {
    const plan = Array.from({ length: 5 }, (_, i) => entry(makeCourse(`C${i}`, 15, [(i % 4) + 1]), (i % 4) + 1)); // 75 EC total
    const result = computePlanConstraints(plan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(result.ecRemainingToMax).toBe(0);
  });
});

// ── y1Only (TUM) — Q3/Q4 courses excluded from total EC ──────────────────────

describe("computeCategoryTargets", () => {
  it("maps categoryHeadroom to remaining-to-min/max targets", () => {
    const hc = {
      categoryHeadroom: [
        { category: "schluesselkompetenzen", label: "Key skills", ec: 0, min: 2, max: null, ecRemainingToMin: 2 },
        { category: "forschungspraxis", label: "Research practice", ec: 5, min: 11, max: 11, ecRemainingToMin: 6 },
      ],
    };
    expect(computeCategoryTargets(hc)).toEqual([
      { category: "schluesselkompetenzen", label: "Key skills", ecRemainingToMin: 2, ecRemainingToMax: null },
      { category: "forschungspraxis", label: "Research practice", ecRemainingToMin: 6, ecRemainingToMax: 6 },
    ]);
  });

  it("returns [] when hc has no categoryHeadroom", () => {
    expect(computeCategoryTargets({})).toEqual([]);
  });
});

// ── trimOverCapSuggestions ───────────────────────────────────────────────────

describe("trimOverCapSuggestions", () => {
  it("drops a second research-practice suggestion once the category is at its max (min===max bug)", () => {
    // Regression for the TUM manager-reported bug: forschungspraxis is
    // min=max=11 EC (exactly one research practice). Once one is already in
    // the plan, ecRemainingToMin is 0 (invisible to the min-based sibling
    // balancer) but ecRemainingToMax is also 0 — a second 11-EC suggestion
    // must still be trimmed.
    const sugs = [
      { course: { code: "LRG0002", category: "forschungspraxis", ec: 11 } },
      { course: { code: "MW0001", category: "mastermodule", ec: 5 } },
    ];
    const categoryTargets = [
      { category: "forschungspraxis", ecRemainingToMax: 0 },
      { category: "mastermodule", ecRemainingToMax: null },
    ];
    const result = trimOverCapSuggestions(sugs, categoryTargets);
    expect(result.map((s) => s.course.code)).toEqual(["MW0001"]);
  });

  it("keeps suggestions that fit within the remaining cap", () => {
    const sugs = [{ course: { code: "A", category: "forschungspraxis", ec: 5 } }];
    const categoryTargets = [{ category: "forschungspraxis", ecRemainingToMax: 11 }];
    expect(trimOverCapSuggestions(sugs, categoryTargets)).toEqual(sugs);
  });

  it("trims only enough lowest-priority entries to fit under the cap", () => {
    const sugs = [
      { course: { code: "A", category: "ergaenzungen", ec: 5 } },
      { course: { code: "B", category: "ergaenzungen", ec: 5 } },
      { course: { code: "C", category: "ergaenzungen", ec: 5 } },
    ];
    const categoryTargets = [{ category: "ergaenzungen", ecRemainingToMax: 12 }];
    const result = trimOverCapSuggestions(sugs, categoryTargets);
    expect(result.map((s) => s.course.code)).toEqual(["A", "B"]);
  });

  it("does not touch categories with no ceiling (ecRemainingToMax null)", () => {
    const sugs = [
      { course: { code: "A", category: "schluesselkompetenzen", ec: 5 } },
      { course: { code: "B", category: "schluesselkompetenzen", ec: 5 } },
    ];
    const categoryTargets = [{ category: "schluesselkompetenzen", ecRemainingToMax: null }];
    expect(trimOverCapSuggestions(sugs, categoryTargets)).toEqual(sugs);
  });

  it("returns the input unchanged when categoryTargets is empty/missing", () => {
    const sugs = [{ course: { code: "A", category: "mastermodule", ec: 5 } }];
    expect(trimOverCapSuggestions(sugs, [])).toEqual(sugs);
    expect(trimOverCapSuggestions(sugs, undefined)).toEqual(sugs);
  });
});

// ── reconcileToBand ──────────────────────────────────────────────────────────

function sugCourse(code, ec, category) {
  return { course: { code, ec, category }, reason: "" };
}

describe("reconcileToBand", () => {
  it("TUM (6-bucket categoryMinimums): trims overshoot without dropping any category below its minimum", () => {
    // Lowest-priority (last) entry is MM1, a mastermodule course — a naive
    // category-blind trailing-trim would pop it and drop mastermodule (10 EC
    // in, min 10) below its floor. The only sugs entry whose category has
    // slack to give up is MM2 (mastermodule already covers its min via MM1
    // alone... rather both together sum to 15, min 10, so removing the 5EC
    // MM2 keeps mastermodule at 10 == min). schluesselkompetenzen and
    // ergaenzungen are each exactly at their minimum with zero slack.
    const sugs = [
      sugCourse("SK1", 2, "schluesselkompetenzen"),
      sugCourse("MM2", 5, "mastermodule"),
      sugCourse("ERG1", 5, "ergaenzungen"),
      sugCourse("MM1", 10, "mastermodule"),
    ];
    const hc = {
      categoryHeadroom: [
        { category: "mastermodule", ec: 0, min: 10 },
        { category: "ergaenzungen", ec: 0, min: 5 },
        { category: "schluesselkompetenzen", ec: 0, min: 2 },
      ],
    };
    const result = reconcileToBand(sugs, hc, { ecTarget: { min: 0, max: 17 }, categoryTargets: [], pool: [] });
    const codes = result.map((s) => s.course.code);
    // MM2 (the category with slack) is dropped, not MM1/ERG1/SK1 (which would
    // violate their own category's minimum).
    expect(codes).toEqual(["SK1", "ERG1", "MM1"]);
    const sum = result.reduce((s, x) => s + x.course.ec, 0);
    expect(sum).toBeLessThanOrEqual(17);
    // Every category is still at/above its minimum after trimming.
    expect(codes).toContain("MM1"); // mastermodule stays at exactly its 10 EC minimum
    expect(codes).toContain("ERG1"); // ergaenzungen stays at exactly its 5 EC minimum
  });

  it("a category-blind trailing-trim WOULD have violated a minimum — category-aware trim avoids it", () => {
    // ergaenzungen has no configured minimum (infinite slack); mastermodule's
    // single 10 EC entry exactly meets its 10 EC minimum. The lowest-priority
    // (last) entry is the mastermodule one — naive pop-last would violate its
    // minimum. reconcileToBand must trim the ergaenzungen entry instead.
    const sugs = [sugCourse("E1", 5, "ergaenzungen"), sugCourse("M1", 10, "mastermodule")];
    const hc = {
      categoryHeadroom: [
        { category: "mastermodule", ec: 0, min: 10 },
        { category: "ergaenzungen", ec: 0, min: null },
      ],
    };
    const result = reconcileToBand(sugs, hc, { ecTarget: { min: 0, max: 10 }, categoryTargets: [], pool: [] });
    expect(result.map((s) => s.course.code)).toEqual(["M1"]);
  });

  it("TU Delft (ppd-only / no categoryMinimums): tops up an undershooting set from the pool", () => {
    const sugs = [sugCourse("A", 5, "elective")];
    const hc = { categoryHeadroom: [] };
    const pool = [
      { code: "B", ec: 5, category: "elective", quarters: [1] },
      { code: "C", ec: 8, category: "elective", quarters: [1] },
    ];
    const result = reconcileToBand(sugs, hc, { ecTarget: { min: 15, max: 23 }, categoryTargets: [], pool });
    const codes = result.map((s) => s.course.code);
    expect(codes).toEqual(expect.arrayContaining(["A", "B", "C"]));
    const sum = result.reduce((s, x) => s + x.course.ec, 0);
    expect(sum).toBeGreaterThanOrEqual(15);
    expect(sum).toBeLessThanOrEqual(23);
  });

  it("no-op (aside from array copy) when already within band and no categories configured", () => {
    const sugs = [sugCourse("A", 10, "elective")];
    const result = reconcileToBand(sugs, { categoryHeadroom: [] }, { ecTarget: { min: 0, max: 20 }, pool: [] });
    expect(result).toEqual(sugs);
  });

  // Regression: during category rebalancing, an over-cap entry must only be
  // removed once a replacement has been found. With an empty sibling pool the
  // swap-in is empty, so the over-cap entry must stay put — removing it first
  // (the old ordering) left the band short with nothing swapped in.
  it("empty sibling pool: keeps the over-cap entry when there is nothing to swap in", () => {
    // elective is overfilled (15 EC in, only 5 needed) and ppd is deficient
    // (needs 10, has 0) → the rebalancer wants to trade an elective for a ppd
    // pick, but the pool is empty.
    const sugs = [sugCourse("EL1", 8, "elective"), sugCourse("EL2", 7, "elective")];
    const hc = { categoryHeadroom: [] };
    const categoryTargets = [
      { category: "elective", label: "Electives", ecRemainingToMin: 5, ecRemainingToMax: null },
      { category: "ppd", label: "PPD", ecRemainingToMin: 10, ecRemainingToMax: null },
    ];
    const result = reconcileToBand(sugs, hc, {
      ecTarget: { min: 0, max: Infinity },
      categoryTargets,
      pool: [],
    });
    // Both electives survive — nothing was stripped without a replacement.
    expect(result.map((s) => s.course.code).sort()).toEqual(["EL1", "EL2"]);
  });
});

// ── computeEcTarget ─────────────────────────────────────────────────────────

describe("computeEcTarget", () => {
  it("defaults to hc.ecRemainingToMin with an 8 EC buffer", () => {
    expect(computeEcTarget({ ecRemainingToMin: 20 })).toEqual({ min: 20, max: 28 });
  });

  it("sums category deficits when targetCategories is given", () => {
    const hc = {
      ecRemainingToMin: 5,
      categoryHeadroom: [
        { category: "mastermodule", ecRemainingToMin: 10 },
        { category: "ergaenzungen", ecRemainingToMin: 15 },
      ],
    };
    expect(computeEcTarget(hc, { targetCategories: ["ergaenzungen"] })).toEqual({ min: 15, max: 23 });
  });

  it("uses overrideMin when given (e.g. TUM's Sem-3 deficit)", () => {
    expect(computeEcTarget({ ecRemainingToMin: 5 }, { overrideMin: 30 })).toEqual({ min: 30, max: 38 });
  });

  it("floors at 0 when there is no deficit", () => {
    expect(computeEcTarget({ ecRemainingToMin: 0 })).toEqual({ min: 0, max: 8 });
  });

  // The hard-ceiling cap. Without it, the widened floor
  // (computeSuggestionFloorDeficit sums per-period/category/column deficits,
  // which can exceed the total-EC gap) produced a band no compliant answer
  // could satisfy without a blocking total_ec_high finding.
  describe("hard total-EC ceiling cap", () => {
    it("caps the band at the headroom to the hard max", () => {
      // Real shape: TU Delft plan at 54/65 EC with three light quarters, whose
      // summed per-quarter deficit widens the floor to 20 — but only 11 EC of
      // headroom exists.
      const hc = { ecRemainingToMin: 6, gateTotalEC: 54, targetTotal: { min: 60, max: 65, hardMax: 65 } };
      expect(computeEcTarget(hc, { overrideMin: 20 })).toEqual({ min: 11, max: 11 });
    });

    it("caps the buffer too, not just the floor", () => {
      const hc = { ecRemainingToMin: 6, gateTotalEC: 60, targetTotal: { min: 60, max: 65, hardMax: 65 } };
      // min 6 is under the 5 EC headroom? No — headroom is 5, so both clamp to 5.
      expect(computeEcTarget(hc, { overrideMin: 6 })).toEqual({ min: 5, max: 5 });
    });

    it("honours a separate hard max above the soft max (TUM: 120 soft / 124 hard)", () => {
      const hc = { ecRemainingToMin: 0, gateTotalEC: 120, targetTotal: { min: 120, max: 120, hardMax: 124 } };
      expect(computeEcTarget(hc, { overrideMin: 30 })).toEqual({ min: 4, max: 4 });
    });

    it("collapses to zero when the plan is already at or over the hard max", () => {
      const hc = { ecRemainingToMin: 0, gateTotalEC: 130, targetTotal: { min: 120, max: 120, hardMax: 124 } };
      expect(computeEcTarget(hc, { overrideMin: 30 })).toEqual({ min: 0, max: 0 });
    });

    it("leaves the band untouched when the headroom is larger than the deficit", () => {
      const hc = { ecRemainingToMin: 60, gateTotalEC: 0, targetTotal: { min: 60, max: 65, hardMax: 65 } };
      expect(computeEcTarget(hc)).toEqual({ min: 60, max: 65 });
    });

    it("applies no cap when hc carries no hard-max/gate-total information", () => {
      expect(computeEcTarget({ ecRemainingToMin: 20 }, { overrideMin: 40 })).toEqual({ min: 40, max: 48 });
    });
  });
});

// ── isAtEcCeiling ───────────────────────────────────────────────────────────
// TUM pilot (2026-10): a plan at 123 EC (advice ceiling 122, hard cap 124) sent
// 14 column-suggestion calls that could only end in a 422 total_ec_high. This
// is the client-side "no room to add" check that stops those calls.
describe("isAtEcCeiling", () => {
  const TUM_TOTAL = { min: 120, max: 120, hardMax: 124, adviceMax: 122 };
  const hcAt = (gateTotalEC, over = {}) => ({
    ecRemainingToMin: Math.max(0, 120 - gateTotalEC),
    gateTotalEC,
    targetTotal: TUM_TOTAL,
    ecOverHardMax: Math.max(0, gateTotalEC - 124),
    quarterHeadroom: [{ quarter: 1, ec: 30, overBy: 0 }],
    categoryHeadroom: [{ category: "mastermodule", ecOverMax: 0 }],
    ...over,
  });
  const check = (hc) => isAtEcCeiling(hc, computeEcTarget(hc, { targetCategories: ["mastermodule"] }));

  it("is true at 123 EC: over the advice ceiling, under the hard cap, nothing else over", () => {
    expect(check(hcAt(123))).toBe(true);
  });

  it("is true exactly at the advice ceiling (no headroom left)", () => {
    expect(check(hcAt(122))).toBe(true);
  });

  it("is false with headroom left under the advice ceiling (121 EC)", () => {
    expect(check(hcAt(121))).toBe(false);
  });

  it("is false over the hard max — the removal machinery owns that case", () => {
    expect(check(hcAt(126))).toBe(false);
  });

  it("is false when a quarter is overloaded, even with no EC headroom", () => {
    expect(check(hcAt(123, { quarterHeadroom: [{ quarter: 2, ec: 40, overBy: 5 }] }))).toBe(false);
  });

  it("is false when a category is over its max, even with no EC headroom", () => {
    expect(check(hcAt(123, { categoryHeadroom: [{ category: "ergaenzungen", ecOverMax: 3 }] }))).toBe(false);
  });

  it("is false without a ceiling to measure against or without an ecTarget", () => {
    expect(check({ ecRemainingToMin: 0 })).toBe(false);
    expect(isAtEcCeiling(hcAt(123), null)).toBe(false);
  });

  it("is true for a real TUM plan computed at 123 EC", () => {
    const rules = {
      minTotalEC: 120,
      maxTotalEC: 120,
      maxTotalECAdvice: 122,
      maxTotalECHard: 124,
      quarterLabel: "Sem",
      quarterOverloadEC: 35,
    };
    const plan = [
      entry(makeCourse("S1", 30, [1]), 1),
      entry(makeCourse("S2", 30, [2]), 2),
      entry(makeCourse("S3", 30, [3]), 3),
      entry(makeCourse("S4", 33, [4]), 4),
    ];
    const hc = computePlanConstraints(
      plan,
      rules,
      plan.map((p) => p.course)
    );
    expect(hc.gateTotalEC).toBe(123);
    expect(check(hc)).toBe(true);
  });
});

// Shared EC-floor-widening formula — the ONE function both the server
// (api/_lib/assembleContext.js computeSuggestionEcTarget) and the client
// (src/hooks/usePlanAI.js _overrideMin) call, replacing two comment-synced
// hand-rolled copies. Parity is guaranteed by construction; these tests pin
// the formula itself.
describe("computeSuggestionFloorDeficit", () => {
  const hcFixture = {
    ecRemainingToMin: 0, // aggregate band already met…
    quarterHeadroom: [
      { quarter: 1, ec: 15 },
      { quarter: 2, ec: 15 },
      { quarter: 3, ec: 4 }, // …but Q3 is 8 EC below the default 12 EC floor
      { quarter: 4, ec: 15 },
    ],
    categoryHeadroom: [{ category: "ergaenzungen", label: "Erg", ecRemainingToMin: 6 }],
    columnHeadroom: [{ key: "ANTRIEB", label: "Propulsion", ecRemainingToMin: 5 }],
  };

  it("widens the floor to the largest bucket deficit (light quarter beats aggregate 0)", () => {
    expect(computeSuggestionFloorDeficit(hcFixture, {})).toBe(8);
  });

  it("category deficit wins in isolation (aggregate met, all quarters full)", () => {
    const hc = {
      ...hcFixture,
      quarterHeadroom: hcFixture.quarterHeadroom.map((q) => ({ ...q, ec: 15 })),
      columnHeadroom: [],
    };
    expect(computeSuggestionFloorDeficit(hc, {})).toBe(6);
  });

  it("column deficit wins in isolation", () => {
    const hc = {
      ...hcFixture,
      quarterHeadroom: hcFixture.quarterHeadroom.map((q) => ({ ...q, ec: 15 })),
      categoryHeadroom: [],
      columnHeadroom: [{ key: "ANTRIEB", label: "Propulsion", ecRemainingToMin: 5 }],
    };
    expect(computeSuggestionFloorDeficit(hc, {})).toBe(5);
  });

  it("targetPeriod heuristics narrow the quarter check to that period's own floor (TUM Sem 3)", () => {
    const rc = { aiHeuristics: { targetPeriod: 3, targetPeriodFloorEc: 30 } };
    const hc = { ...hcFixture, categoryHeadroom: [], columnHeadroom: [] };
    expect(computeSuggestionFloorDeficit(hc, rc)).toBe(26); // 30 - 4 in Sem 3; other quarters ignored
  });

  it("quarterUnderloadEC overrides the default per-quarter floor", () => {
    const hc = { ...hcFixture, categoryHeadroom: [], columnHeadroom: [] };
    expect(computeSuggestionFloorDeficit(hc, { quarterUnderloadEC: 14 })).toBe(10); // 14 - 4
  });

  it("returns undefined when every bucket is satisfied (lets computeEcTarget fall through)", () => {
    const hc = {
      ecRemainingToMin: 0,
      quarterHeadroom: hcFixture.quarterHeadroom.map((q) => ({ ...q, ec: 15 })),
      categoryHeadroom: [],
      columnHeadroom: [],
    };
    expect(computeSuggestionFloorDeficit(hc, {})).toBeUndefined();
  });

  it("passes an explicit overrideMin through untouched", () => {
    expect(computeSuggestionFloorDeficit(hcFixture, {}, { overrideMin: 30 })).toBe(30);
  });

  it("returns undefined for category-scoped fixes (scoped deficit is computeEcTarget's job)", () => {
    expect(computeSuggestionFloorDeficit(hcFixture, {}, { targetCategories: ["ergaenzungen"] })).toBeUndefined();
  });
});

// ── SPO Appendix-1 elective master's-module columns ────────────────────────

describe("computePlanConstraints — columnHeadroom (SPO Appendix-1 module columns)", () => {
  const rulesConfig = { moduleColumns: MODULE_COLUMNS, minTotalEC: 0, maxTotalEC: 999 };

  it("exposes per-column ec/min/ecRemainingToMin for a TUM-shaped rulesConfig", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)];
    const result = computePlanConstraints(plan, rulesConfig);
    const gesamt = result.columnHeadroom.find((c) => c.key === "GESAMT");
    expect(gesamt).toEqual({
      key: "GESAMT",
      n: 1,
      label: "Overall System",
      ec: 5,
      min: 5,
      max: null,
      ecRemainingToMin: 0,
      ecOverMax: 0,
    });
    const antrieb = result.columnHeadroom.find((c) => c.key === "ANTRIEB");
    expect(antrieb.ecRemainingToMin).toBe(5);
    expect(antrieb.ec).toBe(0);
  });

  it("reports ecOverMax for a max-bounded column", () => {
    const plan = [entry(mmCourse("D", 16, []), 1)]; // routes to FLEX (max 15)
    const result = computePlanConstraints(plan, rulesConfig);
    const flex = result.columnHeadroom.find((c) => c.key === "FLEX");
    expect(flex.ecOverMax).toBe(1);
    expect(flex.ecRemainingToMin).toBe(0);
  });

  it("is an empty array when moduleColumns is absent (generic tenants unaffected)", () => {
    const result = computePlanConstraints([], { minTotalEC: 60, maxTotalEC: 65 });
    expect(result.columnHeadroom).toEqual([]);
  });
});
