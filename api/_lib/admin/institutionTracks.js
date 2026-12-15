// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Split out of api/_lib/admin/institution.js (2026-09-24 cleanup pass): TU
// Delft's mirror of institutionColumns.js's module-column correlations, for
// tenants that DO run track/profile onboarding (unlike TUM). Pure extraction
// — behaviour and every export name are unchanged; institution.js re-exports
// everything below so existing importers (institution.test.js) keep working
// unmodified.
//
// No config gate is needed — plans.track_code/profile_code are schema-wide
// columns every tenant has; TUM simply never populates them, so these
// queries naturally return zero rows there and each function returns null,
// matching the moduleColumns no-op pattern via data rather than a
// rules_config flag (there is no "hasTrackOnboarding" flag — see
// api/_lib/adminStats.js's existing trackDistribution/profileDistribution
// queries for the same convention).
//
// PRIVACY: the shared MIN_COHORT_K floor, enforced in SQL on DISTINCT
// STUDENTS. Every query reads current_plans (one plan per student, student
// memberships only). Output fields still named "plans" keep that name for
// shape compatibility; with one plan per student they count students.

import { sql } from "drizzle-orm";
import { currentPlansCte, MIN_COHORT_K, num, round1, toRows } from "./shared.js";

/**
 * For every (track, profile), which ppd/me electives that cohort actually
 * places, and by how many students. The literal "which electives does track
 * X choose" cross-tab that neither tenant's admin view has today.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{trackElectiveCategories?: string[]}} rules
 */
export async function getTrackProfileElectiveMatrix(db, tenantId, rules = {}) {
  const electiveCategories = rules.trackElectiveCategories || ["ppd", "me"];

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)}
    SELECT p.track_code, p.profile_code, pc.course_code AS code, c.name, c.category, c.ec,
           count(DISTINCT p.user_id)::int AS students, count(DISTINCT p.id)::int AS plans
    FROM current_plans p
    JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
    JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    WHERE p.track_code IS NOT NULL
      AND c.category IN (${sql.join(
        electiveCategories.map((cat) => sql`${cat}`),
        sql`, `
      )})
    GROUP BY 1, 2, 3, 4, 5, 6
    HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    ORDER BY p.track_code, p.profile_code, students DESC
  `);

  const rows = toRows(res).map((r) => ({
    trackCode: r.track_code,
    profileCode: r.profile_code,
    code: r.code,
    name: r.name,
    category: r.category,
    ec: r.ec == null ? null : Number(r.ec),
    students: num(r.students),
    plans: num(r.plans),
  }));
  if (rows.length === 0) return null;
  return { electiveCategories, rows };
}

/**
 * PPD EC-band adherence broken down by track+profile — extends
 * summarisePpdCoverage (tenant-wide) with the cohort dimension that actually
 * lets an advisor target the intervention.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{ppdMin?: number, ppdMax?: number}} rules
 */
export async function getPpdAdherenceByTrackProfile(db, tenantId, rules = {}) {
  const { ppdMin, ppdMax } = rules;
  if (ppdMin == null && ppdMax == null) return null;
  const min = ppdMin ?? null;
  const max = ppdMax ?? null;

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)},
    ppd_ec AS (
      SELECT p.user_id, p.track_code, p.profile_code, coalesce(sum(c.ec), 0) AS ppd_ec
      FROM current_plans p
      LEFT JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      LEFT JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code AND c.category = 'ppd'
      WHERE p.track_code IS NOT NULL
      GROUP BY 1, 2, 3
    )
    SELECT * FROM (
      SELECT track_code, profile_code, count(DISTINCT user_id)::int AS plans,
             count(*) FILTER (
               WHERE (${min}::numeric IS NULL OR ppd_ec >= ${min}) AND (${max}::numeric IS NULL OR ppd_ec <= ${max})
             )::int AS within_band,
             round(avg(ppd_ec)::numeric, 1) AS avg_ppd_ec
      FROM ppd_ec
      GROUP BY 1, 2
      HAVING count(DISTINCT user_id) >= ${MIN_COHORT_K}
    ) banded
    -- output aliases are only legal in ORDER BY as bare names, not inside
    -- expressions (42703) — hence the subquery wrapper
    ORDER BY (within_band::numeric / NULLIF(plans, 0)) ASC NULLS FIRST, track_code, profile_code
  `);

  const rows = toRows(res).map((r) => ({
    trackCode: r.track_code,
    profileCode: r.profile_code,
    plans: num(r.plans),
    withinBand: num(r.within_band),
    avgPpdEc: r.avg_ppd_ec == null ? null : Number(r.avg_ppd_ec),
    pctWithinBand: num(r.plans) ? Math.round((num(r.within_band) / num(r.plans)) * 100) : null,
  }));
  if (rows.length === 0) return null;
  return { min, max, rows };
}

/**
 * Electives scoped to their own eligible track (via courses.tracks_codes),
 * ranked by uptake within that specific audience — sharper than the
 * tenant-wide neverChosen list in getCatalogueHealth, which can't tell a
 * genuinely dead module from one that's simply never offered to most tracks.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{trackElectiveCategories?: string[]}} rules
 */
