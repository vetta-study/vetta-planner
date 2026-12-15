// Tests for ecTotals.js (moved from validation.test.js).
import { describe, expect, it } from "vitest";
import { COURSES as tudelftCourses } from "../data/courses.js";
import {
  adviceMaxOf,
  categoryEcTotal,
  getConflicts,
  isEligibleForStudent,
  moduleColumnEcTotal,
  orderingIsSchedulable,
  restoredDisplayType,
  restoredEntryFlags,
  totEcQ,
} from "./ecTotals.js";
import { computeEcTarget, computePlanConstraints } from "./planConstraints.js";
import { runValidation } from "./validation.js";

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

describe("isEligibleForStudent", () => {
  const elNoArrays = { code: "E0", type: "elective" };
  const elEmptyArrays = { code: "E1", type: "elective", tracks: [], profiles: [] };
  const elTrackSP = { code: "E2", type: "elective", tracks: ["SP"], profiles: [] };
  const elSpSe = { code: "E3", type: "elective", tracks: ["SP"], profiles: ["SE"] };
  const elProfileSE = { code: "E4", type: "elective", tracks: [], profiles: ["SE"] };

  it("null course is ineligible", () => {
    expect(isEligibleForStudent(null, { trackCode: "ASM", profileCode: "MM" })).toBe(false);
  });

  it("course with no tracks/profiles arrays is eligible for anyone", () => {
    expect(isEligibleForStudent(elNoArrays, { trackCode: "ASM", profileCode: "MM" })).toBe(true);
  });

  it("course with empty tracks/profiles arrays is eligible for anyone", () => {
    expect(isEligibleForStudent(elEmptyArrays, { trackCode: "ASM", profileCode: "MM" })).toBe(true);
  });

  it("wrong track is ineligible", () => {
    expect(isEligibleForStudent(elTrackSP, { trackCode: "ASM", profileCode: "MM" })).toBe(false);
  });

  it("right track is eligible", () => {
    expect(isEligibleForStudent(elTrackSP, { trackCode: "SP", profileCode: "MM" })).toBe(true);
  });

  it("right track but wrong profile is ineligible", () => {
    expect(isEligibleForStudent(elSpSe, { trackCode: "SP", profileCode: "MM" })).toBe(false);
  });

  it("right track and right profile is eligible", () => {
    expect(isEligibleForStudent(elSpSe, { trackCode: "SP", profileCode: "SE" })).toBe(true);
  });

  it("enforceTracks:false skips the track gate but keeps the profile gate", () => {
    expect(isEligibleForStudent(elTrackSP, { trackCode: "ASM", enforceTracks: false })).toBe(true);
    expect(isEligibleForStudent(elSpSe, { trackCode: "ASM", profileCode: "MM", enforceTracks: false })).toBe(false);
    expect(isEligibleForStudent(elSpSe, { trackCode: "ASM", profileCode: "SE", enforceTracks: false })).toBe(true);
  });

  it("null trackCode skips the track gate", () => {
    expect(isEligibleForStudent(elTrackSP, { trackCode: null, profileCode: "MM" })).toBe(true);
  });

  it("null profileCode skips the profile gate", () => {
    expect(isEligibleForStudent(elProfileSE, { trackCode: "ASM", profileCode: null })).toBe(true);
  });

  it("defaults (no options) treat any restricted course as open", () => {
    expect(isEligibleForStudent(elSpSe)).toBe(true);
  });
});

