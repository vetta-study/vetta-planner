// Regression tests for validation.js pure exports.
// Covers three gaps from TODOS.md:
//   - totEcQ with span > 1 courses (ENG-002 regression)
//   - computePlanConstraints happy path + edge cases
//   - y1Only (TUM) behaviour via runValidation
//
// Run with: npx vitest run src/lib/validation.test.js

import { describe, expect, it } from "vitest";
import tudelftConfig from "../../scripts/catalogues/tudelft.config.json";
import tumConfig from "../../scripts/catalogues/tum.config.json";
import { COURSES as tudelftCourses } from "../data/courses.js";
import { withSpanOverrides } from "./planStructure.js";
import {
  AI_ADD_TOLERATED_FINDINGS,
  buildFixPrompt,
  categoryEcTotal,
  computePlanConstraints,
  findAddBlockingFindings,
  findNewValidationFindings,
  findRemovalBlockingFindings,
  findSwapBlockingFindings,
  gateTotalEcOf,
  getConflicts,
  getSubmissionGate,
  immovableEcInQuarter,
  moduleColumnEcTotal,
  orderingIsSchedulable,
  pairedRemovalsForAdd,
  removalNeedsSwap,
  runValidation,
} from "./validation.js";

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  // `type` only when asked for: core/profile make a course compulsory
  // (isCompulsoryEntry), which several gates key off.
  return type ? { ...c, type } : c;
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

// ── totEcQ — span>1 courses must not be double-counted ────────────────────────

describe("y1Only behaviour via runValidation (generic mechanism, formerly used by TUM's 2018-era rules)", () => {
  const TUM_RULES = { minTotalEC: 50, maxTotalEC: 70, y1Only: true };

  it("counts only Q1+Q2 EC when y1Only is true", () => {
    // 20 EC in Q1+Q2, 30 EC in Q3+Q4 — total checked should be 20 (below min 50)
    const plan = [
      entry(makeCourse("Y1A", 10, [1]), 1),
      entry(makeCourse("Y1B", 10, [2]), 2),
      entry(makeCourse("Y2A", 15, [3]), 3),
      entry(makeCourse("Y2B", 15, [4]), 4),
    ];
    const result = runValidation(plan, TUM_RULES);
    expect(result.hasBlockingErrors).toBe(true);
    const ecLow = result.findings.find((f) => f.type === "total_ec_low");
    expect(ecLow).toBeTruthy();
    // The reported total is 20 (Q1+Q2), not 50 (all four quarters)
    expect(ecLow.data.total).toBe(20);
  });

  it("plan with 55 EC only in Q1+Q2 passes when y1Only is true", () => {
    const plan = [
      entry(makeCourse("Y1A", 28, [1]), 1),
      entry(makeCourse("Y1B", 27, [2]), 2),
      // Q3/Q4 courses are ignored for total
      entry(makeCourse("Y2X", 20, [3]), 3),
    ];
    const result = runValidation(plan, TUM_RULES);
    expect(result.hasBlockingErrors).toBe(false);
  });

  it("plan with 55 EC all in Q3+Q4 is blocked when y1Only is true", () => {
    const plan = [entry(makeCourse("Y2A", 30, [3]), 3), entry(makeCourse("Y2B", 25, [4]), 4)];
    const result = runValidation(plan, TUM_RULES);
    const ecLow = result.findings.find((f) => f.type === "total_ec_low");
    expect(ecLow).toBeTruthy();
    expect(ecLow.data.y1Only).toBe(true);
    // Total counted = 0 (Q1+Q2 are empty)
    expect(ecLow.data.total).toBe(0);
  });
});

// ── tudelft 60–65 EC gate boundary ────────────────────────────────────────────
// Real tudelft rulesConfig is { minTotalEC: 60, maxTotalEC: 65 } with no
// maxTotalECHard override, so hardMax defaults to maxTotalEC (65) — the
// total_ec_over_soft warning branch (totalEC > maxTotalEC but <= hardMax) is
// unreachable for this tenant. Covers the previously-untested upper boundary.

describe("runValidation — tudelft 60–65 EC gate boundary", () => {
  const TUDELFT_RULES = { minTotalEC: 60, maxTotalEC: 65 };

  function planWithEC(totalEC) {
    return [entry(makeCourse("C1", totalEC, [1]), 1)];
  }

  it("65 EC (inclusive upper bound) is not blocked and has no EC finding", () => {
    const result = runValidation(planWithEC(65), TUDELFT_RULES);
    expect(result.hasBlockingErrors).toBe(false);
    expect(result.findings.some((f) => f.type === "total_ec_high")).toBe(false);
    expect(result.findings.some((f) => f.type === "total_ec_over_soft")).toBe(false);
  });

  it("66 EC (one over the hard ceiling) is blocked as total_ec_high", () => {
    const result = runValidation(planWithEC(66), TUDELFT_RULES);
    expect(result.hasBlockingErrors).toBe(true);
    const high = result.findings.find((f) => f.type === "total_ec_high");
    expect(high).toBeTruthy();
    expect(high.data.max).toBe(65);
  });

  it("59 EC is blocked as total_ec_low", () => {
    const result = runValidation(planWithEC(59), TUDELFT_RULES);
    expect(result.hasBlockingErrors).toBe(true);
    expect(result.findings.some((f) => f.type === "total_ec_low")).toBe(true);
  });
});

// ── categoryMinimums (TUM SPO-2024 credit-bucket ledger) ─────────────────────
// generalizes the ppd-specific check for tenants with several independent
// credit buckets — see docs/archive/tum-demo-plan.md.

describe("runValidation — categoryMinimums (TUM SPO-2024 buckets)", () => {
  const TUM_SPO2024_RULES = {
    minTotalEC: 120,
    maxTotalEC: 120,
    y1Only: false,
    categoryMinimums: [
      { category: "mastermodule", label: "Mastermodule", min: 60 },
      { category: "ergaenzungen", label: "Ergänzungen", min: 9 },
      { category: "hochschulpraktika", label: "Hochschulpraktika", min: 8 },
      { category: "forschungspraxis", label: "Forschungspraxis", min: 11, max: 11 },
      { category: "schluesselkompetenzen", label: "Schlüsselkompetenzen", min: 2 },
      { category: "thesis", label: "Master's Thesis", min: 30, max: 30 },
    ],
  };

  // A plan that exactly satisfies every SPO-2024 bucket (60+9+8+11+2+30 = 120).
  function fullyCompliantPlan() {
    return [
      entry(makeCourse("MM1", 60, [1], { category: "mastermodule" }), 1),
      entry(makeCourse("EG1", 9, [2], { category: "ergaenzungen" }), 2),
      entry(makeCourse("HP1", 8, [2], { category: "hochschulpraktika" }), 2),
      entry(makeCourse("FP1", 11, [3], { category: "forschungspraxis" }), 3),
      entry(makeCourse("SK1", 2, [3], { category: "schluesselkompetenzen" }), 3),
      entry(makeCourse("THESIS", 30, [4], { category: "thesis" }), 4),
    ];
  }

  it("a fully compliant plan has no category findings and is not blocked", () => {
    const result = runValidation(fullyCompliantPlan(), TUM_SPO2024_RULES);
    expect(result.hasBlockingErrors).toBe(false);
    expect(result.findings.some((f) => f.type === "category_low" || f.type === "category_high")).toBe(false);
  });

  it("flags category_low when a bucket is under its minimum", () => {
    const plan = fullyCompliantPlan().filter((p) => p.course.category !== "ergaenzungen"); // drop Ergänzungen entirely
    const result = runValidation(plan, TUM_SPO2024_RULES);
    const low = result.findings.find((f) => f.type === "category_low" && f.data.category === "ergaenzungen");
    expect(low).toBeTruthy();
    expect(low.data.ec).toBe(0);
    expect(low.data.min).toBe(9);
    expect(result.hasBlockingErrors).toBe(true);
  });

  it("flags category_high when a bucket (with a max) is exceeded", () => {
    const plan = fullyCompliantPlan().map((p) =>
      p.course.category === "forschungspraxis"
        ? entry(makeCourse("FP1", 22, [3], { category: "forschungspraxis" }), 3)
        : p
    );
    const result = runValidation(plan, TUM_SPO2024_RULES);
    const high = result.findings.find((f) => f.type === "category_high" && f.data.category === "forschungspraxis");
    expect(high).toBeTruthy();
    expect(high.data.ec).toBe(22);
    expect(high.data.max).toBe(11);
  });

  it("ec_summary carries the full category breakdown regardless of pass/fail", () => {
    const result = runValidation(fullyCompliantPlan(), TUM_SPO2024_RULES);
    const summary = result.findings.find((f) => f.type === "ec_summary");
    expect(summary.data.categories).toHaveLength(6);
    const mastermodule = summary.data.categories.find((c) => c.category === "mastermodule");
    expect(mastermodule.ec).toBe(60);
    expect(mastermodule.min).toBe(60);
  });

  it("getSubmissionGate blocks on category_low/category_high by default", () => {
    const plan = fullyCompliantPlan().filter((p) => p.course.category !== "thesis"); // drop the mandatory thesis
    const result = runValidation(plan, TUM_SPO2024_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "category_low" && f.data.category === "thesis")).toBe(true);
  });

  it("computePlanConstraints exposes categoryHeadroom with ecRemainingToMin", () => {
    const plan = fullyCompliantPlan().filter((p) => p.course.category !== "hochschulpraktika");
    const result = computePlanConstraints(plan, TUM_SPO2024_RULES);
    const hp = result.categoryHeadroom.find((c) => c.category === "hochschulpraktika");
    expect(hp.ec).toBe(0);
    expect(hp.ecRemainingToMin).toBe(8);
  });
});

