// IDE pilot spec S4 + S8.5 (docs/plans/2026-09-23-ide-tenant.md): runValidation
// against the committed tudelft-ide catalogue and config, with the rules built
// the way App.jsx getRulesConfig / api/_lib/rulesConfig.js build them.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { scopeRulesToTrack, trackEquivalentCodes } from "./scopeRules.js";
import { isCompulsory, runValidation } from "./validation.js";

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const catalogue = readJson("scripts/catalogues/tudelft-ide.json");
const config = readJson("scripts/catalogues/tudelft-ide.config.json");

// api/courses.js's shape: meta.earliestPeriod surfaces as course.earliestPeriod.
const COURSES = catalogue.courses.map((c) => ({
  ...c,
  span: c.span || 1,
  ...(c.meta?.earliestPeriod ? { earliestPeriod: c.meta.earliestPeriod } : {}),
}));
const BY_CODE = new Map(COURSES.map((c) => [c.code, c]));
const N = 8;

function rulesFor(track) {
  const scoped = scopeRulesToTrack(config.rulesConfig, track);
  return {
    ...scoped,
    borrowedElectives: false,
    trackEquivalentCodes: trackEquivalentCodes(COURSES, track),
    expectedCompulsoryCodes: COURSES.filter((c) => isCompulsory(c, track, "")).map((c) => c.code),
  };
}

const at = (code, q) => {
  const course = BY_CODE.get(code);
  if (!course) throw new Error(`unknown ${code}`);
  return { course, assignedQ: q };
};
const custom = (code, ec, q) => ({
  course: { code, name: code, ec, quarters: [1, 2, 3, 4], span: 1, type: "elective", tracks: [], category: "custom" },
  assignedQ: q,
  displayType: "custom",
});

// A complete 120 EC DfI plan: 35 compulsory + 15 themes + 10 studio + 30 free + 30 graduation.
function dfiPlan() {
  return [
    at("IDEM4101", 1),
    at("IDEM1101", 1),
    at("IDEM1100", 1),
    at("IDEM1102-26", 2),
    at("IDEM1103-25", 2),
    at("IDEM4201", 3),
    at("IDEM1211", 3),
    at("IDEM1221", 3),
    at("IDEM1210-25", 3),
    at("IDEM1212-25", 4),
    at("IDEM101", 5),
    at("IDEM102", 5),
    at("IDEM202", 5),
    at("IDEM103", 6),
    at("IDEM105", 6),
    at("IDEM201", 6),
    at("IDEM1001", 7),
  ];
}

// ec_summary is informational and always present.
const types = (res) => res.findings.map((f) => f.type).filter((t) => t !== "ec_summary");
const run = (plan, track) => runValidation(plan, rulesFor(track), [], new Set(), N, 0);

