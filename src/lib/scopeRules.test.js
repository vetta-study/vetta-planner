import { describe, expect, it } from "vitest";
import { scopeRulesToTrack, trackEquivalentCodes } from "./scopeRules.js";

// IDE pilot spec S4.1 (docs/plans/2026-09-23-ide-tenant.md).
describe("scopeRulesToTrack", () => {
  const ide = {
    minTotalEC: 120,
    categoryMinimums: [
      { category: "theme_ipd", min: 15, tracks: ["IPD"] },
      { category: "theme_spd", min: 10, tracks: ["SPD"] },
      { category: "theme_spd", min: 15, tracks: ["SPD24"] },
      { category: "elective_studio", min: 10, tracks: ["DFI", "SPD", "SPD24"] },
      { category: "open", min: 0, tracks: [] },
      { category: "thesis", min: 30, max: 30 },
    ],
  };

  it("returns the same object when no entry names tracks (every tenant but IDE)", () => {
    const tum = { categoryMinimums: [{ category: "mastermodule", min: 30 }] };
    expect(scopeRulesToTrack(tum, "AERO")).toBe(tum);
    const tudelft = { minTotalEC: 60 };
    expect(scopeRulesToTrack(tudelft, "AWEP")).toBe(tudelft);
    const empty = { categoryMinimums: [] };
    expect(scopeRulesToTrack(empty, "X")).toBe(empty);
    expect(scopeRulesToTrack(null, "X")).toBe(null);
    expect(scopeRulesToTrack(undefined, "X")).toBe(undefined);
  });

  it("keeps matching and unscoped entries, drops the rest, and stamps trackCode", () => {
    const out = scopeRulesToTrack(ide, "SPD");
    expect(out).not.toBe(ide);
    expect(out.trackCode).toBe("SPD");
    expect(out.minTotalEC).toBe(120);
    expect(out.categoryMinimums.map((r) => `${r.category}:${r.min}`)).toEqual([
      "theme_spd:10",
      "elective_studio:10",
      "open:0",
      "thesis:30",
    ]);
  });

  it("gives IPD no elective-studio rule and SPD24 its own theme minimum", () => {
    expect(scopeRulesToTrack(ide, "IPD").categoryMinimums.map((r) => r.category)).toEqual([
      "theme_ipd",
      "open",
      "thesis",
    ]);
    const spd24 = scopeRulesToTrack(ide, "SPD24").categoryMinimums.filter((r) => r.category === "theme_spd");
    expect(spd24).toEqual([{ category: "theme_spd", min: 15, tracks: ["SPD24"] }]);
  });

  it("does not mutate the input", () => {
    const before = JSON.stringify(ide);
    scopeRulesToTrack(ide, "DFI");
    expect(JSON.stringify(ide)).toBe(before);
  });
});

describe("trackEquivalentCodes (S8.5 successor exemption)", () => {
  const courses = [
    { code: "IDEM3102", tracks: ["SPD24"] },
    { code: "IDEM3102-26", tracks: ["SPD"], replaces: ["IDEM3102"] },
    { code: "IDEM3202", tracks: [] },
    { code: "IDEM3104", tracks: ["SPD"], replaces: ["IDEM3202"] },
    { code: "IDEM2100-25", tracks: ["IPD"] },
    { code: "IDEM2211", tracks: [] },
  ];

  it("exempts a successor of a course open to the track", () => {
    expect(trackEquivalentCodes(courses, "SPD24")).toEqual(["IDEM3102-26", "IDEM3104"]);
  });

  it("exempts a predecessor of a course open to the track", () => {
    expect(trackEquivalentCodes(courses, "SPD")).toEqual(["IDEM3102"]);
  });

  it("follows the spec rule literally: IDEM3104 succeeds a theme open to all, so it is exempt for DfI too", () => {
    expect(trackEquivalentCodes(courses, "DFI")).toEqual(["IDEM3104"]);
    expect(trackEquivalentCodes([], "DFI")).toEqual([]);
    expect(trackEquivalentCodes(undefined, "DFI")).toEqual([]);
  });
});