describe("findNewValidationFindings — regression cases", () => {
  it("treats an existing validation failure that gets worse as a new unsafe finding", () => {
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 60,
      maxTotalECHard: 60,
      ppdMin: null,
      ppdMax: null,
      quarterOverloadEC: 999,
      quarterUnderloadEC: 0,
    };
    const before = [entry(makeCourse("A", 70, [1]), 1)];
    const after = [...before, entry(makeCourse("B", 5, [1]), 1)];

    const findings = findNewValidationFindings(before, after, rules);

    expect(findings.some((finding) => finding.type === "total_ec_high")).toBe(true);
  });

  it("does not flag workload_underload when excluded, even for a course landed in a previously-empty quarter", () => {
    // Regression: runValidation only reports workload_underload for a quarter
    // once it has *some* EC (q.ec > 0) — a still-empty quarter is invisible to
    // the check. That means the very first course added to a light/empty
    // quarter always creates a brand-new finding key, even though a pure
    // addition can never make underload worse (EC only goes up). Without
    // excludeTypes, this made every AI-suggested Add into a light quarter
    // (exactly what the AI's light-quarter targeting exists to do) look like a
    // regression and silently block the accept.
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      maxTotalECHard: 999,
      quarterOverloadEC: 19,
      quarterUnderloadEC: 12,
    };
    const before = [entry(makeCourse("A", 20, [1]), 1)]; // Q2 empty
    const after = [...before, entry(makeCourse("B", 5, [2]), 2)]; // Q2 now 5 EC (< 12)

    const withoutExclusion = findNewValidationFindings(before, after, rules);
    expect(withoutExclusion.some((f) => f.type === "workload_underload")).toBe(true);

    const withExclusion = findNewValidationFindings(before, after, rules, [], new Set(), ["workload_underload"]);
    expect(withExclusion.some((f) => f.type === "workload_underload")).toBe(false);
  });

  it("does not flag total_ec_over_soft when excluded, even for the course that crosses the soft cap", () => {
    // Regression: TUM's soft cap (maxTotalEC) sits below the hard cap
    // (maxTotalECHard) by design, so a plan is allowed to finish 1-4 EC over
    // the soft cap (runValidation emits total_ec_over_soft as
    // severity:"warning", blocking:false for exactly this case). Without
    // excluding it here, the AI-accept Add flow blocked the very last course
    // needed to reach minTotalEC, because crossing the soft cap always reads
    // as a "new" finding even though it's an expected, non-blocking outcome.
    const rules = {
      minTotalEC: 120,
      maxTotalEC: 120,
      maxTotalECHard: 124,
      ppdMin: null,
      ppdMax: null,
      quarterOverloadEC: 999,
      quarterUnderloadEC: 0,
    };
    const before = [entry(makeCourse("A", 119, [1]), 1)];
    const after = [...before, entry(makeCourse("B", 2, [1]), 1)]; // 121 EC: over soft cap, under hard cap

    const withoutExclusion = findNewValidationFindings(before, after, rules);
    expect(withoutExclusion.some((f) => f.type === "total_ec_over_soft")).toBe(true);

    const withExclusion = findNewValidationFindings(before, after, rules, [], new Set(), ["total_ec_over_soft"]);
    expect(withExclusion.some((f) => f.type === "total_ec_over_soft")).toBe(false);
  });

  it("detects when an existing prerequisite gap gets worse", () => {
    const prerequisite = makeCourse("C", 5, [1]);
    const dependent = makeCourse("DEP", 5, [2], { prereqs: ["A", "C"] });
    const before = [entry(prerequisite, 1), entry(dependent, 2)];
    const after = [entry(dependent, 2)];

    const findings = findNewValidationFindings(before, after, {
      minTotalEC: 0,
      maxTotalEC: 999,
      quarterOverloadEC: 999,
      quarterUnderloadEC: 0,
    });

    expect(findings.some((finding) => finding.type === "prerequisite")).toBe(true);
  });
});

// ── getSubmissionGate — blockPrereqOrdering opt-out (TUM/advisory-only path) ──
// TU Delft (_prereqsEnforced default true) blocks submission on ordering
// violations; TUM (_prereqsEnforced false → blockPrereqOrdering: false) only
// wants them surfaced for acknowledgement, never as a hard block.

const MODULE_COLUMNS = [
  { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
  { key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null },
  { key: "STUDSPEZ", n: 6, track: "STUDSPEZ", label: "Degree Program-specific Selection", min: 0, max: 35 },
  { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
];

function mmCourse(code, ec, tracks, quarters = [1]) {
  return { code, name: code, ec, quarters, span: 1, prereqs: [], category: "mastermodule", tracks };
}

describe("runValidation — module column bounds", () => {
  const rulesConfig = { moduleColumns: MODULE_COLUMNS, moduleColumnMinTotal: 10, minTotalEC: 0, maxTotalEC: 999 };

  it("emits column_low when a column is under its minimum", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)]; // ANTRIEB (min 5) has 0 EC
    const result = runValidation(plan, rulesConfig);
    const low = result.findings.find((f) => f.type === "column_low" && f.data.key === "ANTRIEB");
    expect(low).toBeTruthy();
    expect(low.data.min).toBe(5);
    expect(result.hasBlockingErrors).toBe(true);
  });

  it("emits column_high when a max-bounded column is over its ceiling", () => {
    const plan = [
      entry(mmCourse("A", 5, ["GESAMT"]), 1),
      entry(mmCourse("B", 5, ["ANTRIEB"]), 1),
      entry(mmCourse("C", 20, ["STUDSPEZ"]), 1), // max 35, still fine
      entry(mmCourse("D", 16, []), 1), // FLEX max 15 — exceeded
    ];
    const result = runValidation(plan, rulesConfig);
    const high = result.findings.find((f) => f.type === "column_high" && f.data.key === "FLEX");
    expect(high).toBeTruthy();
    expect(high.data.max).toBe(15);
  });

  it("emits column_total_low when the combined column EC is below moduleColumnMinTotal", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1), entry(mmCourse("B", 3, ["ANTRIEB"]), 1)];
    const result = runValidation(plan, rulesConfig);
    // ANTRIEB min 5 not met either, so both fire — assert the total finding specifically
    const totalLow = result.findings.find((f) => f.type === "column_total_low");
    expect(totalLow).toBeTruthy();
    expect(totalLow.data.ec).toBe(8);
    expect(totalLow.data.min).toBe(10);
  });

  it("stays clean and non-blocking (for columns) once every bound is met", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1), entry(mmCourse("B", 5, ["ANTRIEB"]), 1)];
    const result = runValidation(plan, rulesConfig);
    expect(result.findings.some((f) => f.type.startsWith("column_"))).toBe(false);
  });

  it("no-ops when moduleColumns is absent (generic tenants unaffected)", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 999 });
    expect(result.findings.some((f) => f.type.startsWith("column_"))).toBe(false);
  });

  it("column findings are registered as blocking in getSubmissionGate", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)]; // ANTRIEB under min
    const result = runValidation(plan, rulesConfig);
    const gate = getSubmissionGate(result);
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "column_low")).toBe(true);
  });
});

describe("runValidation — module column exam deadline (FPSO §38(2))", () => {
  const deadlineConfig = {
    moduleColumns: MODULE_COLUMNS,
    moduleColumnDeadlineQuarter: 2,
    minTotalEC: 0,
    maxTotalEC: 999,
  };

  it("emits column_deadline_missed when no pillar-column course is assigned by the deadline quarter", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)]; // pillar course, but Sem 3 — too late
    const result = runValidation(plan, deadlineConfig);
    const missed = result.findings.find((f) => f.type === "column_deadline_missed");
    expect(missed).toBeTruthy();
    expect(missed.data.deadlineQuarter).toBe(2);
    expect(result.hasBlockingErrors).toBe(true);
  });

  it("scales the deadline with the plan length — a Sem-3 exam is on time in an 8-semester plan", () => {
    // Product decision 2026-08-22: the deadline is a fraction of the degree,
    // not an absolute period. At n=8 (baseCount 4) the Sem-2 deadline becomes
    // Sem 4, so a part-time plan no longer fails this gate from day one.
    const rules = { ...deadlineConfig, planStructure: { baseCount: 4 } };
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)];
    const scaled = runValidation(plan, rules, [], new Set(), 8);
    expect(scaled.findings.some((f) => f.type === "column_deadline_missed")).toBe(false);

    // Same plan at the tenant base count still misses it, unchanged.
    const base = runValidation(plan, rules, [], new Set(), 4);
    const missed = base.findings.find((f) => f.type === "column_deadline_missed");
    expect(missed).toBeTruthy();
    expect(missed.data.deadlineQuarter).toBe(2);
  });

  it("reports the SCALED deadline in the finding, so the UI names the right semester", () => {
    const rules = { ...deadlineConfig, planStructure: { baseCount: 4 } };
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 6)]; // past even the scaled deadline
    const missed = runValidation(plan, rules, [], new Set(), 8).findings.find(
      (f) => f.type === "column_deadline_missed"
    );
    expect(missed.data.deadlineQuarter).toBe(4);
  });

  it("does not fire when a pillar-column course is assigned at or before the deadline quarter", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 2)];
    const result = runValidation(plan, deadlineConfig);
    expect(result.findings.some((f) => f.type === "column_deadline_missed")).toBe(false);
  });

  it("a FLEX (track: null) course assigned early does not satisfy the deadline", () => {
    const plan = [entry(mmCourse("A", 5, []), 1)]; // routes to FLEX, not a pillar column
    const result = runValidation(plan, deadlineConfig);
    expect(result.findings.some((f) => f.type === "column_deadline_missed")).toBe(true);
  });

  it("no-ops when moduleColumnDeadlineQuarter is unset (generic tenants unaffected)", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)];
    const result = runValidation(plan, { moduleColumns: MODULE_COLUMNS, minTotalEC: 0, maxTotalEC: 999 });
    expect(result.findings.some((f) => f.type === "column_deadline_missed")).toBe(false);
  });

  it("is registered as blocking in getSubmissionGate", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)];
    const result = runValidation(plan, deadlineConfig);
    const gate = getSubmissionGate(result);
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "column_deadline_missed")).toBe(true);
  });
});

// ── Total-EC gate ↔ ec_summary.total reconciliation (overflow credits) ───────
// The completion gate formerly summed EC quarter-by-quarter (via totEcQ),
// which dropped the portion of a span course spilling past Q4 (or past Q2 in
// y1Only mode), while ec_summary.total reported the full allEC — an
// inconsistent verdict. Decided rule: overflow credits COUNT, so the gate now
// uses the same full basis, and out-of-range placement is surfaced as a
// non-blocking warning instead of silently dropped.

describe("runValidation — total-EC gate vs ec_summary.total (overflow reconciliation)", () => {
  const gateTotal = (r) => {
    // The gate's basis: total_ec_* data.total when out of range, else derive
    // from ec_summary (they must agree for an in-band plan). We assert against
    // the actual finding the gate emitted, plus ec_summary.total directly.
    const summary = r.findings.find((f) => f.type === "ec_summary");
    return summary.data.total;
  };

  it("counts a span-2 course sitting at Q4 (overflow past Q4) toward the gate, matching ec_summary.total", () => {
    // SPAN2 occupies Q4+Q5; its Q5 half formerly vanished from the gate total.
    const plan = [
      entry(makeCourse("A", 30, [1, 2, 3], { span: 3 }), 1), // Q1-Q3, 30 EC
      entry(makeCourse("SPAN2", 30, [4, 5], { span: 2 }), 4), // Q4-Q5, 30 EC (spills past Q4)
    ];
    const rules = { minTotalEC: 60, maxTotalEC: 60 };
    const result = runValidation(plan, rules);

    const summaryTotal = result.findings.find((f) => f.type === "ec_summary").data.total;
    expect(summaryTotal).toBe(60); // full allEC includes the overflow

    // Gate agrees: 60 EC counted → no total_ec_low/high, plan not blocked.
    expect(result.findings.some((f) => f.type === "total_ec_low")).toBe(false);
    expect(result.findings.some((f) => f.type === "total_ec_high")).toBe(false);
    expect(result.hasBlockingErrors).toBe(false);
    // The gate's basis == ec_summary.total (both include overflow credits).
    expect(gateTotal(result)).toBe(60);

    // …but the out-of-range placement is surfaced (not silent).
    const oor = result.findings.find((f) => f.type === "placement_out_of_range");
    expect(oor).toBeTruthy();
    expect(oor.blocking).toBe(false);
    expect(oor.items.map((i) => i.code)).toContain("SPAN2");
    expect(oor.items.find((i) => i.code === "SPAN2").lastQ).toBe(5);
  });

  it("pre-fix behaviour: without the fix, dropping SPAN2's overflow would have wrongly blocked this plan as total_ec_low", () => {
    // Same plan; the old quarter-by-quarter gate would have counted only
    // 30 (A) + 15 (SPAN2's Q4 half) = 45 < 60 and flagged total_ec_low.
    // The reconciled gate must NOT flag it.
    const plan = [
      entry(makeCourse("A", 30, [1, 2, 3], { span: 3 }), 1),
      entry(makeCourse("SPAN2", 30, [4, 5], { span: 2 }), 4),
    ];
    const result = runValidation(plan, { minTotalEC: 60, maxTotalEC: 60 });
    const low = result.findings.find((f) => f.type === "total_ec_low");
    expect(low).toBeUndefined();
  });

  it("normal plan (no course past Q4): gate == ec_summary.total and NO placement_out_of_range warning", () => {
    const plan = [
      entry(makeCourse("C1", 15, [1]), 1),
      entry(makeCourse("C2", 15, [2]), 2),
      entry(makeCourse("C3", 15, [3]), 3),
      entry(makeCourse("SP", 15, [3, 4], { span: 2 }), 3), // Q3-Q4, fits exactly
    ];
    const result = runValidation(plan, { minTotalEC: 60, maxTotalEC: 60 });
    const summaryTotal = result.findings.find((f) => f.type === "ec_summary").data.total;
    expect(summaryTotal).toBe(60);
    expect(result.hasBlockingErrors).toBe(false);
    expect(result.findings.some((f) => f.type === "total_ec_low" || f.type === "total_ec_high")).toBe(false);
    // Behaviour-preserving: no overflow → no placement warning.
    expect(result.findings.some((f) => f.type === "placement_out_of_range")).toBe(false);
  });
});

