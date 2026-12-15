import { describe, expect, it } from "vitest";
import { isAerospaceCourse, isCourseAlreadyPassed, isCourseVisibleForProfile } from "../browseFilter.js";
import { moduleColumn } from "../courseHelpers.js";
import { allowedPeriods } from "../planStructure.js";
import { assessmentKind } from "./assessmentKind.js";
import { assessmentMatches, courseOffersQuarter, matchesFilters } from "./filterPredicate.js";

function baseFilters(over) {
  return {
    fQ: 0,
    fEC: 0,
    fCat: "",
    fCol: "",
    fAssess: "",
    filterPPD: false,
    filterME: false,
    filterAerospace: false,
    filterProfile: false,
    ...over,
  };
}

function baseCtx(over) {
  return {
    planCodes: new Set(),
    passedCodes: new Set(),
    track: "",
    profile: "",
    _isTUM: false,
    periodCount: 4,
    offset: 0,
    ...over,
  };
}

const ppdCourse = { code: "P1", name: "PPD course", ec: 5, category: "ppd", quarters: [1, 2], tags: [] };
const meCourse = { code: "M1", name: "ME course", ec: 4, category: "me", quarters: [1], tags: [] };
const aerospaceCourse = {
  code: "AS1",
  name: "Aero course",
  ec: 3,
  category: "elective",
  quarters: [1],
  tags: ["aerospace"],
};
const mastermoduleCourse = {
  code: "MM1",
  name: "Mastermodule course",
  ec: 6,
  category: "mastermodule",
  tracks: ["GESAMT"],
  quarters: [2, 3],
  tags: [],
};
const examCourse = {
  code: "EX1",
  name: "Exam course",
  ec: 5,
  category: "elective",
  quarters: [1],
  assessment: "Written examination",
};
const projectCourse = {
  code: "PJ1",
  name: "Project course",
  ec: 5,
  category: "elective",
  quarters: [1],
  assessment: "Group project report",
};
const noAssessmentCourse = { code: "NA1", name: "No assessment", ec: 5, category: "elective", quarters: [1] };

