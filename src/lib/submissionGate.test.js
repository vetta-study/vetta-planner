// Tests for submissionGate.js (moved from validation.test.js).
import { describe, expect, it } from "vitest";
import { buildFixPrompt } from "./fixPrompts.js";
import { getSubmissionGate } from "./submissionGate.js";
import { runValidation } from "./validation.js";

function makeCourse(code, ec, quarters = [1], { span = 1, prereqs = [], category = "elective", type } = {}) {
  const c = { code, name: `${code} Course`, ec, quarters, span, prereqs, category };
  return type ? { ...c, type } : c;
}

function entry(course, assignedQ, compulsory = false) {
  return { course, assignedQ, compulsory };
}

describe("getSubmissionGate — blockPrereqOrdering", () => {
  function planWithOrderingViolation() {
    // Both offered in Q1 AND Q2, so the student really can fix this by moving
    // one of them — that is what makes it blocking. (A prereq offered ONLY
    // after its dependent is a curriculum problem the student cannot act on;
    // getSubmissionGate downgrades that to acknowledge — covered separately in
    // "prerequisite ordering the catalogue makes impossible" below.)
    const p1 = makeCourse("P1", 5, [1, 2]);
    const c1 = makeCourse("C1", 5, [1, 2], { prereqs: ["P1"] });
    return [entry(p1, 2), entry(c1, 1)]; // C1 depends on P1 but is scheduled before it
  }

  it("blocks on prerequisite ordering violations by default (blockPrereqOrdering: true)", () => {
    const result = runValidation(planWithOrderingViolation(), { minTotalEC: 0, maxTotalEC: 999 });
    expect(result.orderingViolations.length).toBeGreaterThan(0);

    const gate = getSubmissionGate(result, {});
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "prerequisite_ordering")).toBe(true);
    expect(gate.acknowledge.some((f) => f.type === "prerequisite_ordering")).toBe(false);
  });

  it("also blocks when blockPrereqOrdering is omitted entirely (same default)", () => {
    const result = runValidation(planWithOrderingViolation(), { minTotalEC: 0, maxTotalEC: 999 });
    const gate = getSubmissionGate(result);
    expect(gate.status).toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "prerequisite_ordering")).toBe(true);
  });

  it("never blocks on prerequisite ordering violations when blockPrereqOrdering: false (opt-out only suppresses the block — it does not fabricate an acknowledge item for a pure ordering violation)", () => {
    const result = runValidation(planWithOrderingViolation(), { minTotalEC: 0, maxTotalEC: 999 });
    const gate = getSubmissionGate(result, { blockPrereqOrdering: false });
    expect(gate.status).not.toBe("blocked");
    expect(gate.blocking.some((f) => f.type === "prerequisite_ordering")).toBe(false);
    expect(gate.acknowledge.some((f) => f.type === "prerequisite_ordering")).toBe(false);
  });

  it("still routes a missing-prereq (never-scheduled) finding to acknowledge when blockPrereqOrdering: false", () => {
    // Distinct from ordering: the prereq isn't in the plan at all, so it's
    // "prerequisite_missing" advisory regardless of blockPrereqOrdering.
    const c1 = makeCourse("C2", 5, [1], { prereqs: ["NOT_IN_PLAN"] });
    const result = runValidation([entry(c1, 1)], { minTotalEC: 0, maxTotalEC: 999 });
    const gate = getSubmissionGate(result, { blockPrereqOrdering: false });
    expect(gate.status).toBe("acknowledge");
    expect(gate.blocking.length).toBe(0);
    expect(gate.acknowledge.some((f) => f.type === "prerequisite_missing")).toBe(true);
  });
});

// ── buildFixPrompt — "Ask AI to fix this" button (regression) ─────────────────
// The button silently no-ops when buildFixPrompt returns null for findings the
// deterministic checklist visibly flags. TUM's category_low/category_high
// (35/25 EC buckets) reproduced this exactly: the row showed a fix affordance
// but the button's prompt-builder didn't know that finding type, so the click
// produced no request at all.