describe("totEcQ — span > 1 (ENG-002 regression)", () => {
  it("span-1 course contributes full EC to its quarter", () => {
    const c = makeCourse("X", 10, [1], { span: 1 });
    const plan = [entry(c, 1)];
    expect(totEcQ(plan, 1)).toBe(10);
    expect(totEcQ(plan, 2)).toBe(0);
    expect(totEcQ(plan, 3)).toBe(0);
    expect(totEcQ(plan, 4)).toBe(0);
  });

  it("span-2 course splits EC across two quarters — never double-counts", () => {
    const c = makeCourse("SPAN2", 10, [1, 2], { span: 2 });
    const plan = [entry(c, 1)]; // assignedQ=1 → occupies Q1+Q2
    expect(totEcQ(plan, 1)).toBe(5);
    expect(totEcQ(plan, 2)).toBe(5);
    expect(totEcQ(plan, 3)).toBe(0);
    expect(totEcQ(plan, 4)).toBe(0);
    // Crucial regression: Q1 must not show 10 (the full EC)
    expect(totEcQ(plan, 1)).not.toBe(10);
    expect(totEcQ(plan, 2)).not.toBe(10);
  });

  it("span-4 course splits EC evenly across all four quarters", () => {
    const c = makeCourse("SPAN4", 20, [1, 2, 3, 4], { span: 4 });
    const plan = [entry(c, 1)];
    expect(totEcQ(plan, 1)).toBe(5);
    expect(totEcQ(plan, 2)).toBe(5);
    expect(totEcQ(plan, 3)).toBe(5);
    expect(totEcQ(plan, 4)).toBe(5);
  });

  it("course without a quarters array still counts its EC (quarters is placement legality, not EC)", () => {
    // Was 0 under the old ecInQ guard; see ecInQuarter.test.js (cleanup decision 3).
    const c = { code: "BARE", name: "Bare", ec: 10, span: 1 }; // no .quarters
    const plan = [entry(c, 1)];
    expect(totEcQ(plan, 1)).toBe(10);
  });

  it("two span-1 courses in the same quarter sum correctly", () => {
    const plan = [entry(makeCourse("A", 6, [1]), 1), entry(makeCourse("B", 4, [1]), 1)];
    expect(totEcQ(plan, 1)).toBe(10);
    expect(totEcQ(plan, 2)).toBe(0);
  });

  it("empty plan returns 0 for every quarter", () => {
    for (const q of [1, 2, 3, 4]) expect(totEcQ([], q)).toBe(0);
  });
});

// ── computePlanConstraints ────────────────────────────────────────────────────

describe("categoryEcTotal", () => {
  it("sums EC only for courses matching the given category", () => {
    const plan = [
      entry(makeCourse("M1", 5, [1], { category: "mastermodule" }), 1),
      entry(makeCourse("M2", 5, [2], { category: "mastermodule" }), 2),
      entry(makeCourse("E1", 3, [1], { category: "ergaenzungen" }), 1),
    ];
    expect(categoryEcTotal(plan, "mastermodule")).toBe(10);
    expect(categoryEcTotal(plan, "ergaenzungen")).toBe(3);
    expect(categoryEcTotal(plan, "thesis")).toBe(0);
  });

  // multi-semester-structure-plan.md §4: a span course placed beyond Q4 (only
  // reachable at periodCount > 4) used to be silently undercounted because the
  // per-quarter loop stopped at a hardcoded 4.
  it("counts a span-2 course's EC once and in full when its placement is beyond Q4 (n=8)", () => {
    const plan = [entry(makeCourse("SPANCAT", 10, [3], { span: 2, category: "mastermodule" }), 7)];
    // Default periodCount=4 still stops at Q4 — this course occupies Q7-Q8
    // only, so the (unfixed, pre-generalization) default basis sees none of it.
    expect(categoryEcTotal(plan, "mastermodule")).toBe(0);
    // periodCount=8 covers Q7+Q8, capturing the full 10 EC (5 per period),
    // matching ecInQuarter's own per-period split exactly once, not double-counted.
    expect(categoryEcTotal(plan, "mastermodule", [], 8)).toBe(10);
  });
});

describe("moduleColumnEcTotal", () => {
  it("sums only the EC of courses mapped to the given column", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1), entry(mmCourse("B", 5, ["ANTRIEB"]), 1)];
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS)).toBe(5);
    expect(moduleColumnEcTotal(plan, "ANTRIEB", MODULE_COLUMNS)).toBe(5);
    expect(moduleColumnEcTotal(plan, "STUDSPEZ", MODULE_COLUMNS)).toBe(0);
  });

  it("routes untracked mastermodule courses to the track:null column (pillar 7)", () => {
    const plan = [entry(mmCourse("C", 5, []), 1)];
    expect(moduleColumnEcTotal(plan, "FLEX", MODULE_COLUMNS)).toBe(5);
  });

  it("ignores non-mastermodule courses even if they carry a matching track", () => {
    const other = { ...mmCourse("D", 5, ["GESAMT"]), category: "ergaenzungen" };
    const plan = [entry(other, 1)];
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS)).toBe(0);
  });

  it("counts a span-2 course's EC once and in full when its placement is beyond Q4 (n=8), same fix as categoryEcTotal", () => {
    const plan = [entry({ ...mmCourse("SPANCOL", 10, ["GESAMT"]), span: 2 }, 7)];
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS)).toBe(0);
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS, [], 8)).toBe(10);
  });
});

