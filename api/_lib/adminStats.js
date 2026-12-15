// Cohort-wide aggregations for the admin dashboard, extracted from
// api/admin/[action].js so the SAME implementation backs both the dashboard
// HTTP handlers (handleDashboard/handleRateLimits) and the admin agent tools
// (api/_lib/adminTools.js) — one source of truth, no logic drift between
// "what the dashboard page shows" and "what the AI assistant can ask about".
//
// Every export takes `db` (caller-resolved, same Drizzle handle the route
// already has) and a `tenantId` — every query is scoped to that tenant.

import { and, desc, eq, gt, sql } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { currentPlansCte, MIN_COHORT_K, toRows } from "./admin/shared.js";
import { RATE_LIMIT_PER_MONTH } from "./aiRequestGuard.js";
import { utcIso } from "./utcIso.js";

// Selectable windows for the dashboard's time-boxed panels. `all` maps to
// null, i.e. no lower bound. Kept here rather than in the route so the HTTP
// handler and the admin agent tool cannot drift on what a range means.
export const DASHBOARD_RANGES = { 30: 30, 90: 90, all: null };
const DEFAULT_RANGE_DAYS = 30;

// Belt-and-braces for the SQL HAVING floor: drops any row whose `key` count is
// below k, so a query that loses its HAVING still cannot leak a small group.
const floored = (res, key) => toRows(res).filter((r) => Number(r[key]) >= MIN_COHORT_K);

/**
 * Dashboard overview: plan/user/share counts, AI adoption,
 * top electives, track/profile distribution, conflict analytics, recent
 * activity.
 *
 * All-time tiles (planCount, userCount, planBCount, shareCount, studentCount,
 * avgCourses, topElectives, conflict analytics) ignore `rangeDays` entirely —
 * only the event-derived panels are windowed, and the returned `rangeDays` is
 * what the UI must label them with.
 *
 * Privacy floor: every panel describing what students chose (electives,
 * tracks, profiles, conflicts, workload, affinities) counts DISTINCT students
 * and drops groups below MIN_COHORT_K (admin/shared.js) in SQL, so a
 * sub-threshold cell never leaves the database. Whole-tenant totals (counts,
 * share funnel, event-type activity) are operational and carry no floor.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{includeAffinities?: boolean, includeRecentEvents?: boolean, rangeDays?: number|null}} [options]
 */
