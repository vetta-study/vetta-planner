// Tests for deterministicFix.js (moved from validation.test.js).
import { describe, expect, it } from "vitest";
import { pickDeterministicFixCourses } from "./deterministicFix.js";
import { computeCategoryTargets, computePlanConstraints } from "./planConstraints.js";
import { runValidation } from "./validation.js";

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  return type ? { ...c, type } : c;
}

describe("pickDeterministicFixCourses", () => {
  it("returns [] for an empty pool", () => {
    expect(pickDeterministicFixCourses([], { electivesWithUnmetPrereqs: [] })).toEqual([]);
  });

  it("excludes courses with unmet prereqs", () => {
    const pool = [
      makeCourse("MW1001", 5, [3], { category: "mastermodule" }),
      makeCourse("MW1002", 5, [3], { category: "mastermodule" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [{ code: "MW1001", unmetPrereqs: ["MW0001"] }] };
    const result = pickDeterministicFixCourses(pool, hc);
    expect(result.map((c) => c.code)).toEqual(["MW1002"]);
  });

  // Regression: the picker tracked category MINIMUMS only, so once no bucket
  // was deficient but the overall EC target was still short it kept pulling
  // whatever sorted next. On TU Delft that filled a 64 EC deficit entirely
  // with PPD courses against a 12 EC ppdMax; the set then failed verification
  // with a ppd_high finding, surfaced to the student as "the AI could not
  // produce a fully verified repair".
  it("never picks past a category's EC ceiling while chasing the total-EC target", () => {
    const pool = [
      makeCourse("PPD1", 5, [1], { category: "ppd" }),
      makeCourse("PPD2", 5, [1], { category: "ppd" }),
      makeCourse("PPD3", 5, [2], { category: "ppd" }),
      makeCourse("PPD4", 5, [2], { category: "ppd" }),
      makeCourse("EL1", 5, [1], { category: "elective" }),
      makeCourse("EL2", 5, [2], { category: "elective" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 25, max: 30 },
      // PPD needs 4 more EC but has room for only 10 in total.
      categoryTargets: [{ category: "ppd", label: "PPD", ecRemainingToMin: 4, ecRemainingToMax: 10 }],
    });

    const ppdEc = result.filter((c) => c.category === "ppd").reduce((s, c) => s + c.ec, 0);
    expect(ppdEc).toBeLessThanOrEqual(10);
    // It still made progress on the overall target using other categories.
    expect(result.some((c) => c.category === "elective")).toBe(true);
  });

  it("never picks past a module column's EC ceiling", () => {
    // Columns only bind mastermodule courses (see courseModuleColumn).
    const moduleColumns = [{ key: "colA", label: "Column A", n: 1, min: 5, max: 10, track: null }];
    const pool = [
      makeCourse("CA1", 5, [1], { category: "mastermodule" }),
      makeCourse("CA2", 5, [1], { category: "mastermodule" }),
      makeCourse("CA3", 5, [2], { category: "mastermodule" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 15, max: 20 },
      moduleColumns,
      columnTargets: [{ key: "colA", ecRemainingToMin: 5, ecRemainingToMax: 10 }],
    });

    expect(result.reduce((s, c) => s + c.ec, 0)).toBeLessThanOrEqual(10);
  });

  it("ranks target-category courses first when targetCategories given", () => {
    const pool = [
      makeCourse("MW1002", 5, [3], { category: "mastermodule" }),
      makeCourse("EG1001", 5, [3], { category: "ergaenzungen" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { targetCategories: ["ergaenzungen"] });
    expect(result[0].code).toBe("EG1001");
  });

  it("ranks target-quarter courses first when lightQNums given", () => {
    const pool = [
      makeCourse("MW1001", 5, [1], { category: "mastermodule" }),
      makeCourse("MW1002", 5, [3], { category: "mastermodule" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { lightQNums: [3] });
    expect(result[0].code).toBe("MW1002");
  });

  it("accumulates courses until the ecTarget minimum is reached, then stops", () => {
    const pool = Array.from({ length: 20 }, (_, i) => makeCourse(`MW${1000 + i}`, 5, [3]));
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { ecTarget: { min: 22, max: 30 } });
    expect(result).toHaveLength(5); // 5*5=25 EC — first quarter where sum >= 22
    expect(result.reduce((s, c) => s + c.ec, 0)).toBeGreaterThanOrEqual(22);
  });

  it("returns a single course when no ecTarget is given", () => {
    const pool = Array.from({ length: 20 }, (_, i) => makeCourse(`MW${1000 + i}`, 5, [3]));
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc);
    expect(result).toHaveLength(1);
  });

  it("W3-2/H4: uses rankedPool order to break ties instead of code.localeCompare", () => {
    // All three tie on score (no lightQNums/targetCategories/columnTargets)
    // — without rankedPool, they'd sort alphabetically (MW1000, MW1001,
    // MW1002). rankedPool says MW1002 is the most relevant.
    const pool = [makeCourse("MW1000", 5, [3]), makeCourse("MW1001", 5, [3]), makeCourse("MW1002", 5, [3])];
    const rankedPool = [pool[2], pool[0], pool[1]]; // MW1002, MW1000, MW1001
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { rankedPool });
    expect(result[0].code).toBe("MW1002");
  });

  it("W3-2/H4: rankedPool accepts scoreCoursesForContext's {course,score} shape", () => {
    const pool = [makeCourse("MW1000", 5, [3]), makeCourse("MW1001", 5, [3])];
    const rankedPool = [
      { course: pool[1], score: 3 },
      { course: pool[0], score: 1 },
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { rankedPool });
    expect(result[0].code).toBe("MW1001");
  });

  it("W3-2/H4: a course missing from rankedPool still sorts (after ranked ones), never dropped", () => {
    const pool = [makeCourse("MW1000", 5, [3]), makeCourse("MW1001", 5, [3])];
    // rankedPool only knows about MW1001 — MW1000 is unranked.
    const rankedPool = [pool[1]];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { rankedPool, ecTarget: { min: 10, max: 15 } });
    expect(result.map((c) => c.code)).toEqual(["MW1001", "MW1000"]);
  });

  it("W3-2/H4: quarter/category/column score still wins over rankedPool order", () => {
    const pool = [makeCourse("MW1000", 5, [1]), makeCourse("MW1001", 5, [3])];
    // rankedPool says MW1000 is more relevant, but only MW1001 matches the
    // light quarter — the quarter-match score must still take priority.
    const rankedPool = [pool[0], pool[1]];
    const hc = { electivesWithUnmetPrereqs: [] };
    const result = pickDeterministicFixCourses(pool, hc, { rankedPool, lightQNums: [3] });
    expect(result[0].code).toBe("MW1001");
  });

  it("balances picks across deficient categories instead of overfilling one", () => {
    const pool = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeCourse(`SK${1000 + i}`, 5, [3], { category: "schluesselkompetenzen" })
      ),
      ...Array.from({ length: 5 }, (_, i) => makeCourse(`EG${1000 + i}`, 5, [3], { category: "ergaenzungen" })),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const categoryTargets = [
      { category: "schluesselkompetenzen", ecRemainingToMin: 2 },
      { category: "ergaenzungen", ecRemainingToMin: 9 },
    ];
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 20, max: 28 },
      categoryTargets,
    });
    const byCat = (cat) => result.filter((c) => c.category === cat).reduce((s, c) => s + c.ec, 0);
    expect(byCat("ergaenzungen")).toBeGreaterThanOrEqual(9);
    expect(byCat("schluesselkompetenzen")).toBeLessThanOrEqual(10); // not padded to the full 20 EC band alone
  });

  it("doesn't pad an already-satisfied category when a sibling is still deficient", () => {
    const pool = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeCourse(`SK${1000 + i}`, 5, [3], { category: "schluesselkompetenzen" })
      ),
      makeCourse("EG1000", 9, [3], { category: "ergaenzungen" }),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const categoryTargets = [
      { category: "schluesselkompetenzen", ecRemainingToMin: 0 },
      { category: "ergaenzungen", ecRemainingToMin: 9 },
    ];
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 9, max: 17 },
      categoryTargets,
    });
    expect(result.some((c) => c.category === "schluesselkompetenzen")).toBe(false);
    expect(result.some((c) => c.category === "ergaenzungen")).toBe(true);
  });

  // Regression: the loop only breaks once every deficient category/column is
  // satisfied (see "Stop only once BOTH..." above it in the source) — without
  // an ecTarget.max ceiling, a bucket the pool can never satisfy (no matching
  // courses left) would make that check never clear, and the loop would keep
  // pulling in every remaining eligible course trying to close an unclosable
  // gap, dumping the whole pool into the plan.
  it("stops at ecTarget.max instead of dumping the whole pool when a category can never be satisfied", () => {
    const pool = [
      ...Array.from({ length: 3 }, (_, i) => makeCourse(`EG${1000 + i}`, 5, [3], { category: "ergaenzungen" })),
      // No "forschungspraxis" course exists anywhere in this pool.
      ...Array.from({ length: 30 }, (_, i) =>
        makeCourse(`SK${1000 + i}`, 5, [3], { category: "schluesselkompetenzen" })
      ),
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const categoryTargets = [
      { category: "ergaenzungen", ecRemainingToMin: 9 },
      { category: "forschungspraxis", ecRemainingToMin: 10 }, // unsatisfiable — no matching course in pool
    ];
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 20, max: 30 },
      categoryTargets,
    });
    const totalEc = result.reduce((s, c) => s + c.ec, 0);
    expect(totalEc).toBeLessThanOrEqual(30);
    expect(result.length).toBeLessThan(pool.length);
  });

  it("balances picks across deficient columns (moduleColumns) the same way it balances categories", () => {
    const columns = [
      { key: "ANTRIEB", track: "ANTRIEB", label: "Propulsion", min: 5, max: null },
      { key: "FLUID", track: "FLUID", label: "Fluid", min: 5, max: null },
    ];
    // makeCourse's extra-props destructure drops unknown keys (like `tracks`),
    // so build these directly instead of losing the track assignment silently.
    const pool = [
      ...Array.from({ length: 4 }, (_, i) => ({
        ...makeCourse(`AN${1000 + i}`, 5, [3], { category: "mastermodule" }),
        tracks: ["ANTRIEB"],
      })),
      { ...makeCourse("FL1000", 5, [3], { category: "mastermodule" }), tracks: ["FLUID"] },
    ];
    const hc = { electivesWithUnmetPrereqs: [] };
    const columnTargets = [
      { key: "ANTRIEB", ecRemainingToMin: 0 }, // already satisfied — must not be padded further
      { key: "FLUID", ecRemainingToMin: 5 },
    ];
    const result = pickDeterministicFixCourses(pool, hc, {
      ecTarget: { min: 5, max: 15 },
      columnTargets,
      moduleColumns: columns,
    });
    expect(result.some((c) => c.code === "FL1000")).toBe(true);
    expect(result.filter((c) => c.tracks?.includes("ANTRIEB")).length).toBe(0);
  });
});

