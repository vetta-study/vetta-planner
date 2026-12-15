// Pacing-risk tiering for the advisor cohort view (docs/archive/advisor-recovery-workflow-plan.md).
// Pure functions — no DB access, same discipline as atRiskFlags.js. Every
// component cites the tenant's own rule (label/category/ruleRef), never a
// hardcoded English name, so an advisor can point at the regulation.
//
// Deliberately NOT a weighted score or ML model (plan §2/D3) — each tier is
// an explicit boolean combination of named components, so "why is this
// student at_risk" always has a one-sentence, defensible answer.

import { allowedPeriods, scaledDeadlinePeriod } from "../../src/lib/planStructure.js";
import {
  categoryEcTotal,
  gateTotalEcOf,
  getSubmissionGate,
  isEligibleForStudent,
  runValidation,
} from "../../src/lib/validation.js";

export const RISK_TIERS = Object.freeze({ OK: "ok", WATCH: "watch", AT_RISK: "at_risk" });

// getSubmissionGate's blockingTypes is a submit-time readiness gate — every
// "_low" type (total_ec_low, category_low, column_low, column_total_low) just
// means "not finished yet", which is the normal state of any in-progress
// multi-period plan until its last period. Feeding those into a pacing tier
// unfiltered would mark every non-final-semester student at_risk permanently.
// The catch-up-rate and category-deficit components below are the
// fillability-aware replacements for that signal; only the types that
// indicate an ACTIVE problem (not "still has periods left to fill") count as
// a genuine blocking reason here.
const GENUINE_BLOCKING_TYPES = new Set([
  "total_ec_high",
  "ppd_high",
  "category_high",
  // column_high left out: since 2026-10-09 it never reaches gate.blocking
  // (over a column's max only warns — the surplus does not count).
  "column_deadline_missed",
  "prerequisite_ordering",
]);

function lastOccupiedPeriodOf(plan) {
  return (plan || []).reduce((max, entry) => Math.max(max, Number(entry?.assignedQ) || 0), 0);
}

/**
 * Required EC/period rate to still hit minTotalEC by the plan's own
 * periodCount, against the tenant's own overload threshold. `periodsRemaining
 * === 0` (plan already fills every period) reports the shortfall directly —
 * there is no "rate" left to compute, only whether the total already clears.
 */
export function computeCatchUpRate({ plan, rulesConfig, periodCount, completedCredits = [] }) {
  const totalEc = gateTotalEcOf(plan, rulesConfig, completedCredits, periodCount);
  const minTotalEC = Number(rulesConfig?.minTotalEC) || 0;
  const lastOccupied = lastOccupiedPeriodOf(plan);
  const periodsRemaining = Math.max(0, periodCount - lastOccupied);
  const deficit = Math.max(0, minTotalEC - totalEc);

  if (periodsRemaining === 0) {
    return { totalEc, minTotalEC, deficit, periodsRemaining, requiredRate: null, red: deficit > 0 };
  }
  const overloadEC = Number(rulesConfig?.quarterOverloadEC);
  const requiredRate = deficit / periodsRemaining;
  const red = Number.isFinite(overloadEC) && overloadEC > 0 ? requiredRate > overloadEC : false;
  return { totalEc, minTotalEC, deficit, periodsRemaining, requiredRate, red };
}

/**
 * Per-category-minimum deficit, weighted by fillability: is there any
 * eligible catalogue course in this category that still fits an unoccupied
 * period? An unfillable deficit (no such course exists) is strictly worse
 * than a large-but-fillable one — the plan cannot become compliant by adding
 * courses alone.
 */
export function computeCategoryDeficits({
  plan,
  rulesConfig,
  allCourses = [],
  track = null,
  profile = null,
  periodCount,
  completedCredits = [],
  // The plan owner's intake offset, always passed in from the hydrate step —
  // never module state (this runs per-request in a warm serverless instance).
  offset = 0,
}) {
  const mins = Array.isArray(rulesConfig?.categoryMinimums) ? rulesConfig.categoryMinimums : [];
  const lastOccupied = lastOccupiedPeriodOf(plan);

  return mins.map((m) => {
    const have = categoryEcTotal(plan, m.category, completedCredits, periodCount);
    const deficit = Math.max(0, (Number(m.min) || 0) - have);
    if (deficit <= 0) {
      return { category: m.category, label: m.label || m.category, deficit: 0, fillable: true };
    }
    const fillable = allCourses.some((c) => {
      if (c.category !== m.category) return false;
      if (!isEligibleForStudent(c, { trackCode: track, profileCode: profile })) return false;
      return allowedPeriods(c, periodCount, undefined, offset).some((p) => p > lastOccupied);
    });
    return { category: m.category, label: m.label || m.category, deficit, fillable };
  });
}

/**
 * Early warning for FPSO §38(2)-style early-column deadlines (validation.js's
 * `column_deadline_missed`), one period BEFORE it would actually fire —
 * runValidation/getSubmissionGate already catch the miss itself as a
 * blocking finding; this only flags "coming up within one period" so the
 * advisor sees it as `watch` before it becomes `at_risk`. Deliberately a
 * coarser check than the full pillar-column-placement logic in
 * validation.js (that logic isn't exported) — it flags proximity only, and
 * is only ever a tie-breaker into `watch`, never into `at_risk` (the actual
 * miss already reaches `at_risk` via blockingGate).
 */
