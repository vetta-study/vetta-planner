import { describe, expect, it } from "vitest";
import { solvePlan } from "./planSolver.js";
import { allowedPeriods } from "./planStructure.js";
import { runValidation } from "./validation.js";

function course(code, ec, quarters, extra) {
  return { code, name: code, ec, quarters, span: 1, type: "elective", category: "elective", prereqs: [], ...extra };
}
function entry(c, assignedQ, displayType) {
  return { course: c, assignedQ, displayType: displayType || "elective" };
}

// Applies a solver result to a plan, exactly as the client does when the
// student accepts every card. Every test that claims a plan ends up valid runs
// the real rules engine over THIS, not over the solver's own arithmetic.
function apply(plan, result, catalogue) {
  const removed = new Set(result.removes.map((r) => r.code));
  const moved = new Map(result.moves.map((m) => [m.code, m.to]));
  const byCode = new Map(catalogue.map((c) => [c.code, c]));
  return plan
    .filter((p) => !removed.has(p.course.code))
    .map((p) => (moved.has(p.course.code) ? { ...p, assignedQ: moved.get(p.course.code) } : p))
    .concat(result.adds.map((a) => entry(byCode.get(a.code), a.assignedQ)));
}

function totalEc(plan) {
  return plan.reduce((s, p) => s + (p.course.ec || 0), 0);
}

function blockingOf(plan, rulesConfig) {
  return runValidation(plan, rulesConfig, [], new Set())
    .findings.filter((f) => f.blocking && f.severity === "error")
    .map((f) => f.type);
}

// ── TUM-shaped fixture: the tenant whose rules actually bite ────────────────
// 120 EC over 4 semesters, six category minimums, a 124 EC hard ceiling. The
// interesting property: the minimums sum to 120 exactly, so over-filling any
// one bucket makes the whole plan unsatisfiable until something comes back out.
const TUM = {
  minTotalEC: 120,
  maxTotalEC: 120,
  maxTotalECHard: 124,
  maxTotalECAdvice: 122,
  quarterLabel: "Sem",
  quarterOverloadEC: 35,
  quarterUnderloadEC: 25,
  categoryMinimums: [
    { category: "mastermodule", label: "Master's modules", min: 60 },
    { category: "ergaenzungen", label: "Supplementary modules", min: 9 },
    { category: "hochschulpraktika", label: "Lab courses", min: 8 },
    { category: "forschungspraxis", label: "Research practice", min: 11, max: 11 },
    { category: "schluesselkompetenzen", label: "Key skills", min: 2 },
    { category: "thesis", label: "Thesis", min: 30, max: 30 },
  ],
};

const thesis = course("TH", 30, [4], { type: "core", category: "thesis" });
const research = course("FP", 11, [1, 2, 3], { category: "forschungspraxis" });

function pool(prefix, category, ec, count, quarters = [1, 2, 3, 4]) {
  return Array.from({ length: count }, (_, i) => course(`${prefix}${i}`, ec, quarters, { category }));
}
const masters = pool("MM", "mastermodule", 5, 30);
const supplementary = pool("ERG", "ergaenzungen", 3, 8);
const labs = pool("HP", "hochschulpraktika", 4, 8);
const keySkills = pool("SK", "schluesselkompetenzen", 2, 6);
const tumCatalogue = [thesis, research, ...masters, ...supplementary, ...labs, ...keySkills];

