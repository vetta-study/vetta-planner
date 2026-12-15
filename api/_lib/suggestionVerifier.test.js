import { describe, expect, it } from "vitest";
import tudelftConfig from "../../scripts/catalogues/tudelft.config.json";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { computeEcTarget, computePlanConstraints, runValidation } from "../../src/lib/validation.js";
import {
  assignPlacementQuarters,
  capSuggestionBatch,
  deriveEcTarget,
  deriveMaxTokens,
  repairSuggestions,
  verifySuggestions,
} from "./suggestionVerifier.js";

// ── Shared course fixture helper ────────────────────────────────────────────
function course(code, ec, quarters, extra) {
  return { code, name: code, ec, quarters, span: 1, type: "elective", category: null, prereqs: [], ...extra };
}
function entry(course_, assignedQ, displayType) {
  return { course: course_, assignedQ, displayType };
}

// ── TU Delft fixture: 60-65 EC, quarters, ppdMin/Max 4-12, no columns ───────
const TUD_RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" };

const tudCore = course("AE1", 6, [1], { type: "core", tracks: ["ASM"], category: "core" });
const tudPpd1 = course("PPD1", 4, [1], { category: "ppd" });
const tudElective1 = course("AE3", 5, [2], { category: "elective" });
const tudElective2 = course("AE4", 5, [2], { category: "elective" });
const tudElective3 = course("AE5", 5, [3], { category: "elective" });
const tudElective4 = course("AE6", 6, [3], { category: "elective" });
const tudElective5 = course("AE7", 6, [4], { category: "elective" });
const tudUnknownTarget = course("AE8", 5, [4], { category: "elective" });

const tudAllCourses = [
  tudCore,
  tudPpd1,
  tudElective1,
  tudElective2,
  tudElective3,
  tudElective4,
  tudElective5,
  tudUnknownTarget,
];

// 60 EC clean plan: AE1(6,core) + PPD1(4,ppd) + AE3(5) + AE4(5) + AE5(5) + AE6(6) + AE7(6) = 37... need 60.
// Build a plan that sums to exactly 60 EC and satisfies ppd (4, within 4-12).
function tudCleanPlan() {
  return [
    entry(tudCore, 1, "core"),
    entry(tudPpd1, 1, "elective"),
    entry(course("AE10", 10, [1]), 1, "elective"),
    entry(course("AE11", 10, [2]), 2, "elective"),
    entry(course("AE12", 10, [2]), 2, "elective"),
    entry(course("AE13", 10, [3]), 3, "elective"),
    entry(course("AE14", 10, [3]), 3, "elective"),
    entry(course("AE15", 5, [4]), 4, "elective"),
  ];
}

// ── TUM fixture: 120 EC total, semesters, 6 categoryMinimums, moduleColumns ─
const TUM_RULES = {
  minTotalEC: 120,
  maxTotalEC: 120,
  maxTotalECHard: 124,
  quarterLabel: "Sem",
  // Mirrors scripts/catalogues/tum.config.json. Required, not cosmetic: the
  // verifier's apply-guard parity check (verifySuggestions' applyGuardFindings)
  // now sees the same workload findings the planner's accept-time guard does,
  // and the 19 EC/period default is a TU Delft figure that a 120 EC programme
  // blows past on every semester.
  quarterOverloadEC: 35,
  quarterUnderloadEC: 25,
  categoryMinimums: [
    { category: "mastermodule", label: "Master's modules", min: 60 },
    { category: "ergaenzungen", label: "Ergänzungsmodule", min: 12 },
    { category: "hochschulpraktika", label: "Hochschulpraktika", min: 6 },
    { category: "forschungspraxis", label: "Forschungspraxis", min: 10 },
    { category: "schluesselkompetenzen", label: "Schlüsselkompetenzen", min: 6 },
    { category: "thesis", label: "Thesis", min: 30 },
  ],
};

const tumCoreThesis = course("TH1", 30, [4], { type: "core", tracks: ["ASM"], category: "thesis" });
const tumMasterModule1 = course("MM1", 10, [1], { category: "mastermodule" });
const tumMasterModule2 = course("MM2", 10, [1], { category: "mastermodule" });
const tumErg1 = course("ERG1", 6, [1], { category: "ergaenzungen" });
const tumHp1 = course("HP1", 6, [2], { category: "hochschulpraktika" });
const tumFp1 = course("FP1", 10, [2], { category: "forschungspraxis" });
const tumSk1 = course("SK1", 6, [2], { category: "schluesselkompetenzen" });
const tumProfileCourse = course("PR1", 5, [1], {
  type: "profile",
  tracks: ["ASM"],
  profiles: ["MM"],
  category: "mastermodule",
});

const tumAllCourses = [
  tumCoreThesis,
  tumMasterModule1,
  tumMasterModule2,
  tumErg1,
  tumHp1,
  tumFp1,
  tumSk1,
  tumProfileCourse,
];

function tumPlanWithMastermodules(n) {
  const mm = [];
  for (let i = 0; i < n; i++) {
    mm.push(entry(course(`MM${100 + i}`, 10, [1], { category: "mastermodule" }), 1, "elective"));
  }
  return [
    entry(tumCoreThesis, 4, "core"),
    entry(tumErg1, 1, "elective"),
    entry(course("ERG2", 6, [1], { category: "ergaenzungen" }), 1, "elective"),
    entry(tumHp1, 2, "elective"),
    entry(tumFp1, 2, "elective"),
    entry(tumSk1, 2, "elective"),
    ...mm,
  ];
}

