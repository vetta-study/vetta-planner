import { describe, expect, it } from "vitest";
import { buildRecoveryPlan } from "./recoveryPlan.js";

const course = (code, ec) => ({
  code,
  name: code,
  ec,
  quarters: [1, 2],
  span: 1,
  type: "elective",
  category: "core",
  prereqs: [],
  tags: [],
});

const entry = (c, assignedQ) => ({ course: c, assignedQ });

const C1 = course("C1", 10);
const C2 = course("C2", 10);
const ALL_COURSES = [C1, C2];

describe("buildRecoveryPlan", () => {
  it("proposes the exact add set that closes an empty plan's deficit and reports it fixed", () => {
    const rulesConfig = {
      minTotalEC: 20,
      maxTotalEC: 20,
      categoryMinimums: [{ category: "core", label: "Core", min: 20 }],
    };
    const r = buildRecoveryPlan({ plan: [], rulesConfig, allCourses: ALL_COURSES, periodCount: 2 });

    expect(r.before.blockingCount).toBeGreaterThan(0);
    expect(r.feasible).toBe(true);
    expect(r.after.blockingCount).toBe(0);
    expect(r.changes.adds.map((a) => a.code).sort()).toEqual(["C1", "C2"]);
    expect(r.changes.removes).toEqual([]);
  });

  it("reports no changes and an already-clean before/after when the plan is already valid", () => {
    const rulesConfig = {
      minTotalEC: 20,
      maxTotalEC: 20,
      categoryMinimums: [{ category: "core", label: "Core", min: 20 }],
    };
    const plan = [entry(C1, 1), entry(C2, 2)];
    const r = buildRecoveryPlan({ plan, rulesConfig, allCourses: ALL_COURSES, periodCount: 2 });

    expect(r.feasible).toBe(true);
    expect(r.changes).toEqual({ adds: [], removes: [], moves: [] });
    expect(r.before.blockingCount).toBe(0);
    expect(r.after).toEqual(r.before);
  });

  it("reports infeasible when the catalogue cannot close the deficit, but still returns the best-effort adds", () => {
    // Only 20 EC of catalogue exists; asking for 100 is unreachable.
    const rulesConfig = { minTotalEC: 100, maxTotalEC: 999, categoryMinimums: [] };
    const r = buildRecoveryPlan({ plan: [], rulesConfig, allCourses: ALL_COURSES, periodCount: 2 });

    expect(r.feasible).toBe(false);
    expect(r.after.blockingCount).toBeGreaterThan(0);
    expect(r.changes.adds.map((a) => a.code).sort()).toEqual(["C1", "C2"]);
  });
});

// The plan owner's intake offset reached suggestionVerifier's solvePlan call
// but never this one, so an advisor's recovery for a February student was
// solved and graded in a September student's column numbering: moves proposed
// into columns illegal for that student, and before/after gate statuses that
// did not match what the student saw on their own screen.
describe("buildRecoveryPlan — the plan owner's intake offset", () => {
  // Offered in calendar slot 1 only. At offset 0 that is column 1; at offset 2
  // the student's column 1 IS calendar slot 3, so slot 1 lands in column 3.
  const Q1_ONLY = { ...course("S1", 20), quarters: [1] };
  const rulesConfig = {
    minTotalEC: 20,
    maxTotalEC: 20,
    categoryMinimums: [{ category: "core", label: "Core", min: 20 }],
  };
  const base = { plan: [], rulesConfig, allCourses: [Q1_ONLY], periodCount: 4 };

  it("places a slot-1-only course in column 1 for an autumn student", () => {
    const r = buildRecoveryPlan({ ...base, offset: 0 });
    expect(r.feasible).toBe(true);
    expect(r.changes.adds.map((a) => a.assignedQ)).toEqual([1]);
  });

  // The bug: without the offset this returned column 1, which for a February
  // student is calendar slot 3 — a term the course is not offered in.
  it("places the same course in column 3 for a spring student at offset 2", () => {
    const r = buildRecoveryPlan({ ...base, offset: 2 });
    expect(r.feasible).toBe(true);
    expect(r.changes.adds.map((a) => a.assignedQ)).toEqual([3]);
  });

  // The invariant the whole intake feature rests on: omitting the argument must
  // be indistinguishable from passing 0, so every tenant without
  // featureFlags.intakeChoice is byte-identical to before it existed.
  it("is byte-identical when the offset is omitted versus passed as 0", () => {
    const omitted = buildRecoveryPlan({ ...base });
    const explicit = buildRecoveryPlan({ ...base, offset: 0 });
    expect(JSON.stringify(omitted)).toBe(JSON.stringify(explicit));
  });

  // NOT asserted here, deliberately: that the solver RELOCATES a course
  // already sitting in an illegal column. It does not, at either offset —
  // placement_out_of_range is a warning, and this solver repairs EC and
  // category deficits rather than placement legality. Two earlier drafts of
  // this block asserted otherwise and failed; the offset's observable effect
  // here is on where new ADDS land, which the case above pins.
});
