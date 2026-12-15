// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Split out of api/_lib/admin/institution.js (2026-09-24 cleanup pass):
// catalogue stewardship, advising-impact ROI, plan-structure distribution and
// elective abandonment. Pure extraction — behaviour and every export name are
// unchanged; institution.js re-exports everything below so existing importers
// (api/_lib/adminTools.js, institution.test.js) keep working unmodified.

import { sql } from "drizzle-orm";
import { currentPlansCte, MIN_COHORT_K, num, round1, toRows } from "./shared.js";

// Sample of never-chosen modules returned inline (the count is exact; this is
// just the actionable head of the list for the UI).
const DEAD_WEIGHT_SAMPLE = 40;

// ── Advising-impact model ────────────────────────────────────────────────────
// Deliberately conservative and STATED IN THE UI. A university will not accept
// an ROI number whose derivation is hidden, and an inflated one destroys trust
// on first challenge — so only deliberate help-seeking actions count, each at
// a defensible replacement cost, and raw page views / course clicks count zero.
//
//   6 min  — an AI interaction that replaces a "which elective fits X?" email:
//            read, look up the catalogue, write a reply.
//   4 min  — a rule validation that replaces a manual plan check against the
//            examination regulations.
export const ADVISING_MODEL = {
  aiMinutes: 6,
  validationMinutes: 4,
  // ai_refine_requested was dropped here when it was retired from
  // ALLOWED_CLIENT_EVENTS: no client can write it, so it contributed a
  // guaranteed zero to the sum below. The refine click it stood for is
  // already counted through ai_suggested, which is on this list.
  aiEventTypes: ["ai_interest_search", "ai_fix_conflicts_run", "ai_suggested"],
  validationEventTypes: ["plan_validation"],
};

// Rows returned by the abandonment panel. Long tails are noise here — a
// committee acts on the worst handful, not on a ranked list of everything.
const ABANDONMENT_TOP_N = 25;

/**
 * Catalogue stewardship: what the department can fix this week.
 *
 * Two separate signals, deliberately not blended into one score:
 *   - COMPLETENESS — how much of the catalogue carries the fields students
 *     actually read (description, assessment, prerequisites, translation).
 *   - DEAD WEIGHT  — modules no student in the cohort has ever placed. Either
 *     the module is mis-tagged and unreachable, or it is genuinely unwanted.
 *     Both are actionable; neither is visible from a module handbook.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 */
export async function getCatalogueHealth(db, tenantId) {
  const [completenessRes, deadRes] = await Promise.all([
    db.execute(sql`
      SELECT
        count(*)::int                                                              AS total,
        count(*) FILTER (WHERE c."desc" IS NULL OR c."desc" = '')::int             AS missing_desc,
        count(*) FILTER (WHERE c.assessment IS NULL OR c.assessment = '')::int     AS missing_assessment,
        count(*) FILTER (WHERE jsonb_array_length(c.prereqs) = 0)::int             AS no_prereqs,
        count(*) FILTER (WHERE c.i18n IS NULL)::int                                AS missing_translation,
        count(*) FILTER (WHERE jsonb_array_length(c.quarters) = 0)::int            AS no_term
      FROM courses c
      WHERE c.tenant_id = ${tenantId}
    `),
    // "In nobody's plan" means nobody's CURRENT plan: a course left only in
    // an abandoned duplicate plan row is dead too (2026-10-04 duplicate bug).
    db.execute(sql`
      WITH ${currentPlansCte(tenantId)}
      SELECT c.code, c.name, c.ec, c.category
      FROM courses c
      WHERE c.tenant_id = ${tenantId}
        AND NOT EXISTS (
          SELECT 1
          FROM current_plans p
          JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
          WHERE pc.course_code = c.code
        )
      ORDER BY c.category NULLS LAST, c.code
    `),
  ]);

  const c = toRows(completenessRes)[0] || {};
  const total = num(c.total);
  const dead = toRows(deadRes).map((r) => ({
    code: r.code,
    name: r.name,
    ec: r.ec == null ? null : Number(r.ec),
    category: r.category || null,
  }));
  const pct = (missing) => (total ? Math.round(((total - missing) / total) * 100) : null);

  return {
    total,
    // Per-field completeness, not a single opaque score — each row maps to one
    // concrete import/edit job.
    fields: [
      { key: "desc", label: "Description", present: total - num(c.missing_desc), pct: pct(num(c.missing_desc)) },
      {
        key: "assessment",
        label: "Assessment",
        present: total - num(c.missing_assessment),
        pct: pct(num(c.missing_assessment)),
      },
      { key: "prereqs", label: "Prerequisites", present: total - num(c.no_prereqs), pct: pct(num(c.no_prereqs)) },
      {
        key: "i18n",
        label: "Translation",
        present: total - num(c.missing_translation),
        pct: pct(num(c.missing_translation)),
      },
      { key: "term", label: "Term offered", present: total - num(c.no_term), pct: pct(num(c.no_term)) },
    ],
    neverChosenCount: dead.length,
    neverChosenPct: total ? Math.round((dead.length / total) * 100) : null,
    neverChosen: dead.slice(0, DEAD_WEIGHT_SAMPLE),
  };
}

