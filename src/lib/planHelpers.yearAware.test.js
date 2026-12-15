// IDE pilot spec S3.3 (docs/plans/2026-09-23-ide-tenant.md): under the year
// layout a course added from the Year 2 tab lands in year 2. Browse passes a
// calendar SLOT as targetQ, the AI a PERIOD; mkPlanEntry maps each only when
// the caller opts in with `yearAware`, which no TUM / TU Delft caller does.
import { describe, expect, it } from "vitest";
import { mkPlanEntry } from "./planHelpers.js";

function course(overrides) {
  return { code: "X", name: "X", ec: 5, quarters: [1], span: 1, type: "elective", category: "elective", ...overrides };
}

const IDE = { yearAware: true, periodsPerYear: 4, periodCount: 8 };

describe("mkPlanEntry — yearAware placement", () => {
  it("maps a Browse slot target into the active year", () => {
    expect(mkPlanEntry(course({ quarters: [1] }), { ...IDE, activeYear: 2, targetQ: 1 }).assignedQ).toBe(5);
    expect(mkPlanEntry(course({ quarters: [1] }), { ...IDE, activeYear: 1, targetQ: 1 }).assignedQ).toBe(1);
  });

  it("accepts an AI period target as-is when it is legal", () => {
    const c = course({ quarters: [2] });
    expect(mkPlanEntry(c, { ...IDE, activeYear: 1, targetQ: 6, targetIsPeriod: true }).assignedQ).toBe(6);
    // A year-1 period stays in year 1 even while the Year 2 tab is open.
    expect(mkPlanEntry(c, { ...IDE, activeYear: 2, targetQ: 2, targetIsPeriod: true }).assignedQ).toBe(2);
  });

  it("with no target, takes the first legal period in the active year", () => {
    expect(mkPlanEntry(course({ quarters: [1, 3] }), { ...IDE, activeYear: 2 }).assignedQ).toBe(5);
    expect(mkPlanEntry(course({ quarters: [1, 3] }), { ...IDE, activeYear: 1 }).assignedQ).toBe(1);
  });

  it("an unusable slot target falls back to the active year's first legal period", () => {
    expect(mkPlanEntry(course({ quarters: [1] }), { ...IDE, activeYear: 2, targetQ: 3 }).assignedQ).toBe(5);
  });

  it("a span-2 studio starts at its year-2 start slot", () => {
    const studio = course({ ec: 10, quarters: [3], span: 2 });
    expect(mkPlanEntry(studio, { ...IDE, activeYear: 2 }).assignedQ).toBe(7);
  });

  it("falls back to the first legal period at all when the active year has none", () => {
    // A span-2 course starting in slot 4 only fits at period 4 in an 8-period plan.
    const late = course({ quarters: [4], span: 2 });
    expect(mkPlanEntry(late, { ...IDE, activeYear: 2 }).assignedQ).toBe(4);
  });

  it("zero change: without yearAware a period-5+ target is dropped exactly as today", () => {
    expect(mkPlanEntry(course({ quarters: [2] }), { targetQ: 6, periodCount: 8 }).assignedQ).toBe(2);
    expect(mkPlanEntry(course({ quarters: [1] }), { targetQ: 1, periodCount: 8 }).assignedQ).toBe(1);
    expect(mkPlanEntry(course({ quarters: [1, 3] }), { periodCount: 8 }).assignedQ).toBe(1);
  });
});