export async function getDashboardStats(db, tenantId, options = {}) {
  const tid = tenantId;
  const { includeAffinities = true, includeRecentEvents = true, rangeDays = DEFAULT_RANGE_DAYS } = options;
  // `rangeDays: null` means all-time. Rather than branching every windowed
  // query on a nullable filter, all-time uses the epoch as its lower bound —
  // `created_at > 1970-01-01` is true for every row this app can write, so
  // there is exactly one code path and no conditional SQL to get wrong.
  const windowStart = rangeDays ? new Date(Date.now() - rangeDays * 24 * 60 * 60 * 1000) : new Date(0);

  const [
    planCountRow,
    userCountRow,
    planBCountRow,
    shareCountRow,
    aiUsersInRangeRow,
    topElectives,
    trackDist,
    profileDist,
    eventCounts,
    activityByDay,
    recentEvents,
  ] = await Promise.all([
    db.select({ c: sql`count(*)` }).from(schema.plans).where(eq(schema.plans.tenantId, tid)),
    db
      .select({ c: sql`count(distinct ${schema.plans.userId})` })
      .from(schema.plans)
      .where(eq(schema.plans.tenantId, tid)),
    db
      .select({ c: sql`count(*)` })
      .from(schema.plans)
      .where(and(eq(schema.plans.tenantId, tid), eq(schema.plans.activeVariant, "B"))),
    db
      .select({ c: sql`count(*)` })
      .from(schema.shares)
      .leftJoin(schema.plans, eq(schema.shares.planId, schema.plans.id))
      .where(eq(schema.plans.tenantId, tid)),
    db
      .select({ c: sql`count(distinct ${schema.events.userId})` })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.tenantId, tid),
          eq(schema.events.type, "ai_call"),
          gt(schema.events.createdAt, windowStart)
        )
      ),
    // `frequency` = distinct students whose current plan (active variant only)
    // holds the elective — Plan B copies and stale plans no longer double-count.
    db.execute(sql`
      WITH ${currentPlansCte(tid)}
      SELECT pc.course_code, count(DISTINCT cp.user_id) AS frequency
      FROM current_plans cp
      JOIN plan_courses pc ON pc.plan_id = cp.id AND pc.variant = cp.active_variant
      WHERE pc.display_type = 'elective'
      GROUP BY 1
      HAVING count(DISTINCT cp.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
      LIMIT 10
    `),
    db.execute(sql`
      WITH ${currentPlansCte(tid)}
      SELECT cp.track_code, count(DISTINCT cp.user_id) AS count
      FROM current_plans cp
      WHERE cp.track_code IS NOT NULL
      GROUP BY 1
      HAVING count(DISTINCT cp.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
    `),
    db.execute(sql`
      WITH ${currentPlansCte(tid)}
      SELECT cp.profile_code, count(DISTINCT cp.user_id) AS count
      FROM current_plans cp
      WHERE cp.profile_code IS NOT NULL
      GROUP BY 1
      HAVING count(DISTINCT cp.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
    `),
    db.execute(
      sql`select type, count(*) as count from events where tenant_id=${tid} and created_at > ${windowStart} group by type order by count desc`
    ),
    // Follows the selected range like every other windowed panel. It used to
    // be pinned to 14 days while the breakdown beside it covered 30, so the
    // two never agreed on what "recently" meant.
    db.execute(
      sql`select date_trunc('day', created_at) as day, count(*) as count from events where tenant_id=${tid} and created_at > ${windowStart} group by day order by day`
    ),
    includeRecentEvents
      ? db
          .select({
            id: schema.events.id,
            type: schema.events.type,
            userEmail: schema.users.email,
            payload: schema.events.payload,
            createdAt: schema.events.createdAt,
          })
          .from(schema.events)
          .leftJoin(schema.users, eq(schema.events.userId, schema.users.id))
          .where(eq(schema.events.tenantId, tid))
          .orderBy(desc(schema.events.createdAt))
          .limit(20)
      : Promise.resolve([]),
  ]);

  // Average plan size + suggestion-learning health. These tables already
  // power the feedback loop in affinity.js; returning their aggregate state
  // makes the existing dashboard panel truthful instead of permanently
  // hiding it behind `suggestionStats: null`.
  const [avgRow, suggestionBatchesRow, suggestionTotalsRow, topAffinitiesRow] = await Promise.all([
    // Per student's current plan, active variant only — averaging every plan
    // row let abandoned duplicates (and Plan B copies) skew the size.
    db.execute(sql`
      WITH ${currentPlansCte(tid)}
      SELECT avg(cnt) AS avg FROM (
        SELECT count(*) AS cnt
        FROM current_plans cp
        JOIN plan_courses pc ON pc.plan_id = cp.id AND pc.variant = cp.active_variant
        GROUP BY cp.id
      ) sub
    `),
    db.execute(sql`
      SELECT count(*)::int AS total_batches,
             coalesce(sum(jsonb_array_length(suggested_codes)), 0)::int AS total_suggestions
      FROM ai_suggestions
      WHERE tenant_id = ${tid}
    `),
    db.execute(sql`
      SELECT coalesce(sum(suggested_count), 0)::int AS suggested,
             coalesce(sum(accepted_count), 0)::int AS accepted
      FROM course_keyword_affinity
      WHERE tenant_id = ${tid}
    `),
    // Floored on plan_count. Limitation: course_keyword_affinity stores no user
    // ids, so plan_count counts plan saves, not distinct students — one
    // student saving five times can still clear k. It is the strongest floor
    // this table allows; suggestion-only rows (plan_count 0) are dropped.
    includeAffinities
      ? db.execute(sql`
          SELECT keyword, course_code, plan_count, suggested_count, accepted_count
          FROM course_keyword_affinity
          WHERE tenant_id = ${tid}
            AND plan_count >= ${MIN_COHORT_K}
          ORDER BY (plan_count + 2 * accepted_count) DESC, plan_count DESC, course_code ASC
          LIMIT 10
        `)
      : Promise.resolve({ rows: [] }),
  ]);

  // ── Conflict analytics (plan_validation events) ──────────────────────────────
  // conflictTypes / prereqCourses / workloadByQuarter: `count` is DISTINCT
  // STUDENTS who hit that conflict (it used to be validation events, so one
  // student re-checking a plan ten times read as ten), floored at k.
  // Anonymous events (no user_id) are not counted. The funnel stays whole-tenant.
  const [conflictTypesRow, prereqCoursesRow, funnelRow, workloadRow, studentCountRow] = await Promise.all([
    // Most common conflict types (unnest the JSON array of finding types)
    db.execute(sql`
      SELECT ft.conflict_type, count(DISTINCT e.user_id) AS count
      FROM events e
      CROSS JOIN LATERAL jsonb_array_elements_text(e.payload->'findingTypes') AS ft(conflict_type)
      WHERE e.tenant_id=${tid} AND e.type='plan_validation'
        AND jsonb_typeof(e.payload->'findingTypes') = 'array'
      GROUP BY 1
      HAVING count(DISTINCT e.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
    `),
    // Top courses appearing in prerequisite conflicts
    db.execute(sql`
      SELECT pcx.course_code, count(DISTINCT e.user_id) AS count
      FROM events e
      CROSS JOIN LATERAL jsonb_array_elements_text(e.payload->'prerequisiteConflicts') AS pcx(course_code)
      WHERE e.tenant_id=${tid} AND e.type='plan_validation'
        AND jsonb_typeof(e.payload->'prerequisiteConflicts') = 'array'
      GROUP BY 1
      HAVING count(DISTINCT e.user_id) >= ${MIN_COHORT_K}
      ORDER BY 2 DESC, 1
      LIMIT 10
    `),
    // Share funnel: attempts / passed / blocked
    db.execute(sql`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE (payload->>'resultedInShare')='true')::int AS shared,
        COUNT(*) FILTER (WHERE (payload->>'resultedInShare')='false')::int AS blocked
      FROM events
      WHERE tenant_id=${tid} AND type='plan_validation'
    `),
    // Quarter workload hotspots (quarters where students most often overload/underload)
    db.execute(sql`
      SELECT (wi.issue->>'quarter')::int AS quarter, count(DISTINCT e.user_id) AS count
      FROM events e
      CROSS JOIN LATERAL jsonb_array_elements(e.payload->'workloadIssues') AS wi(issue)
      WHERE e.tenant_id=${tid} AND e.type='plan_validation'
        AND jsonb_typeof(e.payload->'workloadIssues') = 'array'
      GROUP BY 1
      HAVING count(DISTINCT e.user_id) >= ${MIN_COHORT_K}
      ORDER BY 1
    `),
    // Students with a current plan — the population every per-student panel
    // above draws from (planCount/userCount stay the raw row counts).
    db.execute(sql`WITH ${currentPlansCte(tid)} SELECT count(*)::int AS c FROM current_plans`),
  ]);

  const conflictStats = {
    conflictTypes: floored(conflictTypesRow, "count").map((r) => ({
      conflict_type: r.conflict_type,
      count: Number(r.count),
    })),
    prereqCourses: floored(prereqCoursesRow, "count").map((r) => ({
      course_code: r.course_code,
      count: Number(r.count),
    })),
    funnel: {
      total: Number(toRows(funnelRow)[0]?.total ?? 0),
      shared: Number(toRows(funnelRow)[0]?.shared ?? 0),
      blocked: Number(toRows(funnelRow)[0]?.blocked ?? 0),
    },
    workloadByQuarter: floored(workloadRow, "count").map((r) => ({
      quarter: Number(r.quarter),
      count: Number(r.count),
    })),
  };

  const suggestionBatches = toRows(suggestionBatchesRow)[0] || {};
  const suggestionTotals = toRows(suggestionTotalsRow)[0] || {};
  const totalBatches = Number(suggestionBatches.total_batches) || 0;
  const totalSuggestions = Number(suggestionBatches.total_suggestions) || 0;
  const suggested = Number(suggestionTotals.suggested) || 0;
  const accepted = Number(suggestionTotals.accepted) || 0;
  const suggestionStats =
    totalBatches || totalSuggestions || suggested || accepted
      ? {
          totalBatches,
          totalSuggestions,
          suggested,
          accepted,
          acceptanceRate: suggested ? Math.round((accepted / suggested) * 100) : null,
          measurement:
            "Keyword-course observations after a plan save; excludes suggestion batches without a subsequent save.",
        }
      : null;

  return {
    planCount: Number(planCountRow[0]?.c ?? 0),
    userCount: Number(userCountRow[0]?.c ?? 0),
    studentCount: Number(toRows(studentCountRow)[0]?.c ?? 0),
    planBCount: Number(planBCountRow[0]?.c ?? 0),
    shareCount: Number(shareCountRow[0]?.c ?? 0),
    rangeDays: rangeDays ?? null,
    aiUsersInRange: Number(aiUsersInRangeRow[0]?.c ?? 0),
    avgCourses: avgRow.rows?.[0]?.avg ? Math.round(Number(avgRow.rows[0].avg)) : null,
    topElectives: floored(topElectives, "frequency").map((r) => ({
      course_code: r.course_code,
      frequency: r.frequency,
    })),
    trackDistribution: floored(trackDist, "count").map((r) => ({ track_code: r.track_code, count: r.count })),
    profileDistribution: floored(profileDist, "count").map((r) => ({
      profile_code: r.profile_code,
      count: r.count,
    })),
    topTags: [],
    topKeywords: [],
    topAffinities: floored(topAffinitiesRow, "plan_count").map((r) => ({
      keyword: r.keyword,
      course_code: r.course_code,
      plan_count: Number(r.plan_count) || 0,
      suggested_count: Number(r.suggested_count) || 0,
      accepted_count: Number(r.accepted_count) || 0,
    })),
    suggestionStats,
    conflictStats,
    eventCounts: toRows(eventCounts).map((r) => ({ type: r.type, count: r.count })),
    activityByDay: toRows(activityByDay).map((r) => ({ day: utcIso(r.day), count: r.count })),
    recentEvents: recentEvents.map((e) => ({
      id: e.id,
      type: e.type,
      userEmail: e.userEmail || "system",
      payload: typeof e.payload === "string" ? JSON.parse(e.payload) : e.payload,
      createdAt: e.createdAt,
    })),
  };
}