describe("solvePlan", () => {
  it("leaves an already-valid plan completely alone", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 12).map((c, i) => entry(c, (i % 3) + 1)),
      ...supplementary.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
      ...labs.slice(0, 2).map((c, i) => entry(c, (i % 3) + 1)),
      entry(keySkills[0], 1),
    ];
    expect(blockingOf(plan, TUM)).toEqual([]);

    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    expect(result).toMatchObject({ adds: [], removes: [], moves: [], feasible: true });
  });

  // The headline case: 70 EC of Master's modules against a 60 EC minimum
  // leaves 130 EC of mandatory minimums under a 124 EC ceiling. No amount of
  // adding fixes it — a Master's module has to come back out. The previous
  // repair only ever removed when the TOTAL was over the cap (it was not), so
  // it shipped a plan still carrying three category_low errors.
  it("frees up an over-subscribed bucket so the starved ones can be filled", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 14).map((c, i) => entry(c, (i % 3) + 1)),
    ];
    expect(blockingOf(plan, TUM)).toEqual(
      expect.arrayContaining(["total_ec_low", "category_low", "category_low", "category_low"])
    );

    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    expect(result.feasible).toBe(true);
    expect(result.removes.length).toBeGreaterThan(0);
    for (const r of result.removes) expect(r.code.startsWith("MM")).toBe(true);
    expect(blockingOf(apply(plan, result, tumCatalogue), TUM)).toEqual([]);
  });

  // 2026-10-04 TUM QA: a German student saw "removed to make room for a
  // required course". The English text is a preship bundle marker, so the
  // client cannot translate it — the solver has to emit German itself.
  it("writes its reasons in German for locale 'de', English otherwise", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 14).map((c, i) => entry(c, (i % 3) + 1)),
    ];
    const en = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    const de = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue, locale: "de" });
    const fr = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue, locale: "fr" });

    // Same decisions, only the wording differs.
    expect(de.removes.map((r) => r.code)).toEqual(en.removes.map((r) => r.code));
    expect(de.adds.map((a) => a.code)).toEqual(en.adds.map((a) => a.code));
    expect(en.removes.length).toBeGreaterThan(0);
    for (const r of en.removes) expect(r.reason).toBe("removed to make room for a required course");
    for (const r of de.removes) expect(r.reason).toBe("entfernt, um Platz für einen Pflichtkurs zu schaffen");
    for (const r of fr.removes) expect(r.reason).toBe("removed to make room for a required course");

    expect(en.adds.length).toBeGreaterThan(0);
    for (const a of en.adds) expect(a.reason).toMatch(/^covers the .+ requirement$/);
    for (const a of de.adds) expect(a.reason).toMatch(/^deckt die Anforderung .+ ab$/);
  });

  // The second reported case: everything satisfied except one bucket, 1 EC
  // short, with no total-EC headroom to pay for the course that would close
  // it. Only a swap works, and the old repair could not express one.
  it("swaps when a bucket is short and the total is already at the ceiling", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 12).map((c, i) => entry(c, (i % 3) + 1)),
      ...supplementary.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
      // 3 labs = 12 EC where 8 is the minimum, and no key skills at all. Total
      // is 122 — the advice ceiling — so a key-skills course cannot simply be
      // added on top.
      ...labs.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
    ];
    expect(blockingOf(plan, TUM)).toContain("category_low");

    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    expect(result.feasible).toBe(true);
    expect(result.adds.some((a) => a.code.startsWith("SK"))).toBe(true);
    expect(blockingOf(apply(plan, result, tumCatalogue), TUM)).toEqual([]);
  });

  // The advice ceiling is a wall, not a preference: the same 122 EC plan above
  // could be closed by simply adding the 2 EC key-skills course, which is legal
  // (124 <= maxTotalECHard) but advises the student straight into the hard cap.
  // The solver must find the swap that lands at or below maxTotalECAdvice
  // instead.
  it("never advises past the advice ceiling when a valid plan exists below it", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 12).map((c, i) => entry(c, (i % 3) + 1)),
      ...supplementary.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
      ...labs.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
    ];
    expect(totalEc(plan)).toBe(122);

    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    const solved = apply(plan, result, tumCatalogue);
    expect(blockingOf(solved, TUM)).toEqual([]);
    expect(totalEc(solved)).toBeLessThanOrEqual(TUM.maxTotalECAdvice);
  });

  // The ceiling binds what the ADVICE adds, not what the student built by
  // hand: a valid 124 EC plan is the student's own choice and must not be
  // trimmed back to 122 behind their back.
  it("leaves a hand-built plan above the advice ceiling alone", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      ...masters.slice(0, 12).map((c, i) => entry(c, (i % 3) + 1)),
      ...supplementary.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
      ...labs.slice(0, 3).map((c, i) => entry(c, (i % 3) + 1)),
      entry(keySkills[0], 1),
    ];
    expect(totalEc(plan)).toBe(124);
    expect(blockingOf(plan, TUM)).toEqual([]);

    // Moves are unconstrained here (pass 2 balances the term load either way);
    // what must not happen is the solver taking EC away to get back to 122.
    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    expect(result).toMatchObject({ adds: [], removes: [], feasible: true });
    expect(totalEc(apply(plan, result, tumCatalogue))).toBe(124);
  });

  // "All the modules landed in semester 1 and 2." The fix is to re-place them,
  // not to take any away — a move costs the student nothing.
  it("relieves an overloaded period with moves alone, never removals", () => {
    const plan = [
      entry(thesis, 4, "core"),
      entry(research, 3),
      // 12 Master's modules crammed into two semesters: 30 EC in Sem 1 and
      // 30 in Sem 2 is fine, but pile them all into Sem 1 and it is not.
      ...masters.slice(0, 12).map((c) => entry(c, 1)),
      ...supplementary.slice(0, 3).map((c) => entry(c, 2)),
      ...labs.slice(0, 2).map((c) => entry(c, 2)),
      entry(keySkills[0], 2),
    ];
    const before = runValidation(plan, TUM, [], new Set());
    expect(before.findings.some((f) => f.type === "workload_overload")).toBe(true);

    const result = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    expect(result.moves.length).toBeGreaterThan(0);
    expect(result.removes).toEqual([]);
    const after = runValidation(apply(plan, result, tumCatalogue), TUM, [], new Set());
    expect(after.findings.some((f) => f.type === "workload_overload")).toBe(false);
    for (const m of result.moves) {
      const planned = plan.find((p) => p.course.code === m.code);
      expect(planned.course.quarters).toContain(m.to);
      expect(m.from).toBe(planned.assignedQ);
    }
  });

  it("never removes a compulsory entry, the thesis, or a course another one depends on", () => {
    const rules = { minTotalEC: 10, maxTotalEC: 10, quarterLabel: "Q" };
    const core = course("CORE", 20, [1], { type: "core", category: "core" });
    const base = course("BASE", 20, [1]);
    // DEP is compulsory, so it can never leave — which in turn pins BASE, the
    // prerequisite it depends on. SPARE is the only thing that may go.
    const dependent = course("DEP", 20, [2], { type: "core", category: "core", prereqs: ["BASE"] });
    const spare = course("SPARE", 20, [3]);
    const plan = [entry(core, 1, "core"), entry(base, 1), entry(dependent, 2, "core"), entry(spare, 3)];

    const result = solvePlan({ plan, rulesConfig: rules, allCourses: [core, base, dependent, spare] });
    expect(result.removes.map((r) => r.code)).toEqual(["SPARE"]);
  });

  it("never adds a course the student is ineligible for or whose prerequisite is missing", () => {
    const rules = { minTotalEC: 30, maxTotalEC: 30, quarterLabel: "Q" };
    const wrongTrack = course("OTHER", 30, [1], { tracks: ["NOT_MINE"] });
    const needsPrereq = course("NEEDS", 30, [1], { prereqs: ["ABSENT"] });
    const fine = course("FINE", 30, [1]);

    const result = solvePlan({
      plan: [],
      rulesConfig: rules,
      allCourses: [wrongTrack, needsPrereq, fine],
      track: "MINE",
    });
    expect(result.adds.map((a) => a.code)).toEqual(["FINE"]);
  });

  it("keeps the model's own picks when they work, and reports the ones it had to drop", () => {
    const plan = [entry(thesis, 4, "core"), entry(research, 3)];
    const result = solvePlan({
      plan,
      rulesConfig: TUM,
      allCourses: tumCatalogue,
      seedAdds: [{ code: "MM0" }, { code: "MM1" }, { code: "NOT_A_COURSE" }],
    });
    expect(result.adds.map((a) => a.code)).toEqual(expect.arrayContaining(["MM0", "MM1"]));
    expect(result.adds.map((a) => a.code)).not.toContain("NOT_A_COURSE");
    expect(result.feasible).toBe(true);
  });

  it("reports infeasible rather than looping when the catalogue cannot satisfy the rules", () => {
    const rules = { minTotalEC: 120, maxTotalEC: 120, quarterLabel: "Q" };
    const result = solvePlan({ plan: [], rulesConfig: rules, allCourses: [course("ONLY", 5, [1])] });
    expect(result.feasible).toBe(false);
    expect(result.adds.map((a) => a.code)).toEqual(["ONLY"]);
  });

  it("respects a caller-supplied EC band over the tenant's own", () => {
    const rules = { minTotalEC: 60, maxTotalEC: 65, quarterLabel: "Q" };
    const catalogue = pool("E", "elective", 5, 20);
    const result = solvePlan({ plan: [], rulesConfig: rules, allCourses: catalogue, ecTarget: { min: 15, max: 20 } });
    const added = result.adds.reduce((sum, a) => sum + catalogue.find((c) => c.code === a.code).ec, 0);
    expect(added).toBeGreaterThanOrEqual(15);
    expect(added).toBeLessThanOrEqual(20);
  });
});

