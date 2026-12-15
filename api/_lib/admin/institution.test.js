import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  demandToCsv,
  floorRegulationCoverage,
  getAdvisingImpact,
  getCatalogueHealth,
  getColumnTermLoad,
  getDemandForecast,
  getDominantColumnElectivePicks,
  getElectiveAbandonment,
  getElectivePairsByTrackProfile,
  getElectiveUptakeByTrack,
  getModuleAffinity,
  getModuleColumnBalance,
  getModuleColumnCooccurrence,
  getPpdAdherenceByTrackProfile,
  getRegulationCoverage,
  getStructureDistribution,
  getTermLoadByTrackProfile,
  getTrackProfileElectiveMatrix,
  summariseCategoryCoverage,
  summariseCohortProgress,
  summarisePpdCoverage,
} from "./institution.js";

// db.execute() is the only db surface this module uses — queue one result per
// call, in call order, same shape Drizzle's neon-http driver returns.
let executeQueue = [];
const mockDb = { execute: vi.fn(() => Promise.resolve(executeQueue.shift() ?? { rows: [] })) };

beforeEach(() => {
  executeQueue = [];
  mockDb.execute.mockClear();
});

describe("getDemandForecast", () => {
  const row = (over) => ({
    term: 1,
    code: "X",
    name: "X",
    ec: 5,
    category: "mastermodule",
    columns: [],
    students: 5,
    elective_students: 5,
    required_students: 0,
    hidden_in_term: 0,
    ...over,
  });

  it("groups modules by term, ranks by headcount and computes student-EC", async () => {
    executeQueue.push({
      rows: [
        row({ code: "MW0001", name: "Lab", ec: 3, students: 6, elective_students: 6 }),
        row({ code: "MW2153", name: "Flight Dynamics", students: 12, elective_students: 12 }),
        row({ term: 3, code: "MW9999", ec: 6, students: 7, elective_students: 7 }),
      ],
    });

    const out = await getDemandForecast(mockDb, 1);

    expect(out.minStudents).toBe(5);
    expect(out.terms.map((t) => t.term)).toEqual([1, 3]);
    const t1 = out.terms[0];
    expect(t1.moduleCount).toBe(2);
    // Seats, not students: a headcount cannot be summed across modules.
    expect(t1.seatCount).toBe(18);
    expect(t1.studentEc).toBe(12 * 5 + 6 * 3);
    expect(t1.courses[0].code).toBe("MW2153");
    expect(t1.courses[0].studentEc).toBe(60);
  });

  it("enforces the privacy floor in SQL, excludes staff, and splits compulsory per student", async () => {
    executeQueue.push({ rows: [] });
    await getDemandForecast(mockDb, 1);
    const text = flatSql(mockDb.execute.mock.calls[0][0]);
    expect(text).toMatch(/WHERE d\.students >=/);
    expect(text).toMatch(/JOIN current_plans p ON p\.id = pc\.plan_id/);
    expect(text).toMatch(/m\.role = 'student'/);
    expect(text).toMatch(/c\.tracks_codes @> jsonb_build_array\(p\.track_code\)/);
    expect(text).toMatch(/c\.profile_codes @> jsonb_build_array\(p\.profile_code\)/);
  });

  it("builds an elective-only view ranked by elective picks, and reports hidden modules", async () => {
    executeQueue.push({
      rows: [
        // Compulsory for everyone on its track: tops the list, absent from electives.
        row({ code: "CORE", students: 40, elective_students: 0, required_students: 40, hidden_in_term: 7 }),
        // Core on one track, a free pick on another: counted once in each half.
        row({ code: "MIX", students: 13, elective_students: 8, required_students: 5 }),
        // Split withheld by SQL (one half under the floor): listed, not in electives.
        row({ code: "WITHHELD", students: 9, elective_students: null, required_students: null }),
        row({ code: "PICK", students: 10, elective_students: 10, required_students: 0 }),
      ],
    });
    const out = await getDemandForecast(mockDb, 1);
    const t = out.terms[0];
    expect(t.hiddenModules).toBe(7);
    expect(t.courses.map((c) => c.code)).toEqual(["CORE", "MIX", "PICK", "WITHHELD"]);
    expect(t.courses.find((c) => c.code === "WITHHELD")).toMatchObject({
      electiveStudents: null,
      requiredStudents: null,
    });
    expect(t.electives.courses.map((c) => c.code)).toEqual(["PICK", "MIX"]);
    expect(t.electives.seatCount).toBe(18);
    expect(t.electives.studentEc).toBe(90);
  });

  it("keeps demand for a module whose catalogue row is gone rather than dropping it", async () => {
    executeQueue.push({
      rows: [row({ term: 2, code: "GHOST", name: null, ec: null, category: null, columns: null })],
    });
    const out = await getDemandForecast(mockDb, 1);
    expect(out.terms[0].courses[0]).toMatchObject({ code: "GHOST", name: null, students: 5, studentEc: null });
    expect(out.terms[0].seatCount).toBe(5);
  });

  it("truncates to topN and reports how many were held back", async () => {
    executeQueue.push({
      rows: Array.from({ length: 5 }, (_, i) => row({ code: `C${i}`, students: 9 - i, elective_students: 9 - i })),
    });
    const out = await getDemandForecast(mockDb, 1, { topN: 2 });
    expect(out.terms[0].courses).toHaveLength(2);
    expect(out.terms[0].truncated).toBe(3);
    // Totals stay computed over the FULL set, not the truncated head.
    expect(out.terms[0].seatCount).toBe(35);
    expect(out.terms[0].electives.truncated).toBe(3);
  });

  it("parses a jsonb columns array delivered as a string", async () => {
    executeQueue.push({ rows: [row({ columns: '["FLUID"]' })] });
    const out = await getDemandForecast(mockDb, 1);
    expect(out.terms[0].courses[0].columns).toEqual(["FLUID"]);
  });
});

