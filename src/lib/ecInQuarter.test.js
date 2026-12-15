// One per-period EC function (cleanup decision 3, docs/qa/2026-09-24-cleanup-test-plan.md).
//
// validation's former ecInQ and planSolver's ecInQuarter computed the same thing
// two ways. They agreed on every shape real data can produce and disagreed when
// a course has no `quarters` (ecInQ: 0, ecInQuarter: its full per-period share).
// ecInQ is gone; ecInQuarter is the one function.
// `courses.quarters` is NOT NULL and api/_lib/hydratePlan.js always emits an
// array, so that input is unreachable in production — but the gate total
// (gateTotalEcOf) and the solver already counted such a course in full, so the
// per-period sums were the odd ones out.
//
// The first block pins today's behaviour on the real catalogues through the
// public aggregates, so unifying on ecInQuarter is provably a no-op there.
// The second block pins the unified behaviour for the input that differs.
import { describe, expect, it } from "vitest";
import { customCourseFrom } from "../../api/_lib/customCourse.js";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import tumCatalogue from "../../scripts/catalogues/tum.json";
import { COURSES as tudelftCourses } from "../data/courses.js";
import {
  categoryEcTotal,
  courseModuleColumn,
  ecInQuarter,
  gateTotalEcOf,
  moduleColumnEcTotal,
  totEcQ,
} from "./ecTotals.js";
import { computePlanConstraints } from "./planConstraints.js";
import { withSpanOverrides } from "./planStructure.js";

// The intended semantics, written out independently: a course placed at `a`
// with span `s` lays ec/s on each of periods a..a+s-1 and nothing elsewhere.
function expectedEc(course, a, q) {
  const span = course?.span || 1;
  return q >= a && q < a + span ? (course?.ec || 0) / span : 0;
}

const entry = (course, assignedQ) => ({ course, assignedQ });
const tumCourses = tumCatalogue.courses;
// Every plan length a real tenant can have: 2 semesters up to planStructure's
// customMax (12), which covers TUM's 4-semester base, TU Delft's 8-quarter
// full-time plan and every part-time stretch in between.
const PERIOD_COUNTS = [2, 4, 6, 8, 10, 12];

// Walks every (course, n, assignedQ, q) and returns the first mismatches, so a
// failure names the offending shape instead of drowning in 400k assertions.
function mismatchesFor(courses, spanOf = (c) => c) {
  const bad = [];
  for (const raw of courses) {
    const course = spanOf(raw);
    for (const n of PERIOD_COUNTS) {
      for (let a = 1; a <= n; a++) {
        const plan = [entry(course, a)];
        for (let q = 1; q <= n; q++) {
          const want = expectedEc(course, a, q);
          const got = totEcQ(plan, q);
          if (got !== want && bad.length < 5) bad.push({ code: course.code, n, a, q, got, want });
          if (ecInQuarter(course, a, q) !== want && bad.length < 5)
            bad.push({ code: course.code, n, a, q, fn: "ecInQuarter" });
        }
      }
    }
  }
  return bad;
}

