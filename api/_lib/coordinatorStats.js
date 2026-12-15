// Aggregate stats for the coordinator dashboard (institutional, read-only).
//
// All queries are scoped by tenantId and only ever return aggregate counts —
// no individual student data. Cohort-level results (track distribution, top
// electives) are floored at MIN_COHORT_K distinct students to avoid
// de-anonymising small groups. This backs the PUBLIC /coordinator/:slug page,
// so a group under the floor is omitted, never shown with a small number.

import { sql } from "drizzle-orm";
import { currentPlansCte, MIN_COHORT_K, round1, toRows } from "./admin/shared.js";
import { ecOutOfRange, getRulesForTenant, noProfileCourseFlag } from "./atRiskFlags.js";
import { utcIso } from "./utcIso.js";

const WAU_WEEKS = 8;

/**
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 */
export async function computeCoordinatorStats(db, tenantId) {
  const [trackDistribution, avgEcRow, topElectivesRows, funnelRow, wauRows, newVsReturningRow] = await Promise.all([
    // Track distribution is a property of the student's plan, not their
    // chosen variant. One current plan per student (students only), so a
    // student with several plans in different tracks counts once.
    db.execute(sql`
      WITH ${currentPlansCte(tenantId)}
      SELECT cp.track_code, count(DISTINCT cp.user_id) AS count
      FROM current_plans cp
      GROUP BY 1
      HAVING count(DISTINCT cp.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
    `),

    // One current plan per student, on its own active_variant. The average is
    // withheld (NULL) below the k floor: on this public page, an average over
    // two students is two students' credit totals.
    db.execute(sql`
      WITH ${currentPlansCte(tenantId)}
      SELECT CASE WHEN count(*) >= ${MIN_COHORT_K} THEN avg(cnt) END AS avg FROM (
        SELECT sum(coalesce(c.ec, pc.custom_ec)) AS cnt
        FROM current_plans p
        JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
        LEFT JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
        GROUP BY p.id
      ) sub
    `),

    db.execute(sql`
      WITH ${currentPlansCte(tenantId)}
      SELECT pc.course_code AS course_code, count(DISTINCT p.user_id) AS count
      FROM current_plans p
      JOIN plan_courses pc ON pc.plan_id = p.id AND pc.variant = p.active_variant
      JOIN courses c ON c.tenant_id = p.tenant_id AND c.code = pc.course_code
      WHERE c.type = 'elective'
      GROUP BY 1
      HAVING count(DISTINCT p.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC
      LIMIT 20
    `),

    // Completion rate: share of plan_validation attempts that cleared the
    // submission gate (resultedInShare), same funnel already used for the
    // internal admin dashboard's conflict analytics.
    db.execute(sql`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE (payload->>'resultedInShare') = 'true')::int AS completed
      FROM events
      WHERE tenant_id = ${tenantId} AND type = 'plan_validation'
    `),

    // Weekly active identities (userId or anonId) over the last WAU_WEEKS,
    // from client-tracked engagement events only.
    db.execute(sql`
      SELECT date_trunc('week', created_at) AS week,
             count(DISTINCT coalesce(user_id::text, anon_id)) AS count
      FROM events
      WHERE tenant_id = ${tenantId}
        AND created_at >= now() - (${sql.raw(String(WAU_WEEKS))} * interval '1 week')
        AND type IN ('page_view', 'planner_opened')
      GROUP BY week
      ORDER BY week
    `),

    // New vs. returning identities active this week, using the denormalised
    // first_session_at column (set at write time in api/analytics.js).
    // Aggregate to one row per identity via MIN(first_session_at) first: a
    // same-identity write race in resolveFirstSessionAt can stamp two
    // different timestamps on two rows for one identity's first session, and
    // without this grouping a row straddling the week boundary would satisfy
    // both FILTER clauses and double-count that identity as both new and
    // returning.
    db.execute(sql`
      SELECT
        count(*) FILTER (WHERE first_session_at >= date_trunc('week', now()))::int AS new_count,
        count(*) FILTER (WHERE first_session_at < date_trunc('week', now()))::int AS returning_count
      FROM (
        SELECT coalesce(user_id::text, anon_id) AS identity, min(first_session_at) AS first_session_at
        FROM events
        WHERE tenant_id = ${tenantId}
          AND created_at >= date_trunc('week', now())
          AND first_session_at IS NOT NULL
        GROUP BY identity
      ) sub
    `),
  ]);

  const funnel = toRows(funnelRow)[0] || { total: 0, completed: 0 };
  const newVsReturning = toRows(newVsReturningRow)[0] || { new_count: 0, returning_count: 0 };

  return {
    trackDistribution: toRows(trackDistribution)
      .map((r) => ({ trackCode: r.track_code, count: Number(r.count) }))
      .filter((r) => r.count >= MIN_COHORT_K),
    avgEc: toRows(avgEcRow)[0]?.avg != null ? round1(toRows(avgEcRow)[0].avg) : null,
    topElectives: toRows(topElectivesRows)
      .map((r) => ({ courseCode: r.course_code, count: Number(r.count) }))
      .filter((r) => r.count >= MIN_COHORT_K)
      .slice(0, 10),
    completionRate:
      Number(funnel.total) > 0 ? Math.round((Number(funnel.completed) / Number(funnel.total)) * 100) : null,
    wauTrend: toRows(wauRows).map((r) => ({ week: utcIso(r.week), wau: Number(r.count) })),
    newVsReturning: {
      new: Number(newVsReturning.new_count) || 0,
      returning: Number(newVsReturning.returning_count) || 0,
    },
    computedAt: new Date().toISOString(),
  };
}