// ── Open-ended event aggregation (bounded, no arbitrary SQL) ─────────────────
//
// Lets the admin agent discover metrics that aren't pre-computed above,
// without ever constructing a free-form query: `groupBy` and `payloadKey`
// are both hard allow-lists, so the model can request a *dimension* but
// never raw SQL. Every query stays tenant_id-scoped and every group is
// floored at MIN_COHORT_K distinct users — not events — to avoid
// de-anonymising small groups (same floor as coordinatorStats.js).

const EVENT_GROUP_BY = new Set(["type", "day", "payload"]);
// payload->>key values worth grouping by, drawn from the event types this
// app actually writes (see api/admin/[action].js, api/plans.js, api/share.js,
// api/submissions/[action].js, api/_lib/aiRequestGuard.js).
const EVENT_PAYLOAD_KEYS = new Set(["mode", "decision", "newRole", "resultedInShare", "findingTypes"]);
// findingTypes is a JSON array (per plan_validation event), so it needs
// jsonb_array_elements_text instead of a plain payload->>key extraction.
const ARRAY_PAYLOAD_KEYS = new Set(["findingTypes"]);
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const MAX_SINCE_DAYS = 365;
const DEFAULT_SINCE_DAYS = 30;

/**
 * One parameterised, tenant-scoped, read-only aggregation over the `events`
 * table — count rows grouped by event `type`, by `day`, or by a whitelisted
 * `payload->>payloadKey`. No string interpolation of caller input into SQL;
 * `groupBy`/`payloadKey` are validated against allow-lists before any query
 * is built, so an out-of-list value throws rather than ever reaching SQL.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {{eventType?: string, since?: string, groupBy?: string, payloadKey?: string, limit?: number}} opts
 */