// Regression: the swap pass builds its candidate list against the plan WITH the
// donor still in it. Dropping the donor can strip a prerequisite out from under
// a candidate, and the swap would then add a course the student cannot take.
describe("solvePlan — swap prerequisite integrity", () => {
  it("will not swap in a course whose prerequisite is the very entry being dropped", () => {
    const rules = { minTotalEC: 20, maxTotalEC: 20, quarterLabel: "Q", quarterOverloadEC: 100 };
    const base = course("BASE", 10, [1]);
    // DEP is a better fit on paper (closes the deficit exactly) but only exists
    // if BASE stays. FILLER is the honest answer.
    const dependent = course("DEP", 20, [2], { prereqs: ["BASE"] });
    const filler = course("FILLER", 10, [2]);
    const plan = [entry(base, 1)];

    const result = solvePlan({ plan, rulesConfig: rules, allCourses: [base, dependent, filler] });
    const addedCodes = result.adds.map((a) => a.code);
    const removedCodes = result.removes.map((r) => r.code);
    if (addedCodes.includes("DEP")) expect(removedCodes).not.toContain("BASE");
    expect(result.feasible).toBe(true);
  });
});

// ── periodCount generalization (multi-semester-structure-plan.md §3/§4) ──────
// periodCount is new, optional and additive — every existing call (no
// periodCount field) must solve exactly as before. This section also proves
// what n > 4 actually unlocks: more periods for the same congruence rule to
// spread load across, via allowedPeriods (planStructure.js).
describe("solvePlan — periodCount generalization", () => {
  it("passing periodCount=4 explicitly is byte-identical to omitting it", () => {
    const plan = [entry(thesis, 4, "core"), entry(research, 3), ...masters.slice(0, 3).map((c, i) => entry(c, i + 1))];
    const withDefault = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue });
    const withExplicit4 = solvePlan({ plan, rulesConfig: TUM, allCourses: tumCatalogue, periodCount: 4 });
    expect(withExplicit4).toEqual(withDefault);
  });

  it("spreads an 'everywhere' catalogue across periods 5-8 when periodCount=8, using the congruence rule to reach them", () => {
    // 8 electives at 5 EC each, offered in every catalogue quarter ([1,2,3,4]);
    // allowedPeriods(course, 8) folds that out to 1..8 via the congruence rule,
    // so the solver can spread one course per period instead of stacking two.
    const catalogue = pool("E", "elective", 5, 8);
    const rules = { minTotalEC: 40, maxTotalEC: 40, quarterLabel: "Q", quarterOverloadEC: 5 };

    const at8 = solvePlan({ plan: [], rulesConfig: rules, allCourses: catalogue, periodCount: 8 });
    expect(at8.feasible).toBe(true);
    const applied8 = apply([], at8, catalogue);
    expect(applied8.some((p) => p.assignedQ > 4)).toBe(true);
    // Every period gets exactly one course — no two share a period.
    const perPeriod = new Map();
    for (const p of applied8) perPeriod.set(p.assignedQ, (perPeriod.get(p.assignedQ) || 0) + 1);
    expect(Math.max(...perPeriod.values())).toBe(1);
  });

  // The solver's own cost.overload now uses the SAME scaledWorkloadBand ceiling
  // runValidation displays (planSolver.js's costOf) — the asymmetry a prior
  // version of this test documented (solver reporting zero overload cost while
  // runValidation flagged workload_overload for the very same plan) is gone.
  it("solver overload cost agrees with runValidation's workload_overload finding at n === baseCount", () => {
    const catalogue = pool("E", "elective", 5, 8);
    const rules = { minTotalEC: 40, maxTotalEC: 40, quarterLabel: "Q", quarterOverloadEC: 5 };
    const result = solvePlan({ plan: [], rulesConfig: rules, allCourses: catalogue, periodCount: 4 });
    const applied = apply([], result, catalogue);
    const hasOverloadFinding = runValidation(applied, rules, [], new Set(), 4).findings.some(
      (f) => f.type === "workload_overload"
    );
    expect(hasOverloadFinding).toBe(result.cost.overload > 0);
  });

  // Owner decision 2026-08-22: a stretched plan has no per-semester target, so
  // runValidation is silent by design and the two deliberately DISAGREE. The
  // solver keeps the absolute unscaled ceiling — a guardrail against dumping
  // everything into one semester, not a pacing opinion — while the student
  // sees no warning either way.
  it("on a stretched plan the solver keeps the ABSOLUTE ceiling while validation stays silent", () => {
    // 30 EC in one period against an absolute ceiling of 5: the solver still
    // prices that as overload even though no finding is raised.
    const heavy = course("H1", 30, [1]);
    const rules = { minTotalEC: 0, maxTotalEC: 999, quarterLabel: "Q", quarterOverloadEC: 5 };
    const plan = [entry(heavy, 1)];
    const result = solvePlan({ plan, rulesConfig: rules, allCourses: [heavy], periodCount: 8 });
    expect(result.cost.overload).toBeGreaterThan(0);
    expect(runValidation(plan, rules, [], new Set(), 8).findings.some((f) => f.type === "workload_overload")).toBe(
      false
    );
    // The scaled band would have priced it at 5 * 4/8 = 2.5; the absolute one
    // is 5, so the two differ and the absolute one is what the solver used.
    expect(result.cost.overload).toBe(25);
  });

  it("a seeded add beyond Q4 is honoured when its congruence class is legal at that periodCount", () => {
    const catalogue = [course("E0", 5, [1])];
    const result = solvePlan({
      plan: [],
      rulesConfig: { minTotalEC: 5, maxTotalEC: 5, quarterLabel: "Q" },
      allCourses: catalogue,
      periodCount: 8,
      seedAdds: [{ code: "E0", assignedQ: 5 }],
    });
    expect(result.adds).toEqual([{ code: "E0", assignedQ: 5, reason: expect.any(String) }]);
  });

  it("y1Only still gates the total-EC bucket to 2 periods regardless of periodCount (semantics preserved)", () => {
    const catalogue = [course("Y1", 30, [1]), course("Y2", 30, [3])];
    const rules = { minTotalEC: 30, maxTotalEC: 60, quarterLabel: "Q", y1Only: true };
    const plan = [entry(course("Y2", 30, [3]), 3)]; // only in the un-counted range
    const result = solvePlan({ plan, rulesConfig: rules, allCourses: catalogue, periodCount: 8 });
    // Y2 alone never satisfies y1Only's Q1+Q2-only total, so the solver must
    // still add Y1 (a Q1/Q2-legal course) to close the gate.
    expect(result.adds.map((a) => a.code)).toContain("Y1");
  });
});