describe("summariseCategoryCoverage", () => {
  const rules = [
    { category: "mastermodule", label: "Master's modules", min: 60 },
    { category: "schluesselkompetenzen", label: "Key skills", min: 2 },
    { category: "forschungspraxis", label: "Research practice", min: 11, max: 11 },
  ];

  it("counts a plan with zero EC in a category as failing that minimum", () => {
    // plan-b never touches Key skills at all — it must still be in the denominator.
    const perPlan = [
      { planId: "plan-a", category: "mastermodule", ec: 60 },
      { planId: "plan-a", category: "schluesselkompetenzen", ec: 4 },
      { planId: "plan-b", category: "mastermodule", ec: 30 },
    ];
    const out = summariseCategoryCoverage(perPlan, rules);
    expect(out.planCount).toBe(2);

    const keySkills = out.categories.find((c) => c.category === "schluesselkompetenzen");
    expect(keySkills.meetingMin).toBe(1);
    expect(keySkills.pctMeetingMin).toBe(50);
    // Average over BOTH plans (4 and 0), not just the plan that engaged.
    expect(keySkills.avgEc).toBe(2);

    const master = out.categories.find((c) => c.category === "mastermodule");
    expect(master.pctMeetingMin).toBe(50);
    expect(master.medianEc).toBe(45);
  });

  it("flags plans over a category cap", () => {
    const perPlan = [
      { planId: "p1", category: "forschungspraxis", ec: 22 },
      { planId: "p2", category: "forschungspraxis", ec: 11 },
    ];
    const out = summariseCategoryCoverage(perPlan, rules);
    expect(out.categories.find((c) => c.category === "forschungspraxis").overMax).toBe(1);
  });

  it("surfaces plan categories the rules do not mention", () => {
    const out = summariseCategoryCoverage([{ planId: "p1", category: "mystery", ec: 5 }], rules);
    expect(out.unmappedCategories).toEqual(["mystery"]);
  });

  it("returns null when the tenant configures no category minimums", () => {
    expect(summariseCategoryCoverage([{ planId: "p1", category: "x", ec: 1 }], undefined)).toBeNull();
    expect(summariseCategoryCoverage([], [])).toBeNull();
  });
});

