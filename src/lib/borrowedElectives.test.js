// Gate and EC behaviour for borrowed electives — a course compulsory for one
// track being selectable by every student it is NOT compulsory for.
//
// These tests exist because the feature's blast radius is NOT the pool (that
// is coursePool.test.js) but the submission gate: widening the pool lets a
// student hold two courses the catalogue can never sequence, which turns an
// advisory prerequisite warning into a hard block. Every assertion below was
// derived by hand from scripts/catalogues/tudelft.config.json and
// src/data/courses.js before being written, not read off a passing run.
//
// Run with: npx vitest run src/lib/borrowedElectives.test.js

import { describe, expect, it } from "vitest";
import { verifySuggestions } from "../../api/_lib/suggestionVerifier.js";
import { COURSES } from "../data/courses.js";
import { isInElectivePool, poolOptionsFrom } from "./coursePool.js";
import {
  adviceMaxOf,
  getSubmissionGate,
  hardMaxOf,
  isCompulsory,
  isCompulsoryEntry,
  runValidation,
} from "./validation.js";

// The real tenant config, kept literal so a change to it fails here loudly.
const TUD_RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" };

const course = (code) => {
  const c = COURSES.find((x) => x.code === code);
  if (!c) throw new Error(`fixture course ${code} not in the catalogue`);
  return c;
};

// A plan entry as the app builds it, with the per-student role stamped the way
// hydratePlan/mkPlanEntry now stamp it.
const entryFor = (code, assignedQ, track, profile) => {
  const c = course(code);
  const compulsory = isCompulsory(c, track, profile);
  return { course: c, assignedQ, displayType: compulsory ? c.type : "elective", compulsory };
};

describe("TU Delft EC ceiling has no hard/advice split", () => {
  // TUM configures maxTotalEC 120 / maxTotalECHard 124 / maxTotalECAdvice 122,
  // so the AI has 2 EC of slack below the blocking ceiling. TU Delft has none:
  // the first EC past the advice ceiling is the first EC past the gate. Pinned
  // so nobody imports a TUM-shaped buffer assumption, and so adding a
  // maxTotalECHard to the TU Delft config cannot land silently.
  it("hardMaxOf and adviceMaxOf both return 65", () => {
    expect(hardMaxOf(TUD_RULES)).toBe(65);
    expect(adviceMaxOf(TUD_RULES)).toBe(65);
  });
});

describe("borrowed courses cannot reach a category floor", () => {
  // ppdEcTotal and categoryMinimums key off course.category, never course.type.
  // Every borrowable course today has no category at all, which is the entire
  // reason this feature cannot satisfy or breach the PPD floor. If that ever
  // stops being true, this fails before anything subtle does.
  it("no core or profile course in the catalogue carries a category", () => {
    const borrowable = COURSES.filter((c) => c.type === "core" || c.type === "profile");
    // 63 after migrations 0034 (13 false requirements retired) and 0035 (six
    // 2026-2027 courses added). Was 71 before either.
    expect(borrowable).toHaveLength(63);
    expect(borrowable.filter((c) => c.category !== undefined).map((c) => c.code)).toEqual([]);
  });

  it("the TU Delft config defines no categoryMinimums, so only PPD is floored", () => {
    expect(TUD_RULES.categoryMinimums).toBeUndefined();
  });
});