// ── Multi-semester generalization (periodCount > 4) ───────────────────────────
// docs/archive/multi-semester-structure-plan.md §3/§4/§7. periodCount is
// optional and additive everywhere above; this section exercises what it
// actually unlocks once a caller passes n > 4.

describe("runValidation — periodCount generalization (n=8)", () => {
  it("placement_out_of_range now follows the congruence rule, not the y1Only gate", () => {
    // Y2X is legally offered in Q3 (catalogueSlotOf(3)=3 ∈ [3]) — under the OLD
    // coupling to the y1Only total-EC gate this was flagged out-of-range merely
    // for being past Q2; the plan's §7 decision decouples the two.
    const plan = [entry(makeCourse("Y2X", 6, [3]), 3)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 999, y1Only: true });
    expect(result.findings.some((f) => f.type === "placement_out_of_range")).toBe(false);
  });

  it("a placement outside n IS flagged out-of-range", () => {
    const plan = [entry(makeCourse("Y2X", 6, [3]), 9)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 999 }, [], new Set(), 8);
    const oor = result.findings.find((f) => f.type === "placement_out_of_range");
    expect(oor).toBeTruthy();
    expect(oor.items[0].code).toBe("Y2X");
    expect(oor.data.maxQuarter).toBe(8);
  });

  it("a congruence-legal placement at s=9 (folds to catalogue slot 1) is NOT out-of-range at n=12", () => {
    const plan = [entry(makeCourse("C1", 6, [1]), 9)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 999 }, [], new Set(), 12);
    expect(result.findings.some((f) => f.type === "placement_out_of_range")).toBe(false);
  });

  it("ecPerQuarter/ec_summary.quarters spans all n periods, not just 1..4", () => {
    const plan = [entry(makeCourse("C1", 10, [1]), 1), entry(makeCourse("C2", 10, [1]), 5)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 999 }, [], new Set(), 8);
    const summary = result.findings.find((f) => f.type === "ec_summary");
    expect(summary.data.quarters).toHaveLength(8);
    expect(summary.data.quarters[4]).toEqual({ quarter: 5, ec: 10 });
  });

  // Owner decision 2026-08-22, replacing the scaled-band behaviour this test
  // used to assert: a plan longer than a full-time degree has NO per-semester
  // EC target, so it emits no per-semester workload warning either. Uneven
  // pacing is the point of stretching a plan; the equal-load guideline stops
  // being advice and becomes nagging. Both findings are advisory and gate
  // nothing (they are absent from getSubmissionGate's blockingTypes), so this
  // removes noise, not a safety net.
  it("a stretched plan (n > baseCount) emits no workload warnings at all", () => {
    const plan = [entry(makeCourse("C1", 10, [1]), 1)];
    const rules = { minTotalEC: 0, maxTotalEC: 999, quarterOverloadEC: 19, quarterUnderloadEC: 12 };
    const result = runValidation(plan, rules, [], new Set(), 8);
    expect(result.findings.some((f) => f.type === "workload_overload")).toBe(false);
    expect(result.findings.some((f) => f.type === "workload_underload")).toBe(false);
  });

  it("a full-time plan (n === baseCount) still gets the unscaled band, unchanged", () => {
    const plan = [entry(makeCourse("C1", 25, [1]), 1)];
    const rules = { minTotalEC: 0, maxTotalEC: 999, quarterOverloadEC: 19, quarterUnderloadEC: 12 };
    const result = runValidation(plan, rules, [], new Set(), 4);
    const overload = result.findings.find((f) => f.type === "workload_overload");
    expect(overload).toBeTruthy();
    expect(overload.data.threshold).toBe(19);
  });

  it("a custom plan of exactly baseCount is full-time, not stretched", () => {
    const plan = [entry(makeCourse("C1", 25, [1]), 1)];
    const rules = { minTotalEC: 0, maxTotalEC: 999, quarterOverloadEC: 19, planStructure: { baseCount: 4 } };
    expect(runValidation(plan, rules, [], new Set(), 4).findings.some((f) => f.type === "workload_overload")).toBe(
      true
    );
    expect(runValidation(plan, rules, [], new Set(), 5).findings.some((f) => f.type === "workload_overload")).toBe(
      false
    );
  });

  it("a category minimum is satisfied by a span-2 course placed beyond Q4, end to end", () => {
    // Without the categoryEcTotal fix this plan would wrongly show
    // category_low: the course's own 10 EC (min: 10) sits entirely in Q7-Q8,
    // invisible to a hardcoded q<=4 sum.
    const plan = [entry(makeCourse("SPANCAT", 10, [3], { span: 2, category: "mastermodule" }), 7)];
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 10 }],
    };
    const result = runValidation(plan, rules, [], new Set(), 8);
    expect(result.findings.some((f) => f.type === "category_low")).toBe(false);
    expect(result.hasBlockingErrors).toBe(false);
  });
});

// ── Thesis-split (entry.spanOverride / splitCourseCodes) — Finding 2 ──────────
// Every formula above this point (ecInQuarter, totEcQ, categoryEcTotal,
// perPeriodEcOf) reads course.span directly, not effectiveSpan(entry) — a
// plan entry carrying entry.spanOverride (or, before the next restructure
// re-stamps it, only present in the plan-level splitCourseCodes list) used to
// be invisible to all of them: the full EC landed on the entry's assignedQ
// alone and nothing on its second half. withSpanOverrides (planStructure.js)
// normalizes the boundary so both shapes count correctly everywhere.
describe("runValidation — thesis-split (entry.spanOverride / splitCourseCodes), Finding 2 regression", () => {
  // TUM-shaped: an 8-semester plan (Sems 1-8), 30 EC thesis split across the
  // last two semesters. quarterOverloadEC:35 scales to 17.5 at periodCount=8
  // (scaledWorkloadBand's baseCount/n halving) — the exact band the finding
  // names. A pre-fix run puts the full 30 EC on Sem 7 alone (30 > 17.5,
  // workload_overload) and 0 on Sem 8.
  const rules = {
    minTotalEC: 0,
    maxTotalEC: 999,
    quarterLabel: "Sem",
    quarterOverloadEC: 35,
    categoryMinimums: [{ category: "thesis", label: "Thesis", min: 30, max: 30 }],
  };

  it("entry.spanOverride=2: perPeriod EC 15/15, no workload_overload, total counted once, thesis category 30/30", () => {
    const thesisCourse = makeCourse("TH", 30, [3], { span: 1, category: "thesis" }); // catalogue span=1 — the override must win
    const plan = [{ ...entry(thesisCourse, 7), spanOverride: 2 }];
    const result = runValidation(plan, rules, [], new Set(), 8);

    const summary = result.findings.find((f) => f.type === "ec_summary");
    expect(summary.data.quarters[6]).toEqual({ quarter: 7, ec: 15 });
    expect(summary.data.quarters[7]).toEqual({ quarter: 8, ec: 15 });
    expect(summary.data.total).toBe(30); // counted once, not doubled or dropped

    expect(result.findings.some((f) => f.type === "workload_overload")).toBe(false);
    expect(result.findings.some((f) => f.type === "placement_out_of_range")).toBe(false);

    const thesisCat = summary.data.categories.find((c) => c.category === "thesis");
    expect(thesisCat.ec).toBe(30);
    expect(result.findings.some((f) => f.type === "category_low" || f.type === "category_high")).toBe(false);
    expect(result.hasBlockingErrors).toBe(false);
  });

  it("splitCourseCodes path (no entry.spanOverride yet): withSpanOverrides fills the gap the same way", () => {
    // Mirrors the gap App.jsx's toggleThesisSplit leaves: it only flips
    // splitCourseCodes state, never touches the entry's own spanOverride —
    // that only gets re-stamped on the NEXT restructure. Client call sites
    // wrap the plan argument with withSpanOverrides(plan, splitCourseCodes)
    // before calling runValidation to cover exactly this gap.
    const thesisCourse = makeCourse("TH", 30, [3], { span: 1, category: "thesis" });
    const plan = [entry(thesisCourse, 7)]; // no spanOverride on the entry itself
    const normalizedPlan = withSpanOverrides(plan, ["TH"]);
    const result = runValidation(normalizedPlan, rules, [], new Set(), 8);

    const summary = result.findings.find((f) => f.type === "ec_summary");
    expect(summary.data.quarters[6]).toEqual({ quarter: 7, ec: 15 });
    expect(summary.data.quarters[7]).toEqual({ quarter: 8, ec: 15 });
    expect(summary.data.total).toBe(30);
    expect(result.findings.some((f) => f.type === "workload_overload")).toBe(false);

    const thesisCat = summary.data.categories.find((c) => c.category === "thesis");
    expect(thesisCat.ec).toBe(30);
    expect(result.hasBlockingErrors).toBe(false);
  });
});

// ── Imported-progress reader (docs/archive/imported-progress-reader-scope.md §3/§8) ──
// completedCredits/completedCodes threading through the EC-math and
// prerequisite functions. Every new param defaults to []/new Set(), so the
// suites above (called with no args) already prove byte-identical behaviour;
// this section covers the NEW behaviour when they're actually supplied,
// including the three §8 amendment 7 required cases (y1Only+completedCredits,
// moduleColumnDeadlineQuarter+completedCredits, retake edge case).

describe("imported-progress reader — parity (no new args ⇒ identical output)", () => {
  it("categoryEcTotal: passing completedCredits=[] matches the no-arg call", () => {
    const plan = [entry(makeCourse("M1", 5, [1], { category: "mastermodule" }), 1)];
    expect(categoryEcTotal(plan, "mastermodule", [])).toBe(categoryEcTotal(plan, "mastermodule"));
  });

  it("moduleColumnEcTotal: passing completedCredits=[] matches the no-arg call", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)];
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS, [])).toBe(
      moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS)
    );
  });

  it("gateTotalEcOf: passing completedCredits=[] matches the no-arg call", () => {
    const plan = [entry(makeCourse("C1", 10, [1]), 1)];
    expect(gateTotalEcOf(plan, { y1Only: true }, [])).toBe(gateTotalEcOf(plan, { y1Only: true }));
  });

  it("getConflicts: passing completedCodes=new Set() matches the no-arg call", () => {
    const dependent = { ...makeCourse("DEP", 5, [2]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 2)];
    expect(getConflicts(plan, new Set())).toEqual(getConflicts(plan));
  });

  it("runValidation: passing completedCredits/completedCodes defaults matches the no-arg call", () => {
    const plan = [entry(makeCourse("C1", 60, [1]), 1)];
    const rules = { minTotalEC: 60, maxTotalEC: 65 };
    expect(runValidation(plan, rules, [], new Set())).toEqual(runValidation(plan, rules));
  });

  it("computePlanConstraints: passing completedCredits/completedCodes defaults matches the no-arg call", () => {
    const plan = [entry(makeCourse("C1", 60, [1]), 1)];
    const rules = { minTotalEC: 60, maxTotalEC: 65 };
    expect(computePlanConstraints(plan, rules, [], [], new Set())).toEqual(computePlanConstraints(plan, rules, []));
  });
});