export async function getElectiveUptakeByTrack(db, tenantId, rules = {}) {
  const electiveCategories = rules.trackElectiveCategories || ["ppd", "me"];

  const res = await db.execute(sql`
    WITH eligible AS (
      SELECT c.code AS course_code, c.name, c.category, jsonb_array_elements_text(c.tracks_codes) AS track_code
      FROM courses c
      WHERE c.tenant_id = ${tenantId}
        AND c.category IN (${sql.join(
          electiveCategories.map((cat) => sql`${cat}`),
          sql`, `
        )})
    ), ${currentPlansCte(tenantId)},
    cohort_size AS (
      SELECT track_code, count(DISTINCT user_id)::int AS plans
      FROM current_plans WHERE track_code IS NOT NULL
      GROUP BY 1
    ), picks AS (
      SELECT p.track_code, pc.course_code, count(DISTINCT p.user_id)::int AS plans_picked
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      WHERE p.track_code IS NOT NULL
      GROUP BY 1, 2
    )
    SELECT e.track_code, e.course_code, e.name, e.category,
           coalesce(cs.plans, 0) AS track_plans,
           coalesce(pk.plans_picked, 0) AS plans_picked
    FROM eligible e
    LEFT JOIN cohort_size cs ON cs.track_code = e.track_code
    LEFT JOIN picks pk ON pk.track_code = e.track_code AND pk.course_code = e.course_code
    WHERE coalesce(cs.plans, 0) >= ${MIN_COHORT_K}
    ORDER BY (coalesce(pk.plans_picked, 0)::numeric / NULLIF(cs.plans, 0)) ASC NULLS FIRST, e.track_code, e.course_code
  `);

  // The track is floored in SQL; a single course's pick count inside it is a
  // cell of its own. 0 stays visible (that is the point of this panel — a
  // module nobody on its track takes), 1..k-1 is withheld as `suppressed`.
  const rows = toRows(res).map((r) => {
    const picked = num(r.plans_picked);
    const hidden = picked > 0 && picked < MIN_COHORT_K;
    return {
      trackCode: r.track_code,
      code: r.course_code,
      name: r.name,
      category: r.category,
      trackPlans: num(r.track_plans),
      plansPicked: hidden ? null : picked,
      pctUptake: hidden || !num(r.track_plans) ? null : round1((picked / num(r.track_plans)) * 100),
      ...(hidden ? { suppressed: true } : {}),
    };
  });
  if (rows.length === 0) return null;
  return { electiveCategories, rows };
}

/**
 * Elective co-occurrence pairs per track+profile — the informal "packages"
 * students self-assemble that no examination regulation prescribes.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{trackElectiveCategories?: string[]}} rules
 */
export async function getElectivePairsByTrackProfile(db, tenantId, rules = {}) {
  const electiveCategories = rules.trackElectiveCategories || ["ppd", "me"];
  const categoryList = sql.join(
    electiveCategories.map((cat) => sql`${cat}`),
    sql`, `
  );

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)}
    SELECT p.track_code, p.profile_code,
           LEAST(pc1.course_code, pc2.course_code) AS course_a,
           GREATEST(pc1.course_code, pc2.course_code) AS course_b,
           count(DISTINCT p.user_id)::int AS plans
    FROM current_plans p
    JOIN plan_courses pc1 ON pc1.plan_id = p.id AND pc1.variant = p.active_variant
    JOIN plan_courses pc2 ON pc2.plan_id = p.id AND pc2.variant = p.active_variant AND pc2.course_code > pc1.course_code
    JOIN courses c1 ON c1.tenant_id = p.tenant_id AND c1.code = pc1.course_code AND c1.category IN (${categoryList})
    JOIN courses c2 ON c2.tenant_id = p.tenant_id AND c2.code = pc2.course_code AND c2.category IN (${categoryList})
    WHERE p.track_code IS NOT NULL
    GROUP BY 1, 2, 3, 4
    HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    ORDER BY plans DESC
    LIMIT 50
  `);

  const rows = toRows(res).map((r) => ({
    trackCode: r.track_code,
    profileCode: r.profile_code,
    courseA: r.course_a,
    courseB: r.course_b,
    plans: num(r.plans),
  }));
  if (rows.length === 0) return null;
  return { electiveCategories, rows };
}

/**
 * Term-load (assigned_q) by track+profile — whether a specific cohort
 * front- or back-loads a quarter, invisible in the tenant-wide demand
 * forecast above.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 */
export async function getTermLoadByTrackProfile(db, tenantId) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)}
    SELECT p.track_code, p.profile_code, pc.assigned_q AS term,
           count(DISTINCT p.user_id)::int AS plans, sum(c.ec) AS total_ec
    FROM current_plans p
    JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
    JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    WHERE p.track_code IS NOT NULL
    GROUP BY 1, 2, 3
    HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    ORDER BY p.track_code, p.profile_code, pc.assigned_q
  `);

  const rows = toRows(res).map((r) => {
    const plans = num(r.plans);
    const totalEc = round1(num(r.total_ec));
    return {
      trackCode: r.track_code,
      profileCode: r.profile_code,
      term: num(r.term),
      plans,
      totalEc,
      avgEcPerPlan: plans ? round1(totalEc / plans) : 0,
    };
  });
  if (rows.length === 0) return null;
  return { rows };
}