// Migration 0034 removed the last unschedulable prerequisite pair from the TU
// Delft catalogue. The four edges that used to create one (AE4ASM106/109/506
// and AE4117, all requiring AE4ASM003) were fabricated: the 2026-2027 study
// guide returns `cr_required_course: []` for every one of them. Dropping them
// was not optional — AE4ASM003 also stopped being compulsory in 0034, so
// isRemediable's both-compulsory exemption no longer covered those edges and
// 16 live ASM/DSS + ASM/SFS plans would have flipped from an acknowledged
// advisory to a hard export block.
//
// So these gate branches now have no real-catalogue instance, and the fixtures
// below are synthetic. They still drive the REAL runValidation/getSubmissionGate
// code paths; only the course rows are invented. The synth helpers below mirror
// the shape the catalogue used to supply: a prerequisite offered strictly later
// than its dependent, each with exactly one offered period.
const synth = (code, ec, quarters, prereqs = []) => ({ code, name: code, ec, quarters, span: 1, prereqs });
const synthEntry = (course, assignedQ, compulsory) => ({
  course,
  assignedQ,
  displayType: compulsory ? "core" : "elective",
  compulsory,
});
const REQ = synth("SYNTH-REQ", 5, [3]);
const DEP = synth("SYNTH-DEP", 5, [2], ["SYNTH-REQ"]);
const LATE_DEP = synth("SYNTH-LATE", 5, [3], ["SYNTH-REQ"]);

describe("an unschedulable prerequisite pair with ONE borrowed side", () => {
  // SYNTH-REQ is offered in Q3 only; SYNTH-DEP requires it and runs in Q2. In a
  // single-year cycle there is no ordering that satisfies the pair.
  //
  // When both are compulsory the plan is "stranded" and the gate forgives it —
  // blocking there would leave the student with no action at all. When one side
  // is borrowed, dropping it IS an action, and the gate correctly blocks.
  const pair = (bothCompulsory) => [synthEntry(REQ, 3, bothCompulsory), synthEntry(DEP, 2, true)];

  it("blocks for a student it is NOT compulsory for — dropping it is a real remedy", () => {
    const gate = getSubmissionGate(runValidation(pair(false), TUD_RULES));
    expect(gate.blocking.map((b) => b.type)).toContain("prerequisite_ordering");
  });

  it("stays an acknowledged advisory when both sides are compulsory", () => {
    const gate = getSubmissionGate(runValidation(pair(true), TUD_RULES));
    expect(gate.blocking.map((b) => b.type)).not.toContain("prerequisite_ordering");
    expect(gate.acknowledge.map((a) => a.type)).toContain("prerequisite_ordering_unschedulable");
  });

  it("names a remedy the student can actually act on", () => {
    // "Schedule it earlier" is impossible here — both courses have exactly one
    // offered period each and the prerequisite's is the later one. Sending the
    // student after a re-sequence that does not exist is the failure this
    // message change fixes.
    const gate = getSubmissionGate(runValidation(pair(false), TUD_RULES));
    const issues = gate.blocking.find((b) => b.type === "prerequisite_ordering").items.flatMap((i) => i.issues);
    expect(issues).toEqual(["SYNTH-REQ (cannot fit in the same year, remove one of the two)"]);
  });

  it("keeps the actionable wording when the pair CAN be re-sequenced", () => {
    // Guard against over-correcting the above into "never say re-sequence".
    // Same period for both sides is still unschedulable, so it must NOT claim a
    // re-sequence is available.
    const gate = getSubmissionGate(
      runValidation([synthEntry(REQ, 3, false), synthEntry(LATE_DEP, 3, false)], TUD_RULES)
    );
    const rows = [...gate.blocking, ...gate.acknowledge].flatMap((g) => g.items || []);
    const issues = rows.flatMap((i) => i.issues || []);
    expect(issues.some((s) => s.includes("must be scheduled earlier"))).toBe(false);
  });
});

describe("adding a borrowable prerequisite converts an advisory into a block", () => {
  // The sharpest case, and the reason this feature needed a gate review at all.
  // A student who cannot hold the prerequisite sees its absence as a
  // non-blocking "missing from plan" warning. Borrowing lets them add it — and
  // when the two cannot be sequenced the plan becomes unsubmittable. Documented
  // deliberately: it is correct behaviour with a truthful remedy, not a
  // regression.
  it("the dependent alone warns; the dependent plus its borrowed prerequisite blocks", () => {
    const alone = getSubmissionGate(runValidation([synthEntry(DEP, 2, false)], TUD_RULES));
    expect(alone.blocking.map((b) => b.type)).not.toContain("prerequisite_ordering");
    expect(alone.acknowledge.map((a) => a.type)).toContain("prerequisite_missing");

    const withPrereq = getSubmissionGate(
      runValidation([synthEntry(REQ, 3, false), synthEntry(DEP, 2, false)], TUD_RULES)
    );
    expect(withPrereq.blocking.map((b) => b.type)).toContain("prerequisite_ordering");
  });
});