describe("imported-progress reader — EC math (category/column/total/gate)", () => {
  it("categoryEcTotal adds a passed-unplaced course's EC to its category bucket", () => {
    const plan = [entry(makeCourse("M1", 5, [1], { category: "mastermodule" }), 1)];
    const completedCredits = [makeCourse("PASSED1", 5, [], { category: "mastermodule" })];
    expect(categoryEcTotal(plan, "mastermodule", completedCredits)).toBe(10);
  });

  it("moduleColumnEcTotal adds a passed-unplaced mastermodule course's EC to its column", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 1)];
    const completedCredits = [mmCourse("PASSED1", 5, ["GESAMT"])];
    expect(moduleColumnEcTotal(plan, "GESAMT", MODULE_COLUMNS, completedCredits)).toBe(10);
  });

  it("gateTotalEcOf counts a passed-unplaced course's full EC regardless of y1Only", () => {
    const completedCredits = [makeCourse("PASSED1", 8, [])];
    expect(gateTotalEcOf([], { y1Only: true }, completedCredits)).toBe(8);
    expect(gateTotalEcOf([], { y1Only: false }, completedCredits)).toBe(8);
  });

  it("runValidation: a passed-unplaced course closes a category_low deficit and clears the finding", () => {
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      categoryMinimums: [{ category: "ergaenzungen", label: "Ergänzungen", min: 9 }],
    };
    const withoutCredit = runValidation([], rules, []);
    expect(withoutCredit.findings.some((f) => f.type === "category_low")).toBe(true);

    const completedCredits = [makeCourse("PASSED1", 9, [], { category: "ergaenzungen" })];
    const withCredit = runValidation([], rules, completedCredits);
    expect(withCredit.findings.some((f) => f.type === "category_low")).toBe(false);
    const summary = withCredit.findings.find((f) => f.type === "ec_summary");
    expect(summary.data.total).toBe(9); // allEC includes the completed credit
  });

  it("runValidation: a passed-unplaced course adds to gateTotalEcOf-derived total_ec gate math", () => {
    const rules = { minTotalEC: 60, maxTotalEC: 65 };
    const plan = [entry(makeCourse("C1", 55, [1]), 1)];
    const withoutCredit = runValidation(plan, rules, []);
    expect(withoutCredit.findings.some((f) => f.type === "total_ec_low")).toBe(true);

    const completedCredits = [makeCourse("PASSED1", 5, [])];
    const withCredit = runValidation(plan, rules, completedCredits);
    expect(withCredit.findings.some((f) => f.type === "total_ec_low")).toBe(false);
  });

  it("computePlanConstraints threads completedCredits into gateTotalEC/categoryHeadroom/columnHeadroom", () => {
    const rules = {
      minTotalEC: 60,
      maxTotalEC: 65,
      categoryMinimums: [{ category: "ergaenzungen", label: "Ergänzungen", min: 9 }],
    };
    const completedCredits = [
      makeCourse("PASSED1", 10, [], { category: "ergaenzungen" }),
      mmCourse("PASSED2", 5, ["GESAMT"]),
    ];
    const result = computePlanConstraints([], { ...rules, moduleColumns: MODULE_COLUMNS }, [], completedCredits);
    expect(result.gateTotalEC).toBe(15);
    const cat = result.categoryHeadroom.find((c) => c.category === "ergaenzungen");
    expect(cat.ec).toBe(10);
    expect(cat.ecRemainingToMin).toBe(0);
    const gesamt = result.columnHeadroom.find((c) => c.key === "GESAMT");
    expect(gesamt.ec).toBe(5);
  });

  it("computePlanConstraints excludes a completed (passed-unplaced) course from electivesWithUnmetPrereqs", () => {
    const allCourses = [{ code: "AE3000", type: "elective", prereqs: ["AE9999"] }];
    const completedCodes = new Set(["AE3000"]);
    const result = computePlanConstraints([], {}, allCourses, [], completedCodes);
    expect(result.electivesWithUnmetPrereqs.some((e) => e.code === "AE3000")).toBe(false);
  });
});

describe("imported-progress reader — prerequisite satisfaction via completedCodes", () => {
  it("getConflicts: a prereq satisfied by a completed (passed-unplaced) course clears the conflict", () => {
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 1)];
    const withoutCompleted = getConflicts(plan);
    expect(withoutCompleted.some((c) => c.code === "DEP")).toBe(true);

    const conflicts = getConflicts(plan, new Set(["BASE"]));
    expect(conflicts.some((c) => c.code === "DEP")).toBe(false);
  });

  it("runValidation: prerequisite finding is cleared when completedCodes covers the missing prereq", () => {
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(dependent, 1)];
    const rules = { minTotalEC: 0, maxTotalEC: 999 };
    const withoutCompleted = runValidation(plan, rules);
    expect(withoutCompleted.findings.some((f) => f.type === "prerequisite")).toBe(true);

    const withCompleted = runValidation(plan, rules, [], new Set(["BASE"]));
    expect(withCompleted.findings.some((f) => f.type === "prerequisite")).toBe(false);
  });

  // §8 amendment 7 — retake edge case: the prereq course is BOTH already
  // completed (passed previously) AND placed back in the plan at a LATER
  // quarter than the course that depends on it (e.g. a retake for a better
  // grade). Without completedCodes this incorrectly flags "must be scheduled
  // earlier"; with it, the conflict must clear because the requirement was
  // already satisfied by the original pass, independent of the retake's
  // placement.
  it("retake edge case: prereq completed AND in-plan at a later quarter → conflict cleared", () => {
    const base = makeCourse("BASE", 5, [3]);
    const dependent = { ...makeCourse("DEP", 5, [1]), prereqs: ["BASE"] };
    const plan = [entry(base, 3), entry(dependent, 1)]; // BASE retaken in Q3, after DEP (Q1)

    const withoutCompleted = getConflicts(plan);
    expect(withoutCompleted.some((c) => c.code === "DEP")).toBe(true);

    const completedCodes = new Set(["BASE"]); // BASE was already passed before this plan
    const withCompleted = getConflicts(plan, completedCodes);
    expect(withCompleted.some((c) => c.code === "DEP")).toBe(false);
  });
});

describe("imported-progress reader — y1Only + completedCredits interaction", () => {
  const TUM_RULES = { minTotalEC: 50, maxTotalEC: 70, y1Only: true };

  it("a completed credit counts toward the y1Only total even though it has no quarter at all", () => {
    // Plan alone has only 20 EC in Q1+Q2 (below the 50 minimum).
    const plan = [entry(makeCourse("Y1A", 10, [1]), 1), entry(makeCourse("Y1B", 10, [2]), 2)];
    const withoutCredit = runValidation(plan, TUM_RULES, []);
    expect(withoutCredit.findings.some((f) => f.type === "total_ec_low")).toBe(true);

    const completedCredits = [makeCourse("PASSED1", 30, [])];
    const withCredit = runValidation(plan, TUM_RULES, completedCredits);
    expect(withCredit.findings.some((f) => f.type === "total_ec_low")).toBe(false);
    const ecSummary = withCredit.findings.find((f) => f.type === "ec_summary");
    expect(ecSummary.data.total).toBe(50); // 20 (Q1+Q2) + 30 (completed)
  });

  it("a completed credit does NOT get double-gated by y1Only (full EC always counts)", () => {
    // Even a y1Only tenant credits the FULL completed EC — there's no Q3/Q4
    // portion to exclude because a completed-but-unplaced course has no
    // quarter at all.
    const completedCredits = [makeCourse("PASSED1", 12, [])];
    expect(gateTotalEcOf([], { y1Only: true }, completedCredits)).toBe(12);
  });
});

describe("imported-progress reader — moduleColumnDeadlineQuarter + completedCredits", () => {
  const deadlineConfig = {
    moduleColumns: MODULE_COLUMNS,
    moduleColumnDeadlineQuarter: 2,
    minTotalEC: 0,
    maxTotalEC: 999,
  };

  it("a completed pillar-column course satisfies the deadline gate even with no early in-plan pillar course", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)]; // too late on its own
    const withoutCredit = runValidation(plan, deadlineConfig, []);
    expect(withoutCredit.findings.some((f) => f.type === "column_deadline_missed")).toBe(true);

    const completedCredits = [mmCourse("PASSED1", 5, ["ANTRIEB"])]; // a different pillar column, already passed
    const withCredit = runValidation(plan, deadlineConfig, completedCredits);
    expect(withCredit.findings.some((f) => f.type === "column_deadline_missed")).toBe(false);
  });

  it("a completed FLEX (track: null) course does NOT satisfy the pillar-column deadline", () => {
    const plan = [entry(mmCourse("A", 5, ["GESAMT"]), 3)];
    const completedCredits = [mmCourse("PASSED1", 5, [])]; // routes to FLEX, not a pillar column
    const result = runValidation(plan, deadlineConfig, completedCredits);
    expect(result.findings.some((f) => f.type === "column_deadline_missed")).toBe(true);
  });
});

// The downgrade itself, on a synthetic pair. This used to be pinned to
// AE4870A -> AE4870B in the shipping catalogue, but that edge was a data defect
// (2026-09-10, migration 0029): the official TU Delft curriculum API publishes
// no such prerequisite for either year, so the "stranded pair" the downgrade
// protects against is not something this catalogue actually contains any more.
// The catalogue-level invariant that replaced it is the describe block below.
describe("an unschedulable prerequisite pair is stranded, not student error", () => {
  // Both compulsory on purpose: `isRemediable` only strands the pair when
  // NEITHER course can be dropped. An unschedulable pair of electives stays
  // remediable and therefore stays blocking — that is a different case, and
  // the one the two elective edges removed by migration 0029 fell into.
  const req = makeCourse("REQ", 3, [3], { type: "profile" });
  const dep = makeCourse("DEP", 3, [2], { type: "profile", prereqs: ["REQ"] });

  it("the pair has the shape the downgrade depends on", () => {
    expect(orderingIsSchedulable(req, dep)).toBe(false);
  });

  it("does not block submission, and is still acknowledged", () => {
    const gate = getSubmissionGate(runValidation([entry(req, 3), entry(dep, 2)], { minTotalEC: 0, maxTotalEC: 65 }));
    expect(gate.blocking.map((g) => g.type)).not.toContain("prerequisite_ordering");
    expect(gate.acknowledge.map((a) => a.type)).toContain("prerequisite_ordering_unschedulable");
  });
});

