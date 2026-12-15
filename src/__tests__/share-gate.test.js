// Unit tests for the Share gate logic (runValidation + getSubmissionGate).
// These cover the three ShareModal states: blocked, acknowledge, ok.
// Run with: npx vitest run src/__tests__/share-gate.test.js

import { describe, expect, it } from "vitest";
import { getSubmissionGate, runValidation } from "../lib/validation.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeCourse(code, ec, quarters = [1], prereqs = []) {
  return { code, name: `${code} Course`, ec, quarters, span: 1, prereqs };
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

const TU_DELFT_RULES = {
  minTotalEC: 60,
  maxTotalEC: 65,
  ppdMin: 4,
  ppdMax: 12,
  quarterLabel: "Q",
};

// ── Blocked scenarios ─────────────────────────────────────────────────────────

describe("Share gate — BLOCKED", () => {
  it("blocks when total EC is too low", () => {
    // 3 courses × 5 EC = 15 EC total — well under 60 minimum
    const plan = [
      entry(makeCourse("AE1110", 5, [1]), 1),
      entry(makeCourse("AE1205", 5, [1]), 1),
      entry(makeCourse("AE2111", 5, [2]), 2),
    ];
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "total_ec_low")).toBe(true);
    // Gate is blocked — regardless of advisory findings
  });

  it("blocks when total EC is too high", () => {
    // 7 courses × 10 EC = 70 EC — over the 65 maximum
    const plan = Array.from({ length: 7 }, (_, i) =>
      entry(makeCourse(`AE${1000 + i}`, 10, [i % 4 === 0 ? 1 : i % 4]), (i % 4) + 1)
    );
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "total_ec_high")).toBe(true);
  });

  it("blocks when PPD EC is below minimum", () => {
    // ~60 EC total but only 1 EC PPD (below the 4 EC minimum)
    const ppd = { ...makeCourse("AE_PPD", 1, [1]), category: "ppd" };
    const plan = [
      entry(ppd, 1),
      entry(makeCourse("AE1110", 15, [1]), 1),
      entry(makeCourse("AE1205", 15, [2]), 2),
      entry(makeCourse("AE2111", 15, [3]), 3),
      entry(makeCourse("AE2222", 14, [4]), 4),
    ];
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "ppd_low")).toBe(true);
  });

  it("blocks on prerequisite ordering violation (both courses present, mis-sequenced)", () => {
    // AE1205 depends on AE1110; AE1110 is in Q2 but AE1205 is in Q1 — impossible ordering
    const ae1110 = makeCourse("AE1110", 15, [1, 2]);
    const ae1205 = makeCourse("AE1205", 15, [1], ["AE1110"]);
    const plan = [
      entry(ae1205, 1), // Q1 — BUT its prereq AE1110 is in Q2 (scheduled LATER)
      entry(ae1110, 2), // Q2
      entry(makeCourse("AE2111", 15, [3]), 3),
      entry(makeCourse("AE2222", 15, [4]), 4),
    ];
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    // Ordering violation: prereq is in plan but scheduled after the dependent course
    expect(gate.status).toBe("blocked");
  });
});

// ── Acknowledge scenarios ─────────────────────────────────────────────────────

