// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Split out of api/_lib/admin/institution.js (2026-09-24 cleanup pass): demand
// vs. catalogue supply per elective column, and the module-column behavioral
// correlations built on it. Pure extraction — behaviour and every export name
// are unchanged; institution.js re-exports everything below so existing
// importers (api/_lib/adminTools.js, institution.test.js) keep working
// unmodified.
//
// TUM has no track/profile onboarding (unlike TU Delft) — a plan's dominant
// moduleColumn (most EC) is the closest thing to a declared specialisation,
// inferred rather than asked. The four correlation functions below share that
// inference and are no-ops (return null) for any tenant without
// rules.moduleColumns configured, same guard as getModuleColumnBalance.
//
// PRIVACY: every grouped count below enforces the shared MIN_COHORT_K floor
// via SQL HAVING on DISTINCT STUDENTS — cells representing fewer than 5
// students are dropped before leaving the database, not filtered in JS. Every
// query reads current_plans (one plan per student, student memberships only),
// so a student with a Plan B is never counted twice. Never lower the floor
// without a deliberate privacy review (see docs/archive/admin-institutional-value.md).

import { sql } from "drizzle-orm";
import { currentPlansCte, MIN_COHORT_K, num, round1, toRows } from "./shared.js";

// `moduleColumns[].track === null` is the "no column tag" bucket (TUM's
// Engineering-Flexibilization column), handled via this sentinel.
const NONE_COLUMN = "__none__";

/**
 * Demand vs. catalogue supply for each configured elective column.
 *
 * The bottleneck this exposes is invisible in a course catalogue: a column can
 * carry a hard per-student EC minimum while offering only a handful of modules
 * to satisfy it — every student in the programme is then routed through the
 * same few rooms. Only the planner can see it, because only the planner knows
 * the intent.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{moduleColumns?: Array<object>, moduleColumnCategory?: string}} rules
 */
export async function getModuleColumnBalance(db, tenantId, rules = {}) {
  const columns = rules.moduleColumns;
  if (!Array.isArray(columns) || columns.length === 0) return null;
  // Which catalogue category the columns partition. Configurable so this stays
  // generic; TUM's Appendix-1 columns partition `mastermodule`.
  const category = rules.moduleColumnCategory || "mastermodule";

  const [supplyRes, demandRes, planCountRes] = await Promise.all([
    db.execute(sql`
      SELECT coalesce(col.value, ${NONE_COLUMN}) AS col,
             count(DISTINCT c.code)::int         AS course_count,
             sum(c.ec)                           AS ec_offered
      FROM courses c
      LEFT JOIN LATERAL jsonb_array_elements_text(c.tracks_codes) AS col(value) ON true
      WHERE c.tenant_id = ${tenantId} AND c.category = ${category}
      GROUP BY 1
    `),
    // A column under the floor is dropped here, so it reads as zero demand
    // below — indistinguishable from "nobody", which is the point.
    db.execute(sql`
      WITH ${currentPlansCte(tenantId)}
      SELECT coalesce(col.value, ${NONE_COLUMN})   AS col,
             count(DISTINCT p.user_id)::int        AS students,
             count(DISTINCT c.code)::int           AS distinct_modules,
             sum(c.ec)                             AS ec_planned
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      JOIN courses c       ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
      LEFT JOIN LATERAL jsonb_array_elements_text(c.tracks_codes) AS col(value) ON true
      WHERE c.category = ${category}
      GROUP BY 1
      HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    `),
    // Students with a current plan: the reachPct denominator. The field keeps
    // the name planCount for shape compatibility; with one plan per student
    // the two numbers agree.
    db.execute(sql`WITH ${currentPlansCte(tenantId)} SELECT count(*)::int AS c FROM current_plans`),
  ]);

  const supply = new Map(toRows(supplyRes).map((r) => [r.col, r]));
  const demand = new Map(toRows(demandRes).map((r) => [r.col, r]));
  const planCount = num(toRows(planCountRes)[0]?.c);

  const rows = columns.map((c) => {
    const key = c.track == null ? NONE_COLUMN : c.track;
    const s = supply.get(key);
    const d = demand.get(key);
    const students = num(d?.students);
    const ecPlanned = num(d?.ec_planned);
    const courseCount = num(s?.course_count);
    return {
      key: c.key,
      n: c.n ?? null,
      label: c.label || c.key,
      min: c.min ?? null,
      max: c.max ?? null,
      catalogueCourses: courseCount,
      catalogueEc: round1(num(s?.ec_offered)),
      students,
      distinctModulesChosen: num(d?.distinct_modules),
      ecPlanned: round1(ecPlanned),
      avgEcPerStudent: students ? round1(ecPlanned / students) : 0,
      // Seats demanded per module actually offered in this column. The higher
      // this runs, the harder the column is to timetable.
      pressure: courseCount ? round1(students / courseCount) : null,
      // Share of students (with a current plan) who have touched this column at
      // all. A column with a hard minimum and low reach is a compliance risk,
      // not a preference.
      reachPct: planCount ? Math.round((students / planCount) * 100) : null,
    };
  });

  return { planCount, category, columns: rows };
}

/**
 * For each plan's dominant module column (most EC placed in it), which
 * supplementary electives (ergaenzungen/schluesselkompetenzen by default)
 * that student's cohort actually picks. TUM's analogue of "track picks
 * elective" — there is no declared track, so the dominant column stands in.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{moduleColumns?: Array<object>, moduleColumnCategory?: string, dominantColumnElectiveCategories?: string[]}} rules
 */