// ── Thesis-split (entry.spanOverride) — Finding 2 regression ─────────────────
// Same shape as validation.test.js's identically-named describe block:
// ecInQuarter (planSolver.js) reads course.span directly, and solveOnce's
// `entries` construction used to drop the entry's own spanOverride entirely
// (only `course` was carried through), so a split thesis's full EC landed on
// its single assignedQ and nothing on the second half — a phantom period
// overload the solver could not actually relieve (moving the same EC lump
// elsewhere doesn't reduce it), left standing on an already-valid plan.
describe("solvePlan — thesis-split (entry.spanOverride), Finding 2 regression", () => {
  it("a 30 EC thesis split via entry.spanOverride=2 across Sem 7-8 is seen as 15/15 (no overload), not 30/0", () => {
    const th = course("TH", 30, [3], { category: "thesis", type: "core" });
    const rules = {
      minTotalEC: 0,
      maxTotalEC: 999,
      quarterLabel: "Sem",
      quarterOverloadEC: 35, // scales to 17.5 at periodCount=8 (scaledWorkloadBand)
      categoryMinimums: [{ category: "thesis", label: "Thesis", min: 30, max: 30 }],
    };
    const plan = [{ ...entry(th, 7, "core"), spanOverride: 2 }];
    const result = solvePlan({ plan, rulesConfig: rules, allCourses: [th], periodCount: 8 });
    // Already valid either way (blocking===0: the category minimum reads
    // full course.ec regardless of span), so the solver proposes nothing in
    // either case — cost.overload is what actually differs pre/post-fix.
    expect(result).toMatchObject({ adds: [], removes: [], moves: [], feasible: true });
    expect(result.cost.overload).toBe(0);
  });
});

