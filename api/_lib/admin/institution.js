// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Institutional analytics — the questions a UNIVERSITY asks, as opposed to the
// product/ops questions api/_lib/adminStats.js answers.
//
// The planner holds something no Student Information System has: FORWARD-LOOKING
// intent. TUMonline knows who registered last semester; plan_courses knows what
// the cohort intends to take in semester 3, eighteen months before registration
// opens. Everything in this module is built on that asymmetry:
//
//   getDemandForecast    → how many students plan each module, per programme term
//                          (capacity planning, room booking, lecturer load)
//   getCategoryCoverage  → cohort attainment vs. each SPO/FPSO category minimum
//                          (which regulation students actually struggle with)
//   getModuleColumnBalance → demand vs. catalogue supply per elective column
//                          (structural bottlenecks the curriculum committee owns)
//   getCatalogueHealth   → dead catalogue weight + data-completeness score
//                          (a concrete to-do list the department can act on)
//   getCohortProgress    → distribution of total planned EC vs. degree total
//                          (time-to-degree risk, in aggregate)
//   getAdvisingImpact    → deflected advising interactions, converted to hours
//                          (the ROI line an institution needs to justify spend)
//   getElectiveAbandonment → modules students add to a plan and later take out
//                          (the ones that look right in the catalogue and wrong
//                           once a student tries to fit them)
//
// Design rules, deliberately different from adminStats.js:
//   * CONFIG-DRIVEN, NOT SLUG-DRIVEN. Every shape is derived from the tenant's
//     rules_config (categoryMinimums, moduleColumns, minTotalEC). A tenant with
//     no moduleColumns configured gets `null` for that block and the UI simply
//     does not render it — no `slug === "tum"` anywhere in this file.
//   * ACTIVE VARIANT ONLY. Joins use `pc.variant = p.active_variant` so a
//     student who switched to Plan B is counted on the plan they actually mean,
//     matching api/_lib/coordinatorStats.js rather than hardcoding 'A'.
//   * TENANT-SCOPED ON EVERY READ, per the schema.js contract.
//
// SPLIT (2026-09-24 cleanup pass, §3b): this file was 1325 lines and has been
// divided by panel group into institutionDemand.js (demand forecast + CSV),
// institutionColumns.js (module-column balance/correlations),
// institutionTracks.js (track/profile correlations) and
// institutionCatalogue.js (catalogue health, advising ROI, structure
// distribution, elective abandonment). This file keeps the pure per-plan
// summarise* functions and getInstitutionStats (which composes all four), and
// re-exports every name it used to export directly so every existing importer
// (api/_lib/adminTools.js, api/_lib/admin/reports.js, institution.test.js)
// keeps working unmodified.

import { sql } from "drizzle-orm";
import { appliesToTrack } from "../../../src/lib/scopeRules.js";
import {
  getAdvisingImpact,
  getCatalogueHealth,
  getElectiveAbandonment,
  getStructureDistribution,
} from "./institutionCatalogue.js";
import {
  getColumnTermLoad,
  getDominantColumnElectivePicks,
  getModuleAffinity,
  getModuleColumnBalance,
  getModuleColumnCooccurrence,
} from "./institutionColumns.js";
import { demandToCsv, getDemandForecast, getElectiveDemandSummary } from "./institutionDemand.js";
import {
  getElectivePairsByTrackProfile,
  getElectiveUptakeByTrack,
  getPpdAdherenceByTrackProfile,
  getTermLoadByTrackProfile,
  getTrackProfileElectiveMatrix,
} from "./institutionTracks.js";
import { currentPlansCte, isCompleteTotal, MIN_COHORT_K, num, round1, safe, toRows } from "./shared.js";

const EMPTY_PLAN_CATEGORY = "__empty_plan__";

/**
 * Per-plan EC totals broken down by catalogue category. Returned raw (one row
 * per plan × category) because BOTH getCategoryCoverage and getCohortProgress
 * are derived from it — one scan, two answers.
 *
 * ONE plan per student (currentPlansCte): before 2026-09-29 this read every
 * row of `plans`, so a student with three plans counted three times in
 * "Complete" (prod TU Delft: 174 plans for 66 students). Custom courses count
 * via custom_ec, as they do in the student's own EC total; credits already
 * completed are not stored on the plan and are therefore not included.
 */
