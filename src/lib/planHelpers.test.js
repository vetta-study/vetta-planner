// Regression tests for planHelpers.js pure exports.
// Covers two gaps from TODOS.md:
//   - selectActivePlan (ENG-001: share uses active variant, not always planA)
//   - hasLocalElectives (ENG-005: don't overwrite electives on sign-in)
//
// Run with: npx vitest run src/lib/planHelpers.test.js

import { describe, expect, it } from "vitest";
import {
  buildCourseByCode,
  diffPlans,
  ecBuckets,
  ecRangeLabel,
  ecSummaryData,
  hasLocalElectives,
  isPastWizard,
  mkCompulsoryEntry,
  mkPlanEntry,
  pickBalancedQuarter,
  quartersForYear,
  remapPlanCourses,
  selectActivePlan,
  yearForQuarter,
} from "./planHelpers.js";
import { allowedPeriods } from "./planStructure.js";

// ── selectActivePlan (ENG-001 regression) ────────────────────────────────────

describe("selectActivePlan — ENG-001: share must use the active variant", () => {
  const planA = [{ course: { code: "A1" }, assignedQ: 1, compulsory: true }];
  const planB = [{ course: { code: "B1" }, assignedQ: 2, compulsory: false }];

  it("returns planA when activePlan is 'A'", () => {
    expect(selectActivePlan("A", planA, planB)).toBe(planA);
  });

  it("returns planB when activePlan is 'B' and planB exists", () => {
    expect(selectActivePlan("B", planA, planB)).toBe(planB);
  });

  it("falls back to planA when activePlan is 'B' but planB is null", () => {
    expect(selectActivePlan("B", planA, null)).toBe(planA);
  });

  it("falls back to planA when activePlan is 'B' but planB is undefined", () => {
    expect(selectActivePlan("B", planA, undefined)).toBe(planA);
  });

  it("returns empty array when activePlan is 'B' and planB is [] (empty array is truthy)", () => {
    // An empty array is truthy in JS, so [] qualifies as "planB exists" — the function
    // returns it rather than falling back to planA. This mirrors the original inline expression.
    const result = selectActivePlan("B", planA, []);
    expect(result).toEqual([]);
  });

  it("returns planA when activePlan is any other value", () => {
    expect(selectActivePlan("C", planA, planB)).toBe(planA);
    expect(selectActivePlan("", planA, planB)).toBe(planA);
    expect(selectActivePlan(null, planA, planB)).toBe(planA);
  });
});

// ── isPastWizard (featureFlags.resumeAtPlanner) ──────────────────────────────

describe("isPastWizard — one answer for both arrival paths", () => {
  const compulsoryOnly = [{ course: { code: "M1" }, assignedQ: 1, compulsory: true }];
  const withElective = [
    { course: { code: "M1" }, assignedQ: 1, compulsory: true },
    { course: { code: "E1" }, assignedQ: 2, compulsory: false },
  ];

  it("is true on a saved elective even when aboutDone was never set", () => {
    // The reported TUM session: aboutDone:false with 20 electives, because
    // walking back to "About You" without pressing Continue never sets it.
    // This is the case the landing CTA used to get wrong.
    expect(isPastWizard(withElective, false)).toBe(true);
  });

  it("is true on aboutDone even with nothing but pre-filled compulsory courses", () => {
    expect(isPastWizard(compulsoryOnly, true)).toBe(true);
  });

  it("is false for a student who has neither", () => {
    expect(isPastWizard(compulsoryOnly, false)).toBe(false);
  });

  it("treats a missing plan and a non-boolean aboutDone as not past the wizard", () => {
    expect(isPastWizard(null, undefined)).toBe(false);
    expect(isPastWizard([], "yes")).toBe(false);
  });
});

// ── hasLocalElectives (ENG-005 regression) ───────────────────────────────────

