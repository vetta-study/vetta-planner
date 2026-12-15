import { describe, expect, it } from "vitest";
import { bestFitOrder, bestMatchLabel, isSortLocked, SORT_MODES, sortCourses } from "./sort.js";

const COURSES = [
  { code: "AE1000", name: "Zebra Engineering", ec: 3, quarters: [1] },
  { code: "AE2000", name: "Alpha Structures", ec: 5, quarters: [2, 3] },
  { code: "AE3000", name: "Beta Propulsion", ec: 4, quarters: [3] },
  { code: "AE4000", name: "Gamma Dynamics", ec: 3, quarters: [1, 4] },
  { code: "AE5000", name: "Delta Aerodynamics", ec: 5, quarters: [] },
];

describe("isSortLocked", () => {
  it("returns true when the query has real characters", () => {
    expect(isSortLocked("aero")).toBe(true);
    expect(isSortLocked(" test ")).toBe(true);
  });

  it("returns false when search query is empty string", () => {
    expect(isSortLocked("")).toBe(false);
  });

  // Whitespace-only must NOT lock, because the engine does not treat it as a
  // query either: src/lib/search/engine.js:246 trims before deciding there is
  // one. Locking here would grey out the dropdown and claim we are sorting by
  // relevance while the student is looking at plain catalogue order.
  it("returns false for a whitespace-only query, matching the engine's own trim", () => {
    expect(isSortLocked("   ")).toBe(false);
    expect(isSortLocked("\t\n")).toBe(false);
  });
});

describe("sortCourses — BEST_MATCH (default)", () => {
  it("preserves input order (no re-sort)", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.BEST_MATCH);
    expect(sorted.map((c) => c.code)).toEqual(["AE1000", "AE2000", "AE3000", "AE4000", "AE5000"]);
  });

  it("returns a copy, not the original array", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.BEST_MATCH);
    expect(sorted).not.toBe(COURSES);
    expect(sorted).toEqual(COURSES);
  });
});

describe("sortCourses — CREDITS (EC ascending)", () => {
  it("sorts courses by EC, lowest first", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.CREDITS);
    expect(sorted.map((c) => c.ec)).toEqual([3, 3, 4, 5, 5]);
  });

  it("preserves BM25 order when EC values tie", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.CREDITS);
    // Two courses have ec=3: AE1000 (index 0) and AE4000 (index 3)
    // Two courses have ec=5: AE2000 (index 1) and AE5000 (index 4)
    const threeEcCourses = sorted.filter((c) => c.ec === 3);
    const fiveEcCourses = sorted.filter((c) => c.ec === 5);
    expect(threeEcCourses.map((c) => c.code)).toEqual(["AE1000", "AE4000"]);
    expect(fiveEcCourses.map((c) => c.code)).toEqual(["AE2000", "AE5000"]);
  });

  it("treats missing EC as 0 (sorts to the beginning)", () => {
    const coursesWithMissing = [
      { code: "A", name: "A", ec: 3, quarters: [1] },
      { code: "B", name: "B", quarters: [1] }, // No ec field
    ];
    const sorted = sortCourses(coursesWithMissing, SORT_MODES.CREDITS);
    expect(sorted.map((c) => c.code)).toEqual(["B", "A"]);
  });
});

describe("sortCourses — SEMESTER (quarter ascending)", () => {
  it("sorts by minimum quarter first (Q1 before Q2, etc)", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.SEMESTER);
    expect(sorted.map((c) => c.code)).toEqual([
      "AE1000", // min quarter = 1
      "AE4000", // min quarter = 1 (preserves order vs AE1000)
      "AE2000", // min quarter = 2
      "AE3000", // min quarter = 3
      "AE5000", // no quarters = Infinity
    ]);
  });

  it("handles courses with empty quarters array", () => {
    const coursesWithEmpty = [
      { code: "X", name: "X", ec: 1, quarters: [3] },
      { code: "Y", name: "Y", ec: 1, quarters: [] }, // Empty quarters
      { code: "Z", name: "Z", ec: 1, quarters: [1] },
    ];
    const sorted = sortCourses(coursesWithEmpty, SORT_MODES.SEMESTER);
    expect(sorted.map((c) => c.code)).toEqual(["Z", "X", "Y"]);
  });

  it("handles missing quarters field", () => {
    const coursesWithMissing = [
      { code: "A", name: "A", ec: 1, quarters: [2] },
      { code: "B", name: "B", ec: 1 }, // No quarters field
    ];
    const sorted = sortCourses(coursesWithMissing, SORT_MODES.SEMESTER);
    expect(sorted.map((c) => c.code)).toEqual(["A", "B"]);
  });
});

describe("sortCourses — NAME (A-Z alphabetical)", () => {
  it("sorts by name case-insensitive", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.NAME);
    expect(sorted.map((c) => c.name)).toEqual([
      "Alpha Structures",
      "Beta Propulsion",
      "Delta Aerodynamics",
      "Gamma Dynamics",
      "Zebra Engineering",
    ]);
  });

  it("handles missing name field", () => {
    const coursesWithMissing = [
      { code: "A", name: "Beta", ec: 1, quarters: [1] },
      { code: "B", ec: 1, quarters: [1] }, // No name field
      { code: "C", name: "Alpha", ec: 1, quarters: [1] },
    ];
    const sorted = sortCourses(coursesWithMissing, SORT_MODES.NAME);
    expect(sorted.map((c) => c.code)).toEqual(["B", "C", "A"]);
  });
});

