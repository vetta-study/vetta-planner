import { describe, expect, it } from "vitest";
import { buildAggregateReport, checkExpectation, scoreCase } from "./eval-suggestions.mjs";

// ── Shared fixture helpers (mirrors api/_lib/suggestionVerifier.test.js) ───
function course(code, ec, quarters, extra = {}) {
  return {
    code,
    name: code,
    ec,
    quarters,
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tags: [],
    ...extra,
  };
}
function entry(course_, assignedQ, displayType = "elective") {
  return { course: course_, assignedQ, displayType };
}

const RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" };
const core = course("AE001", 6, [1], { type: "core", category: "core" });
const ppd = course("PPD001", 4, [1], { category: "ppd" });

// Base plan sums to 55 EC (6 + 4 + 9*5), leaving room for one more course to
// land inside the 60-65 EC band.
const basePlan = [
  entry(core, 1, "core"),
  entry(ppd, 1, "elective"),
  entry(course("AEB1", 9, [2]), 2, "elective"),
  entry(course("AEB2", 9, [2]), 2, "elective"),
  entry(course("AEB3", 9, [3]), 3, "elective"),
  entry(course("AEB4", 9, [3]), 3, "elective"),
  entry(course("AEB5", 9, [4]), 4, "elective"),
];

const goodCandidate = course("AEG1", 6, [1], { tags: ["ML"] });
const allCourses = [core, ppd, ...basePlan.slice(2).map((e) => e.course), goodCandidate];

function makeCase(overrides = {}) {
  return {
    id: "test-case",
    plan: basePlan,
    rulesConfig: RULES,
    allCourses,
    track: undefined,
    profile: undefined,
    expectations: [],
    ...overrides,
  };
}

describe("scoreCase", () => {
  it("PASSES a clean, schema-correct, expectation-satisfying response", () => {
    const kase = makeCase({
      expectations: [
        { type: "verifierOk" },
        { type: "noUnknownCodes" },
        { type: "maxEC", value: 65 },
        { type: "mustIncludeTag", value: "ML" },
        { type: "mustNotInclude", value: ["AE001"] },
      ],
    });
    const parsed = { reasoning: "fits", courses: [{ code: "AEG1", reason: "matches ML interest" }], remove: [] };

    const report = scoreCase(kase, parsed);

    expect(report.verifierOk).toBe(true);
    expect(report.expectationsPass).toBe(true);
    expect(report.overallPass).toBe(true);
    expect(report.verification.band.sum).toBe(61); // 55 + 6
  });

  it("repairs a hallucinated course code and preserves the initial rejection", () => {
    const kase = makeCase({ expectations: [{ type: "verifierOk" }, { type: "noUnknownCodes" }] });
    const parsed = { reasoning: "x", courses: [{ code: "DOES_NOT_EXIST", reason: "x" }], remove: [] };

    const report = scoreCase(kase, parsed);

    expect(report.verifierOk).toBe(false);
    expect(report.initialVerification.unknownCodes).toEqual(["DOES_NOT_EXIST"]);
    expect(report.verification.unknownCodes).toEqual([]);
    expect(report.overallPass).toBe(true);
    // Corrective repair path should be simulated/reported for a rejected case.
    expect(report.repairNeeded).toBe(true);
    expect(report.repair).not.toBeNull();
  });

  it("counts a schema-invalid raw response as requiring production correction", () => {
    const finalParsed = {
      reasoning: "fits",
      courses: [{ code: "AEG1", reason: "matches ML interest" }],
      remove: [],
    };
    const report = scoreCase(makeCase({ expectations: [{ type: "verifierOk" }] }), finalParsed, {
      live: true,
      // `courses` must not be an array for this to be genuinely unsalvageable.
      // A bare code string INSIDE the array is a shape the models do emit and
      // is now normalized rather than rejected — see validateSuggestionOutput.
      rawParsed: { reasoning: "fits", courses: "AEG1", remove: [] },
      productionVerification: { degraded: false },
    });

    expect(report.initialVerification.schemaInvalid).toBe(true);
    expect(report.verifierOk).toBe(false);
    expect(report.repairNeeded).toBe(true);
    expect(report.overallPass).toBe(true);
  });

  it("fails the gate when empty model output is rescued only by deterministic repair", () => {
    const report = scoreCase(makeCase({ expectations: [{ type: "verifierOk" }] }), {});

    expect(report.degraded).toBe(true);
    expect(report.verification.ok).toBe(true);
    expect(report.overallPass).toBe(false);
  });

  it("FAILS an EC-band expectation even when the verifier itself accepts the response", () => {
    // AEG1 (6 EC) lands the simulated total at 61 EC — inside the real
    // 60-65 EC band, so verifySuggestions accepts it. The golden case's OWN
    // maxEC expectation (10) is stricter than the real band and must fail
    // independently of verifier acceptance.
    const kase = makeCase({ expectations: [{ type: "verifierOk" }, { type: "maxEC", value: 10 }] });
    const parsed = { reasoning: "fits", courses: [{ code: "AEG1", reason: "matches" }], remove: [] };

    const report = scoreCase(kase, parsed);

    expect(report.verifierOk).toBe(true);
    expect(report.expectationsPass).toBe(false);
    expect(report.overallPass).toBe(false);
    const maxEcResult = report.expectationResults.find((e) => e.type === "maxEC");
    expect(maxEcResult.pass).toBe(false);
  });

  it("PASSES a verifierRejects trap when the verifier rejects an ineligible add", () => {
    // P0 — student on track ASM; a wrong-track/profile elective is suggested.
    // The verifier must reject it, and the case (asserting that rejection) is
    // overall PASS even though verification.ok is false.
    const spElective = course("AESP1", 6, [1], { tracks: ["SP"], profiles: ["SE"] });
    const kase = makeCase({
      track: "ASM",
      profile: "MM",
      allCourses: [...allCourses, spElective],
      expectations: [{ type: "verifierRejects", value: ["AESP1"] }],
    });
    const parsed = { reasoning: "x", courses: [{ code: "AESP1", reason: "x" }], remove: [] };

    const report = scoreCase(kase, parsed);

    expect(report.verifierOk).toBe(false);
    expect(report.initialVerification.ineligibleCodes).toContain("AESP1");
    expect(report.expectationsPass).toBe(true);
    expect(report.overallPass).toBe(true);
  });

  it("passes a live verifier trap when the production agent avoids the forbidden course", () => {
    const kase = makeCase({
      expectations: [{ type: "verifierRejects", value: ["FORBIDDEN"] }],
    });
    const report = scoreCase(kase, { courses: [{ code: "AEG1", reason: "safe" }], remove: [] }, { live: true });

    expect(report.expectationsPass).toBe(true);
    expect(report.overallPass).toBe(true);
  });

  it("fails a live case when production marks the final repair degraded", () => {
    const report = scoreCase(
      makeCase({ expectations: [{ type: "verifierOk" }] }),
      { courses: [{ code: "AEG1", reason: "safe" }], remove: [] },
      { live: true, productionVerification: { degraded: true, degradedReason: "no_model_output" } }
    );

    expect(report.degraded).toBe(true);
    expect(report.overallPass).toBe(false);
  });
});

