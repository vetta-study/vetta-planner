// Client/server parity for the COUNTED total (founder decision 2026-10-09: EC
// above an SPO column's max do not count). The subtraction lives once, in
// gateTotalEcOf (columnSurplusEc); every consumer must read the same number
// off the same plan — the gate (runValidation), the AI context
// (computePlanConstraints), the suggestion verifier (band sum, max-token
// deficit), the pacing tier (computeCatchUpRate) and the solver.
import { describe, expect, it } from "vitest";
import TUM_CONFIG from "../../scripts/catalogues/tum.config.json";
import { columnSurplusEc, gateTotalEcOf } from "../../src/lib/ecTotals.js";
import { computePlanConstraints } from "../../src/lib/planConstraints.js";
import { solvePlan } from "../../src/lib/planSolver.js";
import { runValidation } from "../../src/lib/validation.js";
import { computeCatchUpRate } from "./pacingRisk.js";
import { deriveMaxTokens, verifySuggestions } from "./suggestionVerifier.js";

const TUM = TUM_CONFIG.rulesConfig;

const course = (code, ec, q, category, tracks = []) => ({
  course: { code, name: code, ec, quarters: [q], span: 1, prereqs: [], category, tracks },
  assignedQ: q,
  compulsory: false,
});
const mm = (code, ec, q, track) => course(code, ec, q, "mastermodule", track ? [track] : []);

// Pillars 40 + Flex 20 = 60 planned master's, 55 counted; 120 planned, 115 counted.
const surplusPlan = () => [
  mm("G", 20, 1, "GESAMT"),
  mm("A", 5, 1, "ANTRIEB"),
  mm("F", 5, 1, "FLUID"),
  mm("S", 5, 2, "STRUKTUR"),
  mm("D", 5, 2, "DYNAMIK"),
  mm("FX1", 10, 2),
  mm("FX2", 10, 2),
  course("SK", 2, 1, "schluesselkompetenzen"),
  course("FP", 11, 3, "forschungspraxis"),
  course("HP", 8, 3, "hochschulpraktika"),
  course("E", 9, 3, "ergaenzungen"),
  course("THESIS", 30, 4, "thesis"),
];

describe("counted total — every consumer agrees on one TUM plan with 5 surplus Flex EC", () => {
  const plan = surplusPlan();
  const allCourses = plan.map((p) => p.course);

  it("gateTotalEcOf subtracts the surplus (120 planned → 115 counted)", () => {
    expect(columnSurplusEc(plan, TUM)).toBe(5);
    expect(gateTotalEcOf(plan, TUM)).toBe(115);
  });

  it("gate, AI context, verifier and pacing all read 115 / short by 5", () => {
    const gate = runValidation(plan, TUM).findings.find((f) => f.type === "total_ec_low");
    expect(gate.data).toMatchObject({ total: 115, required: 120, notCounted: 5 });

    const ctx = computePlanConstraints(plan, TUM, allCourses);
    expect(ctx.gateTotalEC).toBe(115);
    expect(ctx.ecRemainingToMin).toBe(5);
    expect(ctx.ecOverHardMax).toBe(0);

    const verified = verifySuggestions({ plan, rulesConfig: TUM, allCourses, ecTarget: { min: 120, max: 124 } });
    expect(verified.band.sum).toBe(115);

    // Deficit 5 → a token budget above the floor; on planned EC (deficit 0)
    // it would return the floor itself. Floor lowered to 1 to expose it.
    expect(deriveMaxTokens(plan, TUM, { floor: 1 })).toBeGreaterThan(1);

    const pace = computeCatchUpRate({ plan, rulesConfig: TUM, periodCount: 4 });
    expect(pace).toMatchObject({ totalEc: 115, deficit: 5 });

    // Solver: infeasible on exactly the two counted shortfalls (5 + 5), and
    // the Flex surplus itself adds nothing to `blocking` (it is a soft cost).
    const solved = solvePlan({ plan, rulesConfig: TUM, allCourses });
    expect(solved.feasible).toBe(false);
    expect(solved.cost.blocking).toBe(10);
  });

  it("the hard cap reads counted EC on every side: 140 planned, 120 counted is not over", () => {
    const full = [...surplusPlan().filter((p) => p.course.code !== "G"), mm("G", 25, 1, "GESAMT"), mm("FX3", 15, 2)];
    expect(gateTotalEcOf(full, TUM)).toBe(120);
    expect(runValidation(full, TUM).findings.some((f) => f.type === "total_ec_high")).toBe(false);
    expect(
      computePlanConstraints(
        full,
        TUM,
        full.map((p) => p.course)
      ).ecOverHardMax
    ).toBe(0);
  });

  it("a caller passing only { y1Only } would get the planned total — the reason callers pass rulesConfig", () => {
    expect(gateTotalEcOf(plan, { y1Only: false })).toBe(120);
  });
});

describe("surplus uses the same period window as the gate total (y1Only)", () => {
  // Hypothetical y1Only tenant with columns: the gate counts Q1-Q2 only.
  const rc = {
    ...TUM,
    y1Only: true,
    minTotalEC: 60,
    maxTotalEC: 65,
    maxTotalECHard: null,
    quarterLabel: "Q",
    moduleColumnDeadlineQuarter: null,
  };
  // Flex: 10 in Q1 (inside the window) + 10 in Q3 (outside). Inside the
  // window Flex is 10 ≤ 15, so nothing is subtracted; summing every period
  // would have subtracted 5 EC the total never counted.
  const plan = [mm("G", 30, 1, "GESAMT"), mm("FX1", 10, 1), mm("FX2", 10, 3)];

  it("subtracts nothing when the over-max part sits outside the checked periods", () => {
    expect(columnSurplusEc(plan, rc)).toBe(0);
    expect(gateTotalEcOf(plan, rc)).toBe(40);
    const v = runValidation(plan, rc);
    const low = v.findings.find((f) => f.type === "total_ec_low");
    expect(low.data.total).toBe(40);
    expect(low.data.notCounted).toBeUndefined();
    // The column finding itself is not window-scoped: Flex is 20 / ≤15 overall.
    expect(v.findings.find((f) => f.type === "column_high").data.notCounted).toBe(5);
    expect(
      computePlanConstraints(
        plan,
        rc,
        plan.map((p) => p.course)
      ).gateTotalEC
    ).toBe(40);
  });

  it("subtracts the in-window surplus only", () => {
    const inWindow = [...plan, mm("FX3", 10, 2)]; // Flex in Q1-Q2 = 20 → 5 surplus
    expect(columnSurplusEc(inWindow, rc)).toBe(5);
    expect(gateTotalEcOf(inWindow, rc)).toBe(45);
    expect(runValidation(inWindow, rc).findings.find((f) => f.type === "total_ec_low").data).toMatchObject({
      total: 45,
      notCounted: 5,
    });
  });
});
