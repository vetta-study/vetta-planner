// Reason shelves for the empty-box Browse view (browse-relevance spec §7,
// P2.1). Invariants: a shelf never shows a course the list would not
// (members come from the candidate list), at most 4 shelves x 6 courses, and
// every shelf says why it is there.
import { describe, expect, it } from "vitest";
import { buildShelves, MAX_PER_SHELF, MAX_SHELVES } from "./shelves.js";

function course(code, { quarters = [1, 3], category = "mastermodule", tracks = [] } = {}) {
  return { code, name: code, ec: 5, quarters, span: 1, category, tracks };
}
const CTX = { periodCount: 4, offset: 0 };
const LIST = [
  course("A1", { tracks: ["ANTRIEB"] }),
  course("A2", { tracks: ["ANTRIEB"] }),
  course("F1", { tracks: ["FLUID"], quarters: [2, 4] }),
  course("K1", { category: "schluesselkompetenzen", quarters: [1, 2, 3, 4] }),
];
const GAP = {
  id: "column:ANTRIEB",
  kind: "column",
  label: "Propulsion Systems",
  ec: 5,
  filterState: {
    fQ: 0,
    fEC: 0,
    fCat: "",
    fCol: "ANTRIEB",
    fAssess: "",
    filterPPD: false,
    filterME: false,
    filterAerospace: false,
  },
};
const matches = (c, filterState) => !filterState.fCol || c.tracks.includes(filterState.fCol);

describe("buildShelves", () => {
  it("builds a gap shelf from the real gap, with the gap's own filter for See all", () => {
    const shelves = buildShelves({ list: LIST, gaps: [GAP], matches, ctx: CTX });
    expect(shelves[0]).toMatchObject({
      id: "gap:column:ANTRIEB",
      title: "gap",
      label: "Propulsion Systems",
      filterState: GAP.filterState,
    });
    expect(shelves[0].courses.map((c) => c.code)).toEqual(["A1", "A2"]);
  });

  it("skips the whole-plan 'total' gap — it narrows nothing", () => {
    const total = { ...GAP, id: "total", kind: "total", filterState: { ...GAP.filterState, fCol: "" } };
    expect(buildShelves({ list: LIST, gaps: [total], matches, ctx: CTX })).toEqual([]);
  });

  it("adds Matches your goals only when the preference ranking is active", () => {
    expect(
      buildShelves({ list: LIST, matches, ctx: CTX, preferenceActive: false }).some((s) => s.title === "goals")
    ).toBe(false);
    const goals = buildShelves({ list: LIST, matches, ctx: CTX, preferenceActive: true }).find(
      (s) => s.title === "goals"
    );
    expect(goals.courses.map((c) => c.code)).toEqual(["A1", "A2", "F1", "K1"]);
    expect(goals.filterState).toBeNull();
  });

  it("adds a semester-with-room shelf for the lightest period that still has room", () => {
    const quarterHeadroom = [
      { quarter: 1, ec: 30, headroomTo19: 5 },
      { quarter: 2, ec: 10, headroomTo19: 25 },
      { quarter: 3, ec: 36, headroomTo19: 0 },
      { quarter: 4, ec: 20, headroomTo19: 15 },
    ];
    const room = buildShelves({ list: LIST, matches, ctx: CTX, quarterHeadroom }).find((s) => s.title === "room");
    expect(room).toMatchObject({ period: 2, filterState: expect.objectContaining({ fQ: 2 }) });
    expect(room.courses.map((c) => c.code)).toEqual(["F1", "K1"]);
  });

  it("never offers a period sitting exactly on the overload line", () => {
    const quarterHeadroom = [{ quarter: 1, ec: 35, headroomTo19: 0 }];
    expect(buildShelves({ list: LIST, matches, ctx: CTX, quarterHeadroom }).some((s) => s.title === "room")).toBe(
      false
    );
  });

  it("adds Popular in your track from peer counts, most picked first", () => {
    const peerCounts = new Map([
      ["F1", 9],
      ["A2", 4],
    ]);
    const popular = buildShelves({ list: LIST, matches, ctx: CTX, peerCounts }).find((s) => s.title === "popular");
    expect(popular.courses.map((c) => c.code)).toEqual(["F1", "A2"]);
  });

  it("never shows a course that is not in the list", () => {
    const peerCounts = new Map([["NOT_IN_LIST", 50]]);
    expect(buildShelves({ list: LIST, matches, ctx: CTX, peerCounts })).toEqual([]);
  });

  it("caps shelves and courses per shelf", () => {
    const many = Array.from({ length: 20 }, (_, i) => course(`A${i}`, { tracks: ["ANTRIEB"] }));
    const gaps = ["A", "B", "C", "D", "E"].map((k) => ({ ...GAP, id: `column:${k}` }));
    const shelves = buildShelves({ list: many, gaps, matches, ctx: CTX, preferenceActive: true });
    expect(shelves.length).toBeLessThanOrEqual(MAX_SHELVES);
    for (const s of shelves) expect(s.courses.length).toBeLessThanOrEqual(MAX_PER_SHELF);
  });

  it("drops an empty shelf", () => {
    const shelves = buildShelves({
      list: LIST,
      gaps: [{ ...GAP, filterState: { ...GAP.filterState, fCol: "NONE" } }],
      matches,
      ctx: CTX,
    });
    expect(shelves).toEqual([]);
  });
});