describe("hasLocalElectives — ENG-005: hydration guard", () => {
  it("returns false for an empty array", () => {
    expect(hasLocalElectives([])).toBe(false);
  });

  it("returns false when all entries are compulsory", () => {
    const plan = [
      { course: { code: "M1" }, assignedQ: 1, compulsory: true },
      { course: { code: "M2" }, assignedQ: 2, compulsory: true },
    ];
    expect(hasLocalElectives(plan)).toBe(false);
  });

  it("returns true when at least one entry is not compulsory", () => {
    const plan = [
      { course: { code: "M1" }, assignedQ: 1, compulsory: true },
      { course: { code: "E1" }, assignedQ: 2, compulsory: false },
    ];
    expect(hasLocalElectives(plan)).toBe(true);
  });

  it("returns true when all entries are electives (none compulsory)", () => {
    const plan = [
      { course: { code: "E1" }, assignedQ: 1, compulsory: false },
      { course: { code: "E2" }, assignedQ: 2, compulsory: false },
    ];
    expect(hasLocalElectives(plan)).toBe(true);
  });

  it("returns false for null", () => {
    expect(hasLocalElectives(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(hasLocalElectives(undefined)).toBe(false);
  });

  it("returns false for a non-array value", () => {
    expect(hasLocalElectives("not-an-array")).toBe(false);
    expect(hasLocalElectives(42)).toBe(false);
  });
});

// ── mkPlanEntry ───────────────────────────────────────────────────────────

describe("mkPlanEntry — displayType classification", () => {
  it("classifies ppd category", () => {
    const c = { code: "P1", category: "ppd", quarters: [1] };
    expect(mkPlanEntry(c).displayType).toBe("ppd");
  });

  it("classifies custom category", () => {
    const c = { code: "C1", category: "custom", quarters: [2] };
    expect(mkPlanEntry(c).displayType).toBe("custom");
  });

  it("classifies me category", () => {
    const c = { code: "M1", category: "me", quarters: [1] };
    expect(mkPlanEntry(c).displayType).toBe("me");
  });

  it("classifies anything else as elective", () => {
    const c = { code: "E1", category: "core", quarters: [1] };
    expect(mkPlanEntry(c).displayType).toBe("elective");
  });

  it("returns compulsory:false and the course reference", () => {
    const c = { code: "E1", category: "core", quarters: [1] };
    const entry = mkPlanEntry(c);
    expect(entry.compulsory).toBe(false);
    expect(entry.course).toBe(c);
  });
});

describe("mkPlanEntry — default quarter placement", () => {
  it("defaults to the course's first listed quarter", () => {
    const c = { code: "E1", category: "core", quarters: [2, 4] };
    expect(mkPlanEntry(c).assignedQ).toBe(2);
  });

  it("does not override to Q3 when preferQ3 is unset", () => {
    const c = { code: "E1", category: "core", quarters: [1, 3] };
    expect(mkPlanEntry(c, { isTUM: true }).assignedQ).toBe(1);
  });

  it("does not override to Q3 when isTUM is false, even with preferQ3", () => {
    const c = { code: "E1", category: "core", quarters: [1, 3] };
    expect(mkPlanEntry(c, { preferQ3: true }).assignedQ).toBe(1);
  });

  it("TUM Year-2 WS elective (quarters incl. 3) defaults to Sem 3 (Q3) with preferQ3", () => {
    const c = { code: "WS1", category: "core", quarters: [1, 3] };
    expect(mkPlanEntry(c, { isTUM: true, preferQ3: true }).assignedQ).toBe(3);
  });

  it("TUM Year-2 SS elective (no Q3) keeps its default quarter with preferQ3", () => {
    const c = { code: "SS1", category: "core", quarters: [2, 4] };
    expect(mkPlanEntry(c, { isTUM: true, preferQ3: true }).assignedQ).toBe(2);
  });

  it("handles null opts gracefully", () => {
    const c = { code: "E1", category: "core", quarters: [1] };
    expect(mkPlanEntry(c, null).assignedQ).toBe(1);
  });

  it("targetQ places the course in the requested quarter when offered", () => {
    const c = { code: "E1", category: "core", quarters: [1, 3] };
    expect(mkPlanEntry(c, { targetQ: 3 }).assignedQ).toBe(3);
  });

  it("targetQ wins over preferQ3", () => {
    const c = { code: "WS1", category: "core", quarters: [1, 3] };
    expect(mkPlanEntry(c, { isTUM: true, preferQ3: true, targetQ: 1 }).assignedQ).toBe(1);
  });

  it("falls back to default placement when targetQ is not an offered quarter", () => {
    const c = { code: "E1", category: "core", quarters: [2, 4] };
    expect(mkPlanEntry(c, { targetQ: 1 }).assignedQ).toBe(2);
  });

  it("ignores a falsy targetQ (0/undefined)", () => {
    const c = { code: "E1", category: "core", quarters: [2, 4] };
    expect(mkPlanEntry(c, { targetQ: 0 }).assignedQ).toBe(2);
  });
});

// ── quartersForYear ───────────────────────────────────────────────────────

describe("quartersForYear — Configure/Compare year-tab quarter mapping", () => {
  it("non-TUM always returns all four quarters regardless of yv", () => {
    expect(quartersForYear(false, 1)).toEqual([1, 2, 3, 4]);
    expect(quartersForYear(false, 2)).toEqual([1, 2, 3, 4]);
  });

  it("TUM Year 1 returns [1,2]", () => {
    expect(quartersForYear(true, 1)).toEqual([1, 2]);
  });

  it("TUM Year 2 returns [3,4]", () => {
    expect(quartersForYear(true, 2)).toEqual([3, 4]);
  });
});

// ── quartersForYear/yearForQuarter — periodsPerYear/periodCount generalization
// (multi-semester-structure-plan.md §4) ─────────────────────────────────────

describe("quartersForYear — periodsPerYear/periodCount generalization", () => {
  it("non-TUM with an explicit periodCount returns 1..periodCount", () => {
    expect(quartersForYear(false, 1, undefined, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("TUM with an explicit periodsPerYear=2 (n=8 plan) shows 4 year tabs", () => {
    expect(quartersForYear(true, 1, 2)).toEqual([1, 2]);
    expect(quartersForYear(true, 2, 2)).toEqual([3, 4]);
    expect(quartersForYear(true, 3, 2)).toEqual([5, 6]);
    expect(quartersForYear(true, 4, 2)).toEqual([7, 8]);
  });

  it("a non-2 periodsPerYear (TU Delft's own 4-per-year cadence) still works", () => {
    expect(quartersForYear(true, 1, 4)).toEqual([1, 2, 3, 4]);
    expect(quartersForYear(true, 2, 4)).toEqual([5, 6, 7, 8]);
  });

  // F11 — an odd periodCount must truncate the last year's row instead of
  // rendering a phantom period (n=5 used to show a Sem 6 card in grid + PDF).
  it("TUM with an odd periodCount=5 truncates the last year to [5], not [5,6]", () => {
    expect(quartersForYear(true, 3, 2, 5)).toEqual([5]);
    expect(quartersForYear(true, 2, 2, 5)).toEqual([3, 4]);
    expect(quartersForYear(true, 1, 2, 5)).toEqual([1, 2]);
  });

  it("TUM with an explicit periodCount=4 is unchanged (flag-off call sites)", () => {
    expect(quartersForYear(true, 1, 2, 4)).toEqual([1, 2]);
    expect(quartersForYear(true, 2, 2, 4)).toEqual([3, 4]);
  });

  it("TUM with periodCount omitted keeps the full periodsPerYear row (Configure/Compare overlays)", () => {
    expect(quartersForYear(true, 3, 2)).toEqual([5, 6]);
  });
});

describe("yearForQuarter — periodsPerYear generalization", () => {
  it("TUM with periodsPerYear=2 maps semesters 5-8 to years 3-4", () => {
    expect(yearForQuarter(true, 5, 2)).toBe(3);
    expect(yearForQuarter(true, 6, 2)).toBe(3);
    expect(yearForQuarter(true, 7, 2)).toBe(4);
    expect(yearForQuarter(true, 8, 2)).toBe(4);
  });

  it("round-trips with quartersForYear at periodsPerYear=2 for years 1-4", () => {
    [1, 2, 3, 4].forEach((yv) => {
      quartersForYear(true, yv, 2).forEach((q) => {
        expect(yearForQuarter(true, q, 2)).toBe(yv);
      });
    });
  });
});

// ── yearForQuarter (inverse of quartersForYear) ──────────────────────────────
// Powers the prereq-conflict "click a code to jump to its card" flow: given
// the offending course's assignedQ, which year tab must be selected first.

describe("yearForQuarter — inverse of quartersForYear", () => {
  it("non-TUM always maps to year 1, for every quarter", () => {
    expect(yearForQuarter(false, 1)).toBe(1);
    expect(yearForQuarter(false, 3)).toBe(1);
  });

  it("TUM Q1/Q2 map to year 1", () => {
    expect(yearForQuarter(true, 1)).toBe(1);
    expect(yearForQuarter(true, 2)).toBe(1);
  });

  it("TUM Q3/Q4 map to year 2", () => {
    expect(yearForQuarter(true, 3)).toBe(2);
    expect(yearForQuarter(true, 4)).toBe(2);
  });

  it("round-trips with quartersForYear for both TUM years", () => {
    [1, 2].forEach((yv) => {
      quartersForYear(true, yv).forEach((q) => {
        expect(yearForQuarter(true, q)).toBe(yv);
      });
    });
  });
});

// ── ecRangeLabel ──────────────────────────────────────────────────────────

describe("ecRangeLabel — EC bound formatting", () => {
  it("formats a min-max range", () => {
    expect(ecRangeLabel(5, 35)).toBe("5–35");
  });

  it("collapses to a single number when min === max", () => {
    expect(ecRangeLabel(11, 11)).toBe("11");
  });

  it("formats min-only as a plus range", () => {
    expect(ecRangeLabel(60, null)).toBe("60+");
  });

  it("formats max-only as a ceiling", () => {
    expect(ecRangeLabel(null, 12)).toBe("≤12");
  });

  it("returns a dash when both are null/undefined", () => {
    expect(ecRangeLabel(null, null)).toBe("–");
    expect(ecRangeLabel(undefined, undefined)).toBe("–");
  });
});

// ── ecSummaryData ─────────────────────────────────────────────────────────

describe("ecSummaryData — ec_summary finding accessor", () => {
  it("returns the ec_summary finding's data", () => {
    const data = { total: 30, categories: [] };
    const validation = { findings: [{ type: "prerequisite" }, { type: "ec_summary", data }] };
    expect(ecSummaryData(validation)).toBe(data);
  });

  it("returns null when no ec_summary finding exists", () => {
    expect(ecSummaryData({ findings: [{ type: "prerequisite" }] })).toBeNull();
  });

  it("returns null for null/undefined validation", () => {
    expect(ecSummaryData(null)).toBeNull();
    expect(ecSummaryData(undefined)).toBeNull();
  });
});

// ── ecBuckets ─────────────────────────────────────────────────────────────

describe("ecBuckets — normalized columns/categories iteration", () => {
  it("reads categories by default, keyed by `category`", () => {
    const data = {
      categories: [{ category: "mastermodule", label: "Master's modules", ec: 65, min: 60, max: null }],
    };
    expect(ecBuckets(data)).toEqual([
      { id: "mastermodule", label: "Master's modules", ec: 65, min: 60, max: null, n: undefined },
    ]);
  });

  it("reads columns when columns:true, keyed by `key`, carries `n`", () => {
    const data = { columns: [{ key: "GESAMT", n: 1, label: "Overall System", ec: 5, min: 5, max: null }] };
    expect(ecBuckets(data, { columns: true })).toEqual([
      { id: "GESAMT", label: "Overall System", ec: 5, min: 5, max: null, n: 1, counted: 5 },
    ]);
  });

  it("carries a column's counted EC (capped at its max), falling back to ec", () => {
    const data = { columns: [{ key: "FLEX", n: 7, label: "Flex", ec: 20, counted: 15, min: 0, max: 15 }] };
    expect(ecBuckets(data, { columns: true })[0].counted).toBe(15);
  });

  it("falls back to the id when label is missing", () => {
    const data = { categories: [{ category: "ppd", ec: 8 }] };
    expect(ecBuckets(data)[0].label).toBe("ppd");
  });

  it("returns an empty array when the requested bucket type is absent", () => {
    expect(ecBuckets({ categories: [] }, { columns: true })).toEqual([]);
    expect(ecBuckets(null)).toEqual([]);
    expect(ecBuckets(undefined, { columns: true })).toEqual([]);
  });
});

// ── buildCourseByCode (shared lookup-map builder) ───────────────────────────

describe("buildCourseByCode — builds a {code: course} lookup map", () => {
  it("maps each course by its code", () => {
    var a = { code: "A1", name: "A" };
    var b = { code: "B1", name: "B" };
    expect(buildCourseByCode([a, b])).toEqual({ A1: a, B1: b });
  });

  it("returns an empty map for an empty/null/undefined catalogue", () => {
    expect(buildCourseByCode([])).toEqual({});
    expect(buildCourseByCode(null)).toEqual({});
    expect(buildCourseByCode(undefined)).toEqual({});
  });
});

// ── remapPlanCourses (Gap 1: stale course snapshots after locale toggle) ───

describe("remapPlanCourses — remap stale course refs to fresh catalogue objects", () => {
  it("swaps course on code match, preserving other entry fields", () => {
    var oldCourse = { code: "AE1", name: "Aerodynamics" };
    var newCourse = { code: "AE1", name: "Aerodynamik" };
    var plan = [{ course: oldCourse, assignedQ: 2, compulsory: true, displayType: "elective" }];
    var result = remapPlanCourses(plan, { AE1: newCourse });
    expect(result[0].course).toBe(newCourse);
    expect(result[0].assignedQ).toBe(2);
    expect(result[0].compulsory).toBe(true);
    expect(result[0].displayType).toBe("elective");
  });

  it("fail-soft: keeps the original course when its code has no match in the map", () => {
    var oldCourse = { code: "GONE", name: "Removed Course" };
    var plan = [{ course: oldCourse, assignedQ: 1, compulsory: false }];
    var result = remapPlanCourses(plan, { AE1: { code: "AE1" } });
    expect(result[0].course).toBe(oldCourse);
  });

  it("returns the exact same plan array reference when nothing changes", () => {
    var course = { code: "AE1" };
    var plan = [{ course: course, assignedQ: 1, compulsory: false }];
    var result = remapPlanCourses(plan, { AE1: course });
    expect(result).toBe(plan);
  });

  it("returns the exact same plan array reference when no codes match at all", () => {
    var plan = [{ course: { code: "GONE" }, assignedQ: 1, compulsory: false }];
    var result = remapPlanCourses(plan, {});
    expect(result).toBe(plan);
  });

  it("passes through null, undefined, and non-array plan values unchanged", () => {
    expect(remapPlanCourses(null, {})).toBe(null);
    expect(remapPlanCourses(undefined, {})).toBe(undefined);
    expect(remapPlanCourses("not-an-array", {})).toBe("not-an-array");
  });

  it("does not throw on a malformed entry missing `course`, and leaves it as-is", () => {
    var plan = [{ assignedQ: 1, compulsory: false }];
    var result = remapPlanCourses(plan, { AE1: { code: "AE1" } });
    expect(result).toBe(plan);
    expect(result[0].course).toBeUndefined();
  });

  it("does not throw on a malformed entry whose `course` has no `code`, and leaves it as-is", () => {
    var badCourse = { name: "No code here" };
    var plan = [{ course: badCourse, assignedQ: 1, compulsory: false }];
    var result = remapPlanCourses(plan, { AE1: { code: "AE1" } });
    expect(result).toBe(plan);
    expect(result[0].course).toBe(badCourse);
  });
});

// ── diffPlans ─────────────────────────────────────────────────────────────

describe("diffPlans — Compare overlay delta", () => {
  it("returns empty buckets for two empty plans", () => {
    expect(diffPlans([], [])).toEqual({ onlyA: [], onlyB: [], shared: [], movedQ: [] });
  });

  it("handles null/undefined plans as empty", () => {
    expect(diffPlans(null, undefined)).toEqual({ onlyA: [], onlyB: [], shared: [], movedQ: [] });
  });

  it("puts a course only in A into onlyA", () => {
    const a1 = { course: { code: "A1" }, assignedQ: 1 };
    const result = diffPlans([a1], []);
    expect(result.onlyA).toEqual([a1]);
    expect(result.onlyB).toEqual([]);
    expect(result.shared).toEqual([]);
  });

  it("puts a course only in B into onlyB", () => {
    const b1 = { course: { code: "B1" }, assignedQ: 1 };
    const result = diffPlans([], [b1]);
    expect(result.onlyB).toEqual([b1]);
    expect(result.onlyA).toEqual([]);
  });

  it("puts a shared course with matching quarters into shared, no movedQ entry", () => {
    const a1 = { course: { code: "S1" }, assignedQ: 2 };
    const b1 = { course: { code: "S1" }, assignedQ: 2 };
    const result = diffPlans([a1], [b1]);
    expect(result.shared).toEqual([a1]);
    expect(result.movedQ).toEqual([]);
  });

  it("flags a shared course with different quarters in movedQ", () => {
    const a1 = { course: { code: "S1" }, assignedQ: 2 };
    const b1 = { course: { code: "S1" }, assignedQ: 3 };
    const result = diffPlans([a1], [b1]);
    expect(result.shared).toEqual([a1]);
    expect(result.movedQ).toEqual([{ code: "S1", qA: 2, qB: 3 }]);
  });

  it("handles a mixed plan with onlyA, onlyB, shared and moved entries together", () => {
    const a1 = { course: { code: "A1" }, assignedQ: 1 };
    const shared = { course: { code: "S1" }, assignedQ: 1 };
    const movedA = { course: { code: "M1" }, assignedQ: 1 };
    const planA = [a1, shared, movedA];
    const sharedB = { course: { code: "S1" }, assignedQ: 1 };
    const movedB = { course: { code: "M1" }, assignedQ: 3 };
    const b1 = { course: { code: "B1" }, assignedQ: 2 };
    const planB = [sharedB, movedB, b1];
    const result = diffPlans(planA, planB);
    expect(result.onlyA).toEqual([a1]);
    expect(result.onlyB).toEqual([b1]);
    expect(result.shared).toEqual([shared, movedA]);
    expect(result.movedQ).toEqual([{ code: "M1", qA: 1, qB: 3 }]);
  });
});

// ── pickBalancedQuarter / mkPlanEntry balanceAcross ───────────────────────
// Regression cover for the module-columns placement bug: every TUM
// mastermodule runs in [1,3], [2,4] or [1,2,3,4], so quarters[0] is always 1
// or 2 and picking ~60 EC on the columns page dumped all of it into Year 1,
// leaving Sem 3 empty and silent (underload needs ec > 0 to warn).

const mod = (code, ec, quarters) => ({ code, name: code, ec, quarters, category: "mastermodule", tracks: [] });
const placed = (code, ec, assignedQ) => ({ course: mod(code, ec, [assignedQ]), assignedQ });

describe("pickBalancedQuarter", () => {
  it("returns undefined when the course declares no quarters", () => {
    expect(pickBalancedQuarter({ quarters: [] }, [])).toBeUndefined();
    expect(pickBalancedQuarter({}, [])).toBeUndefined();
  });

  it("picks the earliest offered quarter when the plan is empty (deterministic tie-break)", () => {
    expect(pickBalancedQuarter(mod("A", 5, [1, 3]), [])).toBe(1);
    expect(pickBalancedQuarter(mod("B", 5, [2, 4]), [])).toBe(2);
  });

  it("picks the least-loaded offered quarter", () => {
    const plan = [placed("X", 20, 1), placed("Y", 5, 3)];
    expect(pickBalancedQuarter(mod("A", 5, [1, 3]), plan)).toBe(3);
  });

  it("ignores load in quarters the course is not offered in", () => {
    // Sem 2 is empty but the course does not run then, so Sem 3 still wins.
    const plan = [placed("X", 30, 1)];
    expect(pickBalancedQuarter(mod("A", 5, [1, 3]), plan)).toBe(3);
  });

  it("excludes the reserved quarter (Sem 4, the Masterarbeit)", () => {
    const plan = [placed("THESIS", 30, 4)];
    // Sem 4 minus the thesis would look lightest without the reservation.
    expect(pickBalancedQuarter(mod("A", 5, [1, 2, 3, 4]), plan, { reservedQuarter: 4 })).toBe(1);
  });

  it("falls back to the reserved quarter when it is the course's only option", () => {
    expect(pickBalancedQuarter(mod("A", 5, [4]), [], { reservedQuarter: 4 })).toBe(4);
  });
});

describe("mkPlanEntry — balanceAcross", () => {
  it("spreads successive column picks instead of stacking them in Year 1", () => {
    // Six 5 EC [1,3] modules picked one after another, as on the columns page.
    let plan = [];
    for (let i = 0; i < 6; i++) {
      plan = plan.concat([mkPlanEntry(mod(`M${i}`, 5, [1, 3]), { isTUM: true, balanceAcross: plan })]);
    }
    const inQ = (q) => plan.filter((p) => p.assignedQ === q).length;
    expect(inQ(1)).toBe(3);
    expect(inQ(3)).toBe(3);
    // The bug: all six in Sem 1, Sem 3 empty.
    expect(inQ(3)).toBeGreaterThan(0);
  });

  it("never places a balanced pick in Sem 4 when another semester is offered", () => {
    let plan = [{ course: mod("THESIS", 30, [4]), assignedQ: 4 }];
    for (let i = 0; i < 8; i++) {
      plan = plan.concat([mkPlanEntry(mod(`M${i}`, 5, [1, 2, 3, 4]), { isTUM: true, balanceAcross: plan })]);
    }
    const electivesInQ4 = plan.filter((p) => p.assignedQ === 4 && p.course.code !== "THESIS");
    expect(electivesInQ4).toEqual([]);
  });

  it("ignores a stale preferQ3 when balancing (the persisted-yv bug)", () => {
    // preferQ3 came from the year tab the student last looked at, which the
    // columns page does not have — it silently pushed every [1,3] pick to Sem 3.
    const entry = mkPlanEntry(mod("A", 5, [1, 3]), { isTUM: true, preferQ3: true, balanceAcross: [] });
    expect(entry.assignedQ).toBe(1);
  });

  it("still honours an explicit targetQ over the balanced choice", () => {
    const plan = [placed("X", 30, 1)];
    const entry = mkPlanEntry(mod("A", 5, [1, 3]), { isTUM: true, balanceAcross: plan, targetQ: 1 });
    expect(entry.assignedQ).toBe(1);
  });

  it("leaves non-balanced adds on their existing preferQ3 behaviour", () => {
    const entry = mkPlanEntry(mod("A", 5, [1, 3]), { isTUM: true, preferQ3: true });
    expect(entry.assignedQ).toBe(3);
  });

  it("does not balance when balanceAcross is absent, so Browse adds keep their visible target", () => {
    // BrowseElectives tags mastermodule adds with source "module-column" too,
    // and its card visibly names the semester it is about to add to. Only the
    // columns onboarding page (which shows no semesters at all) opts into
    // balancing — keying off the source string alone made the Browse card lie.
    const plan = [placed("X", 30, 1)];
    const entry = mkPlanEntry(mod("A", 5, [1, 3]), { isTUM: true });
    expect(entry.assignedQ).toBe(1);
    expect(plan.length).toBe(1);
  });
});

describe("pickBalancedQuarter with an intake offset", () => {
  const sepOnly = { code: "SEP1", quarters: [1], span: 1, ec: 5 };

  it("places a September-only course in column 1 for autumn and column 3 for spring", () => {
    expect(pickBalancedQuarter(sepOnly, [], { periodCount: 4, offset: 0 })).toBe(1);
    expect(pickBalancedQuarter(sepOnly, [], { periodCount: 4, offset: 2 })).toBe(3);
  });

  it("still picks the least-loaded legal column, earliest on a tie", () => {
    const everySlot = { code: "ANY", quarters: [1, 2, 3, 4], span: 1, ec: 5 };
    const plan = [{ course: { code: "X", quarters: [1, 2, 3, 4], span: 1, ec: 10 }, assignedQ: 1 }];
    expect(pickBalancedQuarter(everySlot, plan, { periodCount: 4, offset: 2 })).toBe(2);
  });

  it("returns undefined when the course has no legal column", () => {
    expect(pickBalancedQuarter({ code: "N", quarters: [], span: 1, ec: 5 }, [], { periodCount: 4, offset: 2 })).toBe(
      undefined
    );
  });
});

// The gap that made the offset threaded into pickBalancedQuarter unreachable:
// mkPlanEntry read `course.quarters` (CALENDAR slots) and assigned one
// directly as `assignedQ` (a STUDENT COLUMN). The two coincide only at
// offset 0, so a spring student adding a February-only course landed it in
// column 3 — which is, for them, September.
describe("mkPlanEntry — intake offset", () => {
  const feb = { code: "FEB", quarters: [3], ec: 5, span: 1, category: "elective" };

  it("is unchanged for an autumn student", () => {
    expect(mkPlanEntry(feb, { periodCount: 4, offset: 0 }).assignedQ).toBe(3);
    expect(mkPlanEntry(feb).assignedQ).toBe(3);
  });

  it("places a February-only course in column 1 for a spring student", () => {
    expect(mkPlanEntry(feb, { periodCount: 4, offset: 2 }).assignedQ).toBe(1);
  });

  it("never assigns a column the course is not actually offered in", () => {
    for (const quarters of [[1], [2], [3], [4], [1, 3], [2, 4], [1, 2, 3, 4]]) {
      for (const offset of [0, 1, 2, 3]) {
        const course = { code: "C", quarters, ec: 5, span: 1, category: "elective" };
        const assigned = mkPlanEntry(course, { periodCount: 4, offset }).assignedQ;
        expect(allowedPeriods(course, 4, undefined, offset)).toContain(assigned);
      }
    }
  });

  it("keeps preferQ3 meaning the SEMESTER that is February, not the number 3", () => {
    const both = { code: "B", quarters: [1, 3], ec: 5, span: 1, category: "elective" };
    expect(mkPlanEntry(both, { isTUM: true, preferQ3: true, periodCount: 4, offset: 0 }).assignedQ).toBe(3);
    expect(mkPlanEntry(both, { isTUM: true, preferQ3: true, periodCount: 4, offset: 2 }).assignedQ).toBe(1);
  });

  it("honours an explicit targetQ only when the course runs in that student's column", () => {
    // Spring student: column 1 IS February (slot 3), so FEB is legal there.
    expect(mkPlanEntry(feb, { targetQ: 1, periodCount: 4, offset: 2 }).assignedQ).toBe(1);
    // Column 3 is September (slot 1) for them — FEB is not offered, so the
    // target is refused and the computed default stands.
    expect(mkPlanEntry(feb, { targetQ: 3, periodCount: 4, offset: 2 }).assignedQ).toBe(1);
    // Autumn student: unchanged.
    expect(mkPlanEntry(feb, { targetQ: 3, periodCount: 4, offset: 0 }).assignedQ).toBe(3);
  });
});

describe("mkCompulsoryEntry — seeding a compulsory course into a legal column", () => {
  const core = { code: "K1", name: "K1", ec: 5, quarters: [1, 3], type: "core", category: "mastermodule" };
  const thesis = { code: "T", name: "T", ec: 30, quarters: [4], type: "core", category: "thesis" };

  it("seeds an autumn student exactly as before", () => {
    expect(mkCompulsoryEntry(core, 4, 0).assignedQ).toBe(1);
    expect(mkCompulsoryEntry(thesis, 4, 0).assignedQ).toBe(4);
    // Omitted arguments are the pre-intake signature and must not move anything.
    expect(mkCompulsoryEntry(core).assignedQ).toBe(1);
    expect(mkCompulsoryEntry(thesis).assignedQ).toBe(4);
  });

  it("does not start honouring n > 4 for an autumn student", () => {
    // lastAllowedPeriod at n=8 would pin the thesis to column 8; every existing
    // multi-semester autumn plan would re-seed its thesis somewhere new.
    expect(mkCompulsoryEntry(thesis, 8, 0).assignedQ).toBe(4);
  });

  it("maps to the student's own columns under an intake offset", () => {
    // offset 2: slot 1 -> column 3, slot 3 -> column 1, slot 4 -> column 2.
    expect(mkCompulsoryEntry(core, 4, 2).assignedQ).toBe(1);
    expect(mkCompulsoryEntry(thesis, 4, 2).assignedQ).toBe(2);
    expect(mkCompulsoryEntry(core, 4, 1).assignedQ).toBe(2);
    expect(mkCompulsoryEntry(thesis, 4, 1).assignedQ).toBe(3);
  });

  it("keeps the entry shape a compulsory plan row needs", () => {
    expect(mkCompulsoryEntry(core, 4, 2)).toMatchObject({ course: core, displayType: "core", compulsory: true });
  });

  it("falls back to the raw slot when no column is reachable", () => {
    const late = { code: "L", name: "L", ec: 5, quarters: [4], type: "core", category: "mastermodule" };
    expect(mkCompulsoryEntry(late, 1, 2).assignedQ).toBe(4);
  });
});

describe("mkPlanEntry — default placement under an intake offset", () => {
  const c = { code: "E1", category: "core", quarters: [1, 3] };

  it("defaults to the earliest column the course reaches, not its first-listed slot", () => {
    // Catalogue quarters are ascending, so at offset 0 the first-listed slot IS
    // the earliest column. An offset rotates them and it need not be.
    expect(mkPlanEntry(c, { periodCount: 4, offset: 2 }).assignedQ).toBe(1);
    expect(mkPlanEntry(c, { periodCount: 4, offset: 1 }).assignedQ).toBe(2);
    expect(mkPlanEntry(c, { periodCount: 4, offset: 0 }).assignedQ).toBe(1);
    expect(mkPlanEntry(c, {}).assignedQ).toBe(1);
  });

  it("still maps a single-slot course to its one legal column under an offset", () => {
    const d = { code: "E2", category: "core", quarters: [2] };
    expect(mkPlanEntry(d, { periodCount: 4, offset: 2 }).assignedQ).toBe(4);
    expect(mkPlanEntry(d, { periodCount: 4, offset: 0 }).assignedQ).toBe(2);
  });
});