export function computeDeadlineProximity({ rulesConfig, plan, periodCount }) {
  const deadlinePeriod = scaledDeadlinePeriod(
    rulesConfig,
    rulesConfig?.moduleColumnDeadlineQuarter ?? null,
    periodCount
  );
  if (deadlinePeriod == null) return { deadlinePeriod: null, near: false };
  const lastOccupied = lastOccupiedPeriodOf(plan);
  const near = lastOccupied < deadlinePeriod && deadlinePeriod - lastOccupied <= 1;
  return { deadlinePeriod, near };
}

/**
 * The full four-component tier for one student's plan. `completedCredits`/
 * `completedCodes` are optional — pass hydratePlanForAdvisor's SIS-derived
 * values when available, default (empty) when not (see atRiskFlags.js's
 * posture: absent data degrades the signal, never crashes it).
 *
 * @returns {{tier: "ok"|"watch"|"at_risk", reasons: Array<{code:string, detail:string, ruleRef?:string}>}}
 */
export function computePacingTier({
  plan,
  rulesConfig,
  allCourses = [],
  track = null,
  profile = null,
  periodCount = 4,
  completedCredits = [],
  completedCodes = new Set(),
  // The plan OWNER's intake offset, from the hydrate step — same contract as
  // computeCategoryDeficits above, and for the same reason: two of the six
  // GENUINE_BLOCKING_TYPES this counts are offset-sensitive
  // (`prerequisite_ordering` compares allowedPeriods of the two courses,
  // validation.js:240-241, and `column_deadline_missed` is placement-based).
  // Graded at offset 0, a February student's roster row could read at_risk on
  // an ordering that is legal for them, or ok on one that is not.
  offset = 0,
}) {
  const reasons = [];

  const validation = runValidation(plan, rulesConfig, completedCredits, completedCodes, periodCount, offset);
  const gate = getSubmissionGate(validation);
  const genuineBlocking = gate.blocking.filter((f) => GENUINE_BLOCKING_TYPES.has(f.type));
  if (genuineBlocking.length > 0) {
    reasons.push({
      code: "blocking_gate",
      detail: `${genuineBlocking.length} active blocking finding${genuineBlocking.length === 1 ? "" : "s"}`,
      ruleRef: genuineBlocking[0]?.type,
    });
  }

  const catchUp = computeCatchUpRate({ plan, rulesConfig, periodCount, completedCredits });
  if (catchUp.red) {
    reasons.push({
      code: "catch_up_rate",
      detail: `needs ${catchUp.requiredRate?.toFixed(1)} EC/period over the remaining ${catchUp.periodsRemaining} period(s) — above the ${rulesConfig?.quarterOverloadEC} EC/period ceiling`,
    });
  }

  const categoryDeficits = computeCategoryDeficits({
    plan,
    rulesConfig,
    allCourses,
    track,
    profile,
    periodCount,
    completedCredits,
    offset,
  });
  const unfillable = categoryDeficits.filter((d) => d.deficit > 0 && !d.fillable);
  const fillableButBehind = categoryDeficits.filter((d) => d.deficit > 0 && d.fillable);
  for (const d of unfillable) {
    reasons.push({
      code: "category_unfillable",
      detail: `${d.label}: ${d.deficit} EC short, no eligible course fits a remaining period`,
      ruleRef: d.category,
    });
  }

  const deadline = computeDeadlineProximity({ rulesConfig, plan, periodCount });

  let tier = RISK_TIERS.OK;
  if (genuineBlocking.length > 0 || catchUp.red || unfillable.length > 0) {
    tier = RISK_TIERS.AT_RISK;
  } else if (fillableButBehind.length > 0 || deadline.near) {
    tier = RISK_TIERS.WATCH;
    for (const d of fillableButBehind) {
      reasons.push({
        code: "category_behind",
        detail: `${d.label}: ${d.deficit} EC short, fillable but above target pace`,
        ruleRef: d.category,
      });
    }
    if (deadline.near) {
      reasons.push({
        code: "deadline_proximity",
        detail: `early-column deadline at period ${deadline.deadlinePeriod} is within one period`,
      });
    }
  }

  return { tier, reasons };
}

// ── Roster mode (plan §10) ──────────────────────────────────────────────────
// A tenant-configurable switch, never hardcoded — see
// docs/archive/advisor-recovery-workflow-plan.md §10. Takes the already-loaded
// candidate rows so this stays DB-free and unit-testable per mode without a
// live tenant; the caller (api/_lib/admin/recovery.js) decides which SQL to
// run based on the same mode string.
export const ROSTER_MODES = Object.freeze({ SUBMITTED: "submitted", ALL_PLANS: "all_plans", OPT_IN: "opt_in" });

export function resolveRosterMode(rulesConfig) {
  const mode = rulesConfig?.advisorRosterMode;
  return Object.values(ROSTER_MODES).includes(mode) ? mode : ROSTER_MODES.SUBMITTED;
}
