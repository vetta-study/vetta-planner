// Tests for removalPlan.js (moved from validation.test.js).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computePlanConstraints } from "./planConstraints.js";
import { computeRemovalPlan } from "./removalPlan.js";
import { findRemovalBlockingFindings, runValidation } from "./validation.js";

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  return type ? { ...c, type } : c;
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

describe("computeRemovalPlan", () => {
  function safeCandidate(code, ec, overrides = {}) {
    return {
      code,
      name: code,
      tags: [],
      ec,
      ecInAssignedQ: ec,
      quarter: 1,
      category: "elective",
      prereqForInPlan: [],
      dropsCategoryBelowMin: false,
      dropsTotalBelowMin: false,
      safeToRemove: true,
      ...overrides,
    };
  }

  it("returns no scopes when nothing is over its limit", () => {
    const hc = { quarterHeadroom: [{ quarter: 1, overBy: 0 }], categoryHeadroom: [], removableEntries: [] };
    const plan = computeRemovalPlan(hc);
    expect(plan.scopes).toEqual([]);
    expect(plan.deterministicRemovals).toEqual([]);
  });

  it("picks the minimal set of candidates that clears the overage, not all of them", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [],
      removableEntries: [safeCandidate("A", 5), safeCandidate("B", 5), safeCandidate("C", 5)],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.deterministicRemovals).toHaveLength(1); // one 5-EC course clears a 5-EC overage
  });

  it("ranks candidates least-interest-aligned first and picks that one when only one is needed", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [],
      removableEntries: [
        safeCandidate("ALIGNED", 5, { name: "Computational Fluid Dynamics", tags: ["cfd"] }),
        safeCandidate("UNRELATED", 5, { name: "Unrelated Topic" }),
      ],
    };
    const plan = computeRemovalPlan(hc, { interestKeywords: ["cfd"] });
    expect(plan.deterministicRemovals[0].code).toBe("UNRELATED");
  });

  it("never puts an unsafe candidate into deterministicRemovals, but does surface it with a reason", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [],
      removableEntries: [safeCandidate("UNSAFE", 5, { safeToRemove: false, prereqForInPlan: ["MW1"] })],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.deterministicRemovals).toEqual([]);
    const scope = plan.scopes.find((s) => s.id === 1);
    expect(scope.candidates[0].safe).toBe(false);
    expect(scope.candidates[0].reason).toContain("MW1");
  });

  // Removals become swaps: a course whose removal takes the total below the
  // minimum is offered (safe, needsSwap) so the model can pair it with an add,
  // but it is never a deterministic removal, because those are applied
  // unpaired and would leave the plan short.
  it("offers a below-minimum removal as a swap, never as an unpaired deterministic removal", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [],
      removableEntries: [safeCandidate("SHORT", 5, { dropsTotalBelowMin: true })],
    };
    const plan = computeRemovalPlan(hc);
    const scope = plan.scopes.find((s) => s.id === 1);
    expect(scope.candidates).toEqual([
      expect.objectContaining({ code: "SHORT", safe: true, needsSwap: true, reason: undefined }),
    ]);
    expect(plan.deterministicRemovals).toEqual([]);
  });

  it("never picks a swap-only candidate for the total scope either, whatever the slack arithmetic says", () => {
    // Hand-built hc whose slack (70 - 60 = 10 EC) would admit the 5 EC pick;
    // the needsSwap flag alone must keep it out of the unpaired removals.
    const hc = {
      quarterHeadroom: [],
      categoryHeadroom: [],
      ecOverHardMax: 5,
      gateTotalEC: 70,
      targetTotal: { min: 60 },
      removableEntries: [safeCandidate("SWAPONLY", 5, { dropsTotalBelowMin: true, gateEc: 5 })],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.deterministicRemovals).toEqual([]);
    const total = plan.scopes.find((s) => s.kind === "total");
    expect(total.unsatisfiable).toBe(true);
    expect(total.candidates[0]).toMatchObject({ code: "SWAPONLY", safe: true, needsSwap: true });
  });

  it("an ordinary removal is not marked as a swap", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [],
      removableEntries: [safeCandidate("FREE", 5)],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.scopes[0].candidates[0].needsSwap).toBe(false);
    expect(plan.deterministicRemovals.map((r) => r.code)).toEqual(["FREE"]);
  });

  // The eval/golden/tud-04 plan: TU Delft (60-65 EC band), Q1 overloaded by
  // 15 EC. Before the fix every Q1 elective was "keep: would drop the plan
  // total below the minimum", so the prompt offered nothing to remove.
  it.each([
    ["52 EC (below the minimum)", []],
    ["61 EC (just above the minimum)", ["AE1107", "AEPPD2"]],
  ])("tud-04 shape at %s: the overloaded quarter now offers its electives as swaps", (_label, extraCodes) => {
    const kase = JSON.parse(
      readFileSync(new URL("../../eval/golden/tud-04-removal-invalid-target.json", import.meta.url), "utf8")
    );
    const extra = extraCodes.map((code) => {
      const course = kase.allCourses.find((c) => c.code === code);
      return { course, assignedQ: course.quarters[0], displayType: "elective" };
    });
    const plan = [...kase.plan, ...extra];
    const hc = computePlanConstraints(plan, kase.rulesConfig, kase.allCourses);
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: kase.rulesConfig });
    const q1 = rp.scopes.find((s) => s.kind === "quarter" && s.id === 1);
    const safe = q1.candidates.filter((c) => c.safe).map((c) => c.code);
    expect(safe.sort()).toEqual(["AEPPD1", "FILL15", "FILL16"]);
    expect(q1.candidates.every((c) => c.needsSwap)).toBe(true);
    // The compulsory core course is still never a candidate.
    expect(q1.candidates.map((c) => c.code)).not.toContain("AE0001");
  });

  it("accumulates by ecInAssignedQ for quarter scope and by ec for category scope", () => {
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 3 }],
      categoryHeadroom: [{ category: "ergaenzungen", label: "Ergänzungen", ecOverMax: 3 }],
      removableEntries: [
        safeCandidate("SPAN", 10, { ecInAssignedQ: 5, quarter: 1, category: "elective" }),
        safeCandidate("CAT1", 3, { quarter: 2, category: "ergaenzungen" }),
      ],
    };
    const plan = computeRemovalPlan(hc);
    const quarterScope = plan.scopes.find((s) => s.kind === "quarter");
    const categoryScope = plan.scopes.find((s) => s.kind === "category");
    expect(quarterScope.candidates.map((c) => c.code)).toEqual(["SPAN"]);
    expect(categoryScope.candidates.map((c) => c.code)).toEqual(["CAT1"]);
  });

  it("picks multiple candidates when no single course clears the overage", () => {
    // 8 EC overage, only 5-EC candidates available — one alone (5) doesn't
    // clear it, so pickMinimal must keep accumulating past the first pick.
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 8 }],
      categoryHeadroom: [],
      removableEntries: [safeCandidate("A", 5), safeCandidate("B", 5), safeCandidate("C", 5)],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.deterministicRemovals).toHaveLength(2); // 5+5=10 >= 8; a single 5-EC pick would not clear it
    expect(plan.deterministicRemovals.reduce((s, c) => s + c.ec, 0)).toBeGreaterThanOrEqual(8);
  });

  it("never double-picks a course that is simultaneously over-limit in its quarter AND its category", () => {
    // DUAL matches both the overloaded Q1 scope and the over-max "elective"
    // category scope — it must be picked once (in the first scope it's
    // evaluated for) and only surfaced (not re-picked) in the second.
    const hc = {
      quarterHeadroom: [{ quarter: 1, overBy: 5 }],
      categoryHeadroom: [{ category: "elective", label: "Electives", ecOverMax: 5 }],
      removableEntries: [safeCandidate("DUAL", 5, { quarter: 1, category: "elective" })],
    };
    const plan = computeRemovalPlan(hc);
    expect(plan.deterministicRemovals).toHaveLength(1);
    expect(plan.deterministicRemovals[0].code).toBe("DUAL");
    // Still surfaced as a candidate in BOTH scopes (for prompt/UI display),
    // just not double-counted into deterministicRemovals.
    const quarterScope = plan.scopes.find((s) => s.kind === "quarter");
    const categoryScope = plan.scopes.find((s) => s.kind === "category");
    expect(quarterScope.candidates.map((c) => c.code)).toEqual(["DUAL"]);
    expect(categoryScope.candidates.map((c) => c.code)).toEqual(["DUAL"]);
  });
});