/**
 * Advising interactions the tool absorbed, converted to staff hours.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{sinceDays?: number}} [opts]
 */
export async function getAdvisingImpact(db, tenantId, opts = {}) {
  const sinceDays = Math.min(Math.max(1, opts.sinceDays ?? 365), 3650);
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const res = await db.execute(sql`
    SELECT type, count(*)::int AS count
    FROM events
    WHERE tenant_id = ${tenantId} AND created_at >= ${since}
    GROUP BY type
  `);
  const counts = new Map(toRows(res).map((r) => [r.type, num(r.count)]));
  const sum = (types) => types.reduce((s, t) => s + (counts.get(t) || 0), 0);

  const aiInteractions = sum(ADVISING_MODEL.aiEventTypes);
  const validations = sum(ADVISING_MODEL.validationEventTypes);
  const minutes = aiInteractions * ADVISING_MODEL.aiMinutes + validations * ADVISING_MODEL.validationMinutes;

  return {
    sinceDays,
    aiInteractions,
    validations,
    exports: counts.get("plan_exported_pdf") || 0,
    minutesSaved: minutes,
    hoursSaved: round1(minutes / 60),
    // Echoed back so the UI can state the assumptions next to the number —
    // an unexplained ROI figure is worth less than none in a procurement room.
    model: {
      aiMinutes: ADVISING_MODEL.aiMinutes,
      validationMinutes: ADVISING_MODEL.validationMinutes,
    },
  };
}

/**
 * Distribution of each student's most recently CHOSEN plan-structure mode
 * (fullTime / partTime / custom), read from the `structure_selected` event
 * stream. There is no persisted structure-mode column on `plans` to query
 * directly — src/App.jsx holds `structureMode` as client state only, resent
 * as an extra on every save — so the event stream is the only record.
 * `structure_changed` (a later restructure) carries a period count, not a
 * mode, and App.jsx:1342 resends the SAME structureMode on every restructure
 * rather than changing it, so it is not read here.
 *
 * DATA STARTS AT v0.23.0.0: structure_selected/structure_changed were fired
 * from day one but only allowlisted into `events` at that release (see the
 * comment at api/analytics.js:121-128) — any earlier row is gone, so a
 * tenant that adopted multi-semester before upgrading to v0.23.0.0 will
 * undercount here.
 *
 * PRIVACY: k=5 floor in SQL, same as the module-column block in
 * institutionColumns.js — a mode chosen by fewer than 5 distinct students is
 * dropped rather than shown as a small number.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{planStructure?: object}} rules
 */