// ── computeCategoryTargets ──────────────────────────────────────────────────

// ── pickDeterministicFixCourses: per-period EC budget ───────────────────────
// The picker used to score periods as a binary "offered in ANY light period"
// with no running budget, so it could return a set whose EC lands neatly in
// band but cannot be PLACED — one period over its ceiling while another stays
// empty. That is the "the AI overloads a quarter and underloads another"
// report, and (via src/App.jsx's aiApplyBlocked, which treats a new
// workload_overload as fatal) the "it suggests a course it won't let me add"
// one.
describe("pickDeterministicFixCourses — per-period EC budget", () => {
  const el = (code, ec, quarters, category = "elective") => ({
    code,
    name: code,
    ec,
    quarters,
    span: 1,
    type: "elective",
    category,
    prereqs: [],
  });
  // Q3 empty (19 EC of room), Q4 at 15 (4 EC of room).
  const plan = [
    { course: el("BASE1", 15, [4]), assignedQ: 4, displayType: "elective" },
    { course: el("BASE2", 6, [1]), assignedQ: 1, displayType: "elective" },
  ];
  const rules = { minTotalEC: 60, maxTotalEC: 65, quarterLabel: "Q" };

  it("stops filling a period once its ceiling is reached and moves to one with room", () => {
    const pool = [
      el("Q4A", 5, [4]),
      el("Q4B", 5, [4]),
      el("Q4C", 5, [4]),
      el("Q3A", 5, [3]),
      el("Q3B", 5, [3]),
      el("Q3C", 5, [3]),
    ];
    const hc = computePlanConstraints(plan, rules, pool);
    const picks = pickDeterministicFixCourses(pool, hc, { lightQNums: [3, 4], ecTarget: { min: 15, max: 20 } });

    // Q4 has 4 EC of room, so not one 5 EC Q4-only course can go there.
    expect(picks.map((c) => c.code).filter((c) => c.startsWith("Q4"))).toEqual([]);
    expect(picks.length).toBeGreaterThan(0);
    // And the picked set is actually placeable without a new overload.
    const after = [...plan, ...picks.map((c) => ({ course: c, assignedQ: c.quarters[0], displayType: "elective" }))];
    expect(runValidation(after, rules).findings.some((f) => f.type === "workload_overload")).toBe(false);
  });

  it("ignores the budget rather than leave a blocking category minimum unmet", () => {
    // The only course that can close the PPD minimum runs in the full period.
    // ppd as a categoryMinimums bucket (not the ppdMin/ppdMax shorthand):
    // computeCategoryTargets reads hc.categoryHeadroom, which only tracks
    // categoryMinimums.
    const rulesWithPpd = { ...rules, categoryMinimums: [{ category: "ppd", label: "PPD", min: 4, max: 12 }] };
    const pool = [el("PPDQ4", 4, [4], "ppd"), el("Q3A", 5, [3])];
    const fullQ4 = [{ course: el("BASE1", 19, [4]), assignedQ: 4, displayType: "elective" }];
    const hc = computePlanConstraints(fullQ4, rulesWithPpd, pool);
    const picks = pickDeterministicFixCourses(pool, hc, {
      lightQNums: [3],
      ecTarget: { min: 4, max: 12 },
      categoryTargets: computeCategoryTargets(hc),
    });

    expect(picks.map((c) => c.code)).toContain("PPDQ4");
  });
});