// Pinned to the SHIPPING catalogue, not a synthetic fixture. A prerequisite
// whose last teaching period falls after the start of the course requiring it
// can never be satisfied *within one plan year* — orderingIsSchedulable's
// default args (n=4, no offset) check one 4-quarter cycle, matching how
// getConflicts is actually called for tudelft (App.jsx's `n` is 4 unless
// `multiSemesterActive`, which is TUM-only — see src/App.jsx:577). Two such
// edges existed (AE4870B <- AE4870A, AE4263 <- AE4206-24); both were
// fabricated relative to the official study guide and were removed by
// migration 0029. This still asserts none of THOSE comes back.
//
// Migration 0032 (2026-09-11) moved AE4ASM003 to quarter 3 to match the study
// guide, which reintroduced four same-cycle "backwards" edges and they were
// allowlisted here. Migration 0034 (2026-09-12) removed all four: the TU Delft
// 2026-2027 study guide returns `cr_required_course: []` for AE4ASM106,
// AE4ASM109, AE4ASM506 and AE4117 — their real entry requirement is BSc-level
// prose ("statics, strength of materials, linear elastic constitutive models"),
// not a course code. Same fabricated-prerequisite class as the 0029 pair.
//
// Keeping them was not cosmetic: because AE4ASM003 also stopped being
// compulsory in 0034, isRemediable's both-compulsory exemption
// (src/lib/validation.js:281-286) no longer applied, which would have flipped
// 16 live ASM/DSS and ASM/SFS plans from an acknowledged advisory to a hard
// export block.
//
// The allowlist is deliberately empty rather than deleted: the catalogue now
// has NO unsatisfiable prerequisite edge, and this is what re-asserts that.
const KNOWN_SAME_YEAR_ONLY_EDGES = new Set([]);
describe("real TU Delft catalogue — no prerequisite is scheduled after its own dependent", () => {
  it("every prerequisite edge is satisfiable in some ordering", () => {
    const byCode = new Map(tudelftCourses.map((c) => [c.code, c]));
    const backwards = [];
    for (const dep of tudelftCourses) {
      for (const code of dep.prereqs || []) {
        const req = byCode.get(code);
        // A dangling code is a different defect, asserted separately below.
        if (req && !orderingIsSchedulable(req, dep)) backwards.push(`${dep.code} <- ${code}`);
      }
    }
    expect(backwards.filter((e) => !KNOWN_SAME_YEAR_ONLY_EDGES.has(e))).toEqual([]);
    expect(new Set(backwards)).toEqual(KNOWN_SAME_YEAR_ONLY_EDGES);
  });

  it("every prerequisite code resolves to a course in the catalogue", () => {
    const codes = new Set(tudelftCourses.map((c) => c.code));
    const dangling = tudelftCourses.flatMap((c) =>
      (c.prereqs || []).filter((p) => !codes.has(p)).map((p) => `${c.code} <- ${p}`)
    );
    expect(dangling).toEqual([]);
  });
});

describe("workload_overload — separates the load a student can shed from the load the curriculum pins", () => {
  const RULES = { minTotalEC: 0, maxTotalEC: 200, quarterOverloadEC: 19 };
  const overloadOf = (plan) => runValidation(plan, RULES).findings.find((f) => f.type === "workload_overload");

  it("counts only compulsory, single-period courses toward the immovable floor", () => {
    const plan = [
      entry(makeCourse("CORE1", 10, [2], { type: "core" }), 2), // pinned
      entry(makeCourse("PROF1", 8, [2], { type: "profile" }), 2), // pinned
      entry(makeCourse("ELEC1", 6, [2]), 2), // droppable
      entry(makeCourse("FLEX1", 5, [2, 3], { type: "core" }), 2), // compulsory but movable
    ];
    expect(immovableEcInQuarter(plan, 2)).toBe(18);
  });

  it("keeps the warning actionable when electives push the quarter over", () => {
    const plan = [entry(makeCourse("CORE1", 12, [1], { type: "core" }), 1), entry(makeCourse("ELEC1", 10, [1]), 1)];
    const f = overloadOf(plan);
    expect(f.items).toEqual([{ quarter: 1, ec: 22, pinnedEC: 12, remediable: true }]);
  });

  it("downgrades only when the compulsory courses alone breach the ceiling", () => {
    const plan = [
      entry(makeCourse("CORE1", 12, [1], { type: "core" }), 1),
      entry(makeCourse("PROF1", 8, [1], { type: "profile" }), 1),
    ];
    const f = overloadOf(plan);
    expect(f.items).toEqual([{ quarter: 1, ec: 20, pinnedEC: 20, remediable: false }]);
  });

  it("stays a non-blocking warning either way — this changes the wording, not the gate", () => {
    const plan = [
      entry(makeCourse("CORE1", 12, [1], { type: "core" }), 1),
      entry(makeCourse("PROF1", 8, [1], { type: "profile" }), 1),
    ];
    const gate = getSubmissionGate(runValidation(plan, RULES));
    expect(gate.blocking.map((g) => g.type)).not.toContain("workload_overload");
    expect(gate.acknowledge.map((a) => a.type)).toContain("workload_overload");
  });

  it("fails safe to actionable when the offered periods are unknown", () => {
    // No `quarters` at all: we cannot prove the course is pinned, so it must
    // not silently excuse the warning. Same fail-safe direction as
    // orderingIsSchedulable.
    const pinned = { code: "MYSTERY", name: "Mystery", ec: 25, quarters: [], span: 1, prereqs: [], type: "core" };
    expect(immovableEcInQuarter([{ course: pinned, assignedQ: 1 }], 1)).toBe(0);
  });

  it("real TU Delft SP/SE — the Q2 pile-up is now sheddable, not pinned", () => {
    // Was pinned: until migration 0034 we marked AE4900/4901/4902/4903 as
    // profile-compulsory for SP/SE and AE4870B too, so 23 EC of period-2 credit
    // was immovable against a 19 EC guideline before the student chose a single
    // elective — an overload with no remedy to offer.
    //
    // The 2026-2027 study guide (education 29666) puts those four under
    // "Profile I: Space Engineering > Choose at least 2 courses" — a choice, not
    // a requirement — and has dropped AE4870B entirely. All five are electives
    // now, so the same five-course plan is still overloaded but every EC of it
    // is sheddable, and the fix prompt can name a real remedy.
    const byCode = Object.fromEntries(tudelftCourses.map((c) => [c.code, c]));
    const codes = ["AE4900", "AE4901", "AE4902", "AE4903", "AE4870B"];
    for (const code of codes) {
      expect(byCode[code].quarters).toEqual([2]);
      expect(byCode[code].type).toBe("elective");
    }
    const plan = codes.map((code) => entry(byCode[code], 2));
    const f = overloadOf(plan);
    expect(f.items).toEqual([{ quarter: 2, ec: 23, pinnedEC: 0, remediable: true }]);
    expect(buildFixPrompt(runValidation(plan, RULES))).toMatch(/non-compulsory course\(s\) to remove/);
  });
});

describe("pairedRemovalsForAdd — an AI add that only fits once its paired removal happens", () => {
  // TUM-shaped: a hard EC cap plus a per-period ceiling, which is what makes
  // the 11 EC Term Project unacceptable in any single click.
  const RULES = { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124, quarterOverloadEC: 35, quarterUnderloadEC: 0 };
  const big = (code, ec, q) => entry(makeCourse(code, ec, [q]), q);

  it("returns [] when the add stands on its own", () => {
    const plan = [big("A", 10, 1)];
    const add = big("NEW", 5, 1);
    expect(pairedRemovalsForAdd(plan, [add], [], RULES)).toEqual([]);
  });

  it("finds the removal that clears a hard EC cap", () => {
    const plan = [big("A", 60, 1), big("B", 50, 2), big("C", 8, 3)];
    const add = big("TERM", 11, 3); // 118 -> 129, over the 124 hard cap; -8 lands on 121
    const victim = plan[2];
    const got = pairedRemovalsForAdd(plan, [add], [victim], RULES);
    expect(got).toEqual([victim]);
  });

  it("prefers a removal in the add's own period over a larger one elsewhere", () => {
    // Both the total AND period 3's 35 EC ceiling are breached. Only dropping
    // something from period 3 fixes both; the bigger period-1 course does not.
    const plan = [big("P1BIG", 58, 1), big("P2", 30, 2), big("P3A", 20, 3), big("P3B", 8, 3)];
    const add = big("TERM", 11, 3); // period 3: 28 -> 39, total 116 -> 127
    const elsewhere = plan[0];
    const inPeriod = plan[3];
    const got = pairedRemovalsForAdd(plan, [add], [elsewhere, inPeriod], RULES);
    expect(got).toEqual([inPeriod]);
  });

  it("returns null when no subset of the offered removals makes the add fit", () => {
    const plan = [big("A", 60, 1), big("B", 58, 2), big("TINY", 2, 3)];
    const add = big("TERM", 11, 3); // 120 -> 131; dropping 2 EC still leaves 129
    expect(pairedRemovalsForAdd(plan, [add], [plan[2]], RULES)).toBeNull();
  });

  it("rejects a removal that breaks something else, even though it frees the credit", () => {
    // Dropping the only PPD course clears the EC cap but strands ppd_low, so the
    // net test must refuse it rather than trade one blocking finding for another.
    const PPD_RULES = { minTotalEC: 0, maxTotalEC: 25, ppdMin: 4, ppdMax: 12 };
    const ppd = entry(makeCourse("PPD1", 6, [1], { category: "ppd" }), 1);
    const plan = [big("A", 12, 1), ppd];
    // 18 -> 29 breaches the 25 cap; dropping the 6 EC PPD course would land on
    // 23 and clear it, but strands ppd_low. Freeing the credit is not enough.
    const add = big("TERM", 11, 2);
    expect(pairedRemovalsForAdd(plan, [add], [ppd], PPD_RULES)).toBeNull();
  });

  it("takes the fewest removals that work, not every one offered", () => {
    const plan = [big("A", 60, 1), big("B", 50, 2), big("C", 5, 3), big("D", 5, 3)];
    const add = big("TERM", 11, 3); // 120 -> 131; one 5 EC drop reaches 126, two reach 121
    const got = pairedRemovalsForAdd(plan, [add], [plan[2], plan[3]], RULES);
    expect(got).toHaveLength(2);
  });
});

// Removals become swaps. A plan normally sits at or just above the minimum
// total, so a removal on its own usually dips below it; it is only acceptable
// paired with an add that restores the total. These two helpers are the shared
// verdict the server verifier and the client Swap button both read.
describe("removalNeedsSwap / findSwapBlockingFindings — a removal paired with its restoring add", () => {
  // TU Delft band: 60-65 EC.
  const RULES = { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 100, quarterUnderloadEC: 0 };
  const e = (code, ec, q) => entry(makeCourse(code, ec, [q]), q);
  const plan = [e("A", 20, 1), e("B", 20, 2), e("C", 15, 3), e("D", 6, 4)]; // 61 EC

  it("a removal that keeps the total at or above the minimum needs no swap", () => {
    const roomy = [...plan, e("E", 4, 4)]; // 65 EC; dropping 5 or fewer lands on >= 60
    expect(removalNeedsSwap(roomy, [e("E", 4, 4)], RULES)).toBe(false);
  });

  it("a removal that takes the total below the minimum needs a swap", () => {
    expect(removalNeedsSwap(plan, [plan[3]], RULES)).toBe(true); // 61 -> 55
  });

  it("a removal from a plan already below the minimum needs a swap (it makes the gap worse)", () => {
    const short = plan.slice(0, 3); // 55 EC
    expect(removalNeedsSwap(short, [short[2]], RULES)).toBe(true);
  });

  it("the swap is clean when the add restores the total", () => {
    const add = e("NEW", 6, 4); // 61 - 6 + 6 = 61
    expect(findSwapBlockingFindings(plan, [plan[3]], [add], RULES)).toEqual([]);
  });

  it("the swap is blocked when the add is too small to restore the total", () => {
    const add = e("SMALL", 3, 4); // 61 - 6 + 3 = 58 < 60
    const types = findSwapBlockingFindings(plan, [plan[3]], [add], RULES).map((f) => f.type);
    expect(types).toContain("total_ec_low");
  });

  it("the swap is blocked when the add breaks a different rule (the hard maximum)", () => {
    const add = e("HUGE", 12, 4); // 61 - 6 + 12 = 67 > 65
    const types = findSwapBlockingFindings(plan, [plan[3]], [add], RULES).map((f) => f.type);
    expect(types).toContain("total_ec_high");
  });

  it("pairedRemovalsForAdd reads the same net verdict", () => {
    const add = e("NEW", 6, 4);
    // 61 + 6 = 67 breaks the 65 EC maximum on its own, so the add path pairs
    // it with the removal — the same pair the swap helper calls clean.
    expect(pairedRemovalsForAdd(plan, [add], [plan[3]], RULES)).toEqual([plan[3]]);
    expect(findSwapBlockingFindings(plan, [plan[3]], [add], RULES)).toEqual([]);
  });
});