// getConflicts's `missing: string[]` prose strings are consumed directly by
// orderingViolations' /scheduled earlier/i regex (validation.js) and by
// buildFixPrompt — this suite pins them byte-identical while covering the
// new structured `unmet` field that names which course is responsible,
// added to fix the ambiguous "MW0050 MW0006 (missing from plan)" banner
// (a student couldn't tell which code was the culprit vs. the requirement).
describe("getConflicts — structured `unmet` field", () => {
  it("missing-from-plan: unmet identifies the dependent course and the missing requirement", () => {
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 1)];
    const conflicts = getConflicts(plan);
    expect(conflicts).toEqual([
      {
        code: "DEP",
        name: dependent.name,
        missing: ["BASE (missing from plan)"],
        unmet: [{ req: "BASE", reason: "missing" }],
      },
    ]);
  });

  it("ordering: unmet reports reason 'ordering' when the prereq is scheduled too late", () => {
    // Both run in Q1 and Q2, so the student could have sequenced them —
    // satisfiable: true.
    const base = makeCourse("BASE", 5, [1, 2]);
    const dependent = { ...makeCourse("DEP", 5, [1, 2]), prereqs: ["BASE"] };
    const plan = [entry(base, 2), entry(dependent, 1)];
    const conflicts = getConflicts(plan);
    expect(conflicts).toEqual([
      {
        code: "DEP",
        name: dependent.name,
        missing: ["BASE (must be scheduled earlier)"],
        unmet: [{ req: "BASE", reason: "ordering", satisfiable: true, remediable: true }],
      },
    ]);
  });

  it("ordering: satisfiable is false when the catalogue only ever offers the prereq later", () => {
    // The real TU Delft shape: AE4870A Rocket Motion runs Q3 and is a
    // prerequisite of AE4870B Re-Entry Systems, which runs Q2. Both periods
    // are correct per TU Delft, so no arrangement satisfies the edge.
    // Electives though, so the student's remedy is substitution, not
    // re-sequencing — still remediable.
    const base = makeCourse("BASE", 5, [3]);
    const dependent = { ...makeCourse("DEP", 5, [2]), prereqs: ["BASE"] };
    const conflicts = getConflicts([entry(base, 3), entry(dependent, 2)]);
    expect(conflicts[0].unmet).toEqual([{ req: "BASE", reason: "ordering", satisfiable: false, remediable: true }]);
  });

  it("ordering: remediable is false only when the pair is ALSO both-compulsory", () => {
    // Neither remedy exists: the catalogue never sequences them, and neither
    // course can be dropped.
    const base = makeCourse("BASE", 5, [3], { type: "profile" });
    const dependent = makeCourse("DEP", 5, [2], { prereqs: ["BASE"], type: "profile" });
    const conflicts = getConflicts([entry(base, 3), entry(dependent, 2)]);
    expect(conflicts[0].unmet).toEqual([{ req: "BASE", reason: "ordering", satisfiable: false, remediable: false }]);
  });

  it("ordering: one compulsory + one elective stays remediable — drop the elective", () => {
    const base = makeCourse("BASE", 5, [3], { type: "core" });
    const dependent = makeCourse("DEP", 5, [2], { prereqs: ["BASE"] });
    const conflicts = getConflicts([entry(base, 3), entry(dependent, 2)]);
    expect(conflicts[0].unmet[0].remediable).toBe(true);
  });

  it("ordering: unknown periods fail safe — satisfiable, so the violation still counts", () => {
    const base = { ...makeCourse("BASE", 5, [], { type: "profile" }), quarters: [] };
    const dependent = makeCourse("DEP", 5, [2], { prereqs: ["BASE"], type: "profile" });
    const conflicts = getConflicts([entry(base, 3), entry(dependent, 2)]);
    expect(conflicts[0].unmet[0]).toMatchObject({ satisfiable: true, remediable: true });
  });

  it("a completed prereq clears unmet the same way it clears missing", () => {
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 1)];
    const conflicts = getConflicts(plan, new Set(["BASE"]));
    expect(conflicts).toEqual([]);
  });

  it("propagates into the `prerequisite` finding's items", () => {
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 1)];
    const rules = { minTotalEC: 0, maxTotalEC: 999 };
    const result = runValidation(plan, rules);
    const finding = result.findings.find((f) => f.type === "prerequisite");
    expect(finding.items[0].unmet).toEqual([{ req: "BASE", reason: "missing" }]);
  });
});