export async function aggregateEvents(db, tenantId, opts = {}) {
  const { eventType, since, groupBy = "type", payloadKey, limit } = opts;

  if (!EVENT_GROUP_BY.has(groupBy)) {
    throw new Error(`groupBy must be one of: ${[...EVENT_GROUP_BY].join(", ")}`);
  }
  if (groupBy === "payload" && !EVENT_PAYLOAD_KEYS.has(payloadKey)) {
    throw new Error(`payloadKey must be one of: ${[...EVENT_PAYLOAD_KEYS].join(", ")} when groupBy="payload"`);
  }

  const requestedSince = since ? new Date(since) : new Date(Date.now() - DEFAULT_SINCE_DAYS * 24 * 60 * 60 * 1000);
  if (Number.isNaN(requestedSince.getTime())) throw new Error("Invalid `since` date");
  const oldestAllowed = new Date(Date.now() - MAX_SINCE_DAYS * 24 * 60 * 60 * 1000);
  const sinceDate = requestedSince < oldestAllowed ? oldestAllowed : requestedSince;

  const cappedLimit = Math.min(Math.max(1, Number(limit) || DEFAULT_LIMIT), MAX_LIMIT);
  const typeFilter = eventType ? sql`AND e.type = ${eventType}` : sql``;

  // `count` stays the event count (the response shape the agent tool knows);
  // `users` exists only to apply the k floor on distinct people.
  const floor = sql`HAVING count(DISTINCT e.user_id) >= ${MIN_COHORT_K}`;
  let result;
  if (groupBy === "type") {
    result = await db.execute(sql`
      SELECT e.type AS group_key, count(*)::int AS count, count(DISTINCT e.user_id)::int AS users
      FROM events e
      WHERE e.tenant_id = ${tenantId} AND e.created_at >= ${sinceDate} ${typeFilter}
      GROUP BY 1
      ${floor}
      ORDER BY 2 DESC
      LIMIT ${cappedLimit}
    `);
  } else if (groupBy === "day") {
    result = await db.execute(sql`
      SELECT date_trunc('day', e.created_at) AS group_key, count(*)::int AS count, count(DISTINCT e.user_id)::int AS users
      FROM events e
      WHERE e.tenant_id = ${tenantId} AND e.created_at >= ${sinceDate} ${typeFilter}
      GROUP BY 1
      ${floor}
      ORDER BY 1
      LIMIT ${cappedLimit}
    `);
  } else if (ARRAY_PAYLOAD_KEYS.has(payloadKey)) {
    result = await db.execute(sql`
      SELECT k.group_key, count(*)::int AS count, count(DISTINCT e.user_id)::int AS users
      FROM events e
      CROSS JOIN LATERAL jsonb_array_elements_text(e.payload->${payloadKey}) AS k(group_key)
      WHERE e.tenant_id = ${tenantId} AND e.created_at >= ${sinceDate} ${typeFilter}
        AND jsonb_typeof(e.payload->${payloadKey}) = 'array'
      GROUP BY 1
      ${floor}
      ORDER BY 2 DESC
      LIMIT ${cappedLimit}
    `);
  } else {
    result = await db.execute(sql`
      SELECT e.payload->>${payloadKey} AS group_key, count(*)::int AS count, count(DISTINCT e.user_id)::int AS users
      FROM events e
      WHERE e.tenant_id = ${tenantId} AND e.created_at >= ${sinceDate} ${typeFilter}
        AND e.payload->>${payloadKey} IS NOT NULL
      GROUP BY 1
      ${floor}
      ORDER BY 2 DESC
      LIMIT ${cappedLimit}
    `);
  }

  // HAVING already floors in SQL; this filter is belt-and-braces so a group
  // below k never reaches the agent even if a query loses its HAVING.
  const rows = toRows(result)
    .filter((r) => Number(r.users) >= MIN_COHORT_K)
    .map((r) => ({ group: groupBy === "day" ? utcIso(r.group_key) : r.group_key, count: Number(r.count) }));

  return {
    groupBy,
    payloadKey: groupBy === "payload" ? payloadKey : null,
    eventType: eventType || null,
    since: sinceDate.toISOString(),
    rows,
  };
}