// ── Prerequisite ordering the catalogue makes impossible ────────────────────
// Reported as "the AE4870A/AE4870B quarter issue". The quarters turned out to
// be CORRECT — TU Delft really does run AE4870A Rocket Motion in Q3 and its
// dependent AE4870B Re-Entry Systems in Q2 (both confirmed against TU Delft's
// own per-year course instances). It is a cross-YEAR sequence, which this
// single-year planner cannot express, so the ordering edge is unsatisfiable by
// construction. Blocking submission on it stranded four of twelve TU Delft
// track/profile combinations — ASM/SFS, FPP/PS, SP/SE, SP/SF — with no action
// available to the student.
describe("getSubmissionGate — prerequisite ordering the catalogue makes impossible", () => {
  // Both `type:"profile"`, as AE4870A/AE4870B really are: compulsory, so
  // dropping one is not a remedy either.
  const unschedulablePlan = () => {
    const late = makeCourse("LATE", 5, [3], { type: "profile" }); // prereq, only ever offered Q3
    const early = makeCourse("EARLY", 5, [2], { prereqs: ["LATE"], type: "profile" }); // dependent, only Q2
    return [entry(late, 3), entry(early, 2)];
  };

  it("does not block submission — the student has no arrangement that satisfies it", () => {
    const gate = getSubmissionGate(runValidation(unschedulablePlan(), { minTotalEC: 0, maxTotalEC: 65 }));
    expect(gate.blocking.map((b) => b.type)).not.toContain("prerequisite_ordering");
    expect(gate.status).not.toBe("blocked");
  });

  it("still surfaces it for acknowledgement rather than hiding it", () => {
    const gate = getSubmissionGate(runValidation(unschedulablePlan(), { minTotalEC: 0, maxTotalEC: 65 }));
    const ack = gate.acknowledge.find((a) => a.type === "prerequisite_ordering_unschedulable");
    expect(ack).toBeTruthy();
    expect(ack.items.map((i) => i.code)).toEqual(["EARLY"]);
  });

  it("keeps blocking a mis-sequencing the student CAN fix, in the same plan shape", () => {
    const p = makeCourse("P", 5, [1, 2]);
    const d = makeCourse("D", 5, [1, 2], { prereqs: ["P"] });
    const gate = getSubmissionGate(runValidation([entry(p, 2), entry(d, 1)], { minTotalEC: 0, maxTotalEC: 65 }));
    expect(gate.blocking.map((b) => b.type)).toContain("prerequisite_ordering");
    expect(gate.status).toBe("blocked");
  });

  it("keeps blocking the SAME unschedulable pair when both are electives — swapping one out is a remedy", () => {
    const late = makeCourse("LATE", 5, [3]);
    const early = makeCourse("EARLY", 5, [2], { prereqs: ["LATE"] });
    const gate = getSubmissionGate(runValidation([entry(late, 3), entry(early, 2)], { minTotalEC: 0, maxTotalEC: 65 }));
    expect(gate.blocking.map((b) => b.type)).toContain("prerequisite_ordering");
    expect(gate.status).toBe("blocked");
  });

  it("splits a course carrying BOTH kinds: the blocking row never names the pinned prereq", () => {
    const fixable = makeCourse("FIX", 5, [1, 2], { type: "profile" });
    const pinned = makeCourse("PIN", 5, [3], { type: "profile" });
    const dep = makeCourse("DEP", 5, [2], { prereqs: ["FIX", "PIN"], type: "profile" });
    const v = runValidation([entry(fixable, 2), entry(pinned, 3), entry(dep, 2)], { minTotalEC: 0, maxTotalEC: 65 });
    const gate = getSubmissionGate(v);
    const block = gate.blocking.find((b) => b.type === "prerequisite_ordering");
    const ack = gate.acknowledge.find((a) => a.type === "prerequisite_ordering_unschedulable");
    // The two halves get DIFFERENT remedies, because only one of them is
    // actually available: FIX can be re-sequenced, PIN cannot be sequenced at
    // all against DEP, so telling the student to move it sends them after
    // something the catalogue does not offer.
    expect(block.items[0].issues).toEqual(["FIX (must be scheduled earlier)"]);
    expect(ack.items[0].issues).toEqual(["PIN (cannot fit in the same year, remove one of the two)"]);
  });

  it("converges: once the fixable half is sequenced, the course drops to acknowledge-only", () => {
    const fixable = makeCourse("FIX", 5, [1, 2], { type: "profile" });
    const pinned = makeCourse("PIN", 5, [3], { type: "profile" });
    const dep = makeCourse("DEP", 5, [2], { prereqs: ["FIX", "PIN"], type: "profile" });
    const gate = getSubmissionGate(
      runValidation([entry(fixable, 1), entry(pinned, 3), entry(dep, 2)], { minTotalEC: 0, maxTotalEC: 65 })
    );
    expect(gate.blocking).toEqual([]);
    expect(gate.acknowledge.map((a) => a.type)).toContain("prerequisite_ordering_unschedulable");
  });

  it("blockPrereqOrdering:false silences BOTH halves — TUM must not hear only the unactionable one", () => {
    const gate = getSubmissionGate(runValidation(unschedulablePlan(), { minTotalEC: 0, maxTotalEC: 65 }), {
      blockPrereqOrdering: false,
    });
    expect(gate.blocking.map((b) => b.type)).not.toContain("prerequisite_ordering");
    expect(gate.acknowledge.map((a) => a.type)).not.toContain("prerequisite_ordering_unschedulable");
  });

  it("fails safe on a hand-built result whose ordering rows carry no `remediable`", () => {
    // getSubmissionGate is exported and consumed over JSON (agentTools,
    // assembleContext), so an absent flag must block, never silently excuse.
    const gate = getSubmissionGate({
      findings: [
        {
          type: "prerequisite",
          severity: "warning",
          items: [{ code: "D", issues: ["P (must be scheduled earlier)"] }],
        },
      ],
      orderingViolations: [{ code: "D", issues: ["P (must be scheduled earlier)"] }],
    });
    expect(gate.blocking.map((b) => b.type)).toContain("prerequisite_ordering");
  });

  it("buildFixPrompt asks the coach to re-sequence only what it can actually move", () => {
    const v = runValidation(unschedulablePlan(), { minTotalEC: 0, maxTotalEC: 65 });
    expect(buildFixPrompt(v) || "").not.toMatch(/Fix prerequisite ordering/);
  });
});