// ── computePlanConstraints — total-over-hard-max exposure ─────────────────────

describe("computeRemovalPlan — total scope", () => {
  // quarterOverloadEC: 100 keeps every per-quarter scope silent so these tests
  // exercise the aggregate total-over path in isolation.
  const RULES = { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 100 };

  function electivePlan(courses) {
    return courses.map(([code, ec, q]) => ({ ...entry(makeCourse(code, ec, [q]), q), displayType: "elective" }));
  }

  it("pure total-over (no quarter/category over): emits a total scope whose removals make the plan valid", () => {
    // 14 × 5 EC = 70 EC, hard max 65 — no single quarter or category over.
    const plan = electivePlan(Array.from({ length: 14 }, (_, i) => [`E${String(i).padStart(2, "0")}`, 5, (i % 4) + 1]));
    const hc = computePlanConstraints(plan, RULES);
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: RULES });
    const total = rp.scopes.find((s) => s.kind === "total");
    expect(total).toBeTruthy();
    expect(total.ecToRemove).toBe(5);
    expect(rp.deterministicRemovals.length).toBeGreaterThan(0);
    const removedCodes = new Set(rp.deterministicRemovals.map((r) => r.code));
    const sim = plan.filter((p) => !removedCodes.has(p.course.code));
    const v = runValidation(sim, RULES);
    expect(v.findings.filter((f) => f.blocking)).toEqual([]);
  });

  it("respects the [overshoot, slack] band: skips a candidate too big to remove without dropping below the minimum", () => {
    // Total 70, min 60 → at most 10 EC removable; the 12 EC course must be skipped.
    const plan = electivePlan([
      ["BIG", 12, 1],
      ...Array.from({ length: 11 }, (_, i) => [`E${String(i).padStart(2, "0")}`, 5, (i % 4) + 1]),
      ["TINY", 3, 4],
    ]);
    const hc = computePlanConstraints(plan, RULES);
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: RULES });
    expect(rp.deterministicRemovals.map((r) => r.code)).not.toContain("BIG");
    const removedCodes = new Set(rp.deterministicRemovals.map((r) => r.code));
    const sim = plan.filter((p) => !removedCodes.has(p.course.code));
    expect(runValidation(sim, RULES).findings.filter((f) => f.blocking)).toEqual([]);
  });

  it("cumulative category-minimum tracking: never removes two courses whose combined loss breaks the category min", () => {
    // erg total 15, min 9: removing one 6 EC is fine (9 left), removing both is not.
    const rules = {
      minTotalEC: 10,
      maxTotalEC: 15,
      quarterOverloadEC: 100,
      categoryMinimums: [{ category: "erg", min: 9 }],
    };
    const plan = [
      { ...entry(makeCourse("ERGA", 6, [1], { category: "erg" }), 1), displayType: "elective" },
      { ...entry(makeCourse("ERGB", 6, [2], { category: "erg" }), 2), displayType: "elective" },
      { ...entry(makeCourse("ERGC", 3, [3], { category: "erg" }), 3), displayType: "elective" },
      { ...entry(makeCourse("OTH1", 6, [4], { category: "other" }), 4), displayType: "elective" },
      { ...entry(makeCourse("OTH2", 6, [1], { category: "other" }), 1), displayType: "elective" },
    ];
    const hc = computePlanConstraints(plan, rules); // total 27, over by 12
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: rules });
    const removedErg = rp.deterministicRemovals.filter((r) => ["ERGA", "ERGB"].includes(r.code));
    expect(removedErg.length).toBeLessThanOrEqual(1);
    const removedCodes = new Set(rp.deterministicRemovals.map((r) => r.code));
    const sim = plan.filter((p) => !removedCodes.has(p.course.code));
    expect(runValidation(sim, rules).findings.filter((f) => f.blocking)).toEqual([]);
  });

  it("credits quarter-scope picks against the total overshoot — no double removal", () => {
    // Q1 is 5 EC over its 19 EC ceiling AND the plan is 5 EC over the total max:
    // the quarter pick alone fixes both; the total scope must not remove more.
    const rules = { minTotalEC: 60, maxTotalEC: 64, quarterOverloadEC: 19 };
    const plan = electivePlan([
      ["Q1A", 5, 1],
      ["Q1B", 5, 1],
      ["Q1C", 5, 1],
      ["Q1D", 5, 1],
      ["Q1E", 4, 1], // Q1 = 24
      ["Q2A", 5, 2],
      ["Q2B", 5, 2],
      ["Q2C", 5, 2],
      ["Q3A", 5, 3],
      ["Q3B", 5, 3],
      ["Q3C", 5, 3],
      ["Q4A", 5, 4],
      ["Q4B", 5, 4],
      ["Q4C", 5, 4],
    ]); // total 69, hard max 64 → over by 5
    const hc = computePlanConstraints(plan, rules);
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: rules });
    expect(rp.deterministicRemovals).toHaveLength(1);
    expect(rp.scopes.find((s) => s.kind === "total")).toBeUndefined(); // fully credited
  });

  it("all-compulsory over-max plan: marks the total scope unsatisfiable with the residual EC", () => {
    const plan = Array.from({ length: 14 }, (_, i) => ({
      ...entry(makeCourse(`C${String(i).padStart(2, "0")}`, 5, [(i % 4) + 1]), (i % 4) + 1),
      displayType: "core",
    })); // 70 EC, nothing removable
    const hc = computePlanConstraints(plan, RULES);
    const rp = computeRemovalPlan(hc, { plan, rulesConfig: RULES });
    const total = rp.scopes.find((s) => s.kind === "total");
    expect(total.unsatisfiable).toBe(true);
    expect(total.ecShortBy).toBe(5);
    expect(rp.deterministicRemovals).toEqual([]);
  });

  it("guarantee pass: re-picks when a pick would introduce a new blocking finding runValidation sees", () => {
    // Hand-built hc whose categoryHeadroom is (deliberately) empty, so the
    // greedy bookkeeping can't see the erg minimum — only the runValidation
    // verify pass can catch it and swap the pick.
    const ergCourse = makeCourse("ERG1", 5, [1], { category: "erg" });
    const othCourse = makeCourse("OTH1", 5, [2], { category: "other" });
    const filler = makeCourse("FIL1", 5, [3], { category: "other" });
    const plan = [
      { ...entry(ergCourse, 1), displayType: "elective" },
      { ...entry(othCourse, 2), displayType: "elective" },
      { ...entry(filler, 3), displayType: "elective" },
    ];
    const rulesConfig = {
      minTotalEC: 5,
      maxTotalEC: 10,
      quarterOverloadEC: 100,
      categoryMinimums: [{ category: "erg", min: 5 }],
    };
    const mk = (code, category) => ({
      code,
      name: code,
      tags: [],
      ec: 5,
      ecInAssignedQ: 5,
      contributionToChecked: 5,
      quarter: 1,
      category,
      column: null,
      prereqForInPlan: [],
      dropsCategoryBelowMin: false,
      dropsColumnBelowMin: false,
      dropsTotalBelowMin: false,
      safeToRemove: true,
    });
    const hc = {
      totalEC: 15,
      targetTotal: { min: 5, max: 10, hardMax: 10 },
      ecOverHardMax: 5,
      quarterHeadroom: [],
      categoryHeadroom: [],
      columnHeadroom: [],
      removableEntries: [mk("ERG1", "erg"), mk("OTH1", "other")],
    };
    const rp = computeRemovalPlan(hc, { plan, rulesConfig });
    // Code-order ranking would pick ERG1 first; the verify pass must swap to OTH1.
    expect(rp.deterministicRemovals.map((r) => r.code)).toEqual(["OTH1"]);
  });
});

