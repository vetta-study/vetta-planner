// The solver must agree with the gate on SPO column surplus (founder decision
// 2026-10-09): a column over its max only WARNS, its surplus does not count.
// So a plan the gate accepts must come back feasible with nothing removed,
// and a plan whose COUNTED totals are short must stay infeasible. Real TUM
// rulesConfig; the catalogue is the plan's own courses, so the solver cannot
// "fix" anything by adding.
import { describe, expect, it } from "vitest";
import TUM_CONFIG from "../../scripts/catalogues/tum.config.json";
import { solvePlan } from "./planSolver.js";
import { getSubmissionGate } from "./submissionGate.js";
import { runValidation } from "./validation.js";

const TUM = TUM_CONFIG.rulesConfig;

const course = (code, ec, q, category, tracks = []) => ({
  course: { code, name: code, ec, quarters: [q], span: 1, prereqs: [], category, tracks, type: "elective" },
  assignedQ: q,
  displayType: "elective",
});
const mm = (code, ec, q, track) => course(code, ec, q, "mastermodule", track ? [track] : []);

// 60 EC outside the master's modules, every category in range.
const rest = () => [
  course("SK", 2, 1, "schluesselkompetenzen"),
  course("FP", 11, 3, "forschungspraxis"),
  course("HP", 8, 3, "hochschulpraktika"),
  course("E", 9, 3, "ergaenzungen"),
  { ...course("THESIS", 30, 4, "thesis"), displayType: "core" },
];

// Pillars at `pillarEc` (G carries the remainder over 4x5), Flex split over two semesters.
function tumPlan(pillarEc, flexEc) {
  return [
    mm("G", pillarEc - 20, 1, "GESAMT"),
    mm("A", 5, 1, "ANTRIEB"),
    mm("F", 5, 1, "FLUID"),
    mm("S", 5, 2, "STRUKTUR"),
    mm("D", 5, 2, "DYNAMIK"),
    mm("FX1", 10, 1),
    mm("FX2", flexEc - 10, 2),
    ...rest(),
  ];
}

const solve = (plan, rulesConfig = TUM) => solvePlan({ plan, rulesConfig, allCourses: plan.map((p) => p.course) });
const gateStatus = (plan, rulesConfig = TUM) =>
  getSubmissionGate(runValidation(plan, rulesConfig), { blockPrereqOrdering: false }).status;

describe("planSolver — a column over its max is a soft cost, never infeasibility", () => {
  it.each([
    ["121 planned = pillars 45 / Flex 16", 45, 16],
    ["135 planned = pillars 45 / Flex 30", 45, 30],
  ])("%s: the gate accepts it, the solver returns feasible with nothing removed", (_d, pillars, flex) => {
    const plan = tumPlan(pillars, flex);
    expect(gateStatus(plan)).not.toBe("blocked");
    const result = solve(plan);
    expect(result.feasible).toBe(true);
    expect(result.cost.blocking).toBe(0);
    expect(result.removes).toEqual([]);
  });

  it("120 planned = pillars 40 / Flex 20 stays infeasible: counted column total 55, counted total 115", () => {
    const plan = tumPlan(40, 20);
    expect(gateStatus(plan)).toBe("blocked");
    const result = solve(plan);
    expect(result.feasible).toBe(false);
    // Exactly the two counted shortfalls: 60 − 55 (column total) + 120 − 115 (total).
    // Were the surplus still a blocking term (+5) or the column total planned (−5),
    // this would read 15 or 5.
    expect(result.cost.blocking).toBe(10);
  });

  // The surplus a proposal ADDS is still refused: column_high is not in
  // AI_ADD_TOLERATED_FINDINGS, so the client would reject that add card.
  it("drops a seeded add that would push Flex over 15, keeps the student's own surplus", () => {
    const plan = tumPlan(45, 16); // the student's own 1 EC surplus
    const extra = {
      code: "FX9",
      name: "FX9",
      ec: 5,
      quarters: [2],
      span: 1,
      prereqs: [],
      category: "mastermodule",
      tracks: [],
      type: "elective",
    };
    const result = solvePlan({
      plan,
      rulesConfig: TUM,
      allCourses: [...plan.map((p) => p.course), extra],
      seedAdds: [{ code: "FX9", assignedQ: 2 }],
    });
    expect(result.adds.map((a) => a.code)).not.toContain("FX9");
    expect(result.removes).toEqual([]);
    expect(result.feasible).toBe(true);
  });
});

describe("planSolver — surplus uses the gate's period window (y1Only)", () => {
  // Minimal y1Only tenant with one pillar column and a capped Flex column.
  const rc = {
    minTotalEC: 40,
    maxTotalEC: 65,
    y1Only: true,
    quarterLabel: "Q",
    quarterOverloadEC: 100,
    quarterUnderloadEC: 0,
    moduleColumns: [
      { key: "P", n: 1, track: "P", label: "Pillar", min: 0, max: null },
      { key: "FLEX", n: 7, track: null, label: "Flex", min: 0, max: 15 },
    ],
  };

  it("Flex surplus that sits outside Q1-Q2 is not subtracted (40 counted, feasible)", () => {
    const plan = [mm("P1", 30, 1, "P"), mm("FX1", 10, 1), mm("FX2", 10, 3)];
    expect(solve(plan, rc).feasible).toBe(true);
    expect(gateStatus(plan, rc)).not.toBe("blocked");
  });

  it("Flex surplus inside Q1-Q2 is subtracted (45 planned, 40 counted)", () => {
    const plan = [mm("P1", 25, 1, "P"), mm("FX1", 10, 1), mm("FX2", 10, 2)];
    expect(solve(plan, rc).feasible).toBe(true);
    const strict = { ...rc, minTotalEC: 41 };
    expect(solve(plan, strict).feasible).toBe(false);
    expect(gateStatus(plan, strict)).toBe("blocked");
  });
});