describe("matchesFilters", () => {
  it("excludes a course already in the plan", () => {
    const ctx = baseCtx({ planCodes: new Set(["P1"]) });
    expect(matchesFilters(ppdCourse, baseFilters(), ctx)).toBe(false);
  });

  it("excludes a course already passed", () => {
    const ctx = baseCtx({ passedCodes: new Set(["P1"]) });
    expect(matchesFilters(ppdCourse, baseFilters(), ctx)).toBe(false);
  });

  it("filterPPD keeps only category ppd", () => {
    const ctx = baseCtx();
    expect(matchesFilters(ppdCourse, baseFilters({ filterPPD: true }), ctx)).toBe(true);
    expect(matchesFilters(meCourse, baseFilters({ filterPPD: true }), ctx)).toBe(false);
  });

  it("filterME keeps only category me", () => {
    const ctx = baseCtx();
    expect(matchesFilters(meCourse, baseFilters({ filterME: true }), ctx)).toBe(true);
    expect(matchesFilters(ppdCourse, baseFilters({ filterME: true }), ctx)).toBe(false);
  });

  it("filterAerospace keeps only aerospace-tagged courses", () => {
    const ctx = baseCtx();
    expect(matchesFilters(aerospaceCourse, baseFilters({ filterAerospace: true }), ctx)).toBe(true);
    expect(matchesFilters(ppdCourse, baseFilters({ filterAerospace: true }), ctx)).toBe(false);
  });

  it("delegates profile visibility to isCourseVisibleForProfile", () => {
    const spaceElective = { code: "SP1", name: "Space", ec: 5, category: "elective", tracks: ["SP"], quarters: [1] };
    const ctx = baseCtx({ track: "ASM", profile: "SS" });
    expect(matchesFilters(spaceElective, baseFilters({ filterProfile: true }), ctx)).toBe(false);
    expect(
      matchesFilters(spaceElective, baseFilters({ filterProfile: true }), baseCtx({ track: "SP", profile: "SS" }))
    ).toBe(true);
  });

  describe("quarter — offset 0 reads course.quarters directly", () => {
    it("matches a course offered in the requested quarter", () => {
      expect(matchesFilters(ppdCourse, baseFilters({ fQ: 1 }), baseCtx())).toBe(true);
    });
    it("excludes a course not offered in the requested quarter", () => {
      expect(matchesFilters(meCourse, baseFilters({ fQ: 2 }), baseCtx())).toBe(false);
    });
  });

  describe("quarter — a non-zero offset re-derives columns through allowedPeriods", () => {
    // AE-style course offered in calendar slots [1, 2]; a spring student
    // (offset 2, periodCount 4) sees those as their OWN columns 3 and 4 — see
    // src/lib/planStructure.js's catalogueSlotOf.
    const course = { code: "SPR1", name: "Spring", ec: 5, category: "elective", quarters: [1, 2] };
    it("maps calendar slot 1 to the spring student's column 3", () => {
      const ctx = baseCtx({ offset: 2, periodCount: 4 });
      expect(matchesFilters(course, baseFilters({ fQ: 3 }), ctx)).toBe(true);
    });
    it("does not match the student's column 1 (calendar slot 3, unused)", () => {
      const ctx = baseCtx({ offset: 2, periodCount: 4 });
      expect(matchesFilters(course, baseFilters({ fQ: 1 }), ctx)).toBe(false);
    });
  });

  it("fEC keeps only courses with the exact EC value", () => {
    const ctx = baseCtx();
    expect(matchesFilters(ppdCourse, baseFilters({ fEC: 5 }), ctx)).toBe(true);
    expect(matchesFilters(meCourse, baseFilters({ fEC: 5 }), ctx)).toBe(false);
  });

  // P2.4 (browse-relevance spec §7), browseEcUpTo flag: "up to N EC".
  it("with ctx.ecUpTo, fEC keeps courses of up to that many EC", () => {
    const ctx = baseCtx({ ecUpTo: true });
    expect(matchesFilters(ppdCourse, baseFilters({ fEC: 5 }), ctx)).toBe(true);
    expect(matchesFilters(meCourse, baseFilters({ fEC: 5 }), ctx)).toBe(true);
    expect(matchesFilters(ppdCourse, baseFilters({ fEC: 4 }), ctx)).toBe(false);
    expect(matchesFilters({ ...meCourse, ec: undefined }, baseFilters({ fEC: 4 }), ctx)).toBe(false);
    expect(matchesFilters({ ...meCourse, ec: null }, baseFilters({ fEC: 4 }), ctx)).toBe(false);
  });

  it("fCat keeps only courses with the exact category", () => {
    const ctx = baseCtx();
    expect(matchesFilters(ppdCourse, baseFilters({ fCat: "ppd" }), ctx)).toBe(true);
    expect(matchesFilters(meCourse, baseFilters({ fCat: "ppd" }), ctx)).toBe(false);
  });

  it("fCol keeps only mastermodule courses in the requested column", () => {
    const ctx = baseCtx();
    expect(matchesFilters(mastermoduleCourse, baseFilters({ fCol: "GESAMT" }), ctx)).toBe(true);
    expect(matchesFilters(mastermoduleCourse, baseFilters({ fCol: "ANTRIEB" }), ctx)).toBe(false);
    expect(matchesFilters(ppdCourse, baseFilters({ fCol: "GESAMT" }), ctx)).toBe(false);
  });

  describe("fAssess", () => {
    const ctx = baseCtx();
    it("exam matches an exam-flavoured assessment string", () => {
      expect(matchesFilters(examCourse, baseFilters({ fAssess: "exam" }), ctx)).toBe(true);
      expect(matchesFilters(projectCourse, baseFilters({ fAssess: "exam" }), ctx)).toBe(false);
    });
    it("noexam matches a project-only assessment string", () => {
      expect(matchesFilters(projectCourse, baseFilters({ fAssess: "noexam" }), ctx)).toBe(true);
      expect(matchesFilters(examCourse, baseFilters({ fAssess: "noexam" }), ctx)).toBe(false);
    });
    it("excludes a course with no assessment text at all", () => {
      expect(matchesFilters(noAssessmentCourse, baseFilters({ fAssess: "exam" }), ctx)).toBe(false);
      expect(matchesFilters(noAssessmentCourse, baseFilters({ fAssess: "noexam" }), ctx)).toBe(false);
    });
  });

  describe("ignoreFacet — skips only the named facet's own gate", () => {
    const ctx = baseCtx();
    it("quarter", () => {
      // fQ=2 would normally exclude ppdCourse's... wait, ppdCourse IS offered
      // in quarter 2 — use meCourse (quarters:[1]) to prove the skip.
      expect(matchesFilters(meCourse, baseFilters({ fQ: 2 }), ctx)).toBe(false);
      expect(matchesFilters(meCourse, baseFilters({ fQ: 2 }), ctx, "quarter")).toBe(true);
    });
    it("ec", () => {
      expect(matchesFilters(meCourse, baseFilters({ fEC: 5 }), ctx)).toBe(false);
      expect(matchesFilters(meCourse, baseFilters({ fEC: 5 }), ctx, "ec")).toBe(true);
    });
    it("category", () => {
      expect(matchesFilters(meCourse, baseFilters({ fCat: "ppd" }), ctx)).toBe(false);
      expect(matchesFilters(meCourse, baseFilters({ fCat: "ppd" }), ctx, "category")).toBe(true);
    });
    it("column", () => {
      expect(matchesFilters(ppdCourse, baseFilters({ fCol: "GESAMT" }), ctx)).toBe(false);
      expect(matchesFilters(ppdCourse, baseFilters({ fCol: "GESAMT" }), ctx, "column")).toBe(true);
    });
    it("assessment", () => {
      expect(matchesFilters(noAssessmentCourse, baseFilters({ fAssess: "exam" }), ctx)).toBe(false);
      expect(matchesFilters(noAssessmentCourse, baseFilters({ fAssess: "exam" }), ctx, "assessment")).toBe(true);
    });
    // Ignoring one facet must not accidentally relax a DIFFERENT active one.
    it("does not relax a facet other than the one named", () => {
      const filters = baseFilters({ fQ: 2, fEC: 999 });
      expect(matchesFilters(ppdCourse, filters, ctx, "quarter")).toBe(false); // still gated by fEC
    });
  });

  describe("discontinued courses", () => {
    // Migration 0039. Without this gate an ASM student could still find
    // AE4ASM002 in Browse and add it on top of the 15 EC AE4ASM010 that
    // absorbed it — 6 EC paid twice, with nothing anywhere saying so.
    const retired = { ...ppdCourse, code: "AE4ASM002", discontinued: true };

    it("never shows a course the university has retired", () => {
      expect(matchesFilters(retired, baseFilters(), baseCtx())).toBe(false);
    });

    it("is not an ignorable facet — no facet count can advertise it", () => {
      // Every ignoreFacet value must still hide it. A facet pill that counts
      // a course the list cannot show is the exact drift this file exists to
      // prevent, and the counts call matchesFilters with each facet ignored.
      for (const facet of [undefined, "quarter", "ec", "category", "column", "assessment"]) {
        expect(matchesFilters(retired, baseFilters(), baseCtx(), facet)).toBe(false);
      }
    });

    it("leaves an ordinary course untouched", () => {
      expect(matchesFilters(ppdCourse, baseFilters(), baseCtx())).toBe(true);
      expect(matchesFilters({ ...ppdCourse, discontinued: false }, baseFilters(), baseCtx())).toBe(true);
    });
  });
});