/**
 * Review turnaround over the last 90 days, plus the pending queue. Aggregates
 * only. "Oldest pending" reads the submissions table directly: it used to be
 * taken from review events, so a submission nobody had reviewed yet — the
 * oldest one, by definition — was never counted.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {string|null} [trackCode]
 */
export async function getReviewTurnaround(db, tenantId, trackCode = null) {
  const trackFilter = trackCode ? sql`AND s.track_code = ${trackCode}` : sql``;
  const [reviewedResult, pendingResult] = await Promise.all([
    db.execute(sql`
      SELECT
        AVG((e.payload->>'turnaround_hours')::int)::float AS avg_hours,
        COUNT(*)::int AS total_reviewed,
        COUNT(DISTINCT s.user_id)::int AS students_reviewed
      FROM events e
      LEFT JOIN submissions s ON (e.payload->>'submissionId') = s.id::text AND s.tenant_id = e.tenant_id
      WHERE e.tenant_id = ${tenantId}
        AND e.type = 'plan_reviewed'
        AND e.created_at >= now() - interval '90 days'
        ${trackFilter}
    `),
    db.execute(sql`
      SELECT
        (EXTRACT(EPOCH FROM (now() - MIN(s.submitted_at))) / 3600)::int AS oldest_pending_hours,
        COUNT(DISTINCT s.user_id)::int AS pending_students
      FROM submissions s
      WHERE s.tenant_id = ${tenantId} AND s.status = 'pending'
        ${trackFilter}
    `),
  ]);
  const r = toRows(reviewedResult)[0] || {};
  const p = toRows(pendingResult)[0] || {};
  return {
    avgHours: r.avg_hours != null ? round1(r.avg_hours) : null,
    totalReviewed: Number(r.total_reviewed) || 0,
    studentsReviewed: Number(r.students_reviewed) || 0,
    oldestPendingHours: p.oldest_pending_hours != null ? Number(p.oldest_pending_hours) : null,
    pendingStudents: Number(p.pending_students) || 0,
  };
}