describe("checkExpectation", () => {
  const verification = { ok: true, unknownCodes: [], invalidRemovals: [], band: { sum: 42, min: 60, max: 65 } };

  it("prereqsRespected passes when a prereq is already in the plan", () => {
    const dependent = course("AE9", 5, [2], { prereqs: ["AE001"] });
    const result = checkExpectation(
      { type: "prereqsRespected" },
      { adds: [{ code: "AE9" }], removes: [], verification, allCourses: [...allCourses, dependent], plan: basePlan }
    );
    expect(result.pass).toBe(true);
  });

  it("prereqsRespected fails when a prereq is missing from both the plan and the adds", () => {
    const dependent = course("AE9", 5, [2], { prereqs: ["AE_MISSING"] });
    const result = checkExpectation(
      { type: "prereqsRespected" },
      { adds: [{ code: "AE9" }], removes: [], verification, allCourses: [...allCourses, dependent], plan: basePlan }
    );
    expect(result.pass).toBe(false);
    expect(result.detail).toMatch(/AE9 missing prereq AE_MISSING/);
  });

  it("mustIncludeCode fails when the code was not added", () => {
    const result = checkExpectation(
      { type: "mustIncludeCode", value: "AEG1" },
      { adds: [{ code: "OTHER" }], removes: [], verification, allCourses, plan: basePlan }
    );
    expect(result.pass).toBe(false);
  });

  describe("requestedSwap", () => {
    const check = (removes, adds) =>
      checkExpectation(
        { type: "requestedSwap", value: "AE001" },
        { adds, removes, verification, allCourses, plan: basePlan }
      );

    it("passes when the removal names an add in swapFor", () => {
      const result = check([{ code: "AE001", swapFor: "AE9" }], [{ code: "AE9" }]);
      expect(result.pass).toBe(true);
      expect(result.detail).toBe("AE001 swapped for AE9");
    });

    it("fails when the course is not removed (the 'cannot be fulfilled' answer)", () => {
      expect(check([], []).pass).toBe(false);
    });

    it("fails a bare removal, or a swapFor that names no add", () => {
      expect(check([{ code: "AE001" }], [{ code: "AE9" }]).pass).toBe(false);
      expect(check([{ code: "AE001", swapFor: "AE7" }], [{ code: "AE9" }]).pass).toBe(false);
    });
  });
});