describe("per-period EC on real catalogue shapes (identical before and after unification)", () => {
  it("TUM: every course, every placement, every plan length", () => {
    expect(tumCourses.length).toBeGreaterThan(500);
    expect(mismatchesFor(tumCourses)).toEqual([]);
  });

  it("TU Delft: every course (span 1 and span 2), every placement, every plan length", () => {
    expect(tudelftCourses.some((c) => c.span === 2)).toBe(true);
    expect(mismatchesFor(tudelftCourses)).toEqual([]);
  });

  it("split thesis: withSpanOverrides' span-2 course splits EC across both periods", () => {
    const thesis = { code: "THESIS", ec: 30, quarters: [3, 4], span: 1, category: "thesis" };
    const [split] = withSpanOverrides([entry(thesis, 3)], ["THESIS"]);
    expect(split.course.span).toBe(2);
    for (const q of [1, 2, 3, 4, 5]) expect(totEcQ([split], q)).toBe(expectedEc(split.course, 3, q));
    expect(totEcQ([split], 3)).toBe(15);
    expect(totEcQ([split], 4)).toBe(15);
  });

  it("custom courses (api/_lib/customCourse.js shape, span 1..12) match at every placement", () => {
    const customs = [];
    for (let span = 1; span <= 12; span++) {
      customs.push(customCourseFrom(`CUST${span}`, { customName: "c", customEc: 7, customSpan: span }, 1));
    }
    expect(mismatchesFor(customs)).toEqual([]);
  });

  it("category and module-column totals over a whole real catalogue equal the placed EC", () => {
    // Every course at its first offered period, in a plan long enough to hold it.
    const n = 12;
    const tumPlan = tumCourses.map((c) => entry(c, c.quarters[0]));
    const delftPlan = tudelftCourses.map((c) => entry(c, c.quarters[0]));
    for (const plan of [tumPlan, delftPlan]) {
      const byCat = new Map();
      for (const p of plan) byCat.set(p.course.category, (byCat.get(p.course.category) || 0) + (p.course.ec || 0));
      for (const [cat, ec] of byCat) expect(categoryEcTotal(plan, cat, [], n)).toBeCloseTo(ec, 9);
    }
    const columns = tumConfig.rulesConfig.moduleColumns;
    expect(columns.length).toBeGreaterThan(0);
    for (const col of columns) {
      const want = tumPlan
        .filter((p) => courseModuleColumn(p.course, columns)?.key === col.key)
        .reduce((s, p) => s + p.course.ec, 0);
      expect(moduleColumnEcTotal(tumPlan, col.key, columns, [], n)).toBeCloseTo(want, 9);
    }
  });

  it("computePlanConstraints on a real TU Delft plan: per-period and removal figures match", () => {
    const plan = tudelftCourses.slice(0, 20).map((c) => entry(c, c.quarters[0]));
    const n = 8;
    const hc = computePlanConstraints(plan, {}, tudelftCourses, [], new Set(), n);
    for (const row of hc.quarterHeadroom) {
      const want = plan.reduce((s, p) => s + expectedEc(p.course, p.assignedQ, row.quarter), 0);
      expect(row.ec).toBe(Math.round(want * 10) / 10);
    }
    for (const r of hc.removableEntries) {
      const p = plan.find((x) => x.course.code === r.code);
      expect(r.ecInAssignedQ).toBe(Math.round(expectedEc(p.course, p.assignedQ, p.assignedQ) * 10) / 10);
    }
  });
});

// A course object with no `quarters`. Unreachable from production data, but the
// solver (ecInQuarter) and the gate total (gateTotalEcOf) already count it in
// full; these pin the per-period sums to the same answer.
describe("per-period EC for a course without `quarters` (the one input the two functions disagreed on)", () => {
  const bare = { code: "BARE", ec: 10, span: 1, category: "elective" };
  const bareSpan2 = { code: "BARE2", ec: 10, span: 2, category: "elective" };

  it("ecInQuarter counts the full per-period share", () => {
    expect(ecInQuarter(bare, 1, 1)).toBe(10);
    expect(ecInQuarter(bareSpan2, 1, 1)).toBe(5);
    expect(ecInQuarter(bareSpan2, 1, 2)).toBe(5);
    expect(ecInQuarter(bareSpan2, 1, 3)).toBe(0);
  });

  it("totEcQ counts it (quarters undefined, null, span 2)", () => {
    expect(totEcQ([entry(bare, 1)], 1)).toBe(10);
    expect(totEcQ([entry({ ...bare, quarters: null }, 2)], 2)).toBe(10);
    expect(totEcQ([entry(bareSpan2, 1)], 1)).toBe(5);
    expect(totEcQ([entry(bareSpan2, 1)], 2)).toBe(5);
  });

  it("categoryEcTotal and moduleColumnEcTotal count it", () => {
    expect(categoryEcTotal([entry(bare, 1)], "elective")).toBe(10);
    const columns = [{ key: "FLEX", n: 7, track: null, label: "Flex", min: 0, max: 15 }];
    const mm = { code: "MM", ec: 5, span: 1, category: "mastermodule", tracks: [] };
    expect(moduleColumnEcTotal([entry(mm, 1)], "FLEX", columns)).toBe(5);
  });

  it("computePlanConstraints' per-period total agrees with the gate total", () => {
    const plan = [entry(bare, 1)];
    const hc = computePlanConstraints(plan, {}, [bare], [], new Set(), 4);
    expect(hc.totalEC).toBe(gateTotalEcOf(plan, {}, [], 4));
    expect(hc.quarterHeadroom[0].ec).toBe(10);
    const removable = hc.removableEntries.find((r) => r.code === "BARE");
    expect(removable.ecInAssignedQ).toBe(10);
    expect(removable.contributionToChecked).toBe(10);
  });
});