describe("verifySuggestions", () => {
  it("flags a hallucinated add code as unknown", () => {
    const plan = tudCleanPlan();
    const result = verifySuggestions({
      adds: ["DOES_NOT_EXIST"],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
    });
    expect(result.ok).toBe(false);
    expect(result.unknownCodes).toEqual(["DOES_NOT_EXIST"]);
  });

  it("rejects an attempt to remove a compulsory (core) course", () => {
    const plan = tudCleanPlan();
    const result = verifySuggestions({
      adds: [],
      removes: ["AE1"],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
    });
    expect(result.ok).toBe(false);
    expect(result.invalidRemovals).toEqual([{ code: "AE1", reason: "compulsory course" }]);
  });

  it("rejects removal of a code not currently in the plan", () => {
    const plan = tudCleanPlan();
    const result = verifySuggestions({
      adds: [],
      removes: ["AE7"], // valid catalogue code but not in this plan
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
    });
    expect(result.ok).toBe(false);
    expect(result.invalidRemovals).toEqual([{ code: "AE7", reason: "not currently in the plan" }]);
  });

  it("flags a blocking finding when a removal would break a categoryMinimum (TUM)", () => {
    const plan = tumPlanWithMastermodules(6); // 60 EC mastermodule, exactly at min
    const hc = computePlanConstraints(plan, TUM_RULES, tumAllCourses);
    const ecTarget = computeEcTarget(hc);
    const result = verifySuggestions({
      adds: [],
      removes: ["MM100"], // drops mastermodule below 60 EC min
      plan,
      rulesConfig: TUM_RULES,
      allCourses: tumAllCourses,
      ecTarget,
    });
    expect(result.ok).toBe(false);
    expect(result.findings.some((f) => f.type === "category_low" && f.data.category === "mastermodule")).toBe(true);
  });

  it("returns ok:true with no repair needed for a clean valid case (TU Delft)", () => {
    const plan = tudCleanPlan();
    // ecTarget here is the absolute total-EC band the caller wants the
    // simulated plan to land in (e.g. hc.targetTotal from
    // computePlanConstraints) — not computeEcTarget's "EC still needed"
    // deficit band, which would read as ~0-8 once the plan is already full.
    const ecTarget = { min: TUD_RULES.minTotalEC, max: TUD_RULES.maxTotalEC };
    const result = verifySuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
    });
    expect(result.ok).toBe(true);
    expect(result.unknownCodes).toEqual([]);
    expect(result.invalidRemovals).toEqual([]);
    expect(result.findings).toEqual([]);
  });

  it("flags an out-of-band overshoot when adds push the total over max", () => {
    const plan = tudCleanPlan(); // 60 EC baseline (within 60-65)
    const result = verifySuggestions({
      adds: ["AE3", "AE4", "AE5", "AE6"], // +21 EC -> 81, over the 65 max
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 0, max: 65 },
    });
    expect(result.ok).toBe(false);
    expect(result.band.sum).toBeGreaterThan(65);
  });

  // ── C3: verifier-level prereq gate on suggested ADDS (see suggestionVerifier.js's
  // findPrereqViolatingAdds doc comment) — distinct from validation.js's own
  // prereq check (getConflicts via runValidation), which is a plan-wide
  // WARNING, not blocking, so it never rejected a model-suggested add on its
  // own (this was the root cause of the failing tud-06-specific-request eval
  // golden case: a prereq-violating add reached the student unrepaired).
  describe("prerequisite check on suggested adds", () => {
    it("rejects an add whose prerequisite is entirely missing from the plan", () => {
      const prereqCourse = course("C0", 5, [1]);
      const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"] });
      const result = verifySuggestions({
        adds: [{ code: "C1", assignedQ: 2 }],
        removes: [],
        plan: [],
        rulesConfig: {},
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.ok).toBe(false);
      expect(result.prereqViolatingCodes).toEqual(["C1"]);
    });

    it("rejects an add whose prerequisite is in the plan but scheduled at/after the add's own quarter", () => {
      const prereqCourse = course("C0", 5, [1, 2]);
      const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"] });
      const plan = [entry(prereqCourse, 2, "elective")]; // C0 scheduled in the SAME quarter as C1's add
      const result = verifySuggestions({
        adds: [{ code: "C1", assignedQ: 2 }],
        removes: [],
        plan,
        rulesConfig: {},
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.ok).toBe(false);
      expect(result.prereqViolatingCodes).toEqual(["C1"]);
    });

    it("passes an add whose prerequisite is already in the plan, scheduled earlier", () => {
      const prereqCourse = course("C0", 5, [1]);
      const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"] });
      const plan = [entry(prereqCourse, 1, "elective")];
      // Trivial EC band so this test isolates the prereq check — otherwise
      // the default rulesConfig 60-65 EC minimum would fail this tiny plan
      // for an unrelated reason (total_ec_low), not the thing under test.
      const result = verifySuggestions({
        adds: [{ code: "C1", assignedQ: 2 }],
        removes: [],
        plan,
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.ok).toBe(true);
      expect(result.prereqViolatingCodes).toEqual([]);
    });

    it("passes a compulsory add whose prereq the CATALOGUE pins later — the student must take it anyway", () => {
      // AE4870A (Q3 only) -> AE4870B (Q2 only), both type:"profile". No
      // arrangement satisfies the edge and neither course can be dropped, so
      // runValidation downgrades it to advisory; dropping the add here would
      // leave the student unable to add a REQUIRED course.
      const prereqCourse = course("C0", 5, [3], { type: "profile" });
      const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"], type: "profile" });
      const result = verifySuggestions({
        adds: [{ code: "C1", assignedQ: 2 }],
        removes: [],
        plan: [entry(prereqCourse, 3, "profile")],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.prereqViolatingCodes).toEqual([]);
    });

    it("still rejects the same pinned shape when the pair is electives — substitution is a remedy", () => {
      const prereqCourse = course("C0", 5, [3]);
      const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"] });
      const result = verifySuggestions({
        adds: [{ code: "C1", assignedQ: 2 }],
        removes: [],
        plan: [entry(prereqCourse, 3, "elective")],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.prereqViolatingCodes).toEqual(["C1"]);
    });

    it("compound case: passes when the prereq is itself another suggested add placed earlier in the same batch", () => {
      const prereqCourse = course("B1", 5, [1]);
      const dependentCourse = course("A1", 5, [2], { prereqs: ["B1"] });
      const result = verifySuggestions({
        adds: [
          { code: "B1", assignedQ: 1 },
          { code: "A1", assignedQ: 2 },
        ],
        removes: [],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.ok).toBe(true);
      expect(result.prereqViolatingCodes).toEqual([]);
    });

    it("compound case: still rejects when the co-suggested 'prereq' add is placed at/after the dependent add", () => {
      const prereqCourse = course("B1", 5, [1, 2]);
      const dependentCourse = course("A1", 5, [2], { prereqs: ["B1"] });
      const result = verifySuggestions({
        adds: [
          { code: "A1", assignedQ: 2 },
          { code: "B1", assignedQ: 2 }, // same quarter as the dependent add — not "strictly earlier"
        ],
        removes: [],
        plan: [],
        rulesConfig: {},
        allCourses: [prereqCourse, dependentCourse],
      });
      expect(result.ok).toBe(false);
      expect(result.prereqViolatingCodes).toEqual(["A1"]);
    });
  });
});

describe("repairSuggestions", () => {
  it("drops unknown add codes and invalid removals", () => {
    const plan = tudCleanPlan();
    const result = repairSuggestions({
      adds: ["DOES_NOT_EXIST", "AE3"],
      removes: ["AE1" /* compulsory */, "AE9" /* not in plan */],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 60, max: 70 },
    });
    expect(result.dropped).toEqual(expect.arrayContaining(["DOES_NOT_EXIST", "AE1", "AE9"]));
    expect(result.adds.map((a) => a.code)).not.toContain("DOES_NOT_EXIST");
    expect(result.removes).toEqual([]);
  });

  it("trims lowest-priority adds when the overshoot scenario pushes over max", () => {
    const plan = tudCleanPlan(); // 60 EC
    const result = repairSuggestions({
      adds: ["AE3", "AE4", "AE5", "AE6"], // +21 EC -> would be 81
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 60, max: 65 },
    });
    const addedEc = result.adds.reduce((s, a) => s + tudAllCourses.find((c) => c.code === a.code).ec, 0);
    expect(60 + addedEc).toBeLessThanOrEqual(65);
    expect(result.dropped.length).toBeGreaterThan(0);
  });

  it("tops up via pickDeterministicFixCourses when the undershoot scenario leaves it under min", () => {
    const plan = [entry(tudCore, 1, "core"), entry(tudPpd1, 1, "elective")]; // 10 EC only
    // Deficit (30 EC) is well within what the elective pool (AE3-AE8, 32 EC
    // total) can supply, so the top-up should fully close the gap.
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 30, max: 40 },
    });
    expect(result.toppedUp.length).toBeGreaterThan(0);
    const addedEc = result.adds.reduce((s, a) => s + (tudAllCourses.find((c) => c.code === a.code)?.ec || 0), 0);
    expect(10 + addedEc).toBeGreaterThanOrEqual(30);
  });

  it("tops up the PPD minimum as well as the total EC minimum", () => {
    const general = course("GEN1", 6, [2], { category: "elective" });
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan: [],
      rulesConfig: { minTotalEC: 10, maxTotalEC: 15, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" },
      allCourses: [tudPpd1, general],
      ecTarget: { min: 10, max: 15 },
    });

    expect(result.adds.map((add) => add.code)).toEqual(expect.arrayContaining(["PPD1", "GEN1"]));
    expect(
      verifySuggestions({
        adds: result.adds,
        removes: [],
        plan: [],
        rulesConfig: { minTotalEC: 10, maxTotalEC: 15, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" },
        allCourses: [tudPpd1, general],
        ecTarget: { min: 10, max: 15 },
      }).ok
    ).toBe(true);
  });

  it("W3-2/H4: forwards rankedPool through to the top-up so it prefers the caller's ranking over catalogue/code order", () => {
    const plan = [entry(tudCore, 1, "core"), entry(tudPpd1, 1, "elective")]; // 10 EC only
    // AE3/AE4/AE5/AE8 are all 5-EC "elective"-category courses with no
    // category/column targets set — they tie on pickDeterministicFixCourses'
    // own score, so without rankedPool the alphabetically-first one (AE3)
    // would win. rankedPool says AE8 is the most relevant.
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 15, max: 20 },
      rankedPool: [tudUnknownTarget, tudElective1, tudElective2, tudElective3],
    });
    expect(result.toppedUp[0]).toBe("AE8");
  });

  it("never ships an add whose prerequisite the plan does not have (C3)", () => {
    const prereqCourse = course("C0", 5, [1]);
    const dependentCourse = course("C1", 5, [2], { prereqs: ["C0"] });

    // The prerequisite exists in the catalogue: the right answer is to suggest
    // it alongside, not to drop the course the model asked for.
    const supplied = repairSuggestions({
      adds: [{ code: "C1", assignedQ: 2 }], // C0 nowhere in the plan or this batch
      removes: [],
      plan: [],
      rulesConfig: {},
      allCourses: [prereqCourse, dependentCourse],
    });
    const suppliedCodes = supplied.adds.map((a) => a.code);
    expect(suppliedCodes).toContain("C1");
    expect(suppliedCodes).toContain("C0");
    const c0 = supplied.adds.find((a) => a.code === "C0");
    const c1 = supplied.adds.find((a) => a.code === "C1");
    expect(c0.assignedQ).toBeLessThan(c1.assignedQ);

    // The prerequisite is NOT available: the add has to go, same treatment as
    // an unknown code.
    const unsatisfiable = repairSuggestions({
      adds: [{ code: "C1", assignedQ: 2 }],
      removes: [],
      plan: [],
      rulesConfig: {},
      allCourses: [dependentCourse],
    });
    expect(unsatisfiable.dropped).toEqual(expect.arrayContaining(["C1"]));
    expect(unsatisfiable.adds.map((a) => a.code)).not.toContain("C1");
  });

  // W2-1 (C5) — provenance tagging: a model-sourced add that survives repair
  // must be tagged "ai", and anything repairSuggestions injects itself (the
  // undershoot top-up) must be tagged "auto" — the two must never be
  // presented indistinguishably to the student (see api/agent.js/api/chat.js
  // for how this survives into the response, and src/App.jsx for the badge).
  it("tags a surviving model-sourced add 'ai' and a top-up-injected add 'auto'", () => {
    const plan = [entry(tudCore, 1, "core"), entry(tudPpd1, 1, "elective")]; // 10 EC only
    const result = repairSuggestions({
      adds: [{ code: "AE3", reason: "from the model" }],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 30, max: 40 },
    });
    const ae3 = result.adds.find((a) => a.code === "AE3");
    expect(ae3.provenance).toBe("ai");
    const toppedUpAdds = result.adds.filter((a) => result.toppedUp.includes(a.code));
    expect(toppedUpAdds.length).toBeGreaterThan(0);
    for (const a of toppedUpAdds) expect(a.provenance).toBe("auto");
  });

  // The solver's own reasons reach the card verbatim, so the request locale
  // has to reach the solver; the model's reason is never rewritten.
  it("passes the request locale to the solver's reasons, leaving the model's own reason alone", () => {
    const plan = [entry(tudCore, 1, "core"), entry(tudPpd1, 1, "elective")];
    const params = {
      adds: [{ code: "AE3", reason: "from the model" }],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 30, max: 40 },
    };
    const en = repairSuggestions(params);
    const de = repairSuggestions({ ...params, locale: "de" });
    expect(de.adds.map((a) => a.code)).toEqual(en.adds.map((a) => a.code));
    expect(de.adds.find((a) => a.code === "AE3").reason).toBe("from the model");
    const autoEn = en.adds.filter((a) => a.provenance === "auto");
    const autoDe = de.adds.filter((a) => a.provenance === "auto");
    expect(autoDe.length).toBeGreaterThan(0);
    for (const a of autoEn) expect(a.reason).not.toMatch(/\b(deckt|nötig)\b/);
    for (const a of autoDe)
      expect(a.reason).toMatch(/^(deckt die (Anforderung|Spalte) .+ ab|nötig, um die erforderlichen EC zu erreichen)$/);
  });

  it("round-trips a clean, already-valid suggestion unchanged (no repair needed)", () => {
    const plan = tudCleanPlan();
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget: { min: 55, max: 65 },
    });
    expect(result.adds).toEqual([]);
    expect(result.removes).toEqual([]);
    expect(result.dropped).toEqual([]);
    expect(result.toppedUp).toEqual([]);
  });
});

// ── Regression: "Ask AI to fix this" (coach mode) could still hand back an
// invalid plan — total EC landed in-band but per-category (categoryMinimums)
// and per-column (moduleColumns) minimums were still violated, because the
// undershoot top-up picked from the elective pool without any category/column
// awareness. Reproduces the exact user-reported failure: EC total wrong AND
// other requirements unsatisfied after accepting the AI's "fix".
describe("repairSuggestions — category/column-aware top-up (undershoot)", () => {
  const antriebCourse = course("AN1", 5, [1, 3], { category: "mastermodule", tracks: ["ANTRIEB"] });
  const fluidCourse = course("FL1", 5, [1, 3], { category: "mastermodule", tracks: ["FLUID"] });
  const genericMastermodule = course("MMGEN1", 5, [1, 3], { category: "mastermodule", tracks: [] });
  const columnCourses = [antriebCourse, fluidCourse, genericMastermodule];
  const TUM_RULES_WITH_COLUMNS = {
    ...TUM_RULES,
    moduleColumns: [
      { key: "ANTRIEB", n: 1, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null },
      { key: "FLUID", n: 2, track: "FLUID", label: "Fluid Dynamics", min: 5, max: null },
      { key: "FLEX", n: 3, track: null, label: "Engineering Flexibilization", min: null, max: null },
    ],
  };

  it("tops up a severely under-min plan so every categoryMinimum is satisfied, not just the overall EC total", () => {
    // Only the compulsory thesis (30 EC) — every categoryMinimums bucket is 0.
    // Give each deficient category a large enough pool to actually reach its
    // minimum (mirrors a real catalogue's per-category course count, unlike
    // the single-course-per-category baseline fixtures above).
    const extraPool = [
      // 5-EC chunks (matching AN1/FL1/genericMastermodule) so 60 is exactly
      // reachable — 10-EC chunks can't sum to 60 alongside three 5-EC courses.
      // Offered across Sem 1-3 (not just [1,3]): 60 EC of mastermodule plus
      // 12 EC of Ergänzungen cannot physically fit in two 35 EC semesters, and
      // the top-up is now period-budget aware, so a two-semester-only pool
      // makes the fixture unsatisfiable rather than exercising the top-up.
      ...Array.from({ length: 12 }, (_, i) => course(`MMX${i}`, 5, [1, 2, 3], { category: "mastermodule" })),
      ...Array.from({ length: 4 }, (_, i) => course(`ERGX${i}`, 6, [1, 2, 3], { category: "ergaenzungen" })),
      ...Array.from({ length: 3 }, (_, i) => course(`HPX${i}`, 6, [2, 4], { category: "hochschulpraktika" })),
      ...Array.from({ length: 3 }, (_, i) => course(`FPX${i}`, 10, [2, 4], { category: "forschungspraxis" })),
      ...Array.from({ length: 3 }, (_, i) => course(`SKX${i}`, 6, [2, 4], { category: "schluesselkompetenzen" })),
    ];
    const plan = [entry(tumCoreThesis, 4, "core")];
    const allCourses = [...tumAllCourses, ...columnCourses, ...extraPool];
    // Same derivation api/agent.js and api/chat.js use in production —
    // TUM_RULES.maxTotalECHard (124) gives the top-up the same real slack
    // above the soft 120 target that a genuine catalogue's discrete EC
    // increments need once multiple category minimums must all be satisfied.
    const ecTarget = deriveEcTarget(TUM_RULES);
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUM_RULES,
      allCourses,
      ecTarget,
      track: "ASM",
    });

    const finalAdds = result.adds.map((a) => ({ code: a.code, reason: a.reason || "" }));
    const reVerify = verifySuggestions({
      adds: finalAdds,
      removes: [],
      plan,
      rulesConfig: TUM_RULES,
      allCourses,
      ecTarget,
      track: "ASM",
    });

    // Before category-aware top-up, this reVerify came back with category_low
    // findings even though the EC band check alone passed — that's the bug.
    const categoryLowFindings = reVerify.findings.filter((f) => f.type === "category_low");
    expect(categoryLowFindings).toEqual([]);
    expect(reVerify.ok).toBe(true);
  });

  it("tops up a plan missing entire moduleColumns (track pillars) so every column minimum is satisfied", () => {
    const plan = tumPlanWithMastermodules(4); // categories satisfied, but no ANTRIEB/FLUID column courses
    const allCourses = [...tumAllCourses, ...columnCourses];
    const hcBefore = computePlanConstraints(plan, TUM_RULES_WITH_COLUMNS, allCourses);
    const beforeValidation = runValidation(plan, TUM_RULES_WITH_COLUMNS);
    expect(beforeValidation.findings.some((f) => f.type === "column_low")).toBe(true);

    const ecTarget = { min: 120, max: 124 };
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUM_RULES_WITH_COLUMNS,
      allCourses,
      ecTarget,
      track: "ASM",
    });

    let simPlan = plan;
    for (const a of result.adds) {
      const c = allCourses.find((x) => x.code === a.code);
      simPlan = [...simPlan, entry(c, 1, "elective")];
    }
    const afterValidation = runValidation(simPlan, TUM_RULES_WITH_COLUMNS);
    const columnLowFindings = afterValidation.findings.filter((f) => f.type === "column_low");
    expect(columnLowFindings).toEqual([]);
    // Sanity: the top-up actually pulled in the column-specific courses, not
    // just generic mastermodules.
    expect(result.adds.map((a) => a.code)).toEqual(expect.arrayContaining(["AN1", "FL1"]));
    void hcBefore; // computed above only to assert the pre-repair state is broken
  });

  it("closes a column-only deficit whose closing course exists ONLY in the full catalogue, not in a narrowed prompt pool (api/chat.js repair-pool fix)", () => {
    const plan = tumPlanWithMastermodules(4); // categories satisfied, ANTRIEB/FLUID columns empty
    // The narrowed light-quarters/top-K pool the model saw — carries NO
    // pillar-column course at all. Passing this as the repair top-up pool
    // (the old api/chat.js behavior) makes the column deficit unfixable.
    const narrowedPool = [...tumAllCourses];
    const fullCatalogue = [...tumAllCourses, ...columnCourses];
    const ecTarget = { min: 120, max: 124 };
    const base = { adds: [], removes: [], plan, rulesConfig: TUM_RULES_WITH_COLUMNS, ecTarget, track: "ASM" };

    const narrowRepair = repairSuggestions({ ...base, allCourses: narrowedPool });
    const narrowVerify = verifySuggestions({
      ...base,
      adds: narrowRepair.adds.map((a) => ({ code: a.code })),
      allCourses: narrowedPool,
    });
    expect(narrowVerify.ok).toBe(false);
    expect(narrowVerify.findings.some((f) => f.type === "column_low")).toBe(true);

    const fullRepair = repairSuggestions({ ...base, allCourses: fullCatalogue });
    let simPlan = plan;
    for (const a of fullRepair.adds) {
      const c = fullCatalogue.find((x) => x.code === a.code);
      simPlan = [...simPlan, entry(c, 1, "elective")];
    }
    const afterValidation = runValidation(simPlan, TUM_RULES_WITH_COLUMNS);
    const blocking = afterValidation.findings.filter((f) => f.blocking && f.severity === "error");
    expect(blocking).toEqual([]);
    expect(fullRepair.adds.map((a) => a.code)).toEqual(expect.arrayContaining(["AN1", "FL1"]));
  });
});

