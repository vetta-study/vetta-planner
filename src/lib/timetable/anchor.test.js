import { describe, expect, it } from "vitest";
import { anchorColumns, defaultTerm, periodForTerm, termsInPlan, validAnchor } from "./anchor.js";

const T = (id, y, s, end = "2027-02-05", status = "published") => ({
  id,
  academicYear: y,
  catalogueSlot: s,
  lectureEnd: end,
  status,
});

describe("periodForTerm", () => {
  it("maps later terms forward from the anchor (TUM, 2 slots)", () => {
    const a = { academicYear: 2026, slot: 1, period: 1 };
    expect(periodForTerm(T(1, 2026, 2), a, 2)).toBe(2);
    expect(periodForTerm(T(1, 2027, 1), a, 2)).toBe(3);
  });
  it("maps TU Delft quarters (4 slots)", () => {
    expect(periodForTerm(T(1, 2026, 4), { academicYear: 2026, slot: 3, period: 1 }, 4)).toBe(2);
  });
});

describe("anchorColumns", () => {
  it("TUM: WiSe only lands on odd columns", () => {
    expect(anchorColumns(T(1, 2026, 1), { slotsPerYear: 2, offset: 0, periodCount: 4 })).toEqual([1, 3]);
  });
  it("TU Delft spring starter (offset 2): Q3 is column 1", () => {
    expect(anchorColumns(T(1, 2026, 3), { slotsPerYear: 4, offset: 2, periodCount: 8 })).toEqual([1, 5]);
  });
});

describe("validAnchor", () => {
  // TU Delft AE: 4 quarters, spring intake shifts columns by 2.
  const a = { academicYear: 2026, slot: 1, period: 1 };
  it("keeps an anchor whose column still sits on its slot", () => {
    expect(validAnchor(a, { slotsPerYear: 4, offset: 0 })).toBe(a);
    const spring = { academicYear: 2026, slot: 3, period: 1 };
    expect(validAnchor(spring, { slotsPerYear: 4, offset: 2 })).toBe(spring);
  });
  it("drops an anchor after the intake offset moved its column onto another slot", () => {
    expect(validAnchor(a, { slotsPerYear: 4, offset: 2 })).toBeNull();
  });
  it("passes null through", () => {
    expect(validAnchor(null, { slotsPerYear: 4, offset: 0 })).toBeNull();
  });
});

describe("defaultTerm", () => {
  it("picks the earliest published term not yet over", () => {
    const terms = [T(1, 2025, 2, "2026-07-24"), T(2, 2026, 2, "2027-07-23"), T(3, 2026, 1, "2027-02-05")];
    expect(defaultTerm(terms, "2026-09-27").id).toBe(3);
  });
  it("falls back to the latest published term when all are over", () => {
    expect(defaultTerm([T(1, 2025, 1, "2026-02-06"), T(2, 2025, 2, "2026-07-24")], "2026-09-27").id).toBe(2);
  });
  it("returns null for no terms", () => {
    expect(defaultTerm([], "2026-09-27")).toBeNull();
  });
  it("ignores draft terms and picks published even if draft started earlier", () => {
    const terms = [T(1, 2026, 1, "2027-02-05", "draft"), T(2, 2026, 2, "2027-07-23", "published")];
    expect(defaultTerm(terms, "2026-09-27").id).toBe(2);
  });
  it("returns null when only draft terms exist", () => {
    const terms = [T(1, 2026, 1, "2027-02-05", "draft"), T(2, 2026, 2, "2027-07-23", "draft")];
    expect(defaultTerm(terms, "2026-09-27")).toBeNull();
  });
});

describe("termsInPlan", () => {
  it("keeps only terms that map inside 1..periodCount, sorted", () => {
    const a = { academicYear: 2026, slot: 1, period: 1 };
    const r = termsInPlan([T(2, 2026, 2), T(1, 2026, 1), T(9, 2025, 2)], a, 2, 4);
    expect(r.map((x) => [x.term.id, x.period])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });
});