describe("Share gate — ACKNOWLEDGE (advisory, sharable after confirm)", () => {
  it("requires acknowledge when a prereq is missing from the plan entirely", () => {
    // AE1205 lists AE1110 as prereq — AE1110 is not in the plan (advisory: student may have done it in BSc)
    // Plan is otherwise valid: 60 EC total, 4 EC PPD — no blocking issues
    const ae1205 = makeCourse("AE1205", 11, [1], ["AE1110"]);
    const ppd = { ...makeCourse("AE_PPD", 4, [1]), category: "ppd" };
    const plan = [
      entry(ppd, 1),
      entry(ae1205, 1),
      entry(makeCourse("AE2111", 15, [2]), 2),
      entry(makeCourse("AE3111", 15, [3]), 3),
      entry(makeCourse("AE4111", 15, [4]), 4),
    ];
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("acknowledge");
    expect(gate.blocking.length).toBe(0);
    // Missing prereq is advisory — student may have taken it in a prior year
    expect(gate.acknowledge.some((f) => f.type === "prerequisite_missing")).toBe(true);
  });

  it("requires acknowledge when a compulsory course is missing", () => {
    // Plan is valid EC-wise (60 EC, 4 EC PPD) but missing a compulsory course
    const ppd = { ...makeCourse("AE_PPD", 4, [1]), category: "ppd" };
    const plan = [
      entry(ppd, 1),
      entry(makeCourse("AE1205", 14, [1]), 1),
      entry(makeCourse("AE2111", 15, [2]), 2),
      entry(makeCourse("AE3111", 15, [3]), 3),
      entry(makeCourse("AE4111", 12, [4]), 4),
    ];
    const rulesWithCompulsory = {
      ...TU_DELFT_RULES,
      expectedCompulsoryCodes: ["AE1110"], // AE1110 is required but not in plan
    };
    const result = runValidation(plan, rulesWithCompulsory);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("acknowledge");
    expect(gate.blocking.length).toBe(0);
    expect(gate.acknowledge.some((f) => f.type === "missing_compulsory")).toBe(true);
  });
});

// ── OK scenarios ──────────────────────────────────────────────────────────────

describe("Share gate — OK (clean plan, shares immediately)", () => {
  it("returns ok for a valid plan with correct EC and no conflicts", () => {
    // 60 EC total, 4 EC PPD, no prereq issues
    const ppd = { ...makeCourse("AE_PPD1", 4, [1]), category: "ppd" };
    const plan = [
      entry(ppd, 1),
      entry(makeCourse("AE1110", 14, [1]), 1),
      entry(makeCourse("AE1205", 15, [2]), 2),
      entry(makeCourse("AE2111", 15, [3]), 3),
      entry(makeCourse("AE2222", 12, [4]), 4),
    ];
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("ok");
    expect(gate.blocking.length).toBe(0);
    expect(gate.acknowledge.length).toBe(0);
  });

  it("returns ok for an empty plan with a permissive config (no min EC)", () => {
    const result = runValidation([], { minTotalEC: 0, maxTotalEC: 999 });
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("ok");
  });
});

// ── Gate status is mutually exclusive ────────────────────────────────────────

describe("Share gate — invariants", () => {
  it("status is exactly one of: blocked, acknowledge, ok", () => {
    const configs = [
      // blocked
      { plan: [entry(makeCourse("X", 1), 1)], rules: TU_DELFT_RULES },
      // acknowledge — valid EC + PPD, only a missing prereq advisory
      {
        plan: [
          entry({ ...makeCourse("AE_PPD2", 4, [1]), category: "ppd" }, 1),
          entry(makeCourse("AE1205", 11, [1], ["AE1110"]), 1),
          entry(makeCourse("AE2111", 15, [2]), 2),
          entry(makeCourse("AE3111", 15, [3]), 3),
          entry(makeCourse("AE4111", 15, [4]), 4),
        ],
        rules: TU_DELFT_RULES,
      },
      // ok
      {
        plan: [
          entry({ ...makeCourse("AE_P", 4, [1]), category: "ppd" }, 1),
          entry(makeCourse("AE1110", 14, [1]), 1),
          entry(makeCourse("AE1205", 15, [2]), 2),
          entry(makeCourse("AE2111", 15, [3]), 3),
          entry(makeCourse("AE2222", 12, [4]), 4),
        ],
        rules: TU_DELFT_RULES,
      },
    ];
    for (const { plan, rules } of configs) {
      const gate = getSubmissionGate(runValidation(plan, rules), {});
      expect(["blocked", "acknowledge", "ok"]).toContain(gate.status);
    }
  });

  it("blocked overrides acknowledge — blocking finding takes priority", () => {
    // Plan has both a blocking EC issue AND a missing prereq advisory
    const ae1205 = makeCourse("AE1205", 5, [1], ["AE1110"]); // prereq missing (advisory)
    const plan = [entry(ae1205, 1)]; // only 5 EC total → also blocking
    const result = runValidation(plan, TU_DELFT_RULES);
    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked"); // blocking wins
    expect(gate.blocking.length).toBeGreaterThan(0);
  });
});