describe("assignPlacementQuarters", () => {
  it("picks the higher-headroom offered quarter over the course's first-offered quarter", () => {
    // Q1 loaded to 18 EC (headroom 1 of 19), Q3 empty (headroom 19) — a course
    // offered in [1,3] should land in Q3, not default to quarters[0]=1.
    const plan = [entry(course("FILL1", 18, [1]), 1, "elective")];
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = assignPlacementQuarters({
      plan,
      adds: [{ code: "FLEX1", reason: "fits your interests" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [...tudAllCourses, flexCourse],
    });
    expect(result).toEqual([{ code: "FLEX1", reason: "fits your interests", q: 3 }]);
  });

  it("restricts placement to the course's own offered quarters, not all rules quarters", () => {
    // Q1 already full (headroom 0), Q2/3/4 empty — but the course is ONLY
    // offered in Q1, so it must still land in Q1, never a quarter it isn't
    // actually offered in.
    const plan = [entry(course("FILL1", 19, [1]), 1, "elective")];
    const q1OnlyCourse = course("Q1ONLY", 5, [1]);
    const result = assignPlacementQuarters({
      plan,
      adds: [{ code: "Q1ONLY", reason: "core prerequisite" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [...tudAllCourses, q1OnlyCourse],
    });
    expect(result).toEqual([{ code: "Q1ONLY", reason: "core prerequisite", q: 1 }]);
  });

  it("places multiple adds incrementally — a later add sees the quarter filled by an earlier one in the same batch", () => {
    // Both courses offered in [1,3]; Q1 and Q3 start empty (tie-break: lower
    // quarter number, so the first add takes Q1). At 15 EC each, the first
    // add pushes Q1 past the "light quarter" threshold (12), so the second
    // add's simulation — seeing Q1 already loaded and Q3 still empty — picks
    // Q3 for the higher headroom instead of stacking both onto Q1.
    const flexA = course("FLEXA", 15, [1, 3]);
    const flexB = course("FLEXB", 15, [1, 3]);
    const result = assignPlacementQuarters({
      plan: [],
      adds: [
        { code: "FLEXA", reason: "a" },
        { code: "FLEXB", reason: "b" },
      ],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [flexA, flexB],
    });
    expect(result).toEqual([
      { code: "FLEXA", reason: "a", q: 1 },
      { code: "FLEXB", reason: "b", q: 3 },
    ]);
  });

  it("returns q:null for a code that doesn't resolve against allCourses, without throwing", () => {
    const result = assignPlacementQuarters({
      plan: [],
      adds: [{ code: "GHOST404", reason: "hallucinated" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
    });
    expect(result).toEqual([{ code: "GHOST404", reason: "hallucinated", q: null }]);
  });

  it("honors a caller-supplied assignedQ instead of computing a placement", () => {
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = assignPlacementQuarters({
      plan: [],
      adds: [{ code: "FLEX1", reason: "explicit", assignedQ: 3 }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [flexCourse],
    });
    expect(result).toEqual([{ code: "FLEX1", reason: "explicit", q: 3 }]);
  });
});

describe("deriveMaxTokens", () => {
  it("returns the floor when rulesConfig has no EC target (deriveEcTarget undefined)", () => {
    expect(deriveMaxTokens([], {}, { floor: 1024, hardCeil: 4096 })).toBe(1024);
  });

  it("returns the floor when the plan already meets/exceeds the EC minimum (deficit 0)", () => {
    const plan = tudCleanPlan(); // sums to 60 EC, TUD_RULES minTotalEC 60
    expect(deriveMaxTokens(plan, TUD_RULES, { floor: 1024, hardCeil: 4096 })).toBe(1024);
  });

  it("returns the floor for a small deficit that the floor already comfortably covers", () => {
    // 3 EC missing — even estimating a full extra course of budget stays well
    // under a realistic floor.
    const plan = [entry(course("AE1", 57, [1]), 1, "core")];
    expect(deriveMaxTokens(plan, { minTotalEC: 60, maxTotalEC: 65 }, { floor: 1024, hardCeil: 4096 })).toBe(1024);
  });

  it("scales past a low floor to cover the estimated course count for a real deficit (34 EC)", () => {
    // deficit 34 + marginEc 2 = 36, /5 EC-per-course ≈ 8 courses →
    // 256 base + 8*48 = 640 tokens — exercised with a floor low enough that
    // the scaling itself (not the floor) determines the result.
    const plan = [entry(course("AE1", 86, [1]), 1, "core")]; // 120-86=34 deficit against a TUM-shaped 120 min
    const result = deriveMaxTokens(plan, { minTotalEC: 120, maxTotalEC: 120 }, { floor: 100, hardCeil: 4096 });
    expect(result).toBe(640);
    // Room for at least 7 course items at the per-course token estimate.
    expect(result).toBeGreaterThanOrEqual(7 * 48);
  });

  it("clamps to hardCeil for an extreme deficit that would otherwise dwarf it", () => {
    const result = deriveMaxTokens([], { minTotalEC: 1000, maxTotalEC: 1000 }, { floor: 1024, hardCeil: 4096 });
    expect(result).toBe(4096);
  });

  it("is monotonically non-decreasing as the deficit grows", () => {
    const small = deriveMaxTokens(
      [entry(course("AE1", 50, [1]), 1, "core")],
      { minTotalEC: 60, maxTotalEC: 65 },
      { floor: 100, hardCeil: 4096 }
    );
    const large = deriveMaxTokens([], { minTotalEC: 120, maxTotalEC: 120 }, { floor: 100, hardCeil: 4096 });
    expect(large).toBeGreaterThan(small);
  });
});

describe("deriveEcTarget", () => {
  it("uses maxTotalECHard as the band ceiling when present, not the soft maxTotalEC", () => {
    expect(deriveEcTarget(TUM_RULES)).toEqual({ min: 120, max: 124 });
  });

  it("falls back to maxTotalEC when maxTotalECHard is absent (TU Delft — no hard-cap concept)", () => {
    expect(deriveEcTarget(TUD_RULES)).toEqual({ min: 60, max: 65 });
  });

  it("falls back to maxTotalEC when maxTotalECHard is explicitly null", () => {
    expect(deriveEcTarget({ minTotalEC: 60, maxTotalEC: 65, maxTotalECHard: null })).toEqual({ min: 60, max: 65 });
  });
});

// ── Gate-basis total EC (y1Only): Q3/Q4 courses must not count toward the band ──
describe("verifySuggestions — y1Only gate basis", () => {
  const Y1_RULES = { minTotalEC: 20, maxTotalEC: 25, y1Only: true };

  it("excludes a Q3 course from the band sum on a y1Only tenant (matches runValidation's gate)", () => {
    const plan = [
      entry(course("Y1A", 10, [1]), 1, "elective"),
      entry(course("Y1B", 10, [2]), 2, "elective"),
      // Naive whole-plan sum would be 30 (> max 25) — the gate excludes Q3.
      entry(course("Y2A", 10, [3]), 3, "elective"),
    ];
    const result = verifySuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: Y1_RULES,
      allCourses: plan.map((p) => p.course),
      ecTarget: deriveEcTarget(Y1_RULES),
    });
    expect(result.band.sum).toBe(20);
    expect(result.ok).toBe(true);
  });
});

// ── repairSuggestions — deterministic removals for an over-max EXISTING plan ──
// Regression for the "Ask AI to fix" too-many-EC gap: the plan itself is over
// the hard total maximum, the model returned no usable removals, and the old
// overshoot branch (which only trims the model's own adds) had nothing to trim.

describe("repairSuggestions — total-over-max removal generation", () => {
  // 70 EC: core AE1 (6) + PPD1 (4) + ten 6 EC electives, every quarter <= 19.
  function overMaxPlan() {
    const electives = Array.from({ length: 10 }, (_, i) => course(`OV${String(i).padStart(2, "0")}`, 6, [(i % 3) + 2]));
    return {
      plan: [
        entry(tudCore, 1, "core"),
        entry(tudPpd1, 1, "elective"),
        entry(electives[0], 1, "elective"),
        ...electives.slice(1).map((c, i) => entry(c, (i % 3) + 2, "elective")),
      ],
      allCourses: [...tudAllCourses, ...electives],
    };
  }

  it("generates removals from the existing plan and converges: verifySuggestions passes afterwards", () => {
    const { plan, allCourses } = overMaxPlan();
    const ecTarget = { min: 60, max: 65 };
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses,
      ecTarget,
    });
    expect(result.removes.length).toBeGreaterThan(0);
    expect(result.autoRemoved.length).toBeGreaterThan(0);
    const verdict = verifySuggestions({
      adds: result.adds,
      removes: result.removes,
      plan,
      rulesConfig: TUD_RULES,
      allCourses,
      ecTarget,
    });
    expect(verdict.ok).toBe(true);
  });

  it("never auto-removes a compulsory course, and only removes codes from the original plan", () => {
    const { plan, allCourses } = overMaxPlan();
    const planCodes = new Set(plan.map((p) => p.course.code));
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan,
      rulesConfig: TUD_RULES,
      allCourses,
      ecTarget: { min: 60, max: 65 },
    });
    for (const r of result.removes) {
      expect(planCodes.has(r.code)).toBe(true);
      expect(r.code).not.toBe("AE1"); // the core course
    }
  });

  it("in-band plan round-trips unchanged — no spurious auto-removals", () => {
    const { plan, allCourses } = overMaxPlan();
    // Same plan but with only eight electives (58 EC total): inside [55, 65].
    const inBand = plan.slice(0, 10);
    const result = repairSuggestions({
      adds: [],
      removes: [],
      plan: inBand,
      rulesConfig: TUD_RULES,
      allCourses,
      ecTarget: { min: 55, max: 65 },
    });
    expect(result.removes).toEqual([]);
    expect(result.autoRemoved).toEqual([]);
    expect(result.adds).toEqual([]);
  });

  it("F1 regression: over-max plan with an overloaded quarter still converges (quarter-scope picks applied too)", () => {
    // Q1 = 25 EC (over the 19 EC ceiling) and total 70 > 65: the removal plan
    // routes some picks through the quarter scope — repair must apply those,
    // not only scope:"total" picks.
    const electives = Array.from({ length: 9 }, (_, i) => course(`OQ${i}`, 6, [i < 3 ? 1 : (i % 3) + 2]));
    const plan = [
      entry(tudCore, 1, "core"),
      entry(tudPpd1, 1, "elective"),
      entry(course("BIGQ1", 12, [1]), 1, "elective"),
      ...electives.map((c, i) => entry(c, i < 3 ? 1 : (i % 3) + 2, "elective")),
    ];
    const allCourses = [...tudAllCourses, course("BIGQ1", 12, [1]), ...electives];
    const ecTarget = { min: 60, max: 65 };
    const result = repairSuggestions({ adds: [], removes: [], plan, rulesConfig: TUD_RULES, allCourses, ecTarget });
    const verdict = verifySuggestions({
      adds: result.adds,
      removes: result.removes,
      plan,
      rulesConfig: TUD_RULES,
      allCourses,
      ecTarget,
    });
    expect(result.removes.length).toBeGreaterThan(0);
    expect(verdict.ok).toBe(true);
  });
});

// ── P0 — track/profile eligibility gate ─────────────────────────────────────
describe("verifySuggestions / repairSuggestions — track/profile eligibility", () => {
  // 55 EC plan (needs 5 more to reach the 60-65 band) so a single 5-EC add
  // lands the plan exactly in-band — isolates eligibility from the band gate.
  function plan55() {
    return [
      entry(tudCore, 1, "core"),
      entry(tudPpd1, 1, "elective"),
      entry(course("AE10", 10, [1]), 1, "elective"),
      entry(course("AE11", 10, [2]), 2, "elective"),
      entry(course("AE12", 10, [2]), 2, "elective"),
      entry(course("AE13", 10, [3]), 3, "elective"),
      entry(course("AE15", 5, [4]), 4, "elective"),
    ];
  }
  const wrongTrack = course("SPX", 5, [4], { tracks: ["SP"] });
  const wrongProfile = course("PROFX", 5, [4], { tracks: ["ASM"], profiles: ["MM"] });
  const freeAdd = course("FREEX", 5, [4]);
  const ecTarget = { min: 60, max: 65 };
  const base = { plan: plan55(), rulesConfig: TUD_RULES, ecTarget, track: "ASM", profile: "SS" };
  const allCourses = [...tudAllCourses, wrongTrack, wrongProfile, freeAdd];

  it("rejects a wrong-track add", () => {
    const v = verifySuggestions({ ...base, allCourses, adds: ["SPX"], removes: [] });
    expect(v.ineligibleCodes).toContain("SPX");
    expect(v.ok).toBe(false);
  });

  it("rejects a right-track wrong-profile add", () => {
    const v = verifySuggestions({ ...base, allCourses, adds: ["PROFX"], removes: [] });
    expect(v.ineligibleCodes).toContain("PROFX");
    expect(v.ok).toBe(false);
  });

  it("accepts an add carrying no track/profile arrays", () => {
    const v = verifySuggestions({ ...base, allCourses, adds: ["FREEX"], removes: [] });
    expect(v.ineligibleCodes).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it("TUM-like rulesConfig (quarterLabel 'Sem') ignores a track mismatch", () => {
    const v = verifySuggestions({
      plan: [],
      rulesConfig: { quarterLabel: "Sem" },
      allCourses: [wrongTrack],
      adds: ["SPX"],
      removes: [],
      track: "GESAMT",
      profile: null,
    });
    expect(v.ineligibleCodes).toEqual([]);
  });

  it("TUM-like rulesConfig still enforces the profile axis", () => {
    const v = verifySuggestions({
      plan: [],
      rulesConfig: { quarterLabel: "Sem" },
      allCourses: [wrongProfile],
      adds: ["PROFX"],
      removes: [],
      track: "GESAMT",
      profile: "SS",
    });
    expect(v.ineligibleCodes).toContain("PROFX");
  });

  it("repair drops an ineligible add and never tops up an ineligible course", () => {
    // Pool for the top-up contains ONLY ineligible electives, so a correct
    // repair leaves the deficit unfilled rather than adding one.
    const r = repairSuggestions({ ...base, allCourses, adds: ["SPX"], removes: [] });
    expect(r.dropped).toContain("SPX");
    expect(r.adds.map((a) => a.code)).not.toContain("SPX");
    expect(r.toppedUp).not.toContain("SPX");
    expect(r.adds.map((a) => a.code)).not.toContain("PROFX");
  });

  it("does NOT flag an ineligible course already in the plan (adds only)", () => {
    const planWithIneligible = [...plan55(), entry(wrongTrack, 4, "elective")];
    const v = verifySuggestions({
      ...base,
      plan: planWithIneligible,
      allCourses,
      adds: [],
      removes: [],
    });
    expect(v.ineligibleCodes).toEqual([]);
  });
});

// ── Imported-progress reader (docs/archive/imported-progress-reader-scope.md §8
// amendment 3) — completedCredits must be forwarded to every EC-band check so
// the verifier doesn't overshoot by the completed EC the student already has.
describe("verifySuggestions / repairSuggestions — completedCredits (imported-progress reader)", () => {
  // 55 EC in-plan (needs 5 more to reach 60-65 with no completedCredits).
  function plan55() {
    return [
      entry(tudCore, 1, "core"),
      entry(tudPpd1, 1, "elective"),
      entry(course("AE10", 10, [1]), 1, "elective"),
      entry(course("AE11", 10, [2]), 2, "elective"),
      entry(course("AE12", 10, [2]), 2, "elective"),
      entry(course("AE13", 10, [3]), 3, "elective"),
      entry(course("AE15", 5, [4]), 4, "elective"),
    ];
  }
  const ecTarget = { min: 60, max: 65 };
  const passedElsewhere = course("PASSEDX", 5, []); // not in tudAllCourses' pool at all

  it("verifySuggestions: completedCredits' EC counts toward the band, so a plan already at 60 with no adds passes", () => {
    const v = verifySuggestions({
      plan: plan55(),
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
      adds: [],
      removes: [],
      completedCredits: [passedElsewhere],
    });
    expect(v.band.sum).toBe(60); // 55 (plan) + 5 (completed)
    expect(v.ok).toBe(true);
  });

  it("verifySuggestions: without completedCredits the same plan is still under the band (band.sum stays 55)", () => {
    const v = verifySuggestions({
      plan: plan55(),
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
      adds: [],
      removes: [],
    });
    expect(v.band.sum).toBe(55);
    expect(v.ok).toBe(false);
  });

  it("repairSuggestions: completedCredits' EC reduces the deficit the deterministic top-up needs to close", () => {
    const r = repairSuggestions({
      plan: plan55(),
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
      adds: [],
      removes: [],
      completedCredits: [passedElsewhere],
    });
    // Already in-band once the completed credit counts — no top-up needed.
    expect(r.toppedUp).toEqual([]);
  });
});

describe("completed prerequisites and duplicate model output", () => {
  it("accepts a dependent course when its prerequisite was already completed", () => {
    const prerequisite = course("DONE", 5, [1]);
    const dependent = course("NEXT", 5, [2], { prereqs: ["DONE"] });
    const result = verifySuggestions({
      adds: [{ code: "NEXT", q: 2 }],
      plan: [],
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [prerequisite, dependent],
      completedCodes: new Set(["DONE"]),
    });

    expect(result.ok).toBe(true);
    expect(result.prereqViolatingCodes).toEqual([]);
  });

  it("allows deterministic top-up courses whose prerequisites were completed", () => {
    const prerequisite = course("DONE", 5, [1]);
    const dependent = course("NEXT", 5, [2], { prereqs: ["DONE"] });
    const result = repairSuggestions({
      adds: [],
      plan: [],
      rulesConfig: { minTotalEC: 5, maxTotalEC: 10 },
      allCourses: [prerequisite, dependent],
      ecTarget: { min: 5, max: 10 },
      completedCodes: new Set(["DONE"]),
    });

    expect(result.adds.map((item) => item.code)).toContain("NEXT");
  });

  it("rejects duplicate additions and removals in one response", () => {
    const elective = course("A", 5, [1]);
    const removable = course("B", 5, [1]);
    const result = verifySuggestions({
      adds: [{ code: "A" }, { code: "A" }],
      removes: [{ code: "B" }, { code: "B" }],
      plan: [entry(removable, 1, "elective")],
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [elective, removable],
    });

    expect(result.ok).toBe(false);
    expect(result.duplicateAddCodes).toEqual(["A"]);
    expect(result.duplicateRemovalCodes).toEqual(["B"]);
  });

  it("hard-rejects excluded suggestions and never reintroduces them during repair", () => {
    const excluded = course("EXCLUDED", 5, [1]);
    const alternative = course("ALTERNATIVE", 5, [1]);
    const verification = verifySuggestions({
      adds: [{ code: "EXCLUDED" }],
      plan: [],
      rulesConfig: { minTotalEC: 0, maxTotalEC: 10 },
      allCourses: [excluded, alternative],
      excludeCodes: ["EXCLUDED"],
    });
    const repaired = repairSuggestions({
      adds: [{ code: "EXCLUDED" }],
      plan: [],
      rulesConfig: { minTotalEC: 5, maxTotalEC: 10 },
      allCourses: [excluded, alternative],
      ecTarget: { min: 5, max: 10 },
      excludeCodes: ["EXCLUDED"],
    });

    expect(verification.ok).toBe(false);
    expect(verification.excludedAddCodes).toEqual(["EXCLUDED"]);
    expect(repaired.adds.map((item) => item.code)).toEqual(["ALTERNATIVE"]);
  });

  it("undoes a model removal that would make an otherwise valid plan fall below its minimum", () => {
    const a = course("A", 5, [1]);
    const b = course("B", 5, [2]);
    const result = repairSuggestions({
      removes: [{ code: "B" }],
      plan: [entry(a, 1, "elective"), entry(b, 2, "elective")],
      rulesConfig: { minTotalEC: 10, maxTotalEC: 15 },
      allCourses: [a, b],
      ecTarget: { min: 10, max: 15 },
    });

    expect(result.removes).toEqual([]);
    expect(result.adds).toEqual([]);
  });

  // ── Regression: an incomplete plan is not a suggestion defect ─────────────
  // A brand-new plan sits far below the EC minimum, so `ok` is false even
  // after a perfectly valid suggestion. Keying the degraded/422 decision off
  // `ok` made every suggestion on a fresh plan return "The AI could not
  // produce a fully verified repair. Manual review is required." with the
  // courses blanked. suggestionOk must stay true; only planComplete goes false.
  it("reports suggestionOk for valid adds that leave the plan short of the EC minimum", () => {
    const a = course("A1", 6, [1]);
    const b = course("A2", 6, [2]);
    const result = verifySuggestions({
      adds: [{ code: "A1" }, { code: "A2" }],
      plan: [],
      rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
      allCourses: [a, b],
      ecTarget: { min: 60, max: 65 },
    });

    expect(result.suggestionOk).toBe(true);
    expect(result.planComplete).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.newBlockingFindings).toEqual([]);
    expect(result.band).toMatchObject({ sum: 12, min: 60, max: 65 });
  });

  // A student asks the AI to fix an already-invalid plan. The pre-existing
  // blocking finding must not be charged to the suggestion, or the request is
  // unanswerable by construction: every candidate repair inherits the error
  // that prompted it and can never verify.
  it("does not blame the suggestion for a blocking finding the plan already had", () => {
    const a = course("A1", 6, [1]);
    const b = course("A2", 6, [2]);
    const result = verifySuggestions({
      adds: [{ code: "A2" }],
      plan: [entry(a, 1, "elective")],
      rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
      allCourses: [a, b],
      ecTarget: { min: 60, max: 65 },
    });

    expect(result.findings.map((f) => f.type)).toContain("total_ec_low");
    expect(result.newBlockingFindings).toEqual([]);
    expect(result.suggestionOk).toBe(true);
  });

  // The split must not weaken the real gates: a genuine defect still fails
  // suggestionOk, not merely planComplete.
  it("fails suggestionOk when the suggestion itself is defective", () => {
    const a = course("A1", 6, [1]);
    const result = verifySuggestions({
      adds: [{ code: "NOPE" }],
      plan: [],
      rulesConfig: { minTotalEC: 0, maxTotalEC: 65 },
      allCourses: [a],
      ecTarget: { min: 0, max: 65 },
    });

    expect(result.suggestionOk).toBe(false);
    expect(result.unknownCodes).toEqual(["NOPE"]);
  });

  // An add that pushes the plan OVER the hard maximum is caused by the add, so
  // it counts against the suggestion even though it is an EC finding.
  it("blames the suggestion for a blocking finding its own adds introduce", () => {
    const planned = course("P1", 60, [1]);
    const extra = course("X1", 12, [2]);
    const result = verifySuggestions({
      adds: [{ code: "X1" }],
      plan: [entry(planned, 1, "elective")],
      rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
      allCourses: [planned, extra],
      ecTarget: { min: 60, max: 65 },
    });

    expect(result.newBlockingFindings.map((f) => f.type)).toContain("total_ec_high");
    expect(result.suggestionOk).toBe(false);
  });
});

// ── Apply-guard parity + per-period capacity ────────────────────────────────
// Regression pack for the reported TU Delft bug: "the AI counsellor suggests
// two courses but won't let me add them". The server's blocking-only gate
// shipped adds that src/App.jsx's aiApplyBlocked then refused, because
// workload_overload is a non-blocking WARNING. It bites TU Delft hardest —
// 164 of its 188 electives run in exactly one quarter (TUM: 0 of 567), so
// placement cannot rebalance a period that is already full.
describe("apply-guard parity (workload_overload on adds)", () => {
  // Q2 sits at 17 of 19 EC; a 5 EC Q2-only elective cannot be added without
  // overloading it, and it is the only quarter that course runs in.
  const q2Full = [
    entry(course("CORE1", 6, [1], { type: "core", category: "core" }), 1, "core"),
    entry(course("FILL1", 6, [2], { category: "elective" }), 2, "elective"),
    entry(course("FILL2", 6, [2], { category: "elective" }), 2, "elective"),
    entry(course("FILL3", 5, [2], { category: "elective" }), 2, "elective"),
  ];
  const q2Only = course("Q2ONLY", 5, [2], { category: "elective" });
  const q3Room = course("Q3ROOM", 5, [3], { category: "elective" });
  const catalogue = [...q2Full.map((p) => p.course), q2Only, q3Room];
  // TUD_RULES minus ppdMin/ppdMax: this fixture carries no PPD course, and an
  // unclosable PPD deficit makes the deterministic top-up skip every non-PPD
  // candidate (its deficient-category balancing rule), masking what these
  // tests are actually about.
  const RULES = { minTotalEC: 60, maxTotalEC: 65, quarterLabel: "Q" };

  it("fails suggestionOk for an add that newly overloads a quarter, even though the finding is non-blocking", () => {
    const result = verifySuggestions({
      adds: [{ code: "Q2ONLY" }],
      plan: q2Full,
      rulesConfig: RULES,
      allCourses: catalogue,
    });

    expect(result.newBlockingFindings).toEqual([]); // nothing BLOCKING — the old gate saw a clean suggestion
    expect(result.applyGuardFindings.map((f) => f.type)).toEqual(["workload_overload"]);
    expect(result.suggestionOk).toBe(false);
  });

  it("still accepts an add that lands in a quarter with room", () => {
    const result = verifySuggestions({
      adds: [{ code: "Q3ROOM" }],
      plan: q2Full,
      rulesConfig: RULES,
      allCourses: catalogue,
    });

    expect(result.applyGuardFindings).toEqual([]);
    expect(result.suggestionOk).toBe(true);
  });

  // The mirror case, and the one that produced "The AI could not produce a
  // fully verified repair. Manual review is required." on TUM: every semester
  // is heavy, so the 11 EC research-practice block overloads whichever one it
  // lands in — but research practice is min 11 / max 11, so no plan without it
  // is valid. Refusing the add left the student with no route at all, on a
  // repair whose result is complete, in-band and free of blocking findings.
  it("accepts an add the plan has no room to place anywhere, when that is the only objection", () => {
    const TUM = {
      minTotalEC: 120,
      maxTotalEC: 120,
      maxTotalECHard: 124,
      quarterLabel: "Sem",
      quarterOverloadEC: 35,
      quarterUnderloadEC: 0,
      categoryMinimums: [{ category: "forschungspraxis", label: "Research practice", min: 11, max: 11 }],
    };
    // 28/27/25/30 = 110 EC. Headroom 7/8/10/5 against a 35 EC guideline; the
    // add needs 11, so no semester can take it.
    const heavy = [
      entry(course("S1", 28, [1], { category: "mastermodule" }), 1, "elective"),
      entry(course("S2", 27, [2], { category: "mastermodule" }), 2, "elective"),
      entry(course("S3", 25, [3], { category: "mastermodule" }), 3, "elective"),
      entry(course("S4", 30, [4], { category: "mastermodule" }), 4, "elective"),
    ];
    const term = course("LRG0002", 11, [1, 2, 3, 4], { category: "forschungspraxis" });
    const params = {
      plan: heavy,
      rulesConfig: TUM,
      allCourses: [...heavy.map((p) => p.course), term],
      ecTarget: { min: 120, max: 122 },
    };

    const verified = verifySuggestions({ ...params, adds: [{ code: "LRG0002" }] });
    expect(verified.applyGuardFindings).toEqual([]);
    expect(verified.suggestionOk).toBe(true);
    expect(verified.planComplete).toBe(true);

    // ...and the deterministic repair leaves it alone rather than dropping it
    // and having the top-up hand the same course straight back.
    const repaired = repairSuggestions({ ...params, adds: [{ code: "LRG0002" }] });
    expect(repaired.adds.map((a) => a.code)).toEqual(["LRG0002"]);
    expect(repaired.dropped).toEqual([]);
  });

  it("repairSuggestions drops the unaddable add and tops up with one that fits", () => {
    const result = repairSuggestions({
      adds: [{ code: "Q2ONLY" }],
      plan: q2Full,
      rulesConfig: RULES,
      allCourses: catalogue,
      // Absolute total-EC band (the plan is at 23 EC), so the top-up has a
      // real 5 EC deficit to close — see the "clean valid case" test above for
      // why this is not computeEcTarget's deficit band.
      ecTarget: { min: 28, max: 36 },
    });

    expect(result.dropped).toContain("Q2ONLY");
    expect(result.adds.map((a) => a.code)).not.toContain("Q2ONLY");
    expect(result.adds.map((a) => a.code)).toContain("Q3ROOM");
  });

  // Magnitude, not just presence: a pre-existing blocking finding getting
  // WORSE is a regression the client's penalty comparison catches and the
  // server's findingKey set membership did not (observed on TUM:
  // forschungspraxis 22 EC -> 33 EC against an 11 EC maximum).
  it("fails suggestionOk when an add worsens a blocking finding the plan already had", () => {
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 200,
      quarterOverloadEC: 35,
      categoryMinimums: [{ category: "fp", label: "Research practice", min: 11, max: 11 }],
    };
    const fp1 = course("FP1", 11, [1], { category: "fp" });
    const fp2 = course("FP2", 11, [2], { category: "fp" });
    const fp3 = course("FP3", 11, [3], { category: "fp" });
    const result = verifySuggestions({
      adds: [{ code: "FP3" }],
      plan: [entry(fp1, 1, "elective"), entry(fp2, 2, "elective")], // already 22/11 — category_high
      rulesConfig: rules,
      allCourses: [fp1, fp2, fp3],
    });

    expect(result.newBlockingFindings).toEqual([]); // same findingKey as the baseline's
    expect(result.applyGuardFindings.map((f) => f.type)).toContain("category_high");
    expect(result.suggestionOk).toBe(false);
  });
});

describe("assignPlacementQuarters — most-constrained-first", () => {
  it("gives a single-quarter course its only slot before a flexible course takes it", () => {
    // Q1 has 12 EC of room, Q3 is empty. FLEX runs in [1,3]; LOCKED only in
    // [1]. Deciding in input order used to hand Q1 to FLEX (most headroom on a
    // still-empty plan) and then push LOCKED over the ceiling.
    const base = entry(course("BASE", 7, [1], { type: "core", category: "core" }), 1, "core");
    const flex = course("FLEX", 6, [1, 3], { category: "elective" });
    const locked = course("LOCKED", 6, [1], { category: "elective" });
    const stamped = assignPlacementQuarters({
      plan: [base],
      adds: [{ code: "FLEX" }, { code: "LOCKED" }],
      rulesConfig: TUD_RULES,
      allCourses: [base.course, flex, locked],
    });

    expect(stamped.map((s) => `${s.code}:${s.q}`)).toEqual(["FLEX:3", "LOCKED:1"]);
  });
});

describe("assignPlacementQuarters — unresolved codes under most-constrained-first ordering", () => {
  it("keeps caller order and emits q:null for a code that does not resolve", () => {
    // placementOrder sorts by offered-period count, and a code missing from the
    // catalogue has no course object at all — it must sort last rather than
    // throw, and its slot in the returned array must still line up with the
    // caller's input order.
    const flex = course("FLEX", 6, [1, 2, 3], { category: "elective" });
    const locked = course("LOCKED", 6, [2], { category: "elective" });
    const stamped = assignPlacementQuarters({
      plan: [],
      adds: [{ code: "GHOST" }, { code: "FLEX" }, { code: "LOCKED" }],
      rulesConfig: TUD_RULES,
      allCourses: [flex, locked],
    });

    expect(stamped.map((s) => s.code)).toEqual(["GHOST", "FLEX", "LOCKED"]);
    expect(stamped[0].q).toBeNull();
    expect(stamped[2].q).toBe(2); // LOCKED gets its only period
    expect(flex.quarters).toContain(stamped[1].q); // FLEX lands in one it actually runs in
  });
});

// ── Re-placements (`moves`) ─────────────────────────────────────────────────
// The third operation in a suggestion package: keep the course, change the
// period. It is the only repair that costs the student nothing, and the answer
// to the reported "all my modules landed in the first two semesters".
describe("moves", () => {
  const RULES = { minTotalEC: 0, maxTotalEC: 100, quarterLabel: "Q", quarterOverloadEC: 19 };
  const flexible = course("FLEX", 10, [1, 3], { category: "elective" });
  const pinned = course("PINNED", 10, [1], { category: "elective" });
  const catalogue = [flexible, pinned];
  const packed = [entry(flexible, 1, "elective"), entry(pinned, 1, "elective")];

  it("verifySuggestions judges adds against the layout the moves produce", () => {
    // Q1 holds 20 EC against a 19 EC guideline. Without the move applied, the
    // simulation still sees the overload; with it, Q1 drops to 10.
    const withoutMove = verifySuggestions({
      adds: [],
      removes: [],
      plan: packed,
      rulesConfig: RULES,
      allCourses: catalogue,
    });
    expect(withoutMove.applyGuardFindings).toEqual([]);

    const withMove = verifySuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "FLEX", to: 3 }],
      plan: packed,
      rulesConfig: RULES,
      allCourses: catalogue,
    });
    expect(withMove.invalidMoves).toEqual([]);
    expect(withMove.suggestionOk).toBe(true);
  });

  it("rejects a move to a period the course is not offered in, or of a course not in the plan", () => {
    const result = verifySuggestions({
      adds: [],
      removes: [],
      moves: [
        { code: "PINNED", to: 4 },
        { code: "GHOST", to: 2 },
      ],
      plan: packed,
      rulesConfig: RULES,
      allCourses: catalogue,
    });
    expect(result.invalidMoves.map((m) => m.code).sort()).toEqual(["GHOST", "PINNED"]);
    expect(result.suggestionOk).toBe(false);
  });

  it("repairSuggestions proposes a move to unload a packed period", () => {
    const repaired = repairSuggestions({
      adds: [],
      removes: [],
      plan: packed,
      rulesConfig: RULES,
      allCourses: catalogue,
    });
    expect(repaired.moves).toEqual([expect.objectContaining({ code: "FLEX", from: 1, to: 3 })]);
    expect(repaired.removes).toEqual([]);
    expect(repaired.adds).toEqual([]);
  });

  // ── Multi-semester structure (docs/archive/multi-semester-structure-plan.md §3) ──
  // course.quarters is always the catalogue's 1-4 slots; move-validity used to
  // compare `to` directly against that raw array, so it could never accept a
  // placement past period 4 even on a plan whose periodCount legitimately
  // reaches further. The fix checks via allowedPeriods' congruence rule
  // (catalogueSlotOf) instead.
  it("congruence-aware: a move to period 6 is legal when periodCount=8 and the course is offered in catalogue slot 2", () => {
    const winterOnly = course("WIN", 10, [2], { category: "elective" });
    const plan8 = [entry(winterOnly, 2, "elective")];
    const result = verifySuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "WIN", to: 6 }], // catalogueSlotOf(6) === 2, same slot the course offers
      plan: plan8,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 100, quarterLabel: "Sem" },
      allCourses: [winterOnly],
      periodCount: 8,
    });
    expect(result.invalidMoves).toEqual([]);
  });

  it("the identical move to period 6 is rejected when periodCount is left at its default 4", () => {
    const winterOnly = course("WIN", 10, [2], { category: "elective" });
    const plan8 = [entry(winterOnly, 2, "elective")];
    const result = verifySuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "WIN", to: 6 }],
      plan: plan8,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 100, quarterLabel: "Sem" },
      allCourses: [winterOnly],
      // periodCount omitted — defaults to 4, so period 6 is out of range entirely.
    });
    expect(result.invalidMoves.map((m) => m.code)).toEqual(["WIN"]);
  });
});