export async function getDominantColumnElectivePicks(db, tenantId, rules = {}) {
  if (!Array.isArray(rules.moduleColumns) || rules.moduleColumns.length === 0) return null;
  const category = rules.moduleColumnCategory || "mastermodule";
  const electiveCategories = rules.dominantColumnElectiveCategories || ["ergaenzungen", "schluesselkompetenzen"];

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)},
    col_ec AS (
      SELECT p.id AS plan_id, coalesce(col.value, ${NONE_COLUMN}) AS col, sum(c.ec) AS ec_sum
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code AND c.category = ${category}
      LEFT JOIN LATERAL jsonb_array_elements_text(c.tracks_codes) AS col(value) ON true
      GROUP BY 1, 2
    ),
    dominant AS (
      SELECT DISTINCT ON (plan_id) plan_id, col AS dominant_col
      FROM col_ec
      ORDER BY plan_id, ec_sum DESC
    )
    SELECT d.dominant_col AS col, c.code, c.name, c.category,
           count(DISTINCT p.user_id)::int AS students
    FROM dominant d
    JOIN current_plans p ON p.id = d.plan_id
    JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
    JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
    WHERE c.category IN (${sql.join(
      electiveCategories.map((cat) => sql`${cat}`),
      sql`, `
    )})
    GROUP BY 1, 2, 3, 4
    HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    ORDER BY d.dominant_col, students DESC
  `);

  return { category, electiveCategories, rows: toRows(res).map((r) => ({ ...r, students: num(r.students) })) };
}

/**
 * Which pairs of module columns co-occur in the same plan (each above the
 * declared moduleColumns list, keyed by rules.moduleColumnCategory).
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{moduleColumns?: Array<object>, moduleColumnCategory?: string}} rules
 */
export async function getModuleColumnCooccurrence(db, tenantId, rules = {}) {
  if (!Array.isArray(rules.moduleColumns) || rules.moduleColumns.length === 0) return null;
  const category = rules.moduleColumnCategory || "mastermodule";

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)},
    plan_columns AS (
      SELECT DISTINCT p.user_id, coalesce(col.value, ${NONE_COLUMN}) AS col
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code AND c.category = ${category}
      LEFT JOIN LATERAL jsonb_array_elements_text(c.tracks_codes) AS col(value) ON true
    )
    -- The output keeps the name "plans" for shape compatibility; it counts
    -- students (one current plan each).
    SELECT a.col AS column_a, b.col AS column_b, count(DISTINCT a.user_id)::int AS plans
    FROM plan_columns a
    JOIN plan_columns b ON a.user_id = b.user_id AND a.col < b.col
    GROUP BY 1, 2
    HAVING count(DISTINCT a.user_id) >= ${MIN_COHORT_K}
    ORDER BY plans DESC
  `);

  return { category, pairs: toRows(res).map((r) => ({ ...r, plans: num(r.plans) })) };
}

/**
 * Pairwise module affinity within the same category ("students who take X
 * also take Y"), finer-grained than the column-level co-occurrence above.
 * Capped to the top 50 pairs — this is a browsing table, not a full matrix.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{moduleColumns?: Array<object>, moduleColumnCategory?: string}} rules
 */
export async function getModuleAffinity(db, tenantId, rules = {}) {
  if (!Array.isArray(rules.moduleColumns) || rules.moduleColumns.length === 0) return null;
  const category = rules.moduleColumnCategory || "mastermodule";

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)},
    picks AS (
      SELECT DISTINCT p.user_id, pc.course_code
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code AND c.category = ${category}
    )
    -- The output keeps the name "plans"; it counts distinct students.
    SELECT a.course_code AS module_a, b.course_code AS module_b, count(DISTINCT a.user_id)::int AS plans
    FROM picks a
    JOIN picks b ON a.user_id = b.user_id AND a.course_code < b.course_code
    GROUP BY 1, 2
    HAVING count(DISTINCT a.user_id) >= ${MIN_COHORT_K}
    ORDER BY plans DESC
    LIMIT 50
  `);

  return { category, pairs: toRows(res).map((r) => ({ ...r, plans: num(r.plans) })) };
}

/**
 * Per-module-column demand, rolled up per programme term — the capacity grain
 * a curriculum committee actually staffs against, vs. getDemandForecast's
 * per-module granularity.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{moduleColumns?: Array<object>, moduleColumnCategory?: string}} rules
 */
export async function getColumnTermLoad(db, tenantId, rules = {}) {
  if (!Array.isArray(rules.moduleColumns) || rules.moduleColumns.length === 0) return null;
  const category = rules.moduleColumnCategory || "mastermodule";

  const res = await db.execute(sql`
    WITH ${currentPlansCte(tenantId)}
    SELECT coalesce(col.value, ${NONE_COLUMN}) AS col, pc.assigned_q AS term,
           count(DISTINCT p.user_id)::int AS students, sum(c.ec) AS ec_planned
    FROM current_plans p
    JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
    JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code AND c.category = ${category}
    LEFT JOIN LATERAL jsonb_array_elements_text(c.tracks_codes) AS col(value) ON true
    GROUP BY 1, 2
    HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
    ORDER BY 1, 2
  `);

  return {
    category,
    rows: toRows(res).map((r) => ({
      col: r.col,
      term: num(r.term),
      students: num(r.students),
      ecPlanned: round1(num(r.ec_planned)),
    })),
  };
}