describe("sortCourses — search query locks to BEST_MATCH", () => {
  it("ignores sortMode and returns best-match order when search is non-empty", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.CREDITS, "aero");
    // Despite CREDITS mode, should preserve input order
    expect(sorted.map((c) => c.code)).toEqual(["AE1000", "AE2000", "AE3000", "AE4000", "AE5000"]);
  });

  it("applies sortMode when search is empty", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.CREDITS, "");
    // With empty search, CREDITS should sort by EC
    expect(sorted.map((c) => c.ec)).toEqual([3, 3, 4, 5, 5]);
  });

  it("applies sortMode when search is only whitespace", () => {
    const sorted = sortCourses(COURSES, SORT_MODES.CREDITS, "   ");
    // A whitespace-only box is not a query, so the chosen sort still applies —
    // the engine trims it away too, so there is no relevance order to protect.
    expect(sorted.map((c) => c.ec)).toEqual([3, 3, 4, 5, 5]);
  });
});

describe("sortCourses — unknown sortMode defaults to BEST_MATCH", () => {
  it("treats unknown mode as BEST_MATCH", () => {
    const sorted = sortCourses(COURSES, "unknownMode");
    expect(sorted.map((c) => c.code)).toEqual(["AE1000", "AE2000", "AE3000", "AE4000", "AE5000"]);
  });
});

describe("sortCourses — does not mutate input", () => {
  it("returns a new array, leaving original untouched", () => {
    const original = [...COURSES];
    sortCourses(COURSES, SORT_MODES.NAME);
    expect(COURSES).toEqual(original);
  });
});

// P0.3 (browse-relevance spec §3): the default sort only says "Best match"
// when something is actually ranked — a query, or the For-me preference pass.
describe("bestMatchLabel", () => {
  it("reads Catalogue order with an empty box and no preference ranking", () => {
    expect(bestMatchLabel({ search: "", preferenceActive: false })).toBe("Catalogue order");
    expect(bestMatchLabel({})).toBe("Catalogue order");
    expect(bestMatchLabel()).toBe("Catalogue order");
  });

  it("treats a whitespace-only box as empty, like isSortLocked and the engine", () => {
    expect(bestMatchLabel({ search: "   ", preferenceActive: false })).toBe("Catalogue order");
  });

  it("reads Best match while a query is active", () => {
    expect(bestMatchLabel({ search: "rocket", preferenceActive: false })).toBe("Best match");
  });

  it("reads Best match when the preference ranking is active", () => {
    expect(bestMatchLabel({ search: "", preferenceActive: true })).toBe("Best match");
  });

  it("reads Best fit with an empty box when the fit order is active, Best match once a query is typed", () => {
    expect(bestMatchLabel({ search: "", preferenceActive: true, fitActive: true })).toBe("Best fit");
    expect(bestMatchLabel({ search: "rocket", fitActive: true })).toBe("Best match");
  });

  it("only a strict true counts as active", () => {
    expect(bestMatchLabel({ search: "", preferenceActive: "yes" })).toBe("Catalogue order");
  });
});

// P1.3 (browse-relevance spec §6.3): Best fit re-orders, never filters.
describe("bestFitOrder", () => {
  const list = [{ code: "N1" }, { code: "C1" }, { code: "W1" }, { code: "C2" }, { code: "N2" }, { code: "C3" }];
  const fits = new Map([
    ["N1", { status: "neutral", lines: [], ecClosed: 0, gap: 0 }],
    ["C1", { status: "counts", lines: [], ecClosed: 3, gap: 5 }],
    ["W1", { status: "warn", lines: [], ecClosed: 5, gap: 5 }],
    ["C2", { status: "counts", lines: [], ecClosed: 6, gap: 6 }],
    ["C3", { status: "counts", lines: [], ecClosed: 3, gap: 60 }],
  ]);

  it("lifts courses that close a gap, largest closure first, then toward the larger gap", () => {
    expect(bestFitOrder(list, fits).map((c) => c.code)).toEqual(["C2", "C3", "C1", "N1", "W1", "N2"]);
  });

  it("keeps the same members; a warn or missing fit keeps its place among the rest", () => {
    const out = bestFitOrder(list, fits);
    expect(out).toHaveLength(list.length);
    expect(new Set(out)).toEqual(new Set(list));
  });

  it("ranks a course that moves two requirements above one that moves one, at equal EC", () => {
    const two = new Map([
      ["A", { status: "counts", ecClosed: 5, closes: 1, gap: 55 }],
      ["B", { status: "counts", ecClosed: 5, closes: 2, gap: 55 }],
    ]);
    expect(bestFitOrder([{ code: "A" }, { code: "B" }], two).map((c) => c.code)).toEqual(["B", "A"]);
  });

  it("returns the input itself when no fit closes a gap", () => {
    expect(bestFitOrder(list, new Map([["N1", { status: "neutral", ecClosed: 0 }]]))).toBe(list);
  });
});