describe("thesis moves are never usable", () => {
  // Product rule 2026-08-22: the thesis is pinned to the last period the
  // catalogue allows and follows the structure. The planner renders no move
  // chips for it, so an AI move suggestion would be a card the student
  // cannot act on.
  const THESIS = { code: "THESIS", name: "MSc Thesis", ec: 30, quarters: [1, 2, 3, 4], span: 1, category: "thesis" };
  const ELECTIVE = { code: "AE1", name: "Fatigue", ec: 5, quarters: [1, 2, 3, 4], span: 1, category: "mastermodule" };

  it("rejects a move of the thesis and says why", () => {
    const plan = [
      { course: THESIS, assignedQ: 8, displayType: "core" },
      { course: ELECTIVE, assignedQ: 1, displayType: "elective" },
    ];
    const result = verifySuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "THESIS", to: 4 }],
      plan,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [THESIS, ELECTIVE],
      periodCount: 8,
    });
    expect(result.invalidMoves.map((m) => m.code)).toContain("THESIS");
    expect(result.invalidMoves.find((m) => m.code === "THESIS").reason).toMatch(/last period/);
  });

  it("still accepts a legal move of an ordinary course in the same plan", () => {
    const plan = [
      { course: THESIS, assignedQ: 8, displayType: "core" },
      { course: ELECTIVE, assignedQ: 1, displayType: "elective" },
    ];
    const result = verifySuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "AE1", to: 5 }],
      plan,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [THESIS, ELECTIVE],
      periodCount: 8,
    });
    expect(result.invalidMoves).toEqual([]);
  });

  // The repair layer used to seed the solver with the model's RAW move array
  // (`seedMoves: moves`), so the move verifySuggestions had just rejected was
  // replayed verbatim and came back out of the diff stamped provenance:"auto".
  // agentHandler then re-verifies the repaired package, gets the same
  // invalidMoves rejection, records repair_incomplete and answers 422 — the
  // valid adds thrown away with the bad move. repairSuggestions' contract is
  // "always returns a package that is safe to show the student", so it must
  // apply the same three tests the verifier does.
  it("does not replay a rejected thesis move into the repaired package", () => {
    const plan = [
      { course: THESIS, assignedQ: 8, displayType: "core" },
      { course: ELECTIVE, assignedQ: 1, displayType: "elective" },
    ];
    const repaired = repairSuggestions({
      adds: [],
      removes: [],
      moves: [{ code: "THESIS", to: 4 }],
      plan,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [THESIS, ELECTIVE],
      periodCount: 8,
    });
    expect(repaired.moves.map((m) => m.code)).not.toContain("THESIS");

    // The package the student would actually be shown must survive re-check —
    // this is the assertion agentHandler makes before deciding 200 vs 422.
    const reVerify = verifySuggestions({
      adds: repaired.adds,
      removes: repaired.removes,
      moves: repaired.moves,
      plan,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [THESIS, ELECTIVE],
      periodCount: 8,
    });
    expect(reVerify.invalidMoves).toEqual([]);
  });

  it("drops a move to a period the catalogue does not offer, and keeps the legal one", () => {
    const WINTER = { code: "AE2", name: "Winter only", ec: 5, quarters: [2], span: 1, category: "mastermodule" };
    const plan = [
      { course: THESIS, assignedQ: 8, displayType: "core" },
      { course: WINTER, assignedQ: 2, displayType: "elective" },
      { course: ELECTIVE, assignedQ: 1, displayType: "elective" },
    ];
    const repaired = repairSuggestions({
      adds: [],
      removes: [],
      // Sem 6 is congruent for quarters:[2] (((6-1) mod 4)+1 === 2); Sem 5 is not.
      moves: [
        { code: "WINTER_MISSING", to: 3 },
        { code: "AE2", to: 5 },
        { code: "AE1", to: 6 },
      ],
      plan,
      rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
      allCourses: [THESIS, WINTER, ELECTIVE],
      periodCount: 8,
    });
    expect(repaired.moves.map((m) => m.code)).not.toContain("AE2");
    expect(repaired.moves.map((m) => m.code)).not.toContain("WINTER_MISSING");
  });
});