// Track the real student cap (aiRequestGuard.js) rather than a hardcoded
// number, so the admin dashboard's "limited"/"warning" labels stay truthful
// when the cap moves. A hardcoded 10 here mislabelled users as "limited" at
// half the actual 20/month budget.
const RATE_LIMIT_THRESHOLD = RATE_LIMIT_PER_MONTH;

/**
 * Per-student AI usage this calendar month vs. the student rate-limit
 * threshold. Identical to the body that used to live inline in
 * handleRateLimits — pure extraction.
 *
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 */
export async function getRateLimitUsage(db, tenantId) {
  const now = new Date();
  // UTC month start — enforcement in aiRequestGuard.js resets on the 1st in
  // UTC, so a local-time start would report a different window than the cap
  // actually counts.
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const events = await db
    .select({
      userId: schema.events.userId,
      userEmail: schema.users.email,
      payload: schema.events.payload,
    })
    .from(schema.events)
    .leftJoin(schema.users, eq(schema.events.userId, schema.users.id))
    .where(
      and(
        eq(schema.events.tenantId, tenantId),
        eq(schema.events.type, "ai_call"),
        gt(schema.events.createdAt, startOfMonth)
      )
    );

  const userCalls = {};
  events.forEach((e) => {
    // Anonymous/system ai_calls have no userId — bucketing them under a
    // synthetic "unknown" user compared an aggregate of many callers against
    // the PER-user threshold (and inflated tenantCount). They're governed by
    // the anon caps in aiRequestGuard.js, not by this per-student view.
    if (!e.userId) return;
    // admin:* modes run on the separate admin budget (checkAdminAiRateLimit),
    // so they must not count against the student cap shown here.
    const mode = e.payload?.mode;
    if (typeof mode === "string" && mode.startsWith("admin:")) return;
    const email = e.userEmail || "unknown";
    userCalls[email] = (userCalls[email] || 0) + 1;
  });

  const users = Object.entries(userCalls)
    .map(([email, count]) => ({
      email,
      aiCallsThisMonth: count,
      status: count >= RATE_LIMIT_THRESHOLD ? "limited" : count >= RATE_LIMIT_THRESHOLD * 0.8 ? "warning" : "ok",
    }))
    .sort((a, b) => b.aiCallsThisMonth - a.aiCallsThisMonth);

  return { users, threshold: RATE_LIMIT_THRESHOLD, tenantCount: users.length };
}
