// Recovery-plan artefact for the advisor cohort view
// (docs/archive/advisor-recovery-workflow-plan.md §3). Wraps solvePlan — no
// LLM, no new heuristics — so the advisor sees the SAME deterministic
// constraint solver that already backs the student-facing AI "fix this"
// flow, just addressed at a track record instead of a chat turn.
//
// Deliberately layered under src/lib (not api/_lib): this module only knows
// about plan/rules/course data, never about DB rows, tenants, or auth — the
// caller (api/_lib/admin/recovery.js) hydrates a specific student's plan via
// hydratePlanForAdvisor first and passes the plain values in.

import { solvePlan } from "./planSolver.js";
import { getSubmissionGate, runValidation } from "./validation.js";

function gateSummary(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset = 0) {
  const validation = runValidation(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset);
  const gate = getSubmissionGate(validation);
  return { status: gate.status, blockingCount: gate.blocking.length, blockingTypes: gate.blocking.map((f) => f.type) };
}

function applyChanges(plan, adds, removes, moves, allCourses) {
  const removedCodes = new Set(removes.map((r) => r.code));
  const movedByCode = new Map(moves.map((m) => [m.code, m.to]));
  const kept = plan
    .filter((e) => !removedCodes.has(e.course?.code))
    .map((e) => (movedByCode.has(e.course?.code) ? { ...e, assignedQ: movedByCode.get(e.course.code) } : e));
  const byCode = new Map(allCourses.map((c) => [c.code, c]));
  const added = adds
    .map((a) => {
      const course = byCode.get(a.code);
      return course ? { course, assignedQ: a.assignedQ } : null;
    })
    .filter(Boolean);
  return [...kept, ...added];
}

/**
 * Runs the solver against one student's hydrated plan and reports the
 * concrete change set plus a before/after submission-gate summary, so the
 * advisor sees both "what to change" and "does it actually fix it".
 *
 * @param {object} params
 * @param {Array}  params.plan            hydratePlanForAdvisor's `plan` (entries with `.course`/`.assignedQ`)
 * @param {object} params.rulesConfig
 * @param {Array}  params.allCourses
 * @param {string} [params.track]
 * @param {string} [params.profile]
 * @param {Array}  [params.completedCredits]
 * @param {Set}    [params.completedCodes]
 * @param {number} [params.periodCount=4]
 * @param {number} [params.offset=0] the PLAN OWNER's intake offset (0 = autumn)
 * @returns {{
 *   feasible: boolean,
 *   changes: { adds: object[], removes: object[], moves: object[] },
 *   before: { status: string, blockingCount: number, blockingTypes: string[] },
 *   after: { status: string, blockingCount: number, blockingTypes: string[] },
 * }}
 */
export function buildRecoveryPlan({
  plan = [],
  rulesConfig = {},
  allCourses = [],
  track = null,
  profile = null,
  completedCredits = [],
  completedCodes = new Set(),
  periodCount = 4,
  // The PLAN OWNER's intake offset, from the hydrate step — never the
  // advisor's. Without it this whole module solved and graded a February
  // student's plan in a September student's column numbering: it proposed
  // moves to columns illegal for that student, and reported before/after
  // gate statuses that did not match what the student saw on their own
  // screen. api/_lib/suggestionVerifier.js has always passed it to the same
  // solver; this path was simply missed.
  //
  // Defaults to 0, which is exactly today's arithmetic, so every tenant
  // without featureFlags.intakeChoice is byte-identical.
  offset = 0,
}) {
  const before = gateSummary(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset);

  const solved = solvePlan({
    plan,
    rulesConfig,
    allCourses,
    track,
    profile,
    completedCredits,
    completedCodes,
    periodCount,
    offset,
  });

  const noChanges = solved.adds.length === 0 && solved.removes.length === 0 && solved.moves.length === 0;
  const after = noChanges
    ? before
    : gateSummary(
        applyChanges(plan, solved.adds, solved.removes, solved.moves, allCourses),
        rulesConfig,
        completedCredits,
        completedCodes,
        periodCount,
        offset
      );

  return {
    feasible: solved.feasible,
    changes: { adds: solved.adds, removes: solved.removes, moves: solved.moves },
    before,
    after,
  };
}
