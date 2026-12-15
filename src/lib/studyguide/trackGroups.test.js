// Pinned against the real IDE config (06-spec §2.6, §10.1).
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import config from "../../../scripts/catalogues/tudelft-ide.config.json";
import catalogue from "../../../scripts/catalogues/tudelft-ide.json";
import { groupTrackCourses, trackCategories } from "./trackGroups.js";

const RULES = config.rulesConfig;
const COURSES = catalogue.courses;

// A track's rows: its own courses plus the category courses its rules name.
function rowsFor(trackCode) {
  const cats = new Set(
    RULES.categoryMinimums.filter((m) => !m.tracks || m.tracks.includes(trackCode)).map((m) => m.category)
  );
  return COURSES.filter((c) => (c.tracks || []).includes(trackCode) || (c.category && cats.has(c.category)));
}

describe("groupTrackCourses", () => {
  it("DFI: compulsory first, then its rule groups in config order, no empty group", () => {
    const groups = groupTrackCourses({ code: "DFI" }, rowsFor("DFI"), RULES);
    expect(groups.map((g) => g.key)).toEqual(["core", "theme_dfi", "elective_studio", "thesis"]);
    const theme = groups.find((g) => g.key === "theme_dfi");
    expect(theme).toMatchObject({ label: "DfI theme courses (choose 3)", minEc: 15, maxEc: null, kind: "elective" });
    expect(groups[0]).toMatchObject({ label: "Compulsory courses", kind: "compulsory" });
    expect(groups.find((g) => g.key === "thesis")).toMatchObject({ minEc: 30, maxEc: 30, kind: "compulsory" });
    // No other programme's theme leaks in.
    expect(groups.some((g) => g.key === "theme_ipd")).toBe(false);
  });

  it("SPD24 gets the SPD theme group with its own (2024 cohort) rule", () => {
    const groups = groupTrackCourses({ code: "SPD24" }, rowsFor("SPD24"), RULES);
    expect(groups.find((g) => g.key === "theme_spd")).toMatchObject({
      label: "SPD theme courses (choose 3)",
      minEc: 15,
    });
    const spd = groupTrackCourses({ code: "SPD" }, rowsFor("SPD"), RULES);
    expect(spd.find((g) => g.key === "theme_spd")).toMatchObject({ label: "SPD theme courses (choose 2)", minEc: 10 });
  });

  it("drops a rule group with no courses; uncategorised electives go to Free electives", () => {
    const rows = [
      { code: "X1", type: "core" },
      { code: "X2", type: "elective" },
    ];
    const groups = groupTrackCourses({ code: "DFI" }, rows, RULES);
    expect(groups.map((g) => g.key)).toEqual(["core", "free"]);
    expect(groups[1]).toMatchObject({ label: "Free electives", kind: "elective" });
  });

  it("an empty `tracks` list applies to every track, the same in grouping and in trackCategories (appliesToTrack)", () => {
    const rules = {
      categoryMinimums: [
        { category: "all", min: 5, tracks: [] },
        { category: "dfi", min: 5, tracks: ["DFI"] },
        { category: "ipd", min: 5, tracks: ["IPD"] },
        { category: "open", min: 5 },
      ],
    };
    expect(trackCategories("DFI", rules).sort()).toEqual(["all", "dfi", "open"]);
    const rows = ["all", "dfi", "ipd", "open"].map((category) => ({ code: category, type: "elective", category }));
    expect(groupTrackCourses({ code: "DFI" }, rows, rules).map((g) => g.key)).toEqual(["all", "dfi", "open", "free"]);
    expect(
      groupTrackCourses({ code: "DFI" }, rows, rules)
        .at(-1)
        .courses.map((c) => c.code)
    ).toEqual(["ipd"]);
  });

  it("copes with no rules and no rows", () => {
    expect(groupTrackCourses({ code: "DFI" }, [], {})).toEqual([]);
    expect(groupTrackCourses(null, null, null)).toEqual([]);
  });

  // studyguide-next §10 S2: groupTrackCourses became a thin caller of the
  // shared engine (groupByMinimums). Hashes recorded from the pre-S2 function.
  it("output is byte-identical to the pre-S2 implementation for every IDE track", () => {
    const hash = (code) =>
      createHash("sha256")
        .update(JSON.stringify(groupTrackCourses({ code }, rowsFor(code), RULES)))
        .digest("hex")
        .slice(0, 16);
    expect(Object.fromEntries(["DFI", "IPD", "SPD", "SPD24"].map((c) => [c, hash(c)]))).toEqual({
      DFI: "9041cb77950fdc53",
      IPD: "0e08c937302ad1ab",
      SPD: "9f63a7fd0a9fcf80",
      SPD24: "ed97c60940362bfe",
    });
  });
});

// The server's loadTrack rule (api/_lib/studyguide/guideData.js): tagged with
// the track, or untagged and in one of trackCategories().
describe("trackCategories + the loadTrack membership rule", () => {
  const onTrack = (code) => {
    const cats = new Set(trackCategories(code, RULES));
    return COURSES.filter((c) => {
      const tracks = c.tracks || [];
      return tracks.includes(code) || (tracks.length === 0 && cats.has(c.category));
    });
  };

  it("names the categories whose minimums apply to the track", () => {
    expect(trackCategories("DFI", RULES).sort()).toEqual(["elective_studio", "theme_dfi", "thesis"]);
    expect(trackCategories("IPD", RULES).sort()).toEqual(["theme_ipd", "thesis"]);
    expect(trackCategories("X", { categoryMinimums: [{ category: "a", tracks: [] }] })).toEqual(["a"]);
    expect(trackCategories("X", undefined)).toEqual([]);
  });

  it("pulls in the untagged theme courses, and only the track's own thesis", () => {
    const dfi = onTrack("DFI");
    expect(dfi.filter((c) => c.category === "theme_dfi").length).toBeGreaterThan(0);
    expect(dfi.some((c) => c.category === "theme_ipd")).toBe(false);
    const theses = dfi.filter((c) => c.category === "thesis");
    expect(theses).toHaveLength(1);
    expect(theses[0].tracks).toContain("DFI");
  });
});