describe("assessmentMatches", () => {
  it("returns false when the course has no assessment text", () => {
    expect(assessmentMatches(noAssessmentCourse, "exam")).toBe(false);
  });
  it("matches exam wording case-insensitively", () => {
    expect(assessmentMatches({ assessment: "Final EXAM" }, "exam")).toBe(true);
  });
  it("matches a project-only course as noexam", () => {
    expect(assessmentMatches({ assessment: "Take-home assignment" }, "noexam")).toBe(true);
  });
  it("puts exam + project in Has an exam only", () => {
    const mixed = { assessment: "Written exam (60%) and a project report (40%)" };
    expect(assessmentMatches(mixed, "exam")).toBe(true);
    expect(assessmentMatches(mixed, "noexam")).toBe(false);
  });
  it("does not read the bare word 'examination' as an exam", () => {
    const project = { assessment: "The module examination consists of a project work." };
    expect(assessmentMatches(project, "exam")).toBe(false);
    expect(assessmentMatches(project, "noexam")).toBe(true);
  });
});

describe("courseOffersQuarter", () => {
  it("offset 0 reads course.quarters directly", () => {
    expect(courseOffersQuarter({ quarters: [1, 3] }, 3, { offset: 0 })).toBe(true);
    expect(courseOffersQuarter({ quarters: [1, 3] }, 2, { offset: 0 })).toBe(false);
  });
  it("a non-zero offset re-derives the column through allowedPeriods", () => {
    const ctx = { offset: 2, periodCount: 4 };
    expect(courseOffersQuarter({ quarters: [1, 2] }, 3, ctx)).toBe(true);
    expect(courseOffersQuarter({ quarters: [1, 2] }, 1, ctx)).toBe(false);
  });
});

