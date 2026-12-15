// studyguide-next spec §6.2, §10 S2: a regulation page groups its
// regulation_courses rows with the track page's engine. Pinned against the
// real IDE config: the SPD 2024 regulation (TER-2026-27-SPD2024, rules
// carrying legacyTrackCode "SPD24", as archive migration 0059 fills them)
// reproduces the SPD24 track page's groups and EC numbers (§11 S2.3).
import { describe, expect, it } from "vitest";
import config from "../../../scripts/catalogues/tudelft-ide.config.json";
import catalogue from "../../../scripts/catalogues/tudelft-ide.json";
import { appliesToTrack } from "../scopeRules.js";
import { groupRegulationCourses } from "./regulationGroups.js";
import { groupTrackCourses } from "./trackGroups.js";

const RULES = config.rulesConfig;
const COURSES = catalogue.courses;

function trackRows(trackCode) {
  const cats = new Set(RULES.categoryMinimums.filter((m) => appliesToTrack(m, trackCode)).map((m) => m.category));
  return COURSES.filter((c) => (c.tracks || []).includes(trackCode) || (c.category && cats.has(c.category)));
}

// The mirror (archive A2) writes one regulation_courses row per course with
// the course's own type and category.
const asRegulationRows = (rows) => rows.map((c) => ({ ...c, role: c.type, category: c.category ?? null, groups: [] }));

// The resolved rules of a legacy-track regulation whose categoryMinimums fall
// back to the tenant's: the tenant's FULL list (every track's themes), so the
// regulation's legacyTrackCode is what keeps other tracks' groups out. (Rules
// pre-filtered the way 0059 fills them would hide a lost legacyTrackCode.)
function regulationRules(trackCode) {
  return {
    minTotalEC: RULES.minTotalEC,
    categoryMinimums: RULES.categoryMinimums,
    legacyTrackCode: trackCode,
  };
}

const summary = (groups) =>
  groups.map((g) => ({
    key: g.key,
    label: g.label,
    minEc: g.minEc,
    maxEc: g.maxEc,
    kind: g.kind,
    codes: g.courses.map((c) => c.code),
  }));

describe("groupRegulationCourses", () => {
  it.each(["SPD24", "SPD", "DFI", "IPD"])("the %s regulation reproduces the track page's groups", (code) => {
    const rows = trackRows(code);
    const regulation = { code: `TER-2026-27-${code}` };
    expect(summary(groupRegulationCourses(regulation, asRegulationRows(rows), regulationRules(code)))).toEqual(
      summary(groupTrackCourses({ code }, rows, RULES))
    );
  });

  it("SPD24 keeps its 2024-cohort theme rule", () => {
    const groups = groupRegulationCourses(
      { code: "TER-2026-27-SPD2024" },
      asRegulationRows(trackRows("SPD24")),
      regulationRules("SPD24")
    );
    expect(groups.find((g) => g.key === "theme_spd")).toMatchObject({
      label: "SPD theme courses (choose 3)",
      minEc: 15,
    });
  });

  it("groups by the regulation's category and role, not the course's own columns", () => {
    const rules = { categoryMinimums: [{ category: "mastermodule", min: 20, max: 40, label: "Master modules" }] };
    const rows = [
      { code: "A1", type: "elective", category: null, role: "core" },
      { code: "B1", type: "core", category: "other", role: "elective" },
      { code: "C1", type: "elective", category: "mastermodule", role: "elective" },
      { code: "D1", type: "elective", category: "mastermodule", role: "profile" },
    ];
    const groups = groupRegulationCourses({ code: "SPO-2024" }, rows, rules);
    expect(summary(groups)).toEqual([
      { key: "core", label: "Compulsory courses", minEc: null, maxEc: null, kind: "compulsory", codes: ["A1"] },
      { key: "mastermodule", label: "Master modules", minEc: 20, maxEc: 40, kind: "elective", codes: ["C1", "D1"] },
      { key: "free", label: "Free electives", minEc: null, maxEc: null, kind: "elective", codes: ["B1"] },
    ]);
  });

  it("a group is compulsory only when every member has role core", () => {
    const rules = { categoryMinimums: [{ category: "thesis", min: 30, max: 30 }] };
    const rows = [
      { code: "T1", category: "thesis", role: "core" },
      { code: "T2", category: "thesis", role: "core" },
    ];
    expect(groupRegulationCourses({}, rows, rules)[0]).toMatchObject({ key: "thesis", kind: "compulsory" });
    rows[1].role = "elective";
    expect(groupRegulationCourses({}, rows, rules)[0]).toMatchObject({ key: "thesis", kind: "elective" });
  });

  it("without legacyTrackCode every minimum applies; empty groups are dropped", () => {
    const rules = {
      categoryMinimums: [
        { category: "a", min: 5, tracks: ["X"] },
        { category: "b", min: 5 },
      ],
    };
    const groups = groupRegulationCourses({}, [{ code: "A", category: "a", role: "elective" }], rules);
    expect(groups.map((g) => g.key)).toEqual(["a"]);
  });

  it("copes with no rules and no rows", () => {
    expect(groupRegulationCourses({}, [], {})).toEqual([]);
    expect(groupRegulationCourses(null, null, null)).toEqual([]);
  });
});

describe("regulationRules fixture", () => {
  it("holds other tracks' minimums, so only legacyTrackCode keeps their groups out", () => {
    expect(regulationRules("SPD24").categoryMinimums.some((m) => !appliesToTrack(m, "SPD24"))).toBe(true);
    const stray = { code: "STRAY1", role: "elective", category: "theme_dfi", groups: [] };
    const groups = groupRegulationCourses({ code: "X" }, [stray], regulationRules("SPD24"));
    expect(groups.map((g) => g.key)).toEqual(["free"]);
  });
});