describe("summariseCohortProgress", () => {
  it("totals EC per plan across categories and buckets the distribution", () => {
    const perPlan = [
      { planId: "p1", category: "a", ec: 60 },
      { planId: "p1", category: "b", ec: 60 },
      { planId: "p2", category: "a", ec: 30 },
    ];
    const out = summariseCohortProgress(perPlan, { minTotalEC: 120, maxTotalEC: 120 });
    expect(out.planCount).toBe(2);
    expect(out.avgEc).toBe(75);
    expect(out.completePlans).toBe(1);
    expect(out.pctComplete).toBe(50);
    // 120 lands in the "120+" bucket, not in "100–120".
    expect(out.buckets.at(-1)).toMatchObject({ label: "120+", count: 1 });
    expect(out.buckets.find((b) => b.label === "20–40").count).toBe(1);
  });

  it("handles an empty cohort without dividing by zero", () => {
    const out = summariseCohortProgress([], { minTotalEC: 120 });
    expect(out).toMatchObject({ planCount: 0, avgEc: 0, medianEc: null, pctComplete: null });
  });

  it("counts a plan within a tenant's separate hard cap as complete, not just within maxTotalEC", () => {
    // TUM pairs a soft maxTotalEC(120) with a distinct maxTotalECHard(124) —
    // src/lib/validation.js's hardMaxOf() lets a 121-124 EC plan through as
    // validly submittable (only a non-blocking warning). "Complete" here must
    // agree with that real gate, not silently use the softer maxTotalEC.
    const rules = { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124 };
    const perPlan = [
      { planId: "under", category: "a", ec: 119 },
      { planId: "at-target", category: "a", ec: 120 },
      { planId: "within-hard-cap", category: "a", ec: 124 },
      { planId: "over-hard-cap", category: "a", ec: 125 },
    ];
    const out = summariseCohortProgress(perPlan, rules);
    expect(out.completePlans).toBe(2); // at-target + within-hard-cap
    expect(out.pctComplete).toBe(50);
  });

  it("does not double-count a plan when the EC cap is not a multiple of the bucket size", () => {
    // TU Delft's cap is 65 (maxTotalEC), not a multiple of 20 — a 70-EC plan
    // must land in exactly one bucket ("65+"), not also in "60-80".
    const perPlan = [{ planId: "p1", category: "a", ec: 70 }];
    const out = summariseCohortProgress(perPlan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(out.buckets.find((b) => b.label === "60–65")).toMatchObject({ count: 0 });
    expect(out.buckets.at(-1)).toMatchObject({ label: "65+", count: 1 });
    const totalBucketed = out.buckets.reduce((s, b) => s + b.count, 0);
    expect(totalBucketed).toBe(1);
  });

  it("does not count a plan over the tenant's own max as complete", () => {
    // 70 EC clears TU Delft's 60-EC floor but breaks its 65-EC ceiling — not complete.
    const perPlan = [
      { planId: "p1", category: "a", ec: 70 },
      { planId: "p2", category: "a", ec: 62 },
    ];
    const out = summariseCohortProgress(perPlan, { minTotalEC: 60, maxTotalEC: 65 });
    expect(out.completePlans).toBe(1);
    expect(out.pctComplete).toBe(50);
  });
});

describe("summarisePpdCoverage", () => {
  it("returns null when the tenant configures neither ppdMin nor ppdMax", () => {
    expect(summarisePpdCoverage([{ planId: "p1", category: "ppd", ec: 4 }], {})).toBeNull();
  });

  it("counts a plan with zero PPD EC as below the minimum, not absent from the denominator", () => {
    const perPlan = [
      { planId: "p1", category: "ppd", ec: 8 },
      { planId: "p1", category: "me", ec: 20 },
      { planId: "p2", category: "me", ec: 30 }, // never touches "ppd" at all
    ];
    const out = summarisePpdCoverage(perPlan, { ppdMin: 4, ppdMax: 12 });
    expect(out.planCount).toBe(2);
    expect(out.pctWithinBand).toBe(50);
    expect(out.belowMin).toBe(1);
    expect(out.avgEc).toBe(4);
  });

  it("flags a plan over the max as above, not within, the band", () => {
    const out = summarisePpdCoverage([{ planId: "p1", category: "ppd", ec: 16 }], { ppdMin: 4, ppdMax: 12 });
    expect(out.pctWithinBand).toBe(0);
    expect(out.aboveMax).toBe(1);
    expect(out.belowMin).toBe(0);
  });
});

describe("getRegulationCoverage", () => {
  it("derives TUM-style category and cohort attainment from one tenant-scoped query", async () => {
    executeQueue.push({
      rows: [
        { plan_id: "p1", category: "methods", ec_sum: 20 },
        { plan_id: "p2", category: "methods", ec_sum: 10 },
        { plan_id: "p3", category: "__empty_plan__", ec_sum: 0 },
      ],
    });

    const out = await getRegulationCoverage(mockDb, 7, {
      minTotalEC: 20,
      categoryMinimums: [{ category: "methods", min: 15 }],
    });

    // Three students is under the k=5 floor: counts survive, statistics don't.
    expect(out.cohortProgress.planCount).toBe(3);
    expect(out.cohortProgress).toEqual(expect.objectContaining({ pctComplete: null, suppressed: true }));
    expect(out.categoryCoverage.categories[0]).toEqual(
      expect.objectContaining({ planCount: 3, meetingMin: null, pctMeetingMin: null, suppressed: true })
    );
    expect(out.categoryCoverage.unmappedCategories).toEqual([]);
    expect(out.ppdCoverage).toBeNull();
    expect(mockDb.execute).toHaveBeenCalledTimes(1);
  });

  it("reports statistics once the cohort reaches five students", async () => {
    executeQueue.push({
      rows: ["p1", "p2", "p3", "p4", "p5"].map((id, i) => ({
        plan_id: id,
        category: "methods",
        ec_sum: i < 2 ? 20 : 10,
      })),
    });
    const out = await getRegulationCoverage(mockDb, 7, {
      minTotalEC: 20,
      categoryMinimums: [{ category: "methods", min: 15 }],
    });
    expect(out.categoryCoverage.categories[0]).toEqual(expect.objectContaining({ meetingMin: 2, pctMeetingMin: 40 }));
    expect(out.cohortProgress).toEqual(expect.objectContaining({ completePlans: 2, pctComplete: 40 }));
    expect(out.cohortProgress.suppressed).toBeUndefined();
  });

  it("reads one current plan per student, students only, custom EC included", async () => {
    executeQueue.push({ rows: [] });
    await getRegulationCoverage(mockDb, 7, {});
    const text = sqlText(mockDb.execute.mock.calls[0][0]);
    expect(text).toMatch(/DISTINCT ON \(p\.user_id\)/);
    expect(text).toMatch(/m\.role = 'student'/);
    expect(text).toMatch(/ORDER BY p\.user_id, p\.updated_at DESC/);
    expect(text).toMatch(/FROM current_plans p/);
    expect(text).toMatch(/coalesce\(c\.ec, pc\.custom_ec\)/);
  });
});

// Flattens a drizzle sql`` object, including nested fragments like
// currentPlansCte, into its literal text (params dropped).
function sqlText(q) {
  if (!q || typeof q !== "object") return "";
  if (Array.isArray(q.value)) return q.value.join("");
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(sqlText).join("");
  return "";
}

describe("floorRegulationCoverage", () => {
  it("nulls histogram buckets holding 1-4 students and keeps empty and large ones", () => {
    const perPlan = Array.from({ length: 8 }, (_, i) => ({ planId: `p${i}`, category: "x", ec: i < 6 ? 10 : 50 }));
    const out = floorRegulationCoverage({
      cohortProgress: summariseCohortProgress(perPlan, { minTotalEC: 60, maxTotalEC: 60 }),
      categoryCoverage: null,
      ppdCoverage: null,
    });
    const byLabel = Object.fromEntries(out.cohortProgress.buckets.map((b) => [b.label, b]));
    expect(byLabel["0–20"]).toEqual(expect.objectContaining({ count: 6 }));
    expect(byLabel["40–60"]).toEqual(expect.objectContaining({ count: null, suppressed: true }));
    expect(byLabel["20–40"]).toEqual(expect.objectContaining({ count: 0 }));
  });

  it("suppresses a PPD band describing fewer than five students", () => {
    const out = floorRegulationCoverage({
      cohortProgress: null,
      categoryCoverage: null,
      ppdCoverage: summarisePpdCoverage([{ planId: "p1", category: "ppd", ec: 4 }], { ppdMin: 4, ppdMax: 12 }),
    });
    expect(out.ppdCoverage).toEqual(expect.objectContaining({ planCount: 1, withinBand: null, suppressed: true }));
  });
});

describe("getModuleColumnBalance", () => {
  const rules = {
    moduleColumns: [
      { key: "STRUKTUR", n: 4, track: "STRUKTUR", label: "Structure", min: 5, max: null },
      { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
    ],
  };

  it("joins catalogue supply to planned demand and derives pressure and reach", async () => {
    executeQueue.push({
      rows: [
        { col: "STRUKTUR", course_count: 5, ec_offered: 25 },
        { col: "__none__", course_count: 100, ec_offered: 500 },
      ],
    });
    executeQueue.push({
      rows: [
        { col: "STRUKTUR", students: 20, distinct_modules: 4, ec_planned: 100 },
        { col: "__none__", students: 8, distinct_modules: 8, ec_planned: 40 },
      ],
    });
    executeQueue.push({ rows: [{ c: 40 }] });

    const out = await getModuleColumnBalance(mockDb, 1, rules);
    const struktur = out.columns.find((c) => c.key === "STRUKTUR");
    expect(struktur).toMatchObject({
      catalogueCourses: 5,
      students: 20,
      avgEcPerStudent: 5,
      pressure: 4, // 20 students / 5 modules offered
      reachPct: 50, // 20 of 40 students with a current plan
    });
    // track: null maps onto the "no column tag" bucket, not onto a missing key.
    expect(out.columns.find((c) => c.key === "FLEX").catalogueCourses).toBe(100);
  });

  it("reports zeroes for a configured column with no catalogue and no demand", async () => {
    executeQueue.push({ rows: [] });
    executeQueue.push({ rows: [] });
    executeQueue.push({ rows: [{ c: 0 }] });
    const out = await getModuleColumnBalance(mockDb, 1, rules);
    expect(out.columns[0]).toMatchObject({ catalogueCourses: 0, students: 0, pressure: null, reachPct: null });
  });

  it("returns null when the tenant has no module columns configured", async () => {
    expect(await getModuleColumnBalance(mockDb, 1, {})).toBeNull();
    expect(await getModuleColumnBalance(mockDb, 1, { moduleColumns: [] })).toBeNull();
    expect(mockDb.execute).not.toHaveBeenCalled();
  });
});

describe("TUM-style module-column correlations", () => {
  const rules = {
    moduleColumns: [{ key: "STRUKTUR", n: 4, track: "STRUKTUR", label: "Structure", min: 5, max: null }],
  };

  it("getDominantColumnElectivePicks returns null with no moduleColumns configured (TU Delft no-op)", async () => {
    expect(await getDominantColumnElectivePicks(mockDb, 1, {})).toBeNull();
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("getDominantColumnElectivePicks shapes rows and echoes the configured categories", async () => {
    executeQueue.push({
      rows: [{ col: "STRUKTUR", code: "WM001", name: "Ethics", category: "schluesselkompetenzen", students: 12 }],
    });
    const out = await getDominantColumnElectivePicks(mockDb, 1, rules);
    expect(out).toMatchObject({
      category: "mastermodule",
      electiveCategories: ["ergaenzungen", "schluesselkompetenzen"],
      rows: [{ col: "STRUKTUR", code: "WM001", students: 12 }],
    });
  });

  it("getElectiveAbandonment shapes rows and derives the share of the adding cohort", async () => {
    executeQueue.push({
      rows: [{ code: "WM001", name: "Ethics", category: "schluesselkompetenzen", added: 20, removed: 9 }],
    });
    const out = await getElectiveAbandonment(mockDb, 1);
    expect(out).toMatchObject({
      sinceDays: 365,
      minCohort: 5,
      rows: [{ code: "WM001", name: "Ethics", added: 20, removed: 9, abandonRate: 45 }],
    });
  });

  it("getElectiveAbandonment caps the share at 100 when removals outnumber adds in the window", async () => {
    // Legitimate: a module added before the window opened and removed inside it
    // yields removed > added. Reporting 140% would read as a bug to a coordinator.
    executeQueue.push({ rows: [{ code: "WM002", name: "Optics", category: "ergaenzungen", added: 5, removed: 7 }] });
    const out = await getElectiveAbandonment(mockDb, 1);
    expect(out.rows[0].abandonRate).toBe(100);
  });

  it("getElectiveAbandonment clamps sinceDays into range rather than trusting the caller", async () => {
    executeQueue.push({ rows: [] });
    expect((await getElectiveAbandonment(mockDb, 1, { sinceDays: 99999 })).sinceDays).toBe(3650);
    executeQueue.push({ rows: [] });
    expect((await getElectiveAbandonment(mockDb, 1, { sinceDays: 0 })).sinceDays).toBe(1);
  });

  it("getModuleColumnCooccurrence returns null with no moduleColumns configured", async () => {
    expect(await getModuleColumnCooccurrence(mockDb, 1, {})).toBeNull();
  });

  it("getModuleColumnCooccurrence shapes column pairs", async () => {
    executeQueue.push({ rows: [{ column_a: "ANTRIEB", column_b: "DYNAMIK", plans: 9 }] });
    const out = await getModuleColumnCooccurrence(mockDb, 1, rules);
    expect(out.pairs).toEqual([{ column_a: "ANTRIEB", column_b: "DYNAMIK", plans: 9 }]);
  });

  it("getModuleAffinity returns null with no moduleColumns configured", async () => {
    expect(await getModuleAffinity(mockDb, 1, {})).toBeNull();
  });

  it("getModuleAffinity shapes module pairs", async () => {
    executeQueue.push({ rows: [{ module_a: "MW2153", module_b: "MW9999", plans: 6 }] });
    const out = await getModuleAffinity(mockDb, 1, rules);
    expect(out.pairs).toEqual([{ module_a: "MW2153", module_b: "MW9999", plans: 6 }]);
  });

  it("getColumnTermLoad returns null with no moduleColumns configured", async () => {
    expect(await getColumnTermLoad(mockDb, 1, {})).toBeNull();
  });

  it("getColumnTermLoad shapes per-column, per-term demand", async () => {
    executeQueue.push({ rows: [{ col: "STRUKTUR", term: 2, students: 5, ec_planned: 25 }] });
    const out = await getColumnTermLoad(mockDb, 1, rules);
    expect(out.rows).toEqual([{ col: "STRUKTUR", term: 2, students: 5, ecPlanned: 25 }]);
  });
});

describe("TU Delft-style track/profile correlations", () => {
  it("getTrackProfileElectiveMatrix returns null when no track-tagged plans exist (TUM no-op)", async () => {
    executeQueue.push({ rows: [] });
    expect(await getTrackProfileElectiveMatrix(mockDb, 1, {})).toBeNull();
  });

  it("getTrackProfileElectiveMatrix shapes rows and echoes the default elective categories", async () => {
    executeQueue.push({
      rows: [
        {
          track_code: "ASM",
          profile_code: "AERO",
          code: "AE1234",
          name: "Aeroacoustics",
          category: "me",
          ec: 5,
          students: 8,
          plans: 8,
        },
      ],
    });
    const out = await getTrackProfileElectiveMatrix(mockDb, 1, {});
    expect(out).toMatchObject({
      electiveCategories: ["ppd", "me"],
      rows: [{ trackCode: "ASM", profileCode: "AERO", code: "AE1234", students: 8, ec: 5 }],
    });
  });

  it("getPpdAdherenceByTrackProfile returns null (and never queries) when no PPD band is configured", async () => {
    expect(await getPpdAdherenceByTrackProfile(mockDb, 1, {})).toBeNull();
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("getPpdAdherenceByTrackProfile shapes adherence rows worst-first", async () => {
    executeQueue.push({
      rows: [{ track_code: "CO", profile_code: "STR", plans: 6, within_band: 2, avg_ppd_ec: 2.5 }],
    });
    const out = await getPpdAdherenceByTrackProfile(mockDb, 1, { ppdMin: 4, ppdMax: 12 });
    expect(out).toMatchObject({
      min: 4,
      max: 12,
      rows: [{ trackCode: "CO", profileCode: "STR", plans: 6, withinBand: 2, pctWithinBand: 33 }],
    });
  });

  it("getElectiveUptakeByTrack returns null when no eligible-track plans exist", async () => {
    executeQueue.push({ rows: [] });
    expect(await getElectiveUptakeByTrack(mockDb, 1, {})).toBeNull();
  });

  it("getElectiveUptakeByTrack shapes uptake percentages scoped to the eligible track", async () => {
    executeQueue.push({
      rows: [
        {
          track_code: "SP",
          course_code: "AE9999",
          name: "Rare Elective",
          category: "ppd",
          track_plans: 20,
          plans_picked: 1,
        },
      ],
    });
    const out = await getElectiveUptakeByTrack(mockDb, 1, {});
    expect(out.rows).toEqual([
      {
        trackCode: "SP",
        code: "AE9999",
        name: "Rare Elective",
        category: "ppd",
        trackPlans: 20,
        plansPicked: null,
        pctUptake: null,
        suppressed: true, // 1 picker is under the k=5 floor
      },
    ]);
  });

  it("getElectivePairsByTrackProfile returns null when no co-occurring pairs clear the cohort floor", async () => {
    executeQueue.push({ rows: [] });
    expect(await getElectivePairsByTrackProfile(mockDb, 1, {})).toBeNull();
  });

  it("getElectivePairsByTrackProfile shapes co-occurrence pairs", async () => {
    executeQueue.push({
      rows: [{ track_code: "FPP", profile_code: null, course_a: "AE1001", course_b: "AE2002", plans: 7 }],
    });
    const out = await getElectivePairsByTrackProfile(mockDb, 1, {});
    expect(out.rows).toEqual([{ trackCode: "FPP", profileCode: null, courseA: "AE1001", courseB: "AE2002", plans: 7 }]);
  });

  it("getTermLoadByTrackProfile returns null when no track-tagged plans exist", async () => {
    executeQueue.push({ rows: [] });
    expect(await getTermLoadByTrackProfile(mockDb, 1)).toBeNull();
  });

  it("getTermLoadByTrackProfile shapes per-track, per-term load", async () => {
    executeQueue.push({
      rows: [{ track_code: "AWE", profile_code: "WIND", term: 2, plans: 6, total_ec: 30 }],
    });
    const out = await getTermLoadByTrackProfile(mockDb, 1);
    expect(out.rows).toEqual([
      { trackCode: "AWE", profileCode: "WIND", term: 2, plans: 6, totalEc: 30, avgEcPerPlan: 5 },
    ]);
  });
});

describe("getCatalogueHealth", () => {
  it("turns per-field gaps into completeness percentages and lists unused modules", async () => {
    executeQueue.push({
      rows: [
        {
          total: 10,
          missing_desc: 2,
          missing_assessment: 5,
          no_prereqs: 10,
          missing_translation: 0,
          no_term: 0,
        },
      ],
    });
    executeQueue.push({ rows: [{ code: "A", name: "Unused A", ec: 5, category: "ergaenzungen" }] });

    const out = await getCatalogueHealth(mockDb, 1);
    expect(out.total).toBe(10);
    expect(out.fields.find((f) => f.key === "desc")).toMatchObject({ present: 8, pct: 80 });
    expect(out.fields.find((f) => f.key === "prereqs")).toMatchObject({ present: 0, pct: 0 });
    expect(out.neverChosenCount).toBe(1);
    expect(out.neverChosenPct).toBe(10);
    // "Never chosen" is judged against each student's current plan: a course
    // left only in an abandoned duplicate plan row is unused too (2026-10-04).
    const deadSql = sqlText(mockDb.execute.mock.calls[1][0]);
    expect(deadSql).toContain("FROM current_plans p");
    expect(deadSql).not.toContain("JOIN plans p");
  });

  it("does not divide by zero on an empty catalogue", async () => {
    executeQueue.push({ rows: [{ total: 0 }] });
    executeQueue.push({ rows: [] });
    const out = await getCatalogueHealth(mockDb, 1);
    expect(out.total).toBe(0);
    expect(out.fields.every((f) => f.pct === null)).toBe(true);
    expect(out.neverChosenPct).toBeNull();
  });
});

describe("getAdvisingImpact", () => {
  it("only counts deliberate help-seeking events, at the documented rates", async () => {
    executeQueue.push({
      rows: [
        { type: "ai_interest_search", count: 10 },
        { type: "ai_fix_conflicts_run", count: 5 },
        { type: "plan_validation", count: 30 },
        { type: "plan_exported_pdf", count: 4 },
        // Must contribute nothing: browsing is not an advising interaction.
        { type: "page_view", count: 5000 },
        { type: "browse_opened", count: 900 },
      ],
    });
    const out = await getAdvisingImpact(mockDb, 1);
    expect(out.aiInteractions).toBe(15);
    expect(out.validations).toBe(30);
    expect(out.exports).toBe(4);
    expect(out.minutesSaved).toBe(15 * 6 + 30 * 4);
    expect(out.hoursSaved).toBe(3.5);
  });

  it("clamps the lookback window", async () => {
    executeQueue.push({ rows: [] });
    const out = await getAdvisingImpact(mockDb, 1, { sinceDays: 99999 });
    expect(out.sinceDays).toBe(3650);
    expect(out.hoursSaved).toBe(0);
  });
});

describe("getStructureDistribution", () => {
  it("returns null when the tenant has no planStructure config", async () => {
    const out = await getStructureDistribution(mockDb, 1, {});
    expect(out).toBeNull();
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("computes counts and percentages per mode, respecting the k=5 floor already applied in SQL", async () => {
    executeQueue.push({
      rows: [
        { mode: "fullTime", students: 12 },
        { mode: "partTime", students: 6 },
      ],
    });
    const out = await getStructureDistribution(mockDb, 1, { planStructure: { baseCount: 4 } });
    expect(out.minCohort).toBe(5);
    expect(out.total).toBe(18);
    expect(out.rows).toEqual([
      { mode: "fullTime", students: 12, pct: 67 },
      { mode: "partTime", students: 6, pct: 33 },
    ]);
  });

  it("returns an empty distribution when no mode clears the k=5 floor", async () => {
    executeQueue.push({ rows: [] });
    const out = await getStructureDistribution(mockDb, 1, { planStructure: { baseCount: 4 } });
    expect(out).toEqual({ minCohort: 5, total: 0, rows: [] });
  });
});

describe("demandToCsv", () => {
  it("emits one row per module per term with the tenant's own term labels", () => {
    const csv = demandToCsv(
      {
        terms: [
          {
            term: 1,
            courses: [
              {
                code: "A",
                name: "Alpha",
                ec: 5,
                category: "mastermodule",
                columns: ["FLUID"],
                students: 7,
                electiveStudents: 7,
                requiredStudents: 0,
                studentEc: 35,
              },
            ],
          },
        ],
      },
      (t) => `WS (Sem ${t})`
    );
    const [header, row] = csv.trim().split("\n");
    expect(header).toBe(
      "programme_term,programme_term_label,module_code,module_name,ec,category,columns,students,elective_students,compulsory_students,student_ec"
    );
    expect(row).toBe("1,WS (Sem 1),A,Alpha,5,mastermodule,FLUID,7,7,0,35");
  });

  it("quotes cells containing separators or quotes", () => {
    const csv = demandToCsv({
      terms: [
        {
          term: 2,
          courses: [
            {
              code: "B",
              name: 'Structures, "advanced"',
              ec: 5,
              category: null,
              columns: ["A", "B"],
              students: 1,
              studentEc: 5,
            },
          ],
        },
      ],
    });
    expect(csv).toContain('"Structures, ""advanced"""');
    // Multi-value column list stays a single space-joined cell.
    expect(csv).toContain(",A B,");
  });

  it("neutralises spreadsheet formulas in text cells, never in numbers", () => {
    const course = { ec: 5, category: "@cat", columns: ["+X"], students: 7, studentEc: 35 };
    const csv = demandToCsv(
      {
        terms: [
          {
            term: 1,
            courses: [
              { ...course, code: "=HYPERLINK(1)", name: "-2+3" },
              { ...course, code: "C", name: "\tTab", electiveStudents: -1 },
            ],
          },
        ],
      },
      () => "=cmd"
    );
    const [, a, b] = csv.trim().split("\n");
    expect(a).toBe("1,'=cmd,'=HYPERLINK(1),'-2+3,5,'@cat,'+X,7,,,35");
    expect(b.split(",")[3]).toBe("'\tTab");
    expect(b.split(",")[8]).toBe("-1");
  });

  it("neutralises a formula behind a line break or a ';' (German Excel splits there)", () => {
    const course = { ec: 5, students: 7, studentEc: 35 };
    const csv = demandToCsv({
      terms: [
        {
          term: 1,
          courses: [
            { ...course, code: "C1", name: "\r=HYPERLINK(1)" },
            { ...course, code: "C2", name: "x;=HYPERLINK(1)" },
          ],
        },
      ],
    });
    expect(csv).toContain(",\"'\r'=HYPERLINK(1)\",");
    expect(csv).toContain(',"x;\'=HYPERLINK(1)",');
    // Ordinary line breaks are left as they are.
    const plain = demandToCsv({ terms: [{ term: 1, courses: [{ ...course, code: "C3", name: "Intro\r\nPart 2" }] }] });
    expect(plain).toContain(',"Intro\r\nPart 2",');
  });

  it("quotes a bare carriage return so it cannot split a row", () => {
    const course = { code: "C", name: "a\rb", ec: 5, students: 7, studentEc: 35 };
    const csv = demandToCsv({ terms: [{ term: 1, courses: [course] }] });
    expect(csv.split("\n")[1]).toContain(',"a\rb",');
  });
});

// IDE pilot spec S4.1 (docs/plans/2026-09-23-ide-tenant.md): a rule scoped to
// tracks is measured against the plans on those tracks only; two rules on one
// category stay two rows.
describe("summariseCategoryCoverage — track-scoped rules (IDE S4.1)", () => {
  const rules = [
    { category: "theme_spd", label: "SPD theme (choose 2)", min: 10, tracks: ["SPD"] },
    { category: "theme_spd", label: "SPD theme (choose 3)", min: 15, tracks: ["SPD24"] },
    { category: "thesis", label: "Graduation project", min: 30, max: 30 },
  ];
  const perPlan = [
    { planId: "a", trackCode: "SPD", category: "theme_spd", ec: 10 },
    { planId: "b", trackCode: "SPD", category: "theme_spd", ec: 5 },
    { planId: "c", trackCode: "SPD24", category: "theme_spd", ec: 10 },
    { planId: "d", trackCode: "DFI", category: "thesis", ec: 30 },
  ];

  it("counts each scoped rule over its own tracks' plans only", () => {
    const out = summariseCategoryCoverage(perPlan, rules);
    expect(out.planCount).toBe(4);
    const [spd, spd24, thesis] = out.categories;
    expect(spd).toEqual(
      expect.objectContaining({
        label: "SPD theme (choose 2)",
        planCount: 2,
        meetingMin: 1,
        pctMeetingMin: 50,
        tracks: ["SPD"],
      })
    );
    expect(spd24).toEqual(
      expect.objectContaining({
        label: "SPD theme (choose 3)",
        planCount: 1,
        meetingMin: 0,
        pctMeetingMin: 0,
        tracks: ["SPD24"],
      })
    );
    // Unscoped: every plan, and no `tracks` key (the pre-IDE row shape).
    expect(thesis.planCount).toBe(4);
    expect(thesis.meetingMin).toBe(1);
    expect(thesis).not.toHaveProperty("tracks");
  });

  it("the per-plan query reads the plan's track", async () => {
    executeQueue.push({ rows: [{ plan_id: "p1", track_code: "SPD", category: "theme_spd", ec_sum: 10 }] });
    const out = await getRegulationCoverage(mockDb, 7, { categoryMinimums: rules });
    const query = mockDb.execute.mock.calls[0][0];
    const text = query.queryChunks.map((ch) => (typeof ch === "object" && ch?.value ? ch.value.join("") : "")).join("");
    expect(text).toMatch(/p\.track_code AS track_code/);
    expect(text).toMatch(/GROUP BY 1, 2, 3/);
    // One student is below the floor: the count survives, the rest is withheld.
    expect(out.categoryCoverage.categories[0]).toEqual(
      expect.objectContaining({ planCount: 1, meetingMin: null, suppressed: true })
    );
    expect(out.categoryCoverage.categories[1]).toEqual(expect.objectContaining({ planCount: 0, pctMeetingMin: null }));
  });
});

// ── P1 privacy floor: one current plan per student, floor on distinct students ──
// db.execute is mocked, so these tests pin the generated SQL text: every
// student count reads current_plans, and every HAVING floor is on
// count(DISTINCT … user_id) against the shared MIN_COHORT_K (5).

// Flattens a drizzle sql`` object, nested fragments included. Bound params
// render as ⟨value⟩ so the floor value itself can be asserted.
function flatSql(q) {
  if (q == null) return "";
  if (typeof q !== "object") return `⟨${q}⟩`;
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(flatSql).join("");
  if (Array.isArray(q.value)) return q.value.join("");
  if ("value" in q) return `⟨${q.value}⟩`;
  return "";
}

const allSql = () => mockDb.execute.mock.calls.map((c) => flatSql(c[0]));

// The part of a query after the current_plans CTE — the CTE itself is the one
// place allowed to read `plans` directly.
const afterCte = (text) => text.slice(text.indexOf("ORDER BY p.user_id, p.updated_at DESC, p.id") + 1);

function expectStudentFloor(text) {
  expect(text).toMatch(/DISTINCT ON \(p\.user_id\)/);
  expect(text).toMatch(/m\.role = 'student'/);
  expect(text).toMatch(/current_plans/);
  expect(afterCte(text)).not.toMatch(/\b(FROM|JOIN) plans\b/);
  expect(text).toMatch(/HAVING count\(DISTINCT [a-z]*\.?user_id\) >= ⟨5⟩/);
  expect(text).not.toMatch(/HAVING count\(\*\)/);
  expect(text).not.toMatch(/HAVING count\(DISTINCT [a-z]*\.?(id|plan_id)\)/);
}

describe("P1 privacy floor — module-column queries", () => {
  const rules = {
    moduleColumns: [{ key: "STRUKTUR", n: 4, track: "STRUKTUR", label: "Structure", min: 5, max: null }],
  };

  it("getModuleColumnBalance floors each column on distinct students and divides reach by students", async () => {
    await getModuleColumnBalance(mockDb, 1, rules);
    const [supply, demand, denominator] = allSql();
    expect(supply).toMatch(/FROM courses c/);
    expectStudentFloor(demand);
    expect(demand).toMatch(/FROM current_plans p/);
    expect(denominator).toMatch(/SELECT count\(\*\)::int AS c FROM current_plans/);
    expect(afterCte(denominator)).not.toMatch(/\bFROM plans\b/);
  });

  it("getModuleColumnBalance reads a floored-out column as zero demand", async () => {
    executeQueue.push({ rows: [{ col: "STRUKTUR", course_count: 4, ec_offered: 20 }] });
    executeQueue.push({ rows: [] }); // the column's 3 students were dropped by HAVING
    executeQueue.push({ rows: [{ c: 30 }] });
    const out = await getModuleColumnBalance(mockDb, 1, rules);
    expect(out.planCount).toBe(30);
    expect(out.columns[0]).toMatchObject({ catalogueCourses: 4, students: 0, reachPct: 0, pressure: 0 });
  });

  it.each([
    ["getDominantColumnElectivePicks", getDominantColumnElectivePicks],
    ["getModuleColumnCooccurrence", getModuleColumnCooccurrence],
    ["getModuleAffinity", getModuleAffinity],
    ["getColumnTermLoad", getColumnTermLoad],
  ])("%s counts distinct students over current_plans", async (_name, fn) => {
    await fn(mockDb, 1, rules);
    expectStudentFloor(allSql()[0]);
  });

  it("module and column pairs are joined per student, not per plan", async () => {
    await getModuleColumnCooccurrence(mockDb, 1, rules);
    await getModuleAffinity(mockDb, 1, rules);
    const [cooc, aff] = allSql();
    expect(cooc).toMatch(/a\.user_id = b\.user_id/);
    expect(aff).toMatch(/a\.user_id = b\.user_id/);
    expect(aff).toMatch(/SELECT DISTINCT p\.user_id, pc\.course_code/);
  });

  it("GROUP BY uses ordinals, never a repeated template param", async () => {
    await getModuleColumnBalance(mockDb, 1, rules);
    await getDominantColumnElectivePicks(mockDb, 1, rules);
    await getModuleColumnCooccurrence(mockDb, 1, rules);
    await getModuleAffinity(mockDb, 1, rules);
    await getColumnTermLoad(mockDb, 1, rules);
    for (const text of allSql()) expect(text).not.toMatch(/GROUP BY[^\n]*⟨/);
  });
});

describe("P1 privacy floor — track/profile queries", () => {
  const rules = { ppdMin: 10, ppdMax: 20 };

  it.each([
    ["getTrackProfileElectiveMatrix", getTrackProfileElectiveMatrix],
    ["getPpdAdherenceByTrackProfile", getPpdAdherenceByTrackProfile],
    ["getElectivePairsByTrackProfile", getElectivePairsByTrackProfile],
    ["getTermLoadByTrackProfile", getTermLoadByTrackProfile],
  ])("%s floors on distinct students over current_plans", async (_name, fn) => {
    await fn(mockDb, 1, rules);
    expectStudentFloor(allSql()[0]);
  });

  it("getElectiveUptakeByTrack sizes each track cohort in distinct students over current_plans", async () => {
    await getElectiveUptakeByTrack(mockDb, 1, rules);
    const text = allSql()[0];
    expect(text).toMatch(/DISTINCT ON \(p\.user_id\)/);
    expect(afterCte(text)).not.toMatch(/\b(FROM|JOIN) plans\b/);
    expect(text).toMatch(/count\(DISTINCT user_id\)::int AS plans\s+FROM current_plans/);
    expect(text).toMatch(/count\(DISTINCT p\.user_id\)::int AS plans_picked/);
    expect(text).toMatch(/WHERE coalesce\(cs\.plans, 0\) >= ⟨5⟩/);
  });

  it("getPpdAdherenceByTrackProfile keeps ORDER BY arithmetic outside the aliasing subquery", async () => {
    await getPpdAdherenceByTrackProfile(mockDb, 1, rules);
    expect(allSql()[0]).toMatch(/\) banded[\s\S]*ORDER BY \(within_band::numeric/);
  });

  it("track queries group by ordinals", async () => {
    await getTrackProfileElectiveMatrix(mockDb, 1, rules);
    await getElectivePairsByTrackProfile(mockDb, 1, rules);
    await getTermLoadByTrackProfile(mockDb, 1, rules);
    const [matrix, pairs, termLoad] = allSql();
    expect(matrix).toMatch(/GROUP BY 1, 2, 3, 4, 5, 6/);
    expect(pairs).toMatch(/GROUP BY 1, 2, 3, 4/);
    expect(termLoad).toMatch(/GROUP BY 1, 2, 3/);
  });
});

describe("P1 privacy floor — demand forecast", () => {
  it("reads one current plan per student and floors cells at 5 distinct students", async () => {
    const out = await getDemandForecast(mockDb, 1);
    const text = allSql()[0];
    expect(text).toMatch(/DISTINCT ON \(p\.user_id\)/);
    expect(afterCte(text)).not.toMatch(/\b(FROM|JOIN) plans\b/);
    expect(text).toMatch(/count\(DISTINCT user_id\)::int AS students/);
    expect(text).toMatch(/WHERE d\.students >= ⟨5⟩/);
    expect(out.minStudents).toBe(5);
  });
});
