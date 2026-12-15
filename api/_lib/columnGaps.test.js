import { describe, expect, it } from "vitest";
import {
  contextToPromptBlocks,
  deficientColumnCourses,
  renderElectiveEntries,
  selectCandidateElectives,
} from "./promptBlocks.js";

// A plan at 110 EC whose only blocking gap is an empty Propulsion column — the
// state a TUM student reached after five AI rounds that each spent the budget
// on interest picks and never on the column.
const COLUMNS = [
  { key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null },
  { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
];
const course = (code, tracks, tags = []) => ({
  code,
  name: code,
  ec: 5,
  quarters: [1, 3],
  span: 1,
  category: "mastermodule",
  tracks,
  tags,
});
const PROPULSION = ["P1", "P2", "P3", "P4"].map((c) => course(c, ["ANTRIEB"]));
const INTEREST = Array.from({ length: 30 }, (_, i) => course(`X${i + 1}`, [], ["machine-learning", "robotics"]));

function ctxWith({ antriebShort = 5, dismissedCodes = [] } = {}) {
  return {
    rulesConfig: { quarterLabel: "Sem", moduleColumns: COLUMNS },
    intent: { interests: ["machine learning", "robotics"], keywords: ["machine-learning", "robotics"] },
    dismissedCodes,
    availableElectives: [...INTEREST, ...PROPULSION],
    constraints: {
      totalEC: 110,
      gateTotalEC: 110,
      ecRemainingToMin: 10,
      targetTotal: { min: 120, max: 120, hardMax: 124 },
      quarterHeadroom: [],
      categoryHeadroom: [],
      electivesWithUnmetPrereqs: [],
      columnHeadroom: [
        { key: "ANTRIEB", label: "Propulsion Systems", ecRemainingToMin: antriebShort },
        { key: "FLEX", label: "Engineering Flexibilization", ecRemainingToMin: 0 },
      ],
    },
  };
}

describe("module-column gaps in the suggestion prompt", () => {
  it("lists the eligible courses of each under-minimum column only", () => {
    const gaps = deficientColumnCourses(ctxWith(), ["P2"]);
    expect(gaps.map((g) => g.key)).toEqual(["ANTRIEB"]);
    expect(gaps[0].courses.map((c) => c.code)).toEqual(["P1", "P3", "P4"]);
    expect(deficientColumnCourses(ctxWith({ antriebShort: 0 }))).toEqual([]);
  });

  it("keeps a short column's courses in the shortlist even when interest ranking cuts them", () => {
    const pool = selectCandidateElectives(ctxWith(), { topK: 5 });
    expect(pool.filter((c) => c.tracks.includes("ANTRIEB")).length).toBeGreaterThanOrEqual(3);
    // Never re-offers an excluded code to fill the quota.
    const withExclusion = selectCandidateElectives(ctxWith(), { topK: 5, excludeCodes: ["P1"] });
    expect(withExclusion.map((c) => c.code)).not.toContain("P1");
  });

  it("does not pad the shortlist when no column is short", () => {
    const pool = selectCandidateElectives(ctxWith({ antriebShort: 0 }), { topK: 5 });
    expect(pool).toHaveLength(5);
  });

  it("names the courses that close the gap in the HARD CONSTRAINTS line", () => {
    const text = contextToPromptBlocks(ctxWith(), { excludeCodes: ["P1"] });
    expect(text).toContain("Propulsion Systems needs 5 more EC (eligible: P2, P3, P4)");
    expect(text).toContain("include at least one course from each deficient column");
  });

  it("tags each rendered elective with its column, and only on tenants that have columns", () => {
    expect(renderElectiveEntries([PROPULSION[0], INTEREST[0]], 4, 0, COLUMNS).map((e) => e.column)).toEqual([
      "Propulsion Systems",
      "Engineering Flexibilization",
    ]);
    expect(renderElectiveEntries([PROPULSION[0]])[0]).not.toHaveProperty("column");
  });
});