describe("adviceMaxOf — the ceiling the AI plans to, below the one the gate enforces", () => {
  it("falls back to the hard maximum when no advice value is set", () => {
    expect(adviceMaxOf({ maxTotalEC: 65 })).toBe(65);
    expect(adviceMaxOf({ maxTotalEC: 120, maxTotalECHard: 124 })).toBe(124);
  });

  it("uses the advice value when it is below the hard maximum", () => {
    expect(adviceMaxOf({ maxTotalEC: 120, maxTotalECHard: 124, maxTotalECAdvice: 122 })).toBe(122);
  });

  it("never advises above the hard maximum, however the config is written", () => {
    expect(adviceMaxOf({ maxTotalEC: 120, maxTotalECHard: 124, maxTotalECAdvice: 130 })).toBe(124);
  });

  it("caps computeEcTarget's band at the advice ceiling, not the hard one", () => {
    const plan = [entry(makeCourse("A", 118, [1]), 1)];
    const rules = { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124, maxTotalECAdvice: 122 };
    const hc = computePlanConstraints(plan, rules, []);
    expect(hc.targetTotal.adviceMax).toBe(122);
    // 118 EC planned: 6 EC of headroom to the hard cap, 4 to the advised one.
    expect(computeEcTarget(hc).max).toBe(4);
  });
});

// The old implementation, kept ONLY as the oracle for the equivalence tests
// below. It is span-blind and hard-wired to a 4-period plan, so it is a valid
// oracle ONLY for span-1 courses at n = 4 — the cases where the rewrite claims
// byte-identical behaviour at offset 0. Outside that box the new function
// deliberately disagrees (39 of 144 offering-pattern pairs at n = 8, and both
// directions once span > 1); those cases are pinned separately below rather
// than measured against an oracle that cannot express them.
function legacyOrderingIsSchedulable(reqCourse, depCourse) {
  const reqQs = reqCourse?.quarters || [];
  const depQs = depCourse?.quarters || [];
  if (reqQs.length === 0 || depQs.length === 0) return true;
  return Math.min(...reqQs) < Math.max(...depQs);
}