export async function getPerPlanCategoryEc(db, tenantId) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)}
    SELECT
      p.id AS plan_id,
      p.track_code AS track_code,
      CASE
        WHEN pc.course_code IS NULL THEN '__empty_plan__'
        ELSE coalesce(c.category, 'uncategorised')
      END AS category,
      coalesce(sum(coalesce(c.ec, pc.custom_ec)), 0) AS ec_sum
    FROM current_plans p
    LEFT JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
    LEFT JOIN courses c       ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    GROUP BY 1, 2, 3
  `);
  return toRows(res).map((r) => ({
    planId: r.plan_id,
    // Read only by summariseCategoryCoverage, for track-scoped rules (IDE spec S4.1).
    trackCode: r.track_code ?? null,
    category: r.category,
    ec: num(r.ec_sum),
  }));
}

function median(sorted) {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Cohort attainment against each configured category minimum.
 *
 * Answers the regulation question directly: "of the students planning right
 * now, what share would satisfy §35(2) Key Skills?" — a number the examination
 * board has never had before the fact.
 *
 * A rule scoped to tracks (`tracks`, IDE spec S4.1) is measured against the
 * plans on those tracks only, so its row carries its own `planCount` and its
 * `tracks`; rows are one per rule, so two rules on one category (IDE's two
 * `theme_spd` minimums) stay two rows. Rules without `tracks` are unchanged.
 *
 * @param {Array<{planId: string, trackCode?: string|null, category: string, ec: number}>} perPlan
 * @param {Array<{category: string, label?: string, min?: number, max?: number, tracks?: string[]}>} categoryMinimums
 */
export function summariseCategoryCoverage(perPlan, categoryMinimums) {
  const planIds = new Set(perPlan.map((r) => r.planId));
  const planCount = planIds.size;
  if (!Array.isArray(categoryMinimums) || categoryMinimums.length === 0) return null;

  // planId → category → ec
  const byPlan = new Map();
  const trackOf = new Map();
  for (const r of perPlan) {
    if (!byPlan.has(r.planId)) byPlan.set(r.planId, new Map());
    if (r.trackCode !== undefined) trackOf.set(r.planId, r.trackCode);
    if (r.category === EMPTY_PLAN_CATEGORY) continue;
    byPlan.get(r.planId).set(r.category, r.ec);
  }

  const categories = categoryMinimums.map((rule) => {
    // A plan that has zero EC in a category still counts as a plan that fails
    // the minimum — iterate plans, not rows, or the average silently only
    // averages the students who already engaged with that category.
    const scoped = Array.isArray(rule.tracks) && rule.tracks.length > 0;
    const plans = scoped
      ? [...byPlan.entries()].filter(([planId]) => appliesToTrack(rule, trackOf.get(planId))).map(([, m]) => m)
      : [...byPlan.values()];
    const rulePlanCount = scoped ? plans.length : planCount;
    const values = plans.map((m) => m.get(rule.category) || 0);
    const sorted = [...values].sort((a, b) => a - b);
    const meeting = rule.min == null ? null : values.filter((v) => v >= rule.min).length;
    const overMax = rule.max == null ? null : values.filter((v) => v > rule.max).length;
    return {
      category: rule.category,
      label: rule.label || rule.category,
      min: rule.min ?? null,
      max: rule.max ?? null,
      avgEc: values.length ? round1(values.reduce((a, b) => a + b, 0) / values.length) : 0,
      medianEc: median(sorted),
      planCount: rulePlanCount,
      meetingMin: meeting,
      pctMeetingMin: meeting == null || rulePlanCount === 0 ? null : Math.round((meeting / rulePlanCount) * 100),
      overMax,
      ...(scoped ? { tracks: rule.tracks } : {}),
    };
  });

  // Categories present in plans but absent from the rules — a catalogue/config
  // drift signal worth surfacing rather than silently dropping.
  const ruleCategories = new Set(categoryMinimums.map((r) => r.category));
  const unmapped = [...new Set(perPlan.map((r) => r.category))].filter(
    (category) => category !== EMPTY_PLAN_CATEGORY && !ruleCategories.has(category)
  );

  return { planCount, categories, unmappedCategories: unmapped };
}

/**
 * Total planned EC per plan vs. the degree total, as a distribution.
 *
 * @param {Array<{planId: string, category: string, ec: number}>} perPlan
 * @param {{minTotalEC?: number, maxTotalEC?: number}} rules
 */
export function summariseCohortProgress(perPlan, rules = {}) {
  const totals = new Map();
  for (const r of perPlan) totals.set(r.planId, (totals.get(r.planId) || 0) + r.ec);
  const values = [...totals.values()];
  const planCount = values.length;
  const target = rules.minTotalEC ?? null;

  const sorted = [...values].sort((a, b) => a - b);
  // "Complete" means at least the minimum AND not over the tenant's actual
  // submission ceiling. Ceiling is hardMaxOf(rules), not rules.maxTotalEC
  // directly — TUM pairs a soft maxTotalEC(120) with a separate hard cap
  // maxTotalECHard(124), and a 121-124 EC plan is validly submittable per
  // src/lib/validation.js; counting it "incomplete" here would diverge from
  // what the student's own gate actually allows. hardMaxOf falls back to
  // maxTotalEC when no hard cap is configured (e.g. TU Delft), so this is a
  // strict generalisation of the plain-maxTotalEC check, not a behavior
  // change for tenants without a hard cap.
  const complete = target == null ? null : values.filter((v) => isCompleteTotal(v, rules)).length;

  // Fixed 20-EC buckets up to the degree total, plus an "over" bucket. Fixed
  // (not data-derived) so the histogram shape is comparable term over term.
  // Each bucket's upper edge is clamped to `cap` so the last regular bucket
  // and the overflow bucket never overlap when cap isn't a multiple of 20
  // (e.g. TU Delft's 65) — otherwise a plan at, say, 70 EC gets counted twice.
  const cap = rules.maxTotalEC ?? target ?? 120;
  const bucketSize = 20;
  const buckets = [];
  for (let lo = 0; lo < cap; lo += bucketSize) {
    const hi = Math.min(lo + bucketSize, cap);
    buckets.push({
      label: `${lo}–${hi}`,
      lo,
      hi,
      count: values.filter((v) => v >= lo && v < hi).length,
    });
  }
  buckets.push({
    label: `${cap}+`,
    lo: cap,
    hi: null,
    count: values.filter((v) => v >= cap).length,
  });

  return {
    planCount,
    target,
    avgEc: planCount ? round1(values.reduce((a, b) => a + b, 0) / planCount) : 0,
    medianEc: median(sorted),
    completePlans: complete,
    pctComplete: complete == null || planCount === 0 ? null : Math.round((complete / planCount) * 100),
    buckets,
  };
}

/**
 * Cohort attainment against a tenant's dedicated PPD (or equivalent single-
 * category) EC band — the same question summariseCategoryCoverage answers,
 * for tenants that express one category's min/max via its own rules_config
 * fields instead of the generic categoryMinimums array. TU Delft's PPD band
 * (rules.ppdMin/ppdMax) already gates real student submissions in
 * src/lib/validation.js; this only reads it a second time for the admin view
 * — it does not change what any student sees or can submit.
 *
 * @param {Array<{planId: string, category: string, ec: number}>} perPlan
 * @param {{ppdMin?: number, ppdMax?: number}} rules
 */
export function summarisePpdCoverage(perPlan, rules = {}) {
  const { ppdMin, ppdMax } = rules;
  if (ppdMin == null && ppdMax == null) return null;

  const planIds = new Set(perPlan.map((r) => r.planId));
  const planCount = planIds.size;

  const ppdByPlan = new Map();
  for (const r of perPlan) {
    if (r.category !== "ppd") continue;
    ppdByPlan.set(r.planId, (ppdByPlan.get(r.planId) || 0) + r.ec);
  }
  // A plan with zero PPD EC still counts as a plan below the minimum —
  // iterate all plan ids, not just the ones that placed a PPD course.
  const values = [...planIds].map((id) => ppdByPlan.get(id) || 0);
  const sorted = [...values].sort((a, b) => a - b);
  const within = values.filter((v) => (ppdMin == null || v >= ppdMin) && (ppdMax == null || v <= ppdMax)).length;

  return {
    label: "PPD",
    min: ppdMin ?? null,
    max: ppdMax ?? null,
    planCount,
    avgEc: planCount ? round1(values.reduce((a, b) => a + b, 0) / planCount) : 0,
    medianEc: median(sorted),
    withinBand: within,
    pctWithinBand: planCount ? Math.round((within / planCount) * 100) : null,
    belowMin: ppdMin == null ? null : values.filter((v) => v < ppdMin).length,
    aboveMax: ppdMax == null ? null : values.filter((v) => v > ppdMax).length,
  };
}

/**
 * The k-anonymity floor for the three regulation summaries above, applied as a
 * separate pass so the summarise* functions stay plain arithmetic.
 *
 * Group level: a block (or a track-scoped category rule) describing fewer than
 * `k` students keeps its count but loses every statistic — a median over three
 * students is three students. Cell level: cohort-progress histogram buckets
 * holding 1..k-1 students report `count: null, suppressed: true`.
 */
export function floorRegulationCoverage({ cohortProgress, categoryCoverage, ppdCoverage }, k = MIN_COHORT_K) {
  const tooFew = (n) => n > 0 && n < k;
  const floorProgress = (cp) => {
    if (!cp) return cp;
    if (tooFew(cp.planCount)) {
      return {
        ...cp,
        avgEc: null,
        medianEc: null,
        completePlans: null,
        pctComplete: null,
        buckets: cp.buckets.map((b) => ({ ...b, count: null, suppressed: true })),
        suppressed: true,
      };
    }
    return {
      ...cp,
      buckets: cp.buckets.map((b) => (tooFew(b.count) ? { ...b, count: null, suppressed: true } : b)),
    };
  };
  const floorCoverage = (cc) =>
    cc && {
      ...cc,
      categories: cc.categories.map((c) =>
        tooFew(c.planCount)
          ? {
              ...c,
              avgEc: null,
              medianEc: null,
              meetingMin: null,
              pctMeetingMin: null,
              overMax: null,
              suppressed: true,
            }
          : c
      ),
    };
  const floorPpd = (pp) =>
    pp && tooFew(pp.planCount)
      ? {
          ...pp,
          avgEc: null,
          medianEc: null,
          withinBand: null,
          pctWithinBand: null,
          belowMin: null,
          aboveMax: null,
          suppressed: true,
        }
      : pp;
  return {
    cohortProgress: floorProgress(cohortProgress),
    categoryCoverage: floorCoverage(categoryCoverage),
    ppdCoverage: floorPpd(ppdCoverage),
  };
}

// Students with an account on this tenant (membership role 'student'),
// whether or not they have saved a plan — the denominator of the Overview
// headline, so a student who never started counts as "not complete".
export async function getStudentAccountCount(db, tenantId) {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM memberships WHERE tenant_id = ${tenantId} AND role = 'student'
  `);
  return num(toRows(res)[0]?.n);
}