// A course with NO legal column under the student's own start term. Real for
// five TU Delft courses at springOffset 2: they run across two quarters and are
// only offered starting in what becomes that student's LAST column, so the tail
// falls past the end of the plan. Product decision 2026-09-10 is to keep
// suggesting them (a February student may deliberately plan one and finish
// late), which makes the placement they get the thing worth pinning down.
describe("assignPlacementQuarters — course with no legal column (spring intake)", () => {
  const SPRING_OFFSET = 2;
  // Only offered in calendar Q2. At offset 2 the student's columns map
  // 1→Q3, 2→Q4, 3→Q1, 4→Q2, so its only start column is 4 — and span 2 needs
  // column 5, which does not exist on a 4-column plan.
  const strandedCourse = course("SPAN2Q2", 10, [2], { span: 2 });

  it("places it in the column it genuinely starts in, not a blind period 1", () => {
    const result = assignPlacementQuarters({
      plan: [],
      adds: [{ code: "SPAN2Q2", reason: "matches your interests" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [...tudAllCourses, strandedCourse],
      periodCount: 4,
      offset: SPRING_OFFSET,
    });
    expect(result).toEqual([{ code: "SPAN2Q2", reason: "matches your interests", q: 4 }]);
  });

  it("is unaffected at offset 0 — an autumn student has a legal column for it", () => {
    const result = assignPlacementQuarters({
      plan: [],
      adds: [{ code: "SPAN2Q2", reason: "matches your interests" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [...tudAllCourses, strandedCourse],
      periodCount: 4,
      offset: 0,
    });
    expect(result).toEqual([{ code: "SPAN2Q2", reason: "matches your interests", q: 2 }]);
  });
});

// ── Removals become swaps ─────────────────────────────────────────────────────
// A plan normally sits at or just above the minimum total, so almost any
// removal dips below it on its own. Such a removal is accepted only when it
// names (swapFor) an add from the same suggestion that, applied together with
// it, keeps the total up and passes every add guard. The client applies the
// pair as one update, through the same findSwapBlockingFindings verdict.
describe("removals become swaps (swapFor)", () => {
  const ecTarget = { min: TUD_RULES.minTotalEC, max: TUD_RULES.maxTotalEC };
  // Exactly 60 EC (tudCleanPlan is 65; AE14 shrinks to 5 EC): dropping the
  // 5 EC AE15 lands on 55, below the minimum.
  const atMin = () =>
    tudCleanPlan().map((p) => (p.course.code === "AE14" ? { ...p, course: { ...p.course, ec: 5 } } : p));
  const ae16 = course("AE16", 5, [4]);
  const roomy = () => [...atMin(), entry(ae16, 4, "elective")]; // 65 EC
  const verify = (adds, removes, plan = atMin(), allCourses = tudAllCourses) =>
    verifySuggestions({ adds, removes, plan, rulesConfig: TUD_RULES, allCourses, ecTarget });

  it("rejects a below-minimum removal that has no paired add", () => {
    const result = verify([], [{ code: "AE15", reason: "least aligned" }]);
    expect(result.suggestionOk).toBe(false);
    expect(result.invalidRemovals).toEqual([{ code: "AE15", reason: expect.stringContaining("below the minimum") }]);
  });

  it("accepts the same removal when it names an add that restores the total", () => {
    // AE7: 6 EC in Q4, the quarter AE15 leaves — 60 - 5 + 6 = 61.
    const result = verify([{ code: "AE7" }], [{ code: "AE15", swapFor: "AE7" }]);
    expect(result.invalidRemovals).toEqual([]);
    expect(result.suggestionOk).toBe(true);
  });

  it("rejects a pair whose add is too small to restore the total", () => {
    const tiny = course("AE20", 3, [4], { category: "elective" });
    const result = verify([{ code: "AE20" }], [{ code: "AE15", swapFor: "AE20" }], atMin(), [...tudAllCourses, tiny]);
    expect(result.suggestionOk).toBe(false);
    expect(result.invalidRemovals.map((r) => r.code)).toEqual(["AE15"]);
    expect(result.invalidRemovals[0].reason).toContain("total_ec_low");
  });

  it("rejects a pair whose add fails an add guard (unmet prerequisite)", () => {
    const needsPrereq = course("AE21", 6, [4], { category: "elective", prereqs: ["AE99"] });
    const result = verify([{ code: "AE21" }], [{ code: "AE15", swapFor: "AE21" }], atMin(), [
      ...tudAllCourses,
      needsPrereq,
      course("AE99", 5, [1]),
    ]);
    expect(result.suggestionOk).toBe(false);
    expect(result.invalidRemovals.map((r) => r.code)).toEqual(["AE15"]);
  });

  it("rejects a swapFor that is not an add in the same suggestion", () => {
    const result = verify([], [{ code: "AE15", swapFor: "AE7" }]);
    expect(result.invalidRemovals).toEqual([{ code: "AE15", reason: expect.stringContaining("AE7") }]);
  });

  it("rejects two removals claiming the same add", () => {
    // One 5 EC add (AE8) can pay for one 5 EC removal, not both.
    const result = verify(
      [{ code: "AE8" }],
      [
        { code: "AE15", swapFor: "AE8" },
        { code: "AE16", swapFor: "AE8" },
      ],
      roomy(),
      [...tudAllCourses, ae16]
    );
    expect(result.invalidRemovals.map((r) => r.code)).toEqual(["AE16"]);
  });

  it("still accepts an unpaired removal that keeps the total at or above the minimum", () => {
    const result = verify([], [{ code: "AE16" }], roomy(), [...tudAllCourses, ae16]); // 65 -> 60
    expect(result.invalidRemovals).toEqual([]);
    expect(result.suggestionOk).toBe(true);
  });

  it("catches two unpaired removals that are fine alone but together drop below the minimum", () => {
    const result = verify([], [{ code: "AE16" }, { code: "AE15" }], roomy(), [...tudAllCourses, ae16]); // 65 -> 55
    expect(result.invalidRemovals.map((r) => r.code)).toEqual(["AE15"]);
  });

  // eval/golden/tud-04 (TU Delft, 60-65 EC), Q1 15 EC over its ceiling, at
  // 52 EC (the fixture) and 61 EC (fixture + AE1107 + AEPPD2). Before the fix
  // no Q1 elective could be offered for removal at either total.
  //   52 EC: AEPPD1 (4 EC, Q1) for AEPPD2 (4 EC, Q2) keeps PPD and the total,
  //          and lightens Q1.
  //   61 EC: AEPPD1 for AE1111 (5 EC, Q3) lands on 62 EC.
  it.each([
    ["52 EC", [], "AEPPD2"],
    ["61 EC", ["AE1107", "AEPPD2"], "AE1111"],
  ])("tud-04 shape at %s: the swap verifies, the same removal alone does not", async (_label, extraCodes, partner) => {
    const { readFileSync } = await import("node:fs");
    const kase = JSON.parse(
      readFileSync(new URL("../../eval/golden/tud-04-removal-invalid-target.json", import.meta.url), "utf8")
    );
    const extra = extraCodes.map((code) => {
      const c = kase.allCourses.find((x) => x.code === code);
      return { course: c, assignedQ: c.quarters[0], displayType: "elective" };
    });
    const params = {
      plan: [...kase.plan, ...extra],
      rulesConfig: kase.rulesConfig,
      allCourses: kase.allCourses,
      track: kase.track,
      profile: kase.profile,
    };
    const swap = verifySuggestions({
      ...params,
      adds: [{ code: partner }],
      removes: [{ code: "AEPPD1", swapFor: partner }],
    });
    expect(swap.invalidRemovals).toEqual([]);
    expect(swap.suggestionOk).toBe(true);
    const alone = verifySuggestions({ ...params, adds: [], removes: [{ code: "AEPPD1" }] });
    expect(alone.invalidRemovals.map((r) => r.code)).toEqual(["AEPPD1"]);
  });

  it("repairSuggestions pairs a below-minimum removal with an add from its own output", () => {
    const repaired = repairSuggestions({
      adds: [{ code: "AE7" }],
      removes: [{ code: "AE15" }],
      plan: atMin(),
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
    });
    expect(repaired.removes).toEqual([expect.objectContaining({ code: "AE15", swapFor: "AE7" })]);
    expect(repaired.adds.map((a) => a.code)).toEqual(["AE7"]);
    const reVerify = verifySuggestions({
      adds: repaired.adds,
      removes: repaired.removes,
      plan: atMin(),
      rulesConfig: TUD_RULES,
      allCourses: tudAllCourses,
      ecTarget,
    });
    expect(reVerify.invalidRemovals).toEqual([]);
    expect(reVerify.suggestionOk).toBe(true);
  });
});

// Repair-side pairing. The solver trades courses as a package; every removal
// the total cannot afford alone must leave with ONE add, found by a proper
// assignment, and a removal no single add can pay for must never turn a
// package main would have served into a 422.
describe("repairSuggestions — swap pairing is an assignment, not greedy", () => {
  const ecTarget = { min: 60, max: 65 };
  // 60 EC: core 6 + PPD 4 + 10 + 10 + 10 + 9 + R1 (5, Q4) + R2 (6, Q4).
  const base = () => [
    entry(tudCore, 1, "core"),
    entry(tudPpd1, 1, "elective"),
    entry(course("X1", 10, [2]), 2, "elective"),
    entry(course("X2", 10, [2]), 2, "elective"),
    entry(course("X3", 10, [3]), 3, "elective"),
    entry(course("X4", 9, [3]), 3, "elective"),
    entry(course("R1", 5, [4]), 4, "elective"),
    entry(course("R2", 6, [4]), 4, "elective"),
  ];
  const A6 = course("A6", 6, [4]);
  const B5 = course("B5", 5, [4]);
  const A5 = course("A5", 5, [4]);
  const B3 = course("B3", 3, [4]);
  const allCourses = [...tudAllCourses, ...base().map((p) => p.course), A6, B5, A5, B3];
  const run = (adds, removes) => {
    const params = { plan: base(), rulesConfig: TUD_RULES, allCourses, ecTarget };
    const repaired = repairSuggestions({ ...params, adds, removes });
    const reVerify = verifySuggestions({ ...params, adds: repaired.adds, removes: repaired.removes });
    return { repaired, reVerify };
  };

  it("pairs r1 (5 EC) and r2 (6 EC) with B (5) and A (6) where a greedy first-fit would strand r2", () => {
    const { repaired, reVerify } = run([{ code: "A6" }, { code: "B5" }], [{ code: "R1" }, { code: "R2" }]);
    const pairs = Object.fromEntries(repaired.removes.map((r) => [r.code, r.swapFor]));
    expect(pairs).toEqual({ R1: "B5", R2: "A6" });
    expect(reVerify.invalidRemovals).toEqual([]);
    expect(reVerify.suggestionOk).toBe(true);
  });

  it("keeps the model-named partner when that pair is clean", () => {
    const { repaired } = run([{ code: "A5" }, { code: "B5" }], [{ code: "R1", swapFor: "B5" }]);
    expect(repaired.removes).toEqual([expect.objectContaining({ code: "R1", swapFor: "B5" })]);
  });

  it("a one-for-many trade (remove 6 EC, add 5 + 3) still ends in a package that verifies", () => {
    // No single add pays for R2, so it cannot leave as a swap. The fallback
    // pins it and re-solves instead of dropping it and serving adds that only
    // fitted because it was gone.
    const { repaired, reVerify } = run([{ code: "A5" }, { code: "B3" }], [{ code: "R2" }]);
    expect(reVerify.suggestionOk).toBe(true);
    // Fallback path: R2 was pinned, so the re-solve kept it and only kept the
    // adds that fit alongside it.
    expect(repaired.removes.map((r) => r.code)).not.toContain("R2");
    expect(repaired.dropped).toContain("R2");
    expect(repaired.adds.map((a) => a.code)).toEqual(["A5"]);
  });

  it("ignores a model swapFor that names the removal itself", () => {
    const { repaired, reVerify } = run([{ code: "A6" }], [{ code: "R2", swapFor: "R2" }]);
    for (const r of repaired.removes) expect(r.swapFor).not.toBe(r.code);
    expect(reVerify.suggestionOk).toBe(true);
  });
});

describe("verifySuggestions — a course cannot be swapped for itself", () => {
  it("rejects swapFor equal to the removal's own code", () => {
    const plan = tudCleanPlan().map((p) => (p.course.code === "AE14" ? { ...p, course: { ...p.course, ec: 5 } } : p));
    const result = verifySuggestions({
      adds: [{ code: "AE15" }],
      removes: [{ code: "AE15", swapFor: "AE15" }],
      plan,
      rulesConfig: TUD_RULES,
      allCourses: [...tudAllCourses, ...plan.map((p) => p.course)],
      ecTarget: { min: 60, max: 65 },
    });
    expect(result.invalidRemovals).toEqual([{ code: "AE15", reason: expect.stringContaining("itself") }]);
    expect(result.suggestionOk).toBe(false);
  });
});

// Server side of the lone-removal parity (see findRemovalBlockingFindings in
// src/lib/validation.js; the client half is in src/hooks/usePlanEdits.dom.test.jsx).
// An unpaired removal is approved exactly when the student's Remove click would
// apply it: over-max TUM removals that land in the soft band and removals that
// leave a period light pass; a removal that breaks a category minimum — which
// the client always refused — now needs a swap here too.
describe("unpaired removals — same verdict as the client's Remove button", () => {
  const TUM = tumConfig.rulesConfig;
  const c = (code, ec, q, category = "ergaenzungen", tracks = []) =>
    entry(course(code, ec, [q], { category, tracks }), q, category);
  const tumPlan = (extras, e2Sem = 3) => [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("G", 10, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", 5, 2),
    c("E2", 4, e2Sem),
    ...extras,
  ];
  const verify = (plan, code) =>
    verifySuggestions({
      removes: [{ code }],
      plan,
      rulesConfig: TUM,
      allCourses: plan.map((p) => p.course),
      ecTarget: { min: 120, max: 124 },
    }).invalidRemovals;

  it("approves TUM 126 -> 122 and 126 -> 124", () => {
    const plan = tumPlan([c("R2", 2, 3), c("R4", 4, 1)]);
    expect(verify(plan, "R4")).toEqual([]);
    expect(verify(plan, "R2")).toEqual([]);
  });

  it("approves TUM 126 -> 120 even though it leaves semester 3 under 25 EC", () => {
    expect(verify(tumPlan([c("R6", 6, 3)], 1), "R6")).toEqual([]);
  });

  it("asks for a swap when the removal breaks a category minimum, naming the finding", () => {
    const plan = tumPlan([c("U6", 6, 1, "elective")]); // 126, supplementary at exactly 9
    expect(verify(plan, "E1")).toEqual([{ code: "E1", reason: expect.stringContaining("category_low") }]);
  });

  // Several unpaired removals. The student clicks them one at a time, in any
  // order, each judged against the plan as it is then — so a removal the group
  // gets away with (PRQ, once DEP has gone) is still refused when clicked
  // first. Each unpaired removal must pass against the original plan on its
  // own as well as together with the ones approved before it.
  const withPrereqPair = (base, rules) => {
    const prq = c("PRQ", 3, 1, "elective");
    const dep = entry(course("DEP", 3, [3], { category: "elective", prereqs: ["PRQ"] }), 3, "elective");
    return { plan: [...base, prq, dep], rules };
  };
  // TUM 128 EC: 33/35/30/30 (K is the spare 2 EC).
  const tum128 = () => withPrereqPair(tumPlan([c("K", 2, 3)]), TUM);
  // TU Delft 69 EC (hard max 65).
  const tud69 = () =>
    withPrereqPair(
      [
        c("PPD", 4, 1, "ppd"),
        c("T1", 12, 1, "elective"),
        c("T2", 12, 2, "elective"),
        c("T3", 5, 2, "elective"),
        c("T4", 10, 3, "elective"),
        c("T5", 6, 3, "elective"),
        c("T6", 10, 4, "elective"),
        c("T7", 4, 4, "elective"),
      ],
      tudelftConfig.rulesConfig
    );
  const verifyAll = ({ plan, rules }, codes) =>
    verifySuggestions({
      removes: codes.map((code) => ({ code })),
      plan,
      rulesConfig: rules,
      allCourses: plan.map((p) => p.course),
      ecTarget: deriveEcTarget(rules),
    }).invalidRemovals;
  const PRQ_REASON =
    "on its own it breaks: prerequisite; pair it with an add that fixes that (swapFor) or leave it in the plan";

  it.each([
    ["TUM 128, [DEP, PRQ]", tum128, ["DEP", "PRQ"]],
    ["TUM 128, [PRQ, DEP]", tum128, ["PRQ", "DEP"]],
    ["TU Delft 69, [DEP, PRQ]", tud69, ["DEP", "PRQ"]],
    ["TU Delft 69, [PRQ, DEP]", tud69, ["PRQ", "DEP"]],
  ])("%s: PRQ is refused whatever the order, DEP is approved", (_label, fixture, codes) => {
    expect(verifyAll(fixture(), codes)).toEqual([{ code: "PRQ", reason: PRQ_REASON }]);
  });

  // The repair path pairs its own removals (pairRepairRemovals). A removal the
  // Remove button would refuse must come back paired with an add or not at
  // all — never as an unpaired removal.
  const repairAll = ({ plan, rules }, codes) => {
    const params = { plan, rulesConfig: rules, allCourses: plan.map((p) => p.course), ecTarget: deriveEcTarget(rules) };
    const repaired = repairSuggestions({ ...params, removes: codes.map((code) => ({ code })) });
    const reVerify = verifySuggestions({ ...params, adds: repaired.adds, removes: repaired.removes });
    return { unpaired: repaired.removes.filter((r) => !r.swapFor).map((r) => r.code), reVerify };
  };

  it.each([
    ["TUM", tum128],
    ["TU Delft", tud69],
  ])("repair never leaves PRQ unpaired when it strands DEP's prerequisite (%s)", (_label, fixture) => {
    const { unpaired, reVerify } = repairAll(fixture(), ["DEP", "PRQ"]);
    expect(unpaired).not.toContain("PRQ");
    expect(reVerify.invalidRemovals).toEqual([]);
  });

  it("repair never leaves a removal unpaired when it breaks a category minimum", () => {
    const plan = tumPlan([c("U6", 6, 1, "elective")]); // 126, supplementary at exactly 9
    const { unpaired, reVerify } = repairAll({ plan, rules: TUM }, ["E1"]);
    expect(unpaired).not.toContain("E1");
    expect(reVerify.invalidRemovals).toEqual([]);
  });
});

// A student-requested swap on a plan that is already valid (2026-09-25,
// tum-sandbox: "replace Aircraft Design Basics with …" at exactly 120 EC). The
// prompt now offers it; the verifier's verdict is unchanged — the swap passes
// findSwapBlockingFindings, a lone removal still does not.
describe("requested swap on a valid 120 EC TUM plan", () => {
  const TUM = tumConfig.rulesConfig;
  const c = (code, ec, q, category, tracks = []) => entry(course(code, ec, [q], { category, tracks }), q, category);
  const plan120 = () => [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("LRG0100", 5, 1, "mastermodule", ["GESAMT"]),
    c("G5", 5, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", 5, 2, "ergaenzungen"),
    c("E2", 4, 3, "ergaenzungen"),
  ];
  const replacement = course("MW1111", 5, [1], { category: "mastermodule", tracks: ["GESAMT"] });
  const verify = (adds, removes) => {
    const plan = plan120();
    return verifySuggestions({
      adds,
      removes,
      plan,
      rulesConfig: TUM,
      allCourses: [...plan.map((p) => p.course), replacement],
      ecTarget: deriveEcTarget(TUM),
    });
  };

  it("starts valid at exactly 120 EC", () => {
    const blocking = runValidation(plan120(), TUM).findings.filter((f) => f.blocking);
    expect(blocking).toEqual([]);
  });

  it("accepts a 5-for-5 swap and leaves the plan complete", () => {
    const result = verify([{ code: "MW1111" }], [{ code: "LRG0100", swapFor: "MW1111" }]);
    expect(result.invalidRemovals).toEqual([]);
    expect(result.suggestionOk).toBe(true);
    expect(result.planComplete).toBe(true);
    expect(result.band.sum).toBe(120);
  });

  it("still rejects the removal on its own, which drops the plan below the 120 EC minimum", () => {
    const result = verify([], [{ code: "LRG0100" }]);
    expect(result.suggestionOk).toBe(false);
    expect(result.invalidRemovals).toEqual([{ code: "LRG0100", reason: expect.stringContaining("below the minimum") }]);
  });
});

// 2026-09-25, tum-sandbox, the first live try of the requested swap above: the
// model paired LRG0100 with MW0258, a LAB course. That takes Master's modules
// (exactly 60) to 55, so the verifier refused it — and the response still
// carried the model's reasoning ("MW0258 is a suitable replacement …") with no
// swap card to go with it. Repair now tries a like-for-like replacement for a
// swap the student asked for, and reports every model swap it did not keep so
// the client can say so instead of the model.
describe("requested swap dropped for a category minimum (MW0258, a lab course)", () => {
  const TUM = tumConfig.rulesConfig;
  const c = (code, ec, q, category, tracks = []) => entry(course(code, ec, [q], { category, tracks }), q, category);
  const plan120 = () => [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("LRG0100", 5, 1, "mastermodule", ["GESAMT"]),
    c("G5", 5, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", 5, 2, "ergaenzungen"),
    c("E2", 4, 3, "ergaenzungen"),
  ];
  const lab = course("MW0258", 5, [1], { category: "hochschulpraktika" });
  const master = course("MW2152", 5, [1], { category: "mastermodule", tracks: ["GESAMT"] });
  const repairWith = (extraCourses, requestedSwapCodes = ["LRG0100"]) => {
    const plan = plan120();
    const params = {
      plan,
      rulesConfig: TUM,
      allCourses: [...plan.map((p) => p.course), ...extraCourses],
      ecTarget: deriveEcTarget(TUM),
    };
    const modelAnswer = {
      adds: [{ code: "MW0258", reason: "a lab with no prerequisite conflict" }],
      removes: [{ code: "LRG0100", reason: "replaced by MW0258, as you asked", swapFor: "MW0258" }],
    };
    // The request names Aircraft Design Basics, so the interest ranking puts
    // LRG0100 itself first (live, rankedTopUpPool is scored on the request
    // text) — and the solver's cheapest fix was to put it straight back.
    const rankedPool = [plan.find((p) => p.course.code === "LRG0100").course, ...extraCourses];
    const repaired = repairSuggestions({ ...params, ...modelAnswer, rankedPool, requestedSwapCodes });
    // agentRepair.js re-verifies exactly this shape (toOutputItems drops assignedQ).
    const strip = (items) => items.map(({ code, swapFor }) => (swapFor ? { code, swapFor } : { code }));
    const reVerify = verifySuggestions({
      ...params,
      adds: strip(repaired.adds),
      removes: strip(repaired.removes),
      moves: repaired.moves,
    });
    return { repaired, reVerify, first: verifySuggestions({ ...params, ...modelAnswer }) };
  };

  it("the model's pair is refused: it takes Master's modules below 60", () => {
    const { first } = repairWith([lab, master]);
    expect(first.suggestionOk).toBe(false);
    expect(first.invalidRemovals).toEqual([{ code: "LRG0100", reason: expect.stringContaining("category_low") }]);
  });

  it("repair swaps in a same-category replacement that passes the swap guard", () => {
    const { repaired, reVerify } = repairWith([lab, master]);
    expect(repaired.removes).toEqual([expect.objectContaining({ code: "LRG0100", swapFor: "MW2152" })]);
    expect(repaired.adds.map((a) => a.code)).toEqual(["MW2152"]);
    expect(reVerify.suggestionOk).toBe(true);
    expect(reVerify.planComplete).toBe(true);
    expect(repaired.droppedSwaps).toEqual([
      {
        code: "LRG0100",
        swapFor: "MW0258",
        replacement: "MW2152",
        removedAlone: false,
        broken: { type: "category_low", category: "mastermodule", label: "Master's modules", min: 60 },
      },
    ]);
  });

  it("the replacement carries none of the model's wording about the course it rejected", () => {
    const { repaired } = repairWith([lab, master]);
    expect(repaired.adds[0]).toMatchObject({ code: "MW2152", provenance: "auto" });
    expect(repaired.adds[0].reason).not.toContain("MW0258");
    expect(repaired.removes[0].reason).toBe("");
  });

  it("with no same-category course to offer, the swap is dropped and reported with no replacement", () => {
    const { repaired, reVerify } = repairWith([lab]);
    expect(repaired.removes.map((r) => r.code)).not.toContain("LRG0100");
    expect(reVerify.suggestionOk).toBe(true);
    expect(repaired.droppedSwaps).toEqual([
      {
        code: "LRG0100",
        swapFor: "MW0258",
        replacement: null,
        removedAlone: false,
        broken: { type: "category_low", category: "mastermodule", label: "Master's modules", min: 60 },
      },
    ]);
  });

  it("does not substitute for a swap the student did not ask for, but still reports it", () => {
    const { repaired } = repairWith([lab, master], []);
    expect(repaired.removes.map((r) => r.code)).not.toContain("LRG0100");
    expect(repaired.droppedSwaps).toEqual([expect.objectContaining({ code: "LRG0100", replacement: null })]);
  });
});

// PR #151 review: three reachable TUM shapes where the droppedSwaps report
// used to make the client say the wrong thing.
describe("droppedSwaps says only what is true", () => {
  const TUM = tumConfig.rulesConfig;
  const c = (code, ec, q, category, tracks = []) => entry(course(code, ec, [q], { category, tracks }), q, category);
  const plan120 = () => [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("LRG0100", 5, 1, "mastermodule", ["GESAMT"]),
    c("G5", 5, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", 5, 2, "ergaenzungen"),
    c("E2", 4, 3, "ergaenzungen"),
  ];
  const lab = course("MW0258", 5, [1], { category: "hochschulpraktika" });
  const repair = (plan, extra, adds, removes, requestedSwapCodes) =>
    repairSuggestions({
      plan,
      rulesConfig: TUM,
      allCourses: [...plan.map((p) => p.course), ...extra],
      ecTarget: deriveEcTarget(TUM),
      adds,
      removes,
      rankedPool: extra,
      requestedSwapCodes,
    });

  // Engineering Flexibilization (FLEX, track-less Master's modules) is capped
  // at 15 EC and carries min 0: reporting {min: 0} made the client say "would
  // take Engineering Flexibilization below 0 EC … ask for a course that counts
  // toward" it — the opposite advice.
  //
  // Since 2026-10-09 EC above a column's max do not count towards the column
  // total, so swapping a counting GESAMT module (LRG0100) for a 16th-20th Flex
  // EC now ALSO leaves the 60 EC master's total short — and that minimum is
  // the true, actionable reason reported. (The ceiling-only shape, no min, is
  // pinned client-side in applySuggestions.test.js.)
  it("a swap that only adds surplus Flex EC reports the master's total it leaves short", () => {
    const plan = plan120().map((p) =>
      p.course.code === "X"
        ? c("X", 10, 2, "mastermodule", [])
        : p.course.code === "A"
          ? c("A", 5, 1, "mastermodule", ["ANTRIEB"])
          : p
    );
    plan.push(c("FXA", 5, 1, "mastermodule", []));
    const flex = course("FLX", 5, [1], { category: "mastermodule", tracks: [] });
    const repaired = repair(plan, [flex], [{ code: "FLX" }], [{ code: "LRG0100", swapFor: "FLX" }], ["LRG0100"]);
    expect(repaired.droppedSwaps).toEqual([
      {
        code: "LRG0100",
        swapFor: "FLX",
        replacement: null,
        removedAlone: false,
        broken: { type: "column_total_low", min: 60 },
      },
    ]);
  });

  // Over-full plan: E3 can go on its own (124 → 120 EC), so its removal card
  // stays — the report must say so, not "try again".
  it("marks a removal that survives without a partner as removedAlone", () => {
    const plan = [...plan120(), c("E3", 4, 3, "ergaenzungen")];
    const repaired = repair(plan, [lab], [{ code: "MW0258" }], [{ code: "E3", swapFor: "MW0258" }], []);
    expect(repaired.removes).toEqual([expect.objectContaining({ code: "E3" })]);
    expect(repaired.removes[0].swapFor).toBeUndefined();
    expect(repaired.droppedSwaps).toEqual([
      expect.objectContaining({ code: "E3", swapFor: "MW0258", replacement: null, removedAlone: true }),
    ]);
  });

  // LRG0100 → lab and G5 → M1: pairing hands M1 to LRG0100, G5 stays. M1 is on
  // screen and G5 → M1 broke nothing, so there is nothing true to say about it.
  it("skips a swap whose partner is still offered", () => {
    const m1 = course("M1", 5, [1], { category: "mastermodule", tracks: ["GESAMT"] });
    const repaired = repair(
      plan120(),
      [lab, m1],
      [{ code: "MW0258" }, { code: "M1" }],
      [
        { code: "LRG0100", swapFor: "MW0258" },
        { code: "G5", swapFor: "M1" },
      ],
      ["LRG0100", "G5"]
    );
    expect(repaired.removes).toEqual([expect.objectContaining({ code: "LRG0100", swapFor: "M1" })]);
    expect(repaired.droppedSwaps.map((s) => s.code)).toEqual(["LRG0100"]);
  });
});

// "Suggest for me" shows 5 cards at a time (founder, 2026-09-27); the repair
// can return 15+ on a half-full plan.
describe("capSuggestionBatch", () => {
  const ai = (code) => ({ code, provenance: "ai" });
  const auto = (code) => ({ code, provenance: "auto" });
  // Spread over the four periods so no period overloads: the cap re-checks
  // every slot against the plan's room, so a fixture stacked into one period
  // would (rightly) keep nothing but the model's picks.
  const catalogue = [
    course("A1", 5, [1]),
    course("A2", 5, [2]),
    course("B1", 5, [3]),
    course("B2", 5, [4]),
    course("B3", 5, [2]),
    course("B4", 5, [4]),
    course("PRE", 5, [3]),
    course("POST", 5, [4], { prereqs: ["PRE"] }),
    course("OWNED", 5, [1]),
    course("NEEDS_OWNED", 5, [2], { prereqs: ["OWNED"] }),
    course("GONE", 5, [1]),
    course("NEEDS_GONE", 5, [3], { prereqs: ["GONE"] }),
    course("LONE", 5, [2]),
  ];
  const planned = (code, q) =>
    entry(
      catalogue.find((c) => c.code === code),
      q,
      "elective"
    );
  const plan = [planned("OWNED", 1), planned("GONE", 1), planned("LONE", 2)];
  const cap = (params) => capSuggestionBatch({ plan, allCourses: catalogue, limit: 5, ...params });

  it("leaves a batch at or under the limit untouched", () => {
    const adds = [ai("A1"), auto("B1")];
    const removes = [{ code: "GONE", swapFor: "A1" }];
    expect(cap({ adds, removes })).toEqual({ adds, removes, moves: [], cut: [] });
  });

  it("keeps the model's picks before the solver's top-up", () => {
    const result = cap({ adds: [auto("B1"), auto("B2"), auto("B3"), auto("B4"), ai("A1"), ai("A2")] });
    expect(result.adds.map((a) => a.code)).toEqual(["B1", "B2", "B3", "A1", "A2"]);
    expect(result.cut).toEqual(["B4"]);
  });

  it("pulls in a prerequisite the batch offers, and never keeps a course without it", () => {
    const result = cap({
      adds: [ai("POST"), auto("B1"), auto("B2"), auto("B3"), auto("B4"), auto("PRE")],
    });
    expect(result.adds.map((a) => a.code).sort()).toEqual(["B1", "B2", "B3", "POST", "PRE"]);

    const noRoom = cap({ adds: [auto("B1"), auto("B2"), auto("B3"), auto("B4"), ai("POST"), auto("PRE")], limit: 1 });
    expect(noRoom.adds.map((a) => a.code)).toEqual(["B1"]);
  });

  it("counts a prerequisite the student already has, unless this package removes it", () => {
    const adds = [ai("NEEDS_OWNED"), ai("NEEDS_GONE"), auto("B1"), auto("B2"), auto("B3"), auto("B4")];
    const result = cap({ adds, removes: [{ code: "GONE", swapFor: "NEEDS_OWNED" }] });
    expect(result.adds.map((a) => a.code)).toEqual(["NEEDS_OWNED", "B1", "B2", "B3", "B4"]);
  });

  it("drops a swap whose add was cut and keeps the one whose add stays", () => {
    const adds = [ai("A1"), auto("B1"), auto("B2"), auto("B3"), auto("B4"), auto("A2")];
    const removes = [
      { code: "OWNED", swapFor: "A2" },
      { code: "GONE", swapFor: "A1" },
    ];
    const result = cap({ adds, removes });
    expect(result.cut).toEqual(["A2"]);
    expect(result.removes.map((r) => r.code)).toEqual(["GONE"]);
  });
});

describe("capSuggestionBatch — slots go to the open rules", () => {
  it("fills the free slots with the top-ups that close an unmet minimum, not list order", () => {
    const rulesConfig = {
      minTotalEC: 30,
      maxTotalEC: 40,
      categoryMinimums: [{ category: "lab", label: "Lab courses", min: 10 }],
    };
    const catalogue = [
      course("Y1", 5, [1], { category: "free" }),
      course("Y2", 5, [2], { category: "free" }),
      course("Y3", 5, [3], { category: "free" }),
      course("L1", 5, [1], { category: "lab" }),
      course("L2", 5, [2], { category: "lab" }),
    ];
    const adds = ["Y1", "Y2", "Y3", "L1", "L2"].map((code, i) => ({
      code,
      provenance: "auto",
      assignedQ: (i % 3) + 1,
    }));
    const result = capSuggestionBatch({
      adds,
      plan: [],
      allCourses: catalogue,
      rulesConfig,
      ecTarget: { min: 30, max: 40 },
      limit: 2,
    });
    expect(result.adds.map((a) => a.code)).toEqual(["L1", "L2"]);
    expect(result.cut).toEqual(["Y1", "Y2", "Y3"]);
  });
});