// Coverage for the branches the period budget added that the two tests above
// do not reach (span > 1, and the only retry path reachable on a tenant with
// no categoryMinimums).
describe("pickDeterministicFixCourses — period budget, span and retry branches", () => {
  const el = (code, ec, quarters, extra = {}) => ({
    code,
    name: code,
    ec,
    quarters,
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    ...extra,
  });
  const rules = { minTotalEC: 60, maxTotalEC: 65, quarterLabel: "Q" };

  it("places a span course whose only offered start is the last period", () => {
    // Q4 is the last tracked period, so the second half of a span-2 course
    // starting there falls outside quarterHeadroom. That period is unbounded,
    // not full — ecInQuarter likewise places the course and drops the spill.
    const spanQ4 = el("SPAN4", 10, [4], { span: 2 });
    const hc = computePlanConstraints([], rules, [spanQ4]);
    const picks = pickDeterministicFixCourses([spanQ4], hc, { ecTarget: { min: 5, max: 20 } });

    expect(picks.map((c) => c.code)).toEqual(["SPAN4"]);
  });

  // multi-semester-structure-plan.md §4: offered periods now come from
  // allowedPeriods(course, periodCount) — the congruence rule — instead of the
  // course's raw catalogue quarters, so a fix can target semester 5+ when n>4.
  it("at n=8, targets semester 5 (congruence-legal for a Q1 course) when Q1 has no room — n=4 cannot reach it", () => {
    const fullQ1 = { course: el("FULLQ1", 19, [1]), assignedQ: 1, displayType: "elective" };
    // A is only legal at Q1 when n<=4, but congruence-legal at Q1 AND Q5 once
    // n=8 (catalogueSlotOf(5)=1). B is a lower-priority (alphabetically later)
    // fallback that always has room at Q2.
    const candA = el("A", 5, [1]);
    const candB = el("B", 5, [2]);
    const openRules = { minTotalEC: 0, maxTotalEC: 999, quarterLabel: "Q" };

    const hc4 = computePlanConstraints([fullQ1], openRules, []);
    expect(
      pickDeterministicFixCourses([candA, candB], hc4, { ecTarget: { min: 5, max: 5 } }).map((c) => c.code)
    ).toEqual(["B"]);

    const hc8 = computePlanConstraints([fullQ1], openRules, [], [], new Set(), 8);
    expect(
      pickDeterministicFixCourses([candA, candB], hc8, { ecTarget: { min: 5, max: 5 }, periodCount: 8 }).map(
        (c) => c.code
      )
    ).toEqual(["A"]);
  });

  it("charges a span course only its per-period share against each period it occupies", () => {
    // 12 EC over 2 periods = 6 per period. Q3 has 19 of room, Q4 has 7 — both
    // clear 6, so it fits; a whole-EC check would have rejected it.
    const spanQ3 = el("SPAN3", 12, [3], { span: 2 });
    const base = { course: el("BASE", 12, [4]), assignedQ: 4, displayType: "elective" };
    const hc = computePlanConstraints([base], rules, [spanQ3]);
    expect(hc.quarterHeadroom[3].headroomTo19).toBe(7);

    expect(pickDeterministicFixCourses([spanQ3], hc, { ecTarget: { min: 5, max: 20 } }).map((c) => c.code)).toEqual([
      "SPAN3",
    ]);
  });

  it("falls back to the unbudgeted attempt when the budget would return nothing at all", () => {
    // Every period is full and every candidate is single-period, so the
    // budgeted attempt picks zero. Returning an empty set would strand the
    // student with no cards, so the unbudgeted attempt's pick is used.
    const full = [1, 2, 3, 4].map((q) => ({
      course: el(`FULL${q}`, 19, [q]),
      assignedQ: q,
      displayType: "elective",
    }));
    const candidate = el("TIGHT", 5, [3]);
    const hc = computePlanConstraints(full, rules, [candidate]);
    expect(hc.quarterHeadroom.every((q) => q.headroomTo19 === 0)).toBe(true);

    const picks = pickDeterministicFixCourses([candidate], hc, { ecTarget: { min: 5, max: 20 } });
    expect(picks.map((c) => c.code)).toEqual(["TIGHT"]);
  });

  it("reaches a PPD minimum expressed as ppdMin rather than a categoryMinimums entry", () => {
    // TU Delft states its only credit bucket as ppdMin/ppdMax, so
    // hc.categoryHeadroom (and every caller's computeCategoryTargets output) is
    // empty — the picker has to read hc.ppdTarget itself or ppd_low never
    // clears.
    const ppdRules = { ...rules, ppdMin: 4, ppdMax: 12 };
    const ppd = el("PPDX", 4, [2], { category: "ppd" });
    const plain = el("PLAIN", 6, [3]);
    const hc = computePlanConstraints([], ppdRules, [ppd, plain]);

    const picks = pickDeterministicFixCourses([plain, ppd], hc, { ecTarget: { min: 4, max: 12 } });
    expect(picks.map((c) => c.code)).toContain("PPDX");
  });
});