// Boundaries of the swap verdict on TUM-shaped rules (120 EC, advice 122,
// hard 124) and a category minimum. Period load is switched off (100 EC
// ceiling) so only the total/category rules decide.
describe("findSwapBlockingFindings — TUM total and category boundaries", () => {
  const TUM = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECAdvice: 122,
    maxTotalECHard: 124,
    quarterOverloadEC: 100,
    quarterUnderloadEC: 0,
  };
  const e = (code, ec, q, category) => entry(makeCourse(code, ec, [q], category ? { category } : {}), q);
  // 120 EC: 30 + 30 + 30 + 24 + OUT (6).
  const at120 = () => [e("S1", 30, 1), e("S2", 30, 2), e("S3", 30, 3), e("S4", 24, 4), e("OUT", 6, 2)];
  const verdict = (plan, addEc, rules = TUM) =>
    findSwapBlockingFindings(plan, [plan.find((p) => p.course.code === "OUT")], [e("IN", addEc, 3)], rules).map(
      (f) => f.type
    );

  it.each([
    ["122 (advice cap)", 8],
    ["122.5", 8.5],
    ["124 (hard cap)", 10],
  ])("a swap landing at %s EC is allowed", (_label, addEc) => {
    expect(verdict(at120(), addEc)).toEqual([]);
  });

  it("a swap landing at 124.5 EC, over the hard cap, is blocked", () => {
    expect(verdict(at120(), 10.5)).toContain("total_ec_high");
  });

  it("a swap landing exactly on the minimum is allowed; half an EC under is blocked", () => {
    expect(verdict(at120(), 6)).toEqual([]);
    expect(verdict(at120(), 5.5)).toContain("total_ec_low");
  });

  it("on a plan already below the minimum: gap unchanged is allowed, gap widened is blocked", () => {
    const at110 = [e("S1", 30, 1), e("S2", 30, 2), e("S3", 30, 3), e("S4", 14, 4), e("OUT", 6, 2)];
    expect(verdict(at110, 6)).toEqual([]);
    expect(verdict(at110, 5)).toContain("total_ec_low");
  });

  it("a swap that breaks a category minimum (mastermodule -> ergaenzungen) is blocked", () => {
    const rules = { ...TUM, categoryMinimums: [{ category: "mastermodule", label: "Master modules", min: 60 }] };
    const plan = [
      e("M1", 30, 1, "mastermodule"),
      e("M2", 24, 2, "mastermodule"),
      e("OTHER", 60, 3, "ergaenzungen"),
      { ...e("OUT", 6, 2, "mastermodule") },
    ];
    const types = findSwapBlockingFindings(plan, [plan[3]], [e("IN", 6, 3, "ergaenzungen")], rules).map((f) => f.type);
    expect(types).toContain("category_low");
  });
});

// A LONE removal (no paired add), judged by the REAL tenant rules. The client's
// Remove button on an AI removal card (src/hooks/usePlanEdits.js aiApplyBlocked)
// and the server verifier (removalNeedsSwap) must reach the same verdict. They
// did not: the server only asked about total_ec_low, the client refused any
// finding type the plan did not already have — so TUM's over-max removals,
// which step total_ec_high (126) down to total_ec_over_soft (122/124), were
// approved by the server and refused by the student's click.
describe("findRemovalBlockingFindings — a lone removal, one verdict on client and server", () => {
  const TUM_RULES = tumConfig.rulesConfig; // min 120, soft 120, advice 122, hard 124; Sem load 25-35
  const TUD_RULES = tudelftConfig.rulesConfig; // 60-65, PPD 4-12, default quarter load
  const c = (code, ec, q, category = "ergaenzungen", tracks = []) =>
    entry({ ...makeCourse(code, ec, [q], { category }), tracks }, q);
  // Every TUM category minimum met (supplementary modules at exactly 9 before
  // any extras); E2's semester is a parameter so a 126 -> 120 case can take
  // semester 3 below the 25 EC underload line.
  const tumPlan = (extras, { e1 = 5, e2Sem = 3 } = {}) => [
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
    c("E1", e1, 2),
    c("E2", 4, e2Sem),
    ...extras,
  ];
  // 34/35/27/30 = 126 EC, total_ec_high.
  const tum126 = () => tumPlan([c("R2", 2, 3), c("R4", 4, 1)]);
  // 30/35/31/30 = 126 EC; dropping R6 leaves semester 3 at 25 EC.
  const tum126Plain = () => tumPlan([c("R6", 6, 3)]);
  // 34/35/27/30 = 126 EC; dropping R6 leaves semester 3 at 21 EC (< 25).
  const tum126Underload = () => tumPlan([c("R6", 6, 3)], { e2Sem: 1 });
  // 125 EC with a 5.5 EC course outside every TUM category rule. E1 at 4.5
  // keeps the supplementary bucket short on BOTH sides of the removal, so the
  // only thing the removal changes is the total.
  const tum125 = () => tumPlan([c("R55", 5.5, 3, "elective")], { e1: 4.5 });
  // TU Delft, 16/17/16/17 = 66 EC, total_ec_high (hard max = 65).
  const tud66 = (t7 = 6, t6 = 10) => [
    c("PPD", 4, 1, "ppd"),
    c("T1", 12, 1, "elective"),
    c("T2", 12, 2, "elective"),
    c("T3", 5, 2, "elective"),
    c("T4", 10, 3, "elective"),
    c("T5", 6, 3, "elective"),
    c("T6", t6, 4, "elective"),
    c("T7", t7, 4, "elective"),
    c("R1", 1, 4, "elective"),
  ];
  const verdict = (rules, plan, code) => {
    const out = plan.filter((p) => p.course.code === code);
    const types = findRemovalBlockingFindings(plan, out, rules).map((f) => f.type);
    // The server's question is the same question, as a boolean.
    expect(removalNeedsSwap(plan, out, rules)).toBe(types.length > 0);
    return types;
  };

  it("the fixtures start where the cases claim", () => {
    const types = (plan, rules) => runValidation(plan, rules).findings.map((f) => f.type);
    expect(types(tum126(), TUM_RULES)).toContain("total_ec_high");
    expect(types(tum126Plain(), TUM_RULES)).toContain("total_ec_high");
    expect(types(tum126Underload(), TUM_RULES)).toContain("total_ec_high");
    expect(types(tum126Underload(), TUM_RULES)).not.toContain("workload_underload");
    expect(gateTotalEcOf(tum125(), TUM_RULES)).toBe(125);
    expect(types(tud66(), TUD_RULES)).toContain("total_ec_high");
    expect(gateTotalEcOf(tud66(6.5, 9.5), TUD_RULES)).toBe(66);
  });

  it.each([
    ["TUM 126 -> 124 (high steps down into the soft band)", "tum126", "R2"],
    ["TUM 126 -> 122 (high steps down to the advice cap)", "tum126", "R4"],
    ["TUM 126 -> 120 (onto the minimum)", "tum126Plain", "R6"],
    ["TUM 126 -> 120, leaving a semester under 25 EC", "tum126Underload", "R6"],
    ["TU Delft 66 -> 65 (high back into band)", "tud66", "R1"],
    ["TU Delft 66 -> 60, leaving Q3 under 12 EC", "tud66", "T5"],
  ])("%s is allowed", (_label, fixture, code) => {
    const plans = { tum126, tum126Plain, tum126Underload, tud66 };
    const rules = fixture.startsWith("tud") ? TUD_RULES : TUM_RULES;
    expect(verdict(rules, plans[fixture](), code)).toEqual([]);
  });

  it("TUM 125 -> 119.5 is refused for the total", () => {
    expect(verdict(TUM_RULES, tum125(), "R55")).toEqual(["total_ec_low"]);
  });

  it("TU Delft 66 -> 59.5 is refused for the total", () => {
    expect(verdict(TUD_RULES, tud66(6.5, 9.5), "T7")).toContain("total_ec_low");
  });

  it("a removal that breaks a category minimum is refused even with the total in band", () => {
    // 126 EC; supplementary modules at exactly 9, so dropping E1 leaves 4.
    const plan = tumPlan([c("U6", 6, 1, "elective")]);
    expect(verdict(TUM_RULES, plan, "E1")).toContain("category_low");
  });

  it("a removal that takes away a planned course's prerequisite is refused", () => {
    const plan = tud66().map((p) => {
      if (p.course.code === "R1") return { ...p, assignedQ: 1, course: { ...p.course, quarters: [1] } };
      if (p.course.code === "T6") return { ...p, course: { ...p.course, prereqs: ["R1"] } };
      return p;
    });
    expect(verdict(TUD_RULES, plan, "R1")).toContain("prerequisite");
  });
});

// The "unavoidable overload" exemption asks whether ANY period has room for
// the added course. For a swap that must be asked of the plan AFTER the
// removal: the removal itself can free the room, and then the overload was
// avoidable.
describe("findSwapBlockingFindings — overload exemption measured after the removal", () => {
  const RULES = { minTotalEC: 120, maxTotalEC: 120, maxTotalECHard: 124, quarterOverloadEC: 35, quarterUnderloadEC: 0 };
  const e = (code, ec, quarters, q) => entry(makeCourse(code, ec, quarters), q);

  it("TUM 30/30/30/30: dropping 6 EC from period 2 frees room, so a period-3-only add that overloads is blocked", () => {
    const plan = [
      e("S1", 30, [1], 1),
      e("S2", 24, [2], 2),
      e("OUT", 6, [2], 2),
      e("S3", 30, [3], 3),
      e("S4", 30, [4], 4),
    ];
    const types = findSwapBlockingFindings(plan, [plan[2]], [e("Q3ONLY", 6, [3], 3)], RULES).map((f) => f.type);
    expect(types).toEqual(["workload_overload"]);
  });

  it("still tolerates the overload when even the plan after the removal has no room anywhere", () => {
    // 34/34/34/34 minus a 2 EC course: the best period has 3 EC of room, the add needs 6.
    const plan = [
      e("S1", 34, [1], 1),
      e("S2", 32, [2], 2),
      e("OUT", 2, [2], 2),
      e("S3", 34, [3], 3),
      e("S4", 34, [4], 4),
    ];
    const loose = { ...RULES, maxTotalEC: 140, maxTotalECHard: 140, minTotalEC: 0 };
    expect(findSwapBlockingFindings(plan, [plan[2]], [e("Q3ONLY", 6, [3], 3)], loose)).toEqual([]);
  });
});