// ── tokenizeInterests — direct unit coverage (previously only exercised
// indirectly via computeRemovalPlan's interest-alignment ranking test) ──────

// The deterministic "Plan total is over the maximum" removals land the plan in
// TUM's soft band (<= 124), so each one turns total_ec_high into
// total_ec_over_soft. The student clicks them one at a time; every click must
// pass the lone-removal verdict the client and the server share.
describe("computeRemovalPlan — TUM total-over picks pass the lone-removal guard", () => {
  const TUM = JSON.parse(
    readFileSync(new URL("../../scripts/catalogues/tum.config.json", import.meta.url), "utf8")
  ).rulesConfig;
  const c = (code, ec, q, category = "ergaenzungen", tracks = []) => ({
    ...entry({ ...makeCourse(code, ec, [q]), category, tracks }, q),
    displayType: category,
  });
  // 34/35/27/30 = 126 EC, supplementary modules 15 (min 9).
  const plan = [
    c("THESIS", 30, 4, "thesis"),
    c("FP", 11, 3, "forschungspraxis"),
    c("SK", 2, 3, "schluesselkompetenzen"),
    c("HP", 8, 3, "hochschulpraktika"),
    c("G", 10, 1, "mastermodule", ["GESAMT"]),
    c("A", 10, 1, "mastermodule", ["ANTRIEB"]),
    c("F", 10, 1, "mastermodule", ["FLUID"]),
    c("S", 10, 2, "mastermodule", ["STRUKTUR"]),
    c("D", 10, 2, "mastermodule", ["DYNAMIK"]),
    c("X", 10, 2, "mastermodule", ["STUDSPEZ"]),
    c("E1", 5, 2),
    c("E2", 4, 3),
    c("R2", 2, 3),
    c("R4", 4, 1),
  ];

  it("every pick, applied in order, is one the Remove button accepts", () => {
    const rp = computeRemovalPlan(computePlanConstraints(plan, TUM), { plan, rulesConfig: TUM });
    const picks = rp.deterministicRemovals.filter((r) => r.scope === "total");
    expect(picks.length).toBeGreaterThan(0);
    let current = plan;
    for (const pick of picks) {
      const out = current.filter((p) => p.course.code === pick.code);
      expect(findRemovalBlockingFindings(current, out, TUM)).toEqual([]);
      current = current.filter((p) => p.course.code !== pick.code);
    }
    const left = runValidation(current, TUM).findings.map((f) => f.type);
    expect(left).not.toContain("total_ec_high");
    expect(left).not.toContain("total_ec_low");
  });
});