/**
 * Lean regulation summary for consumers that do not need the full
 * institutional analytics matrix. One tenant-scoped per-plan query feeds all
 * three deterministic summaries.
 */
export async function getRegulationCoverage(db, tenantId, rules = {}) {
  const perPlan = await getPerPlanCategoryEc(db, tenantId);
  return floorRegulationCoverage({
    cohortProgress: summariseCohortProgress(perPlan, rules),
    categoryCoverage: summariseCategoryCoverage(perPlan, rules.categoryMinimums),
    ppdCoverage: summarisePpdCoverage(perPlan, rules),
  });
}

/**
 * One call, the whole institutional picture. Every block is independently
 * nullable so a tenant missing the relevant config degrades to fewer sections
 * rather than an error.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {object} rulesConfig  the tenant's rules_config row
 */
// Each block already degrades to null on missing config (see the doc comment
// above); this makes it degrade the same way on a query FAILURE, so one bad
// panel (a stale rulesConfig, a transient DB error) can't 500 the other 13 —
// api/_lib/admin/institution.js:680 (fixed 45406d9) was exactly this: a
// single 42703 in one sub-query took down the whole endpoint.

export async function getInstitutionStats(db, tenantId, rulesConfig = {}) {
  const [
    demand,
    perPlan,
    columnBalance,
    catalogue,
    advising,
    dominantColumnElectives,
    columnCooccurrence,
    moduleAffinity,
    columnTermLoad,
    trackProfileElectiveMatrix,
    ppdAdherenceByTrackProfile,
    electiveUptakeByTrack,
    electivePairsByTrackProfile,
    termLoadByTrackProfile,
    electiveAbandonment,
    structureDistribution,
    studentAccounts,
    electiveDemand,
  ] = await Promise.all([
    safe("getDemandForecast", getDemandForecast(db, tenantId)),
    // [] not null — summariseCategoryCoverage/summarisePpdCoverage/
    // summariseCohortProgress iterate perPlan directly with no null guard.
    safe("getPerPlanCategoryEc", getPerPlanCategoryEc(db, tenantId), []),
    safe("getModuleColumnBalance", getModuleColumnBalance(db, tenantId, rulesConfig)),
    safe("getCatalogueHealth", getCatalogueHealth(db, tenantId)),
    safe("getAdvisingImpact", getAdvisingImpact(db, tenantId)),
    safe("getDominantColumnElectivePicks", getDominantColumnElectivePicks(db, tenantId, rulesConfig)),
    safe("getModuleColumnCooccurrence", getModuleColumnCooccurrence(db, tenantId, rulesConfig)),
    safe("getModuleAffinity", getModuleAffinity(db, tenantId, rulesConfig)),
    safe("getColumnTermLoad", getColumnTermLoad(db, tenantId, rulesConfig)),
    safe("getTrackProfileElectiveMatrix", getTrackProfileElectiveMatrix(db, tenantId, rulesConfig)),
    safe("getPpdAdherenceByTrackProfile", getPpdAdherenceByTrackProfile(db, tenantId, rulesConfig)),
    safe("getElectiveUptakeByTrack", getElectiveUptakeByTrack(db, tenantId, rulesConfig)),
    safe("getElectivePairsByTrackProfile", getElectivePairsByTrackProfile(db, tenantId, rulesConfig)),
    safe("getTermLoadByTrackProfile", getTermLoadByTrackProfile(db, tenantId)),
    safe("getElectiveAbandonment", getElectiveAbandonment(db, tenantId)),
    safe("getStructureDistribution", getStructureDistribution(db, tenantId, rulesConfig)),
    safe("getStudentAccountCount", getStudentAccountCount(db, tenantId)),
    safe("getElectiveDemandSummary", getElectiveDemandSummary(db, tenantId)),
  ]);

  const regulation = floorRegulationCoverage({
    cohortProgress: summariseCohortProgress(perPlan, rulesConfig),
    categoryCoverage: summariseCategoryCoverage(perPlan, rulesConfig.categoryMinimums),
    ppdCoverage: summarisePpdCoverage(perPlan, rulesConfig),
  });

  return {
    demand,
    // Electives across all terms, one count per student: the same figures as
    // the Overview tiles, so the Courses answer and the Overview agree.
    electiveDemand,
    categoryCoverage: regulation.categoryCoverage,
    ppdCoverage: regulation.ppdCoverage,
    // planCount here is now "students with a current plan" (one plan each);
    // studentAccounts adds the students who never saved one.
    cohortProgress: regulation.cohortProgress && { ...regulation.cohortProgress, studentAccounts },
    columnBalance,
    dominantColumnElectives,
    columnCooccurrence,
    moduleAffinity,
    columnTermLoad,
    trackProfileElectiveMatrix,
    ppdAdherenceByTrackProfile,
    electiveUptakeByTrack,
    electivePairsByTrackProfile,
    termLoadByTrackProfile,
    electiveAbandonment,
    structureDistribution,
    catalogue,
    advising,
    computedAt: new Date().toISOString(),
  };
}

export { ADVISING_MODEL } from "./institutionCatalogue.js";
// ── Re-exports ───────────────────────────────────────────────────────────────
// Every name this module exported before the 2026-09-24 split, unchanged, so
// api/_lib/adminTools.js, api/_lib/admin/reports.js and institution.test.js
// keep importing from "./institution.js" with no changes required.
export {
  demandToCsv,
  getAdvisingImpact,
  getCatalogueHealth,
  getColumnTermLoad,
  getDemandForecast,
  getDominantColumnElectivePicks,
  getElectiveAbandonment,
  getElectivePairsByTrackProfile,
  getElectiveUptakeByTrack,
  getModuleAffinity,
  getModuleColumnBalance,
  getModuleColumnCooccurrence,
  getPpdAdherenceByTrackProfile,
  getStructureDistribution,
  getTermLoadByTrackProfile,
  getTrackProfileElectiveMatrix,
};