describe("findAddBlockingFindings — a period overload the plan leaves no room to avoid", () => {
  // TUM-shaped: 35 EC per-semester guideline, 120/124 EC totals.
  const RULES = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECHard: 124,
    quarterOverloadEC: 35,
    quarterUnderloadEC: 0,
  };
  const at = (code, ec, q) => entry(makeCourse(code, ec, [q]), q);
  const guard = (before, after, codes, rules = RULES) => findAddBlockingFindings(before, after, codes, rules);

  it("tolerates the overload when no period has room for a course that size", () => {
    // 28/27/25/30 against a 35 EC guideline — headroom 7/8/10/5, and the add
    // needs 11. This is the reported case: TUM research practice is min 11 /
    // max 11, so the plan cannot be completed without that block landing
    // somewhere, and the old guard 422'd the whole repair.
    const before = [at("S1", 28, 1), at("S2", 27, 2), at("S3", 25, 3), at("S4", 30, 4)];
    const add = entry(makeCourse("TERM", 11, [1, 2, 3, 4]), 3);
    expect(guard(before, before.concat([add]), ["TERM"])).toEqual([]);
  });

  it("still blocks when some period could have absorbed a course that size", () => {
    // Q2 is full, but Q3 is empty. The course only runs in Q2 — irrelevant: the
    // PLAN has room, so a different course was available and the suggestion
    // should have picked it.
    const TUD = { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 19, quarterUnderloadEC: 0 };
    const before = [at("F1", 6, 2), at("F2", 6, 2), at("F3", 5, 2)];
    const add = at("Q2ONLY", 5, 2);
    expect(guard(before, before.concat([add]), ["Q2ONLY"], TUD).map((f) => f.type)).toEqual(["workload_overload"]);
  });

  it("never excuses anything but a period overload", () => {
    // Same no-room plan, but the add also breaches the hard total. The presence
    // of any other finding takes the exemption off the table entirely.
    const before = [at("S1", 30, 1), at("S2", 30, 2), at("S3", 30, 3), at("S4", 26, 4)];
    const add = entry(makeCourse("TERM", 11, [1, 2, 3, 4]), 4); // 116 -> 127, over the 124 cap
    const types = guard(before, before.concat([add]), ["TERM"]).map((f) => f.type);
    expect(types).toContain("total_ec_high");
    expect(types).toContain("workload_overload");
  });

  it("blocks an add whose code the caller did not declare", () => {
    // Fail-safe: an undeclared add can't be measured for headroom, so it can
    // never earn the exemption.
    const before = [at("S1", 28, 1), at("S2", 27, 2), at("S3", 25, 3), at("S4", 30, 4)];
    const add = entry(makeCourse("TERM", 11, [1, 2, 3, 4]), 3);
    expect(guard(before, before.concat([add]), []).map((f) => f.type)).toEqual(["workload_overload"]);
  });
});

// ── Flag-off regression (multi-semester-structure-plan.md §9) ────────────────
// periodCount is new and optional everywhere; every existing caller (no 5th/
// 6th arg) must see byte-identical output. Pinned against a snapshot captured
// from this exact fixture BEFORE the periodCount threading landed — a
// representative plan touching prerequisite, category, workload and span
// findings at once, deliberately excluding the one intentionally-changed
// interaction (placement_out_of_range no longer coupled to y1Only — see the
// "congruence rule" describe block above).
describe("flag-off regression — runValidation output unchanged with periodCount omitted", () => {
  const plan = [
    entry(makeCourse("Y1A", 28, [1]), 1),
    entry({ ...makeCourse("DEP", 5, [2]), prereqs: ["BASE"] }, 2),
    entry(makeCourse("Y2X", 6, [3], { category: "mastermodule" }), 3),
    entry(makeCourse("SPAN", 10, [3, 4], { span: 2 }), 3),
  ];
  const rules = {
    minTotalEC: 50,
    maxTotalEC: 70,
    quarterOverloadEC: 19,
    quarterUnderloadEC: 12,
    categoryMinimums: [{ category: "mastermodule", label: "Master's modules", min: 10 }],
  };

  it("matches the pre-generalization snapshot byte-for-byte", () => {
    const result = runValidation(plan, rules);
    expect(result).toEqual({
      findings: [
        {
          type: "prerequisite",
          severity: "warning",
          blocking: false,
          items: [
            {
              code: "DEP",
              name: "DEP Course",
              issues: ["BASE (missing from plan)"],
              unmet: [{ req: "BASE", reason: "missing" }],
            },
          ],
        },
        {
          type: "total_ec_low",
          severity: "error",
          blocking: true,
          data: { total: 49, required: 50, max: 70, y1Only: false },
        },
        {
          type: "category_low",
          severity: "error",
          blocking: true,
          data: { category: "mastermodule", label: "Master's modules", ec: 6, min: 10, max: null },
        },
        {
          type: "workload_overload",
          severity: "warning",
          blocking: false,
          items: [{ quarter: 1, ec: 28, pinnedEC: 0, remediable: true }],
          data: { threshold: 19, quarterLabel: "Q" },
        },
        {
          type: "workload_underload",
          severity: "warning",
          blocking: false,
          items: [
            { quarter: 2, ec: 5 },
            { quarter: 3, ec: 11 },
            { quarter: 4, ec: 5 },
          ],
          data: { threshold: 12, quarterLabel: "Q" },
        },
        {
          type: "ec_summary",
          severity: "info",
          blocking: false,
          data: {
            total: 49,
            ppd: 0,
            quarters: [
              { quarter: 1, ec: 28 },
              { quarter: 2, ec: 5 },
              { quarter: 3, ec: 11 },
              { quarter: 4, ec: 5 },
            ],
            categories: [{ category: "mastermodule", label: "Master's modules", min: 10, ec: 6 }],
            columns: [],
            columnTotalMin: null,
            quarterLabel: "Q",
          },
        },
      ],
      summary:
        "Submission not permitted: total EC below the 50 EC minimum; Master's modules EC below the required 10 EC.",
      hasErrors: true,
      hasBlockingErrors: true,
      hasWarnings: true,
      orderingViolations: [],
    });
  });

  it("passing periodCount=4 explicitly is byte-identical to omitting it", () => {
    expect(runValidation(plan, rules, [], new Set(), 4)).toEqual(runValidation(plan, rules));
  });

  it("computePlanConstraints: passing periodCount=4 explicitly is byte-identical to omitting it", () => {
    expect(computePlanConstraints(plan, rules, [], [], new Set(), 4)).toEqual(computePlanConstraints(plan, rules, []));
  });
});

// The invariant the "no EC target when stretched" change actually needs
// pinned: suppressing the two advisory workload findings must not move a
// single hard gate. Asserts the blocking set itself, not just the absence of
// a warning — a test that only checks the warning is gone would still pass if
// total_ec_high or category_high quietly stopped firing at n>4.
describe("stretched plans: every hard gate still fires", () => {
  const TUM_LIKE = {
    minTotalEC: 120,
    maxTotalEC: 120,
    maxTotalECHard: 124,
    maxTotalECAdvice: 122,
    quarterOverloadEC: 35,
    quarterUnderloadEC: 25,
    categoryMinimums: [
      { category: "mastermodule", label: "Master's modules", min: 60 },
      { category: "thesis", label: "Thesis", min: 30, max: 30 },
    ],
  };
  const blockingTypes = (plan, n) =>
    getSubmissionGate(runValidation(plan, TUM_LIKE, [], new Set(), n), {})
      .blocking.map((f) => f.type)
      .sort();

  function planOf(totalEc, thesisEc, n) {
    // One thesis plus enough 10 EC master's modules to reach totalEc, spread
    // congruently so nothing is out of range at either length.
    const out = [entry(makeCourse("TH", thesisEc, [1, 2, 3, 4], { category: "thesis", type: "core" }), 1)];
    let remaining = totalEc - thesisEc;
    let i = 0;
    while (remaining > 0) {
      const ec = Math.min(10, remaining);
      out.push(entry(makeCourse(`M${i}`, ec, [1, 2, 3, 4], { category: "mastermodule" }), (i % n) + 1));
      remaining -= ec;
      i += 1;
    }
    return out;
  }

  it("blocks the same way at n=8 as at n=4, across the EC and category boundaries", () => {
    const cases = [
      { total: 119, thesis: 30, expect: ["total_ec_low"] },
      { total: 120, thesis: 30, expect: [] },
      { total: 124, thesis: 30, expect: [] },
      { total: 125, thesis: 30, expect: ["total_ec_high"] },
      { total: 120, thesis: 25, expect: ["category_low"] },
      { total: 120, thesis: 35, expect: ["category_high"] },
    ];
    for (const c of cases) {
      const at4 = blockingTypes(planOf(c.total, c.thesis, 4), 4);
      const at8 = blockingTypes(planOf(c.total, c.thesis, 8), 8);
      expect(at8, `total=${c.total} thesis=${c.thesis}`).toEqual(at4);
      for (const type of c.expect) expect(at8).toContain(type);
    }
  });

  it("still refuses a placement the congruence rule forbids at n=8", () => {
    const plan = [entry(makeCourse("W1", 5, [1], { category: "mastermodule" }), 3)];
    const result = runValidation(plan, TUM_LIKE, [], new Set(), 8);
    expect(result.findings.some((f) => f.type === "placement_out_of_range")).toBe(true);
    // ...while the workload warnings that used to accompany it are gone.
    expect(result.findings.some((f) => f.type.startsWith("workload_"))).toBe(false);
  });
});

describe("intake offset in validation", () => {
  const springCourse = {
    code: "SEP1",
    name: "September only",
    ec: 5,
    quarters: [1],
    span: 1,
    type: "elective",
    tracks: [],
    profiles: [],
    tags: [],
    prereqs: [],
  };

  it("flags a placement that is legal for autumn but illegal for spring", () => {
    const plan = [{ course: springCourse, assignedQ: 1, displayType: "elective" }];
    const autumn = runValidation(plan, {}, [], new Set(), 4, 0);
    const spring = runValidation(plan, {}, [], new Set(), 4, 2);
    const illegal = (v) => v.findings.some((f) => JSON.stringify(f).includes("SEP1"));
    expect(illegal(autumn)).toBe(false);
    expect(illegal(spring)).toBe(true);
  });

  it("accepts the same course at the spring student's own column 3", () => {
    const plan = [{ course: springCourse, assignedQ: 3, displayType: "elective" }];
    const spring = runValidation(plan, {}, [], new Set(), 4, 2);
    expect(spring.findings.some((f) => JSON.stringify(f).includes("SEP1"))).toBe(false);
  });

  it("passes the offset into prerequisite ordering", () => {
    const req = {
      code: "REQ",
      name: "Prereq",
      ec: 5,
      quarters: [3],
      span: 1,
      type: "elective",
      tracks: [],
      profiles: [],
      tags: [],
      prereqs: [],
    };
    const dep = {
      code: "DEP",
      name: "Dependent",
      ec: 5,
      quarters: [1],
      span: 1,
      type: "elective",
      tracks: [],
      profiles: [],
      tags: [],
      prereqs: ["REQ"],
    };
    const plan = [
      { course: req, assignedQ: 1, displayType: "elective" },
      { course: dep, assignedQ: 3, displayType: "elective" },
    ];
    // At offset 2 the student takes REQ in column 1 (February) and DEP in
    // column 3 (September) — a legal order the autumn numbering cannot express.
    const conflicts = getConflicts(plan, new Set(), 4, 2);
    expect(conflicts.some((c) => JSON.stringify(c).includes("DEP"))).toBe(false);
  });

  it("defaults to autumn when no offset is passed", () => {
    const plan = [{ course: springCourse, assignedQ: 1, displayType: "elective" }];
    expect(runValidation(plan, {}, [], new Set(), 4)).toEqual(runValidation(plan, {}, [], new Set(), 4, 0));
  });
});