describe("IDE rules — scoping and compulsory codes (S4)", () => {
  it("a complete DfI plan has no findings, and never an IPD theme finding", () => {
    const res = run(dfiPlan(), "DFI");
    expect(types(res)).toEqual([]);
    expect(res.hasBlockingErrors).toBe(false);
  });

  it("SPD24 with 10 EC of themes is short; SPD with 10 EC is not", () => {
    const themes = [at("IDEM3211", 3), at("IDEM3212", 4)];
    const spd24 = run(themes, "SPD24").findings.find(
      (f) => f.type === "category_low" && f.data.category === "theme_spd"
    );
    expect(spd24?.data).toEqual(expect.objectContaining({ min: 15, ec: 10 }));
    const spd = run(themes, "SPD").findings.find((f) => f.type === "category_low" && f.data.category === "theme_spd");
    expect(spd).toBeUndefined();
  });

  it("IPD gets no DfI/SPD theme or elective-studio rule", () => {
    const cats = run([], "IPD")
      .findings.filter((f) => f.type === "category_low")
      .map((f) => f.data.category);
    expect(cats).toEqual(["theme_ipd", "thesis"]);
  });

  it("a plan missing IDEM2101 gets missing_compulsory", () => {
    const res = run([at("IDEM4101", 1)], "IPD");
    const missing = res.findings.find((f) => f.type === "missing_compulsory");
    expect(missing.items).toContain("IDEM2101");
    expect(missing.items).not.toContain("IDEM1101");
  });

  it("a missing graduation project gives both missing_compulsory and a blocking category_low(thesis)", () => {
    const res = run(
      dfiPlan().filter((e) => e.course.code !== "IDEM1001"),
      "DFI"
    );
    expect(res.findings.find((f) => f.type === "missing_compulsory").items).toEqual(["IDEM1001"]);
    const thesis = res.findings.find((f) => f.type === "category_low" && f.data.category === "thesis");
    expect(thesis.blocking).toBe(true);
  });

  it("two graduation projects give category_high(thesis) and total_ec_high", () => {
    const res = run([...dfiPlan(), at("IDEM2001", 7)], "DFI");
    expect(res.findings.find((f) => f.type === "category_high")?.data.category).toBe("thesis");
    expect(types(res)).toContain("total_ec_high");
  });

  it.each([
    [119, "total_ec_low"],
    [119.5, "total_ec_low"],
    [120, null],
    [120.5, "total_ec_over_soft"],
    [121, "total_ec_over_soft"],
    [125, "total_ec_over_soft"],
    [125.5, "total_ec_high"],
    [126, "total_ec_high"],
  ])("total %s EC → %s", (total, expected) => {
    const noFree = dfiPlan().filter(
      (e) => !["IDEM101", "IDEM102", "IDEM202", "IDEM103", "IDEM105", "IDEM201"].includes(e.course.code)
    );
    const plan = [...noFree, custom("FREE1", 15, 5), custom("FREE2", total - 105, 6)];
    const totals = types(run(plan, "DFI")).filter((t) => t.startsWith("total_ec"));
    expect(totals).toEqual(expected ? [expected] : []);
  });

  it.each([
    [9.5, "workload_underload"],
    [10, null],
    [20, null],
    [20.5, "workload_overload"],
    [21, "workload_overload"],
  ])("a %s EC quarter → %s", (ec, expected) => {
    const res = run([custom("Q", ec, 5)], "DFI");
    const workload = types(res).filter((t) => t.startsWith("workload"));
    expect(workload).toEqual(expected ? [expected] : []);
  });

  it("IDEM1100 (span-2, 10 EC placed at Q1) spills 5 EC into Q2: 15 more EC there hits the 20 EC cap exactly, no overload", () => {
    const res = run([at("IDEM1100", 1), custom("FILL", 15, 2)], "DFI");
    expect(types(res)).not.toContain("workload_overload");
  });

  it("IDEM1100's Q2 spillover (5 EC) plus 15.5 EC (20.5 total) trips workload_overload", () => {
    const res = run([at("IDEM1100", 1), custom("FILL", 15.5, 2)], "DFI");
    expect(types(res)).toContain("workload_overload");
  });
});

describe("IDE rules — another programme's course, not_open_to_track (S8.5)", () => {
  it("fires for DfI + IPD's studio IDEM2100-25, and the advisory summary names it", () => {
    const res = run([...dfiPlan().filter((e) => e.course.code !== "IDEM202"), at("IDEM2100-25", 5)], "DFI");
    const f = res.findings.find((x) => x.type === "not_open_to_track");
    expect(f).toEqual(expect.objectContaining({ severity: "warning", blocking: false }));
    expect(f.items.map((i) => i.code)).toEqual(["IDEM2100-25"]);
    expect(res.summary).toContain("courses from another programme");
  });

  it("does not fire for DfI + an IPD theme course (themes are open to every programme)", () => {
    const res = run([...dfiPlan(), at("IDEM2211", 3)], "DFI");
    expect(types(res)).not.toContain("not_open_to_track");
  });

  it("does not fire for SPD24 + IDEM3102-26, the successor of its own IDEM3102", () => {
    const res = run([at("IDEM3102-26", 2)], "SPD24");
    expect(types(res)).not.toContain("not_open_to_track");
  });

  it("does not fire for a custom course, nor with borrowed electives on", () => {
    expect(types(run([custom("EXT1", 5, 5)], "DFI"))).not.toContain("not_open_to_track");
    const borrowed = { ...rulesFor("DFI"), borrowedElectives: true };
    const res = runValidation([at("IDEM2100-25", 1)], borrowed, [], new Set(), N, 0);
    expect(types(res)).not.toContain("not_open_to_track");
  });

  it("zero change: rules with no trackCode (every other tenant) never produce it", () => {
    const { trackCode, ...unscoped } = rulesFor("DFI");
    expect(trackCode).toBe("DFI");
    const res = runValidation([at("IDEM2100-25", 1)], unscoped, [], new Set(), N, 0);
    expect(types(res)).not.toContain("not_open_to_track");
  });
});
