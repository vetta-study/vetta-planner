import { describe, expect, it } from "vitest";
import { computeFacetCounts, facetHasAnyMatches } from "./facetCounts.js";

function filters(over) {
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

function ctx(over) {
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

// Mirrors the fixture in src/components/BrowseElectives.dom.test.jsx so a
// change here and a change there should always move together.
const COURSES = [
  { code: "AE1000", name: "Aerodynamics", ec: 5, category: "ppd", quarters: [1, 2], tags: [] },
  { code: "AE2000", name: "Structures", ec: 4, category: "me", quarters: [1], tags: [] },
  { code: "AE3000", name: "Propulsion", ec: 5, category: "ppd", quarters: [2], tags: [] },
];
const OPTIONS = { ecOptions: [0, 4, 5], categoryOptions: [], columns: [] };

describe("computeFacetCounts — shape, no active filters", () => {
  it("counts every quarter option, including the two nothing runs in", () => {
    const counts = computeFacetCounts(COURSES, filters(), ctx(), OPTIONS);
    expect(counts.quarter).toEqual({ 0: 3, 1: 2, 2: 2, 3: 0, 4: 0 });
  });

  it("counts every EC option", () => {
    const counts = computeFacetCounts(COURSES, filters(), ctx(), OPTIONS);
    expect(counts.ec).toEqual({ 0: 3, 4: 1, 5: 2 });
  });

  it("with ctx.ecUpTo, counts EC options cumulatively ('up to N', P2.4)", () => {
    const counts = computeFacetCounts(COURSES, filters({ fEC: 4 }), ctx({ ecUpTo: true }), OPTIONS);
    expect(counts.ec).toEqual({ 0: 3, 4: 1, 5: 3 });
    // Every other facet sees "up to 4": only AE2000 (4 EC, Q1).
    expect(counts.quarter).toEqual({ 0: 1, 1: 1, 2: 0, 3: 0, 4: 0 });
  });

  it("counts category/column/assessment 'All' buckets and their sub-options", () => {
    const counts = computeFacetCounts(COURSES, filters(), ctx(), OPTIONS);
    expect(counts.category).toEqual({ "": 3, ppd: 2, me: 1 });
    expect(counts.column).toEqual({ "": 3 }); // no mastermodule courses in this fixture
    expect(counts.assessment).toEqual({ "": 3, exam: 0, noexam: 0 }); // no assessment text at all
  });
});

// The rule STEP 2 exists to enforce: a facet's own currently-active filter
// must never gate its own count, or every option reads either "all" or "0".
describe("computeFacetCounts — a facet's own filter is excluded from its own count", () => {
  it("still shows the non-selected EC options with their real counts once an EC value is selected", () => {
    const counts = computeFacetCounts(COURSES, filters({ fEC: 5 }), ctx(), OPTIONS);
    // AE2000 (ec 4) does not match fEC=5, yet must still show a real count —
    // this is exactly the number that would read "0" under a naive
    // implementation that applied fEC to the ec facet's own bucketing.
    expect(counts.ec[4]).toBe(1);
    expect(counts.ec[5]).toBe(2);
    expect(counts.ec[0]).toBe(3); // "All EC", ignoring the ec filter entirely
  });

  it("regression guard: a naive 'apply every filter to every count' implementation would zero this", () => {
    const counts = computeFacetCounts(COURSES, filters({ fEC: 5 }), ctx(), OPTIONS);
    expect(counts.ec[4]).not.toBe(0);
  });

  it("every OTHER facet still sees the active EC filter — only the facet's own filter is excluded from itself", () => {
    const counts = computeFacetCounts(COURSES, filters({ fEC: 5 }), ctx(), OPTIONS);
    // With fEC=5 active, only AE1000 (Q1,Q2) and AE3000 (Q2) count toward
    // quarter — AE2000 (ec 4, Q1) is correctly excluded from every quarter
    // bucket, including "All".
    expect(counts.quarter).toEqual({ 0: 2, 1: 1, 2: 2, 3: 0, 4: 0 });
  });
});

describe("computeFacetCounts — module columns (TUM)", () => {
  const tumCourses = [
    { code: "T1", name: "T1", ec: 5, category: "mastermodule", tracks: ["GESAMT"], quarters: [1] },
    { code: "T2", name: "T2", ec: 5, category: "mastermodule", tracks: ["ANTRIEB"], quarters: [2] },
    { code: "T3", name: "T3", ec: 3, category: "ergaenzungen", quarters: [1] },
  ];
  const tumOptions = {
    ecOptions: [0, 3, 5],
    categoryOptions: ["ergaenzungen", "mastermodule"],
    columns: [
      { key: "GESAMT", n: 1, label: "Overall System" },
      { key: "ANTRIEB", n: 2, label: "Propulsion" },
      { key: "FLUID", n: 3, label: "Fluid" },
    ],
  };
  const tumCtx = ctx({ _isTUM: true });

  it("buckets a mastermodule course into its own module column", () => {
    const counts = computeFacetCounts(tumCourses, filters(), tumCtx, tumOptions);
    expect(counts.column).toEqual({ "": 3, GESAMT: 1, ANTRIEB: 1, FLUID: 0 });
  });

  it("initializes every given category option to zero even with no matches", () => {
    const counts = computeFacetCounts(tumCourses, filters(), tumCtx, tumOptions);
    expect(counts.category).toEqual({ "": 3, mastermodule: 2, ergaenzungen: 1 });
  });
});

describe("computeFacetCounts — exclusions applied before any facet count", () => {
  it("a course already in the plan contributes to no facet's count at all", () => {
    const planCodes = new Set(["AE2000"]);
    // categoryOptions must name "me" here, or its bucket is never even
    // created (no course contributes to it) — the point of the assertion
    // below is that it exists AND reads 0, not merely that it's absent.
    const options = { ...OPTIONS, categoryOptions: ["ppd", "me"] };
    const counts = computeFacetCounts(COURSES, filters(), ctx({ planCodes }), options);
    // AE2000 (ec 4, category me, Q1) is gone from every bucket.
    expect(counts.ec[4]).toBe(0);
    expect(counts.category.me).toBe(0);
    expect(counts.quarter[0]).toBe(2);
  });

  it("a course already passed contributes to no facet's count either", () => {
    const passedCodes = new Set(["AE1000", "AE3000"]);
    const counts = computeFacetCounts(COURSES, filters(), ctx({ passedCodes }), OPTIONS);
    expect(counts.quarter[0]).toBe(1); // only AE2000 left
    expect(counts.ec[5]).toBe(0);
  });
});

describe("facetHasAnyMatches", () => {
  it("true when at least one option is non-zero", () => {
    expect(facetHasAnyMatches({ "": 3, a: 0 })).toBe(true);
  });
  it("false when every option is zero", () => {
    expect(facetHasAnyMatches({ "": 0, a: 0 })).toBe(false);
  });
  it("false for an empty or missing map", () => {
    expect(facetHasAnyMatches({})).toBe(false);
    expect(facetHasAnyMatches(undefined)).toBe(false);
  });
});