describe("orderingIsSchedulable", () => {
  it("matches the previous implementation at offset 0 for every real prerequisite pair", () => {
    const byCode = new Map(tudelftCourses.map((c) => [c.code, c]));
    let pairs = 0;
    for (const dep of tudelftCourses) {
      for (const reqCode of dep.prereqs || []) {
        const req = byCode.get(reqCode);
        if (!req) continue;
        pairs += 1;
        expect(orderingIsSchedulable(req, dep, 4, 0)).toBe(legacyOrderingIsSchedulable(req, dep));
      }
    }
    expect(pairs).toBeGreaterThan(0);
  });

  it("matches the previous implementation at offset 0 for every offering-pattern pair", () => {
    const patterns = [[1], [2], [3], [4], [1, 2], [1, 3], [1, 4], [2, 3], [2, 4], [3, 4], [1, 2, 3, 4], [1, 3, 4]];
    for (const a of patterns) {
      for (const b of patterns) {
        const req = { quarters: a };
        const dep = { quarters: b };
        expect(orderingIsSchedulable(req, dep, 4, 0)).toBe(legacyOrderingIsSchedulable(req, dep));
      }
    }
  });

  // The regression the shift uncovers (spec §5): prerequisite in Q3 (February),
  // dependent in Q1 (September). An autumn student cannot sequence them; a
  // spring student reaches February first, so they can.
  it("flips for a spring student when the prerequisite runs in a later calendar slot", () => {
    const req = { quarters: [3] };
    const dep = { quarters: [1] };
    expect(orderingIsSchedulable(req, dep, 4, 0)).toBe(false);
    expect(orderingIsSchedulable(req, dep, 4, 2)).toBe(true);
  });

  // "At any offset" means offset 0 too. The offset-2 cases below pass even
  // when the fail-safe is broken, because a spring student can sequence
  // Q1 dependents anyway — so offset 0 is the case that actually pins it.
  // A prerequisite with MISSING `quarters` in front of a dependent offered
  // only in Q1 returned `false` (a phantom conflict) until this was fixed:
  // `allowedPeriods` reads a missing `quarters` as OPEN, so the comparison
  // ran against an invented full range instead of failing safe.
  it.each([0, 1, 2, 3])("still fails SAFE on missing or empty offerings at offset %i", (offset) => {
    expect(orderingIsSchedulable({}, { quarters: [1] }, 4, offset)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [] }, { quarters: [1] }, 4, offset)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [] }, 4, offset)).toBe(true);
    expect(orderingIsSchedulable({}, {}, 4, offset)).toBe(true);
    expect(orderingIsSchedulable(undefined, { quarters: [1] }, 4, offset)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [1] }, undefined, 4, offset)).toBe(true);
  });

  // The equivalence oracles above only feed courses that HAVE offerings, so
  // they cannot see the missing/empty shapes. This closes that gap against the
  // same oracle.
  it("matches the previous implementation at offset 0 for unknown-offering pairs", () => {
    const shapes = [undefined, {}, { quarters: [] }, { quarters: [1] }, { quarters: [3] }, { quarters: [1, 4] }];
    for (const req of shapes) {
      for (const dep of shapes) {
        expect(orderingIsSchedulable(req, dep, 4, 0)).toBe(legacyOrderingIsSchedulable(req, dep));
      }
    }
  });

  it("defaults to a 4-period autumn plan when n and offset are omitted", () => {
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [3] })).toBe(true);
    expect(orderingIsSchedulable({ quarters: [3] }, { quarters: [1] })).toBe(false);
  });

  // ── Outside the oracle's box ────────────────────────────────────────────
  // Everything above pins span 1 at n = 4. The cases below are where the
  // rewrite changed the answer at offset 0 — i.e. for students who exist
  // today, not only spring students — and had no coverage at all.

  it("accounts for span when deciding whether a pair can be sequenced", () => {
    // The prerequisite has no legal start at all (slot 4, span 2, n = 4), so
    // the pair is unknowable rather than unschedulable — fail SAFE.
    expect(orderingIsSchedulable({ quarters: [4], span: 2 }, { quarters: [1, 2] }, 4, 0)).toBe(true);

    // The dependent's slot-4 offering is unusable at n = 4 (span 2 would run
    // into period 5), so its only legal period is 1 — the same period as the
    // prerequisite's. Genuinely unschedulable, where the raw-slot comparison
    // saw slot 4 and called it fine.
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [1, 4], span: 2 }, 4, 0)).toBe(false);

    // Same dependent, one more period to land in: now legal.
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [1, 4], span: 2 }, 5, 0)).toBe(true);

    // span 1 must be untouched by any of this.
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [1, 4], span: 1 }, 4, 0)).toBe(true);
  });

  it("lets a later slot precede an earlier one once the cycle repeats", () => {
    expect(orderingIsSchedulable({ quarters: [3] }, { quarters: [1] }, 4, 0)).toBe(false);
    expect(orderingIsSchedulable({ quarters: [3] }, { quarters: [1] }, 8, 0)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [4] }, { quarters: [2] }, 8, 0)).toBe(true);
    // Two full cycles make EVERY span-1 pair sequenceable, including a course
    // in front of itself: any slot's first period is <= 4 and its last is >= 5.
    // At n = 5 the second cycle is incomplete and the old answers return.
    expect(orderingIsSchedulable({ quarters: [1] }, { quarters: [1] }, 8, 0)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [3] }, { quarters: [1] }, 5, 0)).toBe(true);
    expect(orderingIsSchedulable({ quarters: [4] }, { quarters: [3] }, 5, 0)).toBe(false);
  });

  it("keeps the multi-semester answer stable across the whole pattern set", () => {
    const patterns = [[1], [2], [3], [4], [1, 2], [1, 3], [1, 4], [2, 3], [2, 4], [3, 4], [1, 2, 3, 4], [1, 3, 4]];
    let divergences = 0;
    for (const a of patterns) {
      for (const b of patterns) {
        const now = orderingIsSchedulable({ quarters: a }, { quarters: b }, 8, 0);
        if (now !== legacyOrderingIsSchedulable({ quarters: a }, { quarters: b })) divergences += 1;
        // Every divergence is in the permissive direction — the repeat can only
        // ENABLE a sequence, never forbid one the single cycle allowed.
        expect(now).toBe(true);
      }
    }
    expect(divergences).toBe(39);
  });
});

describe("restoredEntryFlags / restoredDisplayType (saved-entry restore rule)", () => {
  const core = { type: "core", tracks: ["A"] };
  const prof = { type: "profile", tracks: ["A"], profiles: ["P"] };
  const elec = { type: "elective", tracks: [] };

  it("a course compulsory for the plan's track/profile takes its catalogue type", () => {
    expect(restoredEntryFlags(core, "elective", "A", "")).toEqual({ displayType: "core", compulsory: true });
    expect(restoredEntryFlags(prof, undefined, "A", "P")).toEqual({ displayType: "profile", compulsory: true });
  });

  it("a stale saved core/profile on a course no longer compulsory falls back to elective", () => {
    expect(restoredEntryFlags(core, "core", "B", "")).toEqual({ displayType: "elective", compulsory: false });
    expect(restoredDisplayType(prof, "profile", "A", "Q")).toBe("elective");
  });

  it("any other saved label stands; a missing one becomes elective", () => {
    expect(restoredDisplayType(elec, "thesis", "A", "")).toBe("thesis");
    expect(restoredDisplayType(elec, "custom", "A", "")).toBe("custom");
    expect(restoredDisplayType(elec, null, "A", "")).toBe("elective");
  });
});