// ── Parity with the pre-extraction inline `filt` ────────────────────────────
// This reimplements BrowseElectives.jsx's ORIGINAL inline predicate body
// verbatim (as it existed before GitHub issue #124 W4 moved it into
// matchesFilters) and asserts the two agree across a matrix of courses and
// filter combinations. A "simplification" that quietly changes behaviour —
// e.g. dropping the offset guard, or an assessment regex edit — fails here
// even if every other test above still passes.
function oldFilt(
  c,
  {
    plan,
    passedCodes,
    filterPPD,
    filterME,
    filterAerospace,
    filterProfile,
    track,
    profile,
    _isTUM,
    fQ,
    periodCount,
    offset,
    fEC,
    fCat,
    fCol,
    fAssess,
  }
) {
  if (plan.find((p) => p.course.code === c.code)) return false;
  if (isCourseAlreadyPassed(c, passedCodes)) return false;
  if (filterPPD && c.category !== "ppd") return false;
  if (filterME && c.category !== "me") return false;
  if (filterAerospace && !isAerospaceCourse(c)) return false;
  if (!isCourseVisibleForProfile(c, { filterProfile, track, profile, _isTUM })) return false;
  if (fQ > 0) {
    const offered = offset
      ? allowedPeriods(c, periodCount, undefined, offset).indexOf(fQ) >= 0
      : (c.quarters || []).indexOf(fQ) >= 0;
    if (!offered) return false;
  }
  if (fEC > 0 && c.ec !== fEC) return false;
  if (fCat && c.category !== fCat) return false;
  if (fCol) {
    const col = moduleColumn(c);
    if (!col || col.key !== fCol) return false;
  }
  // The assessment gate deliberately changed in P0.1 (browse-relevance spec
  // §1); its own behaviour is pinned in assessmentKind.test.js. Parity here
  // covers every other gate around it.
  if (fAssess && assessmentKind(c) !== fAssess) return false;
  return true;
}

const PARITY_COURSES = [
  ppdCourse,
  meCourse,
  aerospaceCourse,
  mastermoduleCourse,
  examCourse,
  projectCourse,
  noAssessmentCourse,
];
const PARITY_PLANS = [[], [{ course: { code: "M1" } }]];
const PARITY_PASSED = [new Set(), new Set(["AS1"])];
const PARITY_CASES = [
  { filters: {}, ctx: {} },
  { filters: { filterPPD: true }, ctx: {} },
  { filters: { filterME: true }, ctx: {} },
  { filters: { filterAerospace: true }, ctx: {} },
  { filters: { filterProfile: true }, ctx: { track: "GESAMT", profile: "SE" } },
  { filters: { fQ: 2 }, ctx: {} },
  { filters: { fQ: 4 }, ctx: { offset: 2, periodCount: 4 } },
  { filters: { fEC: 5 }, ctx: {} },
  { filters: { fCat: "mastermodule" }, ctx: {} },
  { filters: { fCol: "GESAMT" }, ctx: {} },
  { filters: { fAssess: "exam" }, ctx: {} },
  { filters: { fAssess: "noexam" }, ctx: {} },
];

describe("matchesFilters — parity with the pre-extraction inline filt", () => {
  for (const plan of PARITY_PLANS) {
    for (const passedCodes of PARITY_PASSED) {
      for (const { filters: filtersExtra, ctx: ctxExtra } of PARITY_CASES) {
        const label = `plan=${JSON.stringify(plan.map((p) => p.course.code))} passed=${JSON.stringify([...passedCodes])} filters=${JSON.stringify(filtersExtra)} ctx=${JSON.stringify(ctxExtra)}`;
        it(`matches old filt for ${label}`, () => {
          const filters = baseFilters(filtersExtra);
          const ctx = baseCtx({ planCodes: new Set(plan.map((p) => p.course.code)), passedCodes, ...ctxExtra });
          for (const c of PARITY_COURSES) {
            const expected = oldFilt(c, {
              plan,
              passedCodes,
              filterPPD: filters.filterPPD,
              filterME: filters.filterME,
              filterAerospace: filters.filterAerospace,
              filterProfile: filters.filterProfile,
              track: ctx.track,
              profile: ctx.profile,
              _isTUM: ctx._isTUM,
              fQ: filters.fQ,
              periodCount: ctx.periodCount,
              offset: ctx.offset,
              fEC: filters.fEC,
              fCat: filters.fCat,
              fCol: filters.fCol,
              fAssess: filters.fAssess,
            });
            expect(matchesFilters(c, filters, ctx)).toBe(expected);
          }
        });
      }
    }
  }
});