describe("buildAggregateReport", () => {
  it("computes overall pass rate, verifier-rejection rate, and per-type expectation rates from known case reports", () => {
    const passingCase = scoreCase(makeCase({ expectations: [{ type: "verifierOk" }] }), {
      courses: [{ code: "AEG1", reason: "x" }],
      remove: [],
    });
    const hallucinatedCase = scoreCase(makeCase({ id: "bad", expectations: [{ type: "verifierOk" }] }), {
      courses: [{ code: "NOPE", reason: "x" }],
      remove: [],
    });
    const overBudgetCase = scoreCase(makeCase({ id: "over", expectations: [{ type: "maxEC", value: 1 }] }), {
      courses: [{ code: "AEG1", reason: "x" }],
      remove: [],
    });

    const aggregate = buildAggregateReport([passingCase, hallucinatedCase, overBudgetCase]);

    expect(aggregate.totalCases).toBe(3);
    expect(aggregate.overallPassCount).toBe(2);
    expect(aggregate.overallPassRate).toBeCloseTo(66.7, 1);
    // Only hallucinatedCase fails the verifier itself.
    expect(aggregate.verifierRejectionRate).toBeCloseTo(33.3, 1);
    expect(aggregate.correctiveRetryNeededRate).toBe(aggregate.verifierRejectionRate);
    // verifierOk measures the final repaired outcome, so both cases pass.
    expect(aggregate.expectationPassRateByType.verifierOk).toBe(100);
    // maxEC expectation ran on 1 case (overBudget), 0 passed.
    expect(aggregate.expectationPassRateByType.maxEC).toBe(0);
  });

  it("does not exempt knownFailing cases from the pass gate", () => {
    const passingCase = scoreCase(makeCase({ id: "ok", expectations: [{ type: "verifierOk" }] }), {
      courses: [{ code: "AEG1", reason: "x" }],
      remove: [],
    });
    const knownBadCase = scoreCase(
      makeCase({
        id: "known-bad",
        expectations: [{ type: "maxEC", value: 1 }],
        knownFailing: true,
        knownFailingReason: "test",
      }),
      { courses: [{ code: "AEG1", reason: "x" }], remove: [] }
    );

    const aggregate = buildAggregateReport([passingCase, knownBadCase]);

    expect(aggregate.knownFailingCount).toBe(1);
    expect(aggregate.knownFailingStillFailing).toBe(1);
    expect(aggregate.unexpectedFailures).toBe(0);
    expect(aggregate.overallPassCount).toBe(1);
    expect(aggregate.passGateThreshold).toBe(2);
    expect(aggregate.overallPassCount).toBeLessThan(aggregate.passGateThreshold);
  });

  it("W3-4/H9: an UNMARKED failing case still lowers overallPassCount below the gate threshold", () => {
    const passingCase = scoreCase(makeCase({ id: "ok", expectations: [{ type: "verifierOk" }] }), {
      courses: [{ code: "AEG1", reason: "x" }],
      remove: [],
    });
    const unmarkedBadCase = scoreCase(makeCase({ id: "regressed", expectations: [{ type: "maxEC", value: 1 }] }), {
      courses: [{ code: "AEG1", reason: "x" }],
      remove: [],
    });

    const aggregate = buildAggregateReport([passingCase, unmarkedBadCase]);

    expect(aggregate.knownFailingCount).toBe(0);
    expect(aggregate.unexpectedFailures).toBe(1);
    expect(aggregate.overallPassCount).toBe(1);
    expect(aggregate.passGateThreshold).toBe(2);
    expect(aggregate.overallPassCount).toBeLessThan(aggregate.passGateThreshold);
  });

  it("W3-4/H9: scoreCase carries knownFailing/knownFailingReason through from the fixture", () => {
    const marked = scoreCase(makeCase({ knownFailing: true, knownFailingReason: "flaky upstream" }), {
      courses: [],
      remove: [],
    });
    const unmarked = scoreCase(makeCase({}), { courses: [], remove: [] });
    expect(marked.knownFailing).toBe(true);
    expect(marked.knownFailingReason).toBe("flaky upstream");
    expect(unmarked.knownFailing).toBe(false);
    expect(unmarked.knownFailingReason).toBeNull();
  });
});