describe("the apply guard runs in the student's own intake columns", () => {
  // offset=2 on a 4-period cycle (TU Delft spring): student period 3 maps to
  // catalogue slot 1. So a slot-1-only course placed at period 3 is legal for a
  // spring student and illegal for an autumn one.
  const RULES_OFF = { minTotalEC: 0, maxTotalEC: 9999, quarterUnderloadEC: 0, quarterOverloadEC: 999 };
  const before = [entry(makeCourse("A", 5, [1, 2, 3, 4]), 1)];
  const after = [...before, entry(makeCourse("SLOT1", 5, [1]), 3)];
  const placement = (f) => f.some((x) => x.type === "placement_out_of_range");

  it("refuses a slot-1-only course at period 3 for an autumn student", () => {
    expect(placement(findNewValidationFindings(before, after, RULES_OFF, [], new Set(), [], 4, 0))).toBe(true);
  });

  it("allows the same placement for a spring student", () => {
    expect(placement(findNewValidationFindings(before, after, RULES_OFF, [], new Set(), [], 4, 2))).toBe(false);
  });

  it("is byte-identical when the offset is omitted and when it is 0", () => {
    expect(findNewValidationFindings(before, after, RULES_OFF, [], new Set(), [], 4)).toEqual(
      findNewValidationFindings(before, after, RULES_OFF, [], new Set(), [], 4, 0)
    );
  });

  it("carries the offset through findAddBlockingFindings to the same verdict", () => {
    const args = [before, after, ["SLOT1"], RULES_OFF, [], new Set(), [], 4];
    expect(placement(findAddBlockingFindings(...args, 0))).toBe(true);
    expect(placement(findAddBlockingFindings(...args, 2))).toBe(false);
  });
});

// ── Custom courses and the EC gates ──────────────────────────────────────────
// A custom course (a module from another Master's programme, typed by the
// student — see src/components/browse/CustomCourseDialog.jsx) carries an EC
// value that came from the CLIENT, not from the tenant catalogue. These pin the
// two halves of what that is allowed to do, because the dialog's own copy
// promises exactly this split: it counts towards the total, and it satisfies no
// category minimum.

describe("custom courses in the EC gates", () => {
  const RULES = { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 100 };

  function customEntry(code, ec, q) {
    return { ...entry(makeCourse(code, ec, [q], { category: "custom" }), q), displayType: "custom" };
  }

  it("counts a custom course towards the total EC", () => {
    const base = Array.from({ length: 11 }, (_, i) => entry(makeCourse(`E${i}`, 5, [(i % 4) + 1]), (i % 4) + 1)); // 55 EC — 5 short of the 60 minimum
    expect(runValidation(base, RULES).findings.some((f) => f.blocking)).toBe(true);

    const withCustom = [...base, customEntry("ME4001", 5, 1)]; // 60 EC exactly
    expect(runValidation(withCustom, RULES).findings.filter((f) => f.blocking)).toEqual([]);
  });

  // The other half, and the one that matters for a TUM SPO bucket: a student
  // cannot satisfy a named category requirement with a course they invented.
  it("never credits a custom course against a category minimum", () => {
    const rules = {
      minTotalEC: 10,
      maxTotalEC: 60,
      quarterOverloadEC: 100,
      categoryMinimums: [{ category: "erg", label: "Supplementary", min: 9 }],
    };
    const plan = [
      entry(makeCourse("OTH1", 6, [1], { category: "other" }), 1),
      customEntry("ME4001", 20, 2), // plenty of EC, wrong (invented) category
    ];
    const f = runValidation(plan, rules).findings.find((x) => x.data?.category === "erg");
    expect(f).toBeTruthy();
    expect(f.data.ec).toBe(0); // the 20 custom EC contributed nothing here
  });
});

// ── superseded_course ────────────────────────────────────────────────────────
// Measured on prod 2026-09-19: one ASM plan holds AE4ASM010 (15 EC) together
// with AE4ASM002 + AE4ASM003 + AE4ASM004, the three courses TU Delft merged
// into it. Migration 0035 collapsed the plans that existed then and 0039 shut
// the add path; the window between them left 9 EC counted twice with nothing
// anywhere saying so. These pin the gate, the arithmetic, and — most
// importantly — that it never fires on a plan the founder must not be nagged
// about.
describe("runValidation — superseded_course", () => {
  const core = {
    ...makeCourse("AE4ASM010", 15, [1], { type: "core" }),
    replaces: ["AE4ASM002", "AE4ASM003", "AE4ASM004"],
  };
  const p002 = makeCourse("AE4ASM002", 3, [1]);
  const p003 = makeCourse("AE4ASM003", 3, [3]);
  const p004 = makeCourse("AE4ASM004", 3, [1]);
  const other = makeCourse("AE4130", 4, [2]);

  const findingIn = (plan) => runValidation(plan, {}).findings.find((f) => f.type === "superseded_course");

  it("fires when the plan holds a predecessor and the course that absorbed it", () => {
    const f = findingIn([entry(core, 1), entry(p002, 1), entry(other, 2)]);
    expect(f).toBeTruthy();
    expect(f.items.map((i) => i.code)).toEqual(["AE4ASM002"]);
    expect(f.items[0].supersededBy).toBe("AE4ASM010");
  });

  it("names the double-counted EC, which is the part that changes what they do", () => {
    const f = findingIn([entry(core, 1), entry(p002, 1), entry(p003, 3), entry(p004, 1)]);
    expect(f.data.doubleCountedEC).toBe(9);
    expect(f.items).toHaveLength(3);
  });

  it("does NOT fire when the successor is absent", () => {
    // Five ASM/SFS plans are in exactly this state today. They already get
    // missing_compulsory for the core they lack; a second finding about a
    // course they do not hold would only confuse.
    expect(findingIn([entry(p002, 1), entry(p003, 3), entry(p004, 1)])).toBeUndefined();
  });

  it("does NOT fire on a plan holding only the successor", () => {
    expect(findingIn([entry(core, 1), entry(other, 2)])).toBeUndefined();
  });

  it("does NOT fire on an ordinary plan with no merged course", () => {
    expect(findingIn([entry(other, 2), entry(makeCourse("AE4ASM005", 3, [2]), 2)])).toBeUndefined();
  });

  it("is advisory and can never block the export gate", () => {
    // The credits are real rows the student chose. Blocking would freeze a PDF
    // export over data a migration put there.
    const plan = [entry(core, 1), entry(p002, 1), entry(p003, 3), entry(p004, 1)];
    const result = runValidation(plan, { minTotalEC: 0, maxTotalEC: 100 });
    const f = result.findings.find((x) => x.type === "superseded_course");
    expect(f.severity).toBe("warning");
    expect(f.blocking).toBe(false);
    expect(result.hasBlockingErrors).toBe(false);
    expect(result.summary).toMatch(/superseded courses counted twice/);
  });

  it("does not alter the EC total it is warning about", () => {
    // The finding reports the overlap; it must not quietly change the maths,
    // or the number the student sees and the number the gate uses diverge.
    const plan = [entry(core, 1), entry(p002, 1)];
    const withOverlap = runValidation(plan, { minTotalEC: 0, maxTotalEC: 100 });
    const ecFinding = withOverlap.findings.find((f) => f.type === "total_ec_low" || f.type === "total_ec_high");
    expect(ecFinding).toBeUndefined();
    expect(withOverlap.findings.find((f) => f.type === "superseded_course").data.doubleCountedEC).toBe(3);
  });
});

// The apply guard, both click orders. This is the regression the
// ec-math-verifier agent caught before it shipped: superseded_course is raised
// BY adding the successor to a plan that still holds a predecessor, which is
// precisely the repair buildFixPrompt tells the coach to make. Left out of
// AI_ADD_TOLERATED_FINDINGS it refused that add with "couldn't be added at
// that quarter" — unclearable by any quarter or regenerate.
describe("superseded_course — AI apply guard", () => {
  const core = {
    code: "AE4ASM010",
    name: "ASM Core",
    ec: 15,
    quarters: [1],
    span: 1,
    type: "core",
    category: "elective",
    replaces: ["AE4ASM002", "AE4ASM003", "AE4ASM004"],
  };
  const p002 = { code: "AE4ASM002", name: "Designing Materials", ec: 3, quarters: [1], span: 1, category: "elective" };
  const RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 };

  it("is tolerated, so the coach can add the core to a plan still holding a predecessor", () => {
    const blocking = findAddBlockingFindings([entry(p002, 1)], [entry(p002, 1), entry(core, 1)], ["AE4ASM010"], RULES);
    expect(blocking.map((f) => f.type)).toEqual([]);
  });

  it("is tolerated in the other click order too", () => {
    const blocking = findAddBlockingFindings([], [entry(core, 1)], ["AE4ASM010"], RULES);
    expect(blocking.map((f) => f.type)).toEqual([]);
  });

  it("is named in the single source of truth both guards read", () => {
    // src/App.jsx's aiApplyBlocked and api/_lib/suggestionVerifier.js both key
    // off this list; dropping the entry re-breaks the client/server parity.
    expect(AI_ADD_TOLERATED_FINDINGS).toContain("superseded_course");
  });
});

describe("superseded_course — submission gate and edge cases", () => {
  const core = { ...makeCourse("AE4ASM010", 15, [1], { type: "core" }), replaces: ["AE4ASM002", "AE4W13"] };
  const p002 = makeCourse("AE4ASM002", 3, [1]);
  const renamed = { ...makeCourse("AE4W32", 3, [2]), replaces: ["AE4W13"] };
  const w13 = makeCourse("AE4W13", 3, [2]);

  it("moves the gate to acknowledge without ever blocking it", () => {
    // Not "purely additive": an otherwise-clean plan leaves `ok`, which routes
    // the student through Review Advisory Remarks and DRAFT-stamps the PDF.
    // That is the behaviour we want — their total IS wrong — so it is pinned.
    const result = runValidation([entry(core, 1), entry(p002, 1)], { minTotalEC: 0, maxTotalEC: 100 });
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("acknowledge");
    expect(gate.blocking).toEqual([]);
    expect(gate.acknowledge.some((f) => f.type === "superseded_course")).toBe(true);
  });

  it("fires for a single-predecessor rename, where 'counted twice' is exactly right", () => {
    const f = runValidation([entry(renamed, 2), entry(w13, 2)], {}).findings.find(
      (x) => x.type === "superseded_course"
    );
    expect(f.items.map((i) => i.code)).toEqual(["AE4W13"]);
    expect(f.data.doubleCountedEC).toBe(3);
  });

  it("counts a duplicated predecessor code once, not twice", () => {
    // Theoretical via the add path, but this finding exists precisely because
    // a migration window put impossible data in a real plan.
    const f = runValidation([entry(core, 1), entry(p002, 1), entry(p002, 3)], {}).findings.find(
      (x) => x.type === "superseded_course"
    );
    expect(f.items.map((i) => i.code)).toEqual(["AE4ASM002"]);
    expect(f.data.doubleCountedEC).toBe(3);
  });
});
