import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  assessmentKindsOf,
  computeGuideFacetCounts,
  EMPTY_FILTERS,
  facetOptions,
  filterRemovals,
  matchesGuideFilters,
} from "./facets.js";

const ROWS = [
  { code: "A", ec: 5, runsIn: [1, 2], languages: ["en"], tracks: ["DFI"], assessmentTypes: ["project"] },
  { code: "B", ec: 5, runsIn: [3], languages: ["nl"], tracks: ["IPD"], assessmentTypes: ["written_exam"] },
  {
    code: "C",
    ec: 10,
    runsIn: [2],
    languages: ["en"],
    tracks: ["DFI", "IPD"],
    assessment: "Written exam and a report",
  },
  { code: "D", ec: 2.5, runsIn: [4], languages: ["en", "nl"], tracks: [] },
];

const f = (over) => ({ ...EMPTY_FILTERS, ...over });

describe("matchesGuideFilters", () => {
  it("is OR within a facet and AND across facets", () => {
    const codes = (filters) => ROWS.filter((r) => matchesGuideFilters(r, filters)).map((r) => r.code);
    expect(codes(f({ period: [1, 3] }))).toEqual(["A", "B"]);
    expect(codes(f({ period: [2], lang: ["en"] }))).toEqual(["A", "C"]);
    expect(codes(f({ period: [2], lang: ["nl"] }))).toEqual([]);
    expect(codes(f({}))).toEqual(["A", "B", "C", "D"]);
  });

  it("periods match on runsIn, so a two-period course counts in both", () => {
    expect(matchesGuideFilters(ROWS[0], f({ period: [2] }))).toBe(true);
  });

  it("can ignore one facet", () => {
    expect(matchesGuideFilters(ROWS[1], f({ period: [1], lang: ["nl"] }), "period")).toBe(true);
  });
});

describe("assessmentKindsOf", () => {
  it("uses stored types, else derives them from the text", () => {
    expect(assessmentKindsOf(ROWS[0])).toEqual(["project"]);
    expect(assessmentKindsOf(ROWS[2])).toEqual(["written_exam", "project"]);
    expect(assessmentKindsOf(ROWS[3])).toEqual([]);
  });
});

describe("computeGuideFacetCounts", () => {
  it("counts each facet with its own selection ignored", () => {
    const counts = computeGuideFacetCounts(ROWS, f({ period: [3], lang: ["nl"] }));
    // period ignores period=3 but applies lang=nl → B (3) and D (4).
    expect(counts.period).toEqual({ 3: 1, 4: 1 });
    // lang ignores lang=nl but applies period=3 → B only.
    expect(counts.lang).toEqual({ nl: 1 });
    // ec applies both → B.
    expect(counts.ec).toEqual({ 5: 1 });
  });

  it("counts derived assessment kinds for rows without stored types", () => {
    const counts = computeGuideFacetCounts(ROWS, EMPTY_FILTERS);
    expect(counts.assess).toEqual({ project: 2, written_exam: 2 });
    expect(counts.period).toEqual({ 1: 1, 2: 2, 3: 1, 4: 1 });
  });
});

describe("facetOptions", () => {
  it("orders values per facet and hides facets with fewer than two values", () => {
    expect(facetOptions(ROWS, "period", { slotCount: 3 })).toEqual([1, 2, 3]);
    expect(facetOptions(ROWS, "ec")).toEqual([2.5, 5, 10]);
    expect(facetOptions(ROWS, "lang")).toEqual(["en", "nl"]);
    expect(facetOptions(ROWS, "track", { trackOrder: ["IPD", "DFI"] })).toEqual(["IPD", "DFI"]);
    expect(facetOptions(ROWS, "assess")).toEqual(["written_exam", "project"]);
    expect(facetOptions([ROWS[0]], "lang")).toEqual([]);
  });
});

describe("filterRemovals / activeFilterCount", () => {
  it("lists removals that bring courses back, largest first, at most three", () => {
    const filters = f({ period: [3], lang: ["en"] });
    expect(filterRemovals(ROWS, filters)).toEqual([
      { facet: "period", value: 3, count: 3 },
      { facet: "lang", value: "en", count: 1 },
    ]);
    expect(activeFilterCount(filters)).toBe(2);
    expect(activeFilterCount(null)).toBe(0);
  });

  it("drops removals that would still show nothing", () => {
    expect(filterRemovals(ROWS, f({ period: [3], ec: [10] }))).toEqual([
      { facet: "period", value: 3, count: 1 },
      { facet: "ec", value: 10, count: 1 },
    ]);
    // Removing Q3 still leaves ec=99 matching nothing, so only the EC removal is offered.
    expect(filterRemovals(ROWS, f({ period: [3], ec: [99] }))).toEqual([{ facet: "ec", value: 99, count: 1 }]);
  });
});