// ── The thesis is never a move candidate (v0.23.0.0) ────────────────────────
// The thesis is pinned to the last period its offering allows (product rule,
// 2026-08-22): PlanCard renders no move chips for it and suggestionVerifier
// rejects an AI move of it. The solver, which had only a REMOVAL guard
// (isRemovable), was still free to relocate it — and a solver-emitted thesis
// move is a package the verifier refuses on re-check, which agentHandler
// reports as repair_incomplete and answers with a 422, discarding the valid
// adds along with it. Two routes reached it: a seeded move replayed from the
// model's own suggestion, and Pass-2 overload relief (at n=8 the scaled band
// is ~17.5 EC, so a 30 EC thesis is permanently "overloaded" and the arithmetic
// always favours moving it somewhere lighter).
describe("solvePlan — the thesis is never moved", () => {
  const th = course("TH", 30, [4], { category: "thesis", type: "core" });
  const rules = {
    minTotalEC: 0,
    maxTotalEC: 999,
    quarterLabel: "Sem",
    quarterOverloadEC: 35,
    categoryMinimums: [{ category: "thesis", label: "Thesis", min: 30, max: 30 }],
  };

  it("ignores a seeded move of the thesis, even to a congruent period", () => {
    // Sem 4 IS congruent for quarters:[4] on an 8-semester plan, so this move
    // passes every check except the pin — it is exactly the move the model
    // hallucinates and the verifier rejects.
    const plan = [entry(th, 8, "core")];
    const result = solvePlan({
      plan,
      rulesConfig: rules,
      allCourses: [th],
      periodCount: 8,
      seedMoves: [{ code: "TH", to: 4 }],
    });
    expect(result.moves).toEqual([]);
  });

  it("does not relocate the thesis to relieve an overloaded final period", () => {
    // Sem 8 holds 30 + 5 = 35 EC against a scaled ceiling of ~17.5, so Pass-2
    // has a standing reason to move something out of it. It may move the
    // elective; it must never move the thesis.
    const filler = course("EL1", 5, [1, 2, 3, 4]);
    const plan = [entry(th, 8, "core"), entry(filler, 8)];
    const result = solvePlan({
      plan,
      rulesConfig: rules,
      allCourses: [th, filler],
      periodCount: 8,
    });
    expect(result.moves.map((m) => m.code)).not.toContain("TH");
  });
});

describe("solver placement with an intake offset", () => {
  // A September-only course: calendar slot 1. An autumn student reaches it in
  // their column 1; a spring student (offset 2) not until their column 3.
  const sepOnly = course("SEP1", 5, [1]);

  it("never places a course in a column the student's intake does not reach", () => {
    expect(allowedPeriods(sepOnly, 4, undefined, 0)).toEqual([1]);
    expect(allowedPeriods(sepOnly, 4, undefined, 2)).toEqual([3]);
  });

  it("puts the solver's own add in the student's column, not the catalogue slot", () => {
    const rules = { minTotalEC: 5, maxTotalEC: 10, maxTotalECHard: 10 };
    const autumn = solvePlan({ plan: [], rulesConfig: rules, allCourses: [sepOnly] });
    const spring = solvePlan({ plan: [], rulesConfig: rules, allCourses: [sepOnly], offset: 2 });
    expect(autumn.adds.map((a) => a.assignedQ)).toEqual([1]);
    expect(spring.adds.map((a) => a.assignedQ)).toEqual([3]);
  });
});