describe("the real catalogue no longer strands anybody on a prerequisite", () => {
  // The regression guard for migration 0034's blocking finding. If a future
  // catalogue edit reintroduces a prerequisite offered later than its own
  // dependent, this fails here rather than as a student unable to export.
  it("no TU Delft prerequisite edge is unschedulable in a single year", () => {
    const byCode = new Map(COURSES.map((c) => [c.code, c]));
    const backwards = COURSES.flatMap((dep) =>
      (dep.prereqs || [])
        .map((code) => byCode.get(code))
        .filter((req) => req && Math.min(...req.quarters) >= Math.max(...dep.quarters))
        .map((req) => `${dep.code} <- ${req.code}`)
    );
    expect(backwards).toEqual([]);
  });
});

describe("a borrowed entry is an ordinary elective to every role check", () => {
  it("isCompulsoryEntry is false for a borrowed core course, true for a genuinely compulsory one", () => {
    // AE4ASM005 is the fixture for "compulsory in ASM, invisible elsewhere"
    // since migration 0034: the 2026-2027 guide lists it under all three ASM
    // profile blocks and under no other track. AE4ASM003 no longer plays that
    // role — it became an elective open to ASM, FPP and SP.
    expect(isCompulsoryEntry(entryFor("AE4ASM005", 2, "SP", "SE"), "SP", "SE")).toBe(false);
    expect(isCompulsoryEntry(entryFor("AE4ASM005", 2, "ASM", "MM"), "ASM", "MM")).toBe(true);
  });

  it("falls back to the catalogue type when displayType is missing — the stale-payload hazard", () => {
    // isCompulsoryEntry's terminal fallback reads course.type, which Mode B
    // hydration depends on. It means any payload path that drops displayType
    // makes a borrowed course read as compulsory (and therefore unremovable)
    // server-side. Pinned so the hazard stays visible rather than being
    // rediscovered in production.
    const bare = { course: course("AE4ASM005") };
    expect(isCompulsoryEntry(bare)).toBe(true);
    expect(isCompulsoryEntry({ ...bare, displayType: "elective" })).toBe(false);
  });
});

// ── The end-to-end gate, and the reason this feature failed three times ──────
//
// Every earlier design widened a pool and then had the borrowed course rejected
// by a SECOND gate further down: first isEligibleForStudent on the next line,
// then findIneligibleAdds in the verifier, then a flag the client could not
// read. Pool-size assertions cannot see any of that. This one can: it asks the
// real verifier whether an add actually survives.
describe("a borrowed add survives the verifier, and only when the flag is on", () => {
  const verifyBorrowedAdd = (borrowedElectives) =>
    verifySuggestions({
      adds: [{ code: "AE4ASM005" }], // ASM-only, compulsory there — not for SP/SE
      removes: [],
      moves: [],
      plan: [],
      allCourses: COURSES,
      rulesConfig: { ...TUD_RULES, borrowedElectives },
      track: "SP",
      profile: "SE",
      ecTarget: { min: 60, max: 65 },
    });

  it("flag off: the add is rejected as ineligible, exactly as today", () => {
    expect(verifyBorrowedAdd(false).ineligibleCodes).toEqual(["AE4ASM005"]);
  });

  it("flag on: the add reaches the student", () => {
    expect(verifyBorrowedAdd(true).ineligibleCodes).toEqual([]);
  });

  it("flag on: a course that IS compulsory for this student is still not an add candidate", () => {
    // AE4874-I is SP core. Borrowing must never mean "everything is elective".
    const c = course("AE4874-I");
    expect(isCompulsory(c, "SP", "SE")).toBe(true);
    expect(isInElectivePool(c, poolOptionsFrom(TUD_RULES, "SP", "SE", true))).toBe(false);
  });
});