export async function getStructureDistribution(db, tenantId, rules = {}) {
  if (!rules.planStructure) return null;

  const res = await db.execute(sql`
    WITH ev AS (
      SELECT coalesce(user_id::text, anon_id) AS who,
             payload->>'mode' AS mode,
             created_at
      FROM events
      WHERE tenant_id = ${tenantId}
        AND type = 'structure_selected'
        AND payload->>'mode' IS NOT NULL
        AND coalesce(user_id::text, anon_id) IS NOT NULL
    ),
    latest AS (
      SELECT DISTINCT ON (who) who, mode
      FROM ev
      ORDER BY who, created_at DESC
    )
    SELECT mode, count(*)::int AS students
    FROM latest
    GROUP BY 1
    HAVING count(*) >= ${MIN_COHORT_K}
    ORDER BY students DESC
  `);

  const rows = toRows(res).map((r) => ({ mode: r.mode, students: num(r.students) }));
  const total = rows.reduce((sum, r) => sum + r.students, 0);
  return {
    minCohort: MIN_COHORT_K,
    total,
    rows: rows.map((r) => ({ ...r, pct: total ? Math.round((r.students / total) * 100) : null })),
  };
}

/**
 * Modules students put into a plan and later took out again.
 *
 * Read from the `events` stream, not from `plan_courses`: a plan row only ever
 * shows the current state, so a module that was tried and dropped leaves no
 * trace in it. `course_added` / `course_removed` are written by the planner
 * (src/App.jsx) and carry the course code in the payload.
 *
 * The unit is DISTINCT STUDENTS, not events — a student who adds and removes
 * the same module four times while rearranging a plan counts once on each side,
 * so indecision does not read as a catalogue problem. The two counts are
 * independent: `removed` is not a subset of `added` within the window, because
 * a student may have added the module before the window opened.
 *
 * PRIVACY: both counts carry the k=5 floor, applied in SQL. A course where only
 * three students backed out is dropped entirely rather than shown as a 3.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{sinceDays?: number}} [opts]
 */
export async function getElectiveAbandonment(db, tenantId, opts = {}) {
  const sinceDays = Math.min(Math.max(1, opts.sinceDays ?? 365), 3650);
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);

  const res = await db.execute(sql`
    WITH ev AS (
      SELECT coalesce(user_id::text, anon_id) AS who,
             payload->>'code' AS code,
             type
      FROM events
      WHERE tenant_id = ${tenantId}
        AND created_at >= ${since}
        AND type IN ('course_added', 'course_removed')
        AND payload->>'code' IS NOT NULL
        AND coalesce(user_id::text, anon_id) IS NOT NULL
    ),
    agg AS (
      SELECT code,
             count(DISTINCT who) FILTER (WHERE type = 'course_added') AS added,
             count(DISTINCT who) FILTER (WHERE type = 'course_removed') AS removed
      FROM ev
      GROUP BY 1
    )
    SELECT a.code, c.name, c.category,
           a.added::int AS added,
           a.removed::int AS removed
    FROM agg a
    JOIN courses c ON c.tenant_id = ${tenantId} AND c.code = a.code
    WHERE a.added >= ${MIN_COHORT_K} AND a.removed >= ${MIN_COHORT_K}
    ORDER BY (a.removed::numeric / NULLIF(a.added, 0)) DESC, a.removed DESC
    LIMIT ${ABANDONMENT_TOP_N}
  `);

  return {
    sinceDays,
    minCohort: MIN_COHORT_K,
    rows: toRows(res).map((r) => {
      const added = num(r.added);
      const removed = num(r.removed);
      return {
        code: r.code,
        name: r.name,
        category: r.category,
        added,
        removed,
        // Percent of the adding cohort that later backed out. Capped at 100:
        // the two counts come from independent windows, so a module added
        // mostly before the window and removed inside it can exceed it.
        abandonRate: added ? Math.min(100, round1((removed / added) * 100)) : 0,
      };
    }),
  };
}