/**
 * Per-student cohort data for the coordinator cohort view.
 * Only exposes students who have at least one submission (privacy model:
 * submission = consent to coordinator visibility). EC and profile counts
 * are computed via a single CTE to avoid N+1 queries.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {{id: number, slug: string, rulesConfig?: object}} tenant  already-resolved tenant row
 * @param {string|null} [trackCode]
 */
export async function computeCohortStats(db, tenant, trackCode = null) {
  const tenantId = tenant.id;
  const rules = getRulesForTenant(tenant);

  const [cohortResult, summaryResult, reviewTurnaround] = await Promise.all([
    db.execute(sql`
      WITH plan_ec AS (
        SELECT pc.plan_id, SUM(c.ec) AS total_ec
        FROM plan_courses pc
        JOIN plans p ON p.id = pc.plan_id
        JOIN courses c ON c.tenant_id = ${tenantId} AND c.code = pc.course_code
        WHERE pc.variant = p.active_variant
        GROUP BY pc.plan_id
      ),
      plan_profile AS (
        SELECT pc.plan_id, COUNT(*) AS profile_count
        FROM plan_courses pc
        JOIN plans p ON p.id = pc.plan_id
        JOIN courses c ON c.tenant_id = ${tenantId} AND c.code = pc.course_code
        WHERE c.type = 'profile'
          AND p.profile_code IS NOT NULL
          AND c.profile_codes @> to_jsonb(p.profile_code)
        GROUP BY pc.plan_id
      )
      SELECT DISTINCT ON (u.id)
        u.id AS user_id,
        u.name AS user_name,
        u.email AS user_email,
        p.id AS plan_id,
        p.track_code,
        p.profile_code,
        COALESCE(pe.total_ec, 0) AS total_ec,
        COALESCE(pp.profile_count, 0) AS profile_count,
        s.id AS submission_id,
        s.status AS submission_status,
        s.submitted_at
      FROM submissions s
      JOIN plans p ON p.id = s.plan_id
      JOIN users u ON u.id = p.user_id
      LEFT JOIN plan_ec pe ON pe.plan_id = p.id
      LEFT JOIN plan_profile pp ON pp.plan_id = p.id
      WHERE s.tenant_id = ${tenantId}
      ORDER BY u.id, s.submitted_at DESC
    `),

    db.execute(sql`
      SELECT
        COUNT(DISTINCT p.user_id)::int AS total_plans,
        COUNT(DISTINCT s.user_id)::int AS submitted_plans
      FROM plans p
      LEFT JOIN submissions s ON s.plan_id = p.id AND s.tenant_id = ${tenantId}
      WHERE p.tenant_id = ${tenantId}
    `),

    getReviewTurnaround(db, tenantId, trackCode),
  ]);

  const summary = toRows(summaryResult)[0] || { total_plans: 0, submitted_plans: 0 };
  const totalPlans = Number(summary.total_plans);
  const submittedPlans = Number(summary.submitted_plans);

  const { avgHours, totalReviewed, oldestPendingHours } = reviewTurnaround;
  const turnaround = { avgHours, totalReviewed, oldestPendingHours };

  const rows = toRows(cohortResult).map((r) => {
    const totalEc = r.total_ec !== null ? Number(r.total_ec) : null;
    const profileCount = Number(r.profile_count || 0);
    return {
      userId: r.user_id,
      userName: r.user_name,
      userEmail: r.user_email,
      planId: r.plan_id,
      trackCode: r.track_code,
      profileCode: r.profile_code,
      totalEc,
      submissionId: r.submission_id,
      submissionStatus: r.submission_status,
      submittedAt: utcIso(r.submitted_at),
      flags: {
        ecOutOfRange: ecOutOfRange(totalEc, rules),
        noProfileCourse: noProfileCourseFlag(r.profile_code, profileCount),
      },
    };
  });

  return {
    rows,
    summary: {
      totalPlans,
      submittedPlans,
      notSubmittedCount: totalPlans - submittedPlans,
    },
    turnaround,
    rules,
    computedAt: new Date().toISOString(),
  };
}
