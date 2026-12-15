// Owner-only analytics dashboard: the 25-tile weekly summary + 4 funnels from
// docs/analytics-spec.md §6/§10, read straight from our own Postgres tables
// rather than PostHog (docs/archive/owner-analytics-dashboard-plan.md — the
// founder chose this over PostHog's own UI/API on 2026-09-01). Sibling to
// ownerStats.js, not merged into it — same "un-tenant-scoped queries live
// here" invariant, same pure `async (db) => {...}` convention.
//
// Event names/payload keys below are the CORRECTED set from the plan's Mode A
// review, verified against actual emit sites, not the (partly stale)
// analytics spec doc: plan_reviewed (not submission_reviewed), track_selected
// / profile_completed (not the "onboarding_" prefixed names), ai_accepted
// (not ai_suggestion_accepted), payload->>'askedAi' (not 'asked_ai'),
// payload->>'hasBlockingErrors' (plan_validation has no 'gate' key).
//
// Nine probe rows exist in production `events` (analytics-spec.md §16.7,
// tagged payload->>'probe' like 'post-deploy-w0w6%', 2026-08-29T14:29Z) —
// excluded from every windowed query below, defensively, even where the
// window wouldn't currently reach that date.

import { sql } from "drizzle-orm";
import { toRows } from "./admin/shared.js";

// Every events-table query in this file should carry this to stay clear of
// the nine tagged probe rows from analytics-spec.md §16.7.
const NOT_PROBE = sql`(payload->>'probe' is null or payload->>'probe' not like 'post-deploy-w0w6%')`;

/**
 * Shared identity-stitch CTEs: `session_started` fires pre-auth (user_id
 * null, anon_id set); every later funnel/lifecycle event is user_id-only.
 * `anon_to_user` links them via rows written post-sign-in that carry both
 * ids; `identified_sessions`/`first_visit` resolve every session_started row
 * to a stitched identity and each identity's first-ever visit timestamp.
 * Reused by getRetentionTiles and the F1 funnel — do not copy this text a
 * third time, extend this fragment instead.
 * @returns {ReturnType<typeof sql>}
 */
function firstVisitCte() {
  return sql`
    anon_to_user as (
      select distinct anon_id, user_id from events
      where user_id is not null and anon_id is not null
    ),
    identified_sessions as (
      select coalesce(e.user_id, a2u.user_id) as identity, e.created_at
      from events e
      left join anon_to_user a2u on a2u.anon_id = e.anon_id
      where e.type = 'session_started' and ${NOT_PROBE}
    ),
    first_visit as (
      select identity, min(created_at) as t0
      from identified_sessions
      where identity is not null
      group by identity
    )
  `;
}

// ── 🟢 Acquisition ───────────────────────────────────────────────────────────

/**
 * Tiles 1-3: new sign-ups by tenant (7d), activation rate (7d cohort),
 * AI-on-entry rate (7d). auth_sign_up's own tenant_id is null by design
 * (analytics-spec.md §5.1) — tile 1 attributes via memberships, never
 * events.tenant_id on auth_sign_up rows. Activation = auth_sign_up followed
 * by a later course_added for the same user (§5.2's definition), so a
 * self-join, not two independent counts, or a prior week's signup who
 * activates this week inflates the numerator against this week's cohort.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getAcquisitionTiles(db) {
  const [signupsByTenantRow, activationRow, aiOnEntryRow] = await Promise.all([
    db.execute(sql`
      select t.slug as tenant_slug, count(distinct e.user_id)::int as c
      from events e
      join memberships m on m.user_id = e.user_id
      join tenants t on t.id = m.tenant_id
      where e.type = 'auth_sign_up' and e.created_at >= now() - interval '7 days' and ${NOT_PROBE}
      group by t.slug
      order by t.slug
    `),
    db.execute(sql`
      with signups as (
        select user_id, min(created_at) as signup_at from events
        where type = 'auth_sign_up' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
        group by user_id
      ),
      activated as (
        select distinct s.user_id from signups s
        join events c on c.user_id = s.user_id and c.type = 'course_added' and c.created_at >= s.signup_at and ${NOT_PROBE}
      )
      select
        (select count(*) from signups)::int as signups,
        (select count(*) from activated)::int as activated
    `),
    db.execute(sql`
      select
        count(*) filter (where payload->>'askedAi' = 'true')::int as asked,
        count(*)::int as total
      from events
      where type = 'profile_completed' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
    `),
  ]);

  const signupsByTenant = toRows(signupsByTenantRow).map((r) => ({
    tenantSlug: r.tenant_slug,
    count: Number(r.c) || 0,
  }));
  const a = toRows(activationRow)[0] || {};
  const signups = Number(a.signups) || 0;
  const activated = Number(a.activated) || 0;
  const ai = toRows(aiOnEntryRow)[0] || {};
  const total = Number(ai.total) || 0;

  return {
    newSignupsByTenant: signupsByTenant,
    activationRate: signups > 0 ? activated / signups : null,
    aiOnEntryRate: total > 0 ? (Number(ai.asked) || 0) / total : null,
  };
}

// ── 🔵 Engagement ────────────────────────────────────────────────────────────

/**
 * Tiles 4, 6-7 (tile 5 — stickiness — is computed by the caller from
 * ownerStats.js's getActiveIdentityCounts, whose 1d/30d windows already match
 * what "DAU/MAU" needs; no reason to duplicate that query here). WAU by
 * tenant uses events.tenant_id directly (unlike auth_sign_up, this column is
 * populated normally for general activity). Median session duration groups
 * on the real events.session_id COLUMN, never payload->>'session_id' (the
 * write path strips that key from the jsonb — analytics-spec.md §16.1/this
 * plan's own correction) and takes MAX(duration_s) per session before the
 * median, since a page refresh emits more than one session_ended row for the
 * same session_id.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getEngagementTiles(db) {
  const [wauRow, returningRow, durationRow] = await Promise.all([
    db.execute(sql`
      select t.slug as tenant_slug, count(distinct coalesce(e.user_id::text, e.anon_id))::int as c
      from events e
      join tenants t on t.id = e.tenant_id
      where e.created_at >= now() - interval '7 days' and ${NOT_PROBE}
      group by t.slug
      order by t.slug
    `),
    db.execute(sql`
      select
        count(*) filter (where payload->>'is_returning' = 'true')::int as returning,
        count(*)::int as total
      from events
      where type = 'session_started' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
    `),
    db.execute(sql`
      with per_session as (
        select session_id, max((payload->>'duration_s')::int) as dur
        from events
        where type = 'session_ended' and session_id is not null
          and created_at >= now() - interval '7 days' and ${NOT_PROBE}
        group by session_id
      )
      select percentile_cont(0.5) within group (order by dur) as median_s from per_session
    `),
  ]);

  const ret = toRows(returningRow)[0] || {};
  const total = Number(ret.total) || 0;

  return {
    wauByTenant: toRows(wauRow).map((r) => ({ tenantSlug: r.tenant_slug, count: Number(r.c) || 0 })),
    returningRate: total > 0 ? (Number(ret.returning) || 0) / total : null,
    medianSessionDurationS: toRows(durationRow)[0]?.median_s != null ? Number(toRows(durationRow)[0].median_s) : null,
  };
}

// ── 📋 Plans ─────────────────────────────────────────────────────────────────

/**
 * Tiles 8-11. Tile 8 reads `plans.created_at` directly, not the
 * `plan_created` event (the table is the source of truth). Tile 9 self-joins
 * each user's first `track_selected` to their first later `plan_submitted`.
 * Tile 10 reuses tile 2's activation definition, windowed 30d. Tile 11 reads
 * `payload->>'hasBlockingErrors'` (the corrected key — plan_validation has no
 * `gate` field) and is explicitly a *validation-attempt* rate, not a
 * submission-attempt rate — label it that way in the UI.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getPlanTiles(db) {
  const [createdRow, timeToFirstPlanRow, submissionRateRow, validationRow] = await Promise.all([
    db.execute(sql`select count(*)::int as c from plans where created_at >= now() - interval '7 days'`),
    db.execute(sql`
      with first_track as (
        select user_id, min(created_at) as t from events
        where type = 'track_selected' and ${NOT_PROBE}
        group by user_id
      ),
      first_submit as (
        select user_id, min(created_at) as t from events
        where type = 'plan_submitted' and ${NOT_PROBE}
        group by user_id
      )
      select percentile_cont(0.5) within group (order by extract(epoch from (fs.t - ft.t)) / 60) as median_minutes
      from first_track ft
      join first_submit fs on fs.user_id = ft.user_id and fs.t >= ft.t
    `),
    db.execute(sql`
      with signups as (
        select user_id, min(created_at) as signup_at from events
        where type = 'auth_sign_up' and created_at >= now() - interval '30 days' and ${NOT_PROBE}
        group by user_id
      ),
      activated as (
        select distinct s.user_id, s.signup_at from signups s
        join events c on c.user_id = s.user_id and c.type = 'course_added' and c.created_at >= s.signup_at and ${NOT_PROBE}
      ),
      submitted as (
        select distinct a.user_id from activated a
        join events p on p.user_id = a.user_id and p.type = 'plan_submitted' and p.created_at >= a.signup_at and ${NOT_PROBE}
      )
      select
        (select count(*) from activated)::int as activated,
        (select count(*) from submitted)::int as submitted
    `),
    db.execute(sql`
      select
        count(*) filter (where (payload->>'hasBlockingErrors')::bool)::int as blocked,
        count(*)::int as total
      from events
      where type = 'plan_validation' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
    `),
  ]);

  const sub = toRows(submissionRateRow)[0] || {};
  const activated = Number(sub.activated) || 0;
  const val = toRows(validationRow)[0] || {};
  const valTotal = Number(val.total) || 0;
  const t2fp = toRows(timeToFirstPlanRow)[0]?.median_minutes;

  return {
    plansCreatedThisWeek: toRows(createdRow)[0]?.c ?? 0,
    medianTimeToFirstPlanMinutes: t2fp != null ? Number(t2fp) : null,
    submissionRate30d: activated > 0 ? (Number(sub.submitted) || 0) / activated : null,
    validationBlockRate: valTotal > 0 ? (Number(val.blocked) || 0) / valTotal : null,
  };
}

// ── 🤖 AI ────────────────────────────────────────────────────────────────────

/**
 * Tiles 12-15. Tile 13's numerator is `ai_accepted` ONLY — `ai_move_accepted`
 * and `ai_removal_accepted` are separate event types describing different
 * actions (moving/removing a course due to a suggestion, not accepting a
 * suggested course to add), so mixing them into "accept rate" would change
 * what the metric measures (plan's own open question — resolved this way,
 * see the implementation report). Tile 15 never adds quality_api_error into
 * the numerator — a pre-stream AI failure writes one of each type, so summing
 * double-counts (analytics-spec.md §1.5).
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getAiTiles(db) {
  const [byModeRow, acceptRow, liftRow, errorRow] = await Promise.all([
    db.execute(sql`
      select payload->>'mode' as mode, count(*)::int as c
      from events
      where type = 'ai_call' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
      group by mode
      order by c desc
    `),
    db.execute(sql`
      select
        (select count(*)::int from events where type = 'ai_suggested' and created_at >= now() - interval '7 days' and ${NOT_PROBE}) as suggested,
        (select count(*)::int from events where type = 'ai_accepted' and created_at >= now() - interval '7 days' and ${NOT_PROBE}) as accepted
    `),
    db.execute(sql`
      with ai_users as (select distinct user_id from events where type = 'ai_accepted' and ${NOT_PROBE}),
      all_signups as (select distinct user_id from events where type = 'auth_sign_up' and ${NOT_PROBE}),
      submitted as (select distinct user_id from events where type = 'plan_submitted' and ${NOT_PROBE})
      select
        (select count(*) from all_signups a join ai_users u on u.user_id = a.user_id)::int as ai_total,
        (select count(*) from all_signups a join ai_users u on u.user_id = a.user_id join submitted s on s.user_id = a.user_id)::int as ai_submitted,
        (select count(*) from all_signups a where a.user_id not in (select user_id from ai_users))::int as non_ai_total,
        (select count(*) from all_signups a join submitted s on s.user_id = a.user_id where a.user_id not in (select user_id from ai_users))::int as non_ai_submitted
    `),
    db.execute(sql`
      select
        (select count(*)::int from events where type = 'quality_ai_error' and created_at >= now() - interval '7 days' and ${NOT_PROBE}) as errors,
        (select count(*)::int from events where type = 'ai_call' and created_at >= now() - interval '7 days' and ${NOT_PROBE}) as calls
    `),
  ]);

  const acc = toRows(acceptRow)[0] || {};
  const suggested = Number(acc.suggested) || 0;
  const lift = toRows(liftRow)[0] || {};
  const aiTotal = Number(lift.ai_total) || 0;
  const nonAiTotal = Number(lift.non_ai_total) || 0;
  const aiRate = aiTotal > 0 ? (Number(lift.ai_submitted) || 0) / aiTotal : null;
  const nonAiRate = nonAiTotal > 0 ? (Number(lift.non_ai_submitted) || 0) / nonAiTotal : null;
  const err = toRows(errorRow)[0] || {};
  const calls = Number(err.calls) || 0;

  return {
    callsByMode: toRows(byModeRow).map((r) => ({ mode: r.mode, count: Number(r.c) || 0 })),
    acceptRate: suggested > 0 ? (Number(acc.accepted) || 0) / suggested : null,
    assistedSubmissionLift: aiRate != null && nonAiRate != null ? aiRate - nonAiRate : null,
    errorRate: calls > 0 ? (Number(err.errors) || 0) / calls : null,
  };
}

// ── 📬 Review ────────────────────────────────────────────────────────────────

/**
 * Tiles 16-19. 16-18 source from the `submissions` TABLE (status,
 * submitted_at, decided_at), not `plan_reviewed` events — a deliberately
 * different number from coordinatorStats.js's existing per-tenant turnaround
 * figure (which reads plan_reviewed.payload->>'turnaround_hours', a rounded
 * value written at decision time). Tile 19 uses events.tenant_id directly,
 * same as tile 4.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getReviewTiles(db) {
  const [pendingRow, approvalRow, turnaroundRow, advisorWauRow] = await Promise.all([
    db.execute(sql`select count(*)::int as c from submissions where status = 'pending'`),
    db.execute(sql`
      select
        count(*) filter (where status = 'approved')::int as approved,
        count(*)::int as decided
      from submissions
      where decided_at >= now() - interval '30 days'
    `),
    db.execute(sql`
      select percentile_cont(0.5) within group (
        order by extract(epoch from (decided_at - submitted_at)) / 3600
      ) as median_hours
      from submissions
      where decided_at >= now() - interval '30 days'
    `),
    db.execute(sql`
      select t.slug as tenant_slug, count(distinct e.user_id)::int as c
      from events e
      join tenants t on t.id = e.tenant_id
      where e.type = 'admin_logged_in' and e.created_at >= now() - interval '7 days' and ${NOT_PROBE}
      group by t.slug
      order by t.slug
    `),
  ]);

  const app = toRows(approvalRow)[0] || {};
  const decided = Number(app.decided) || 0;
  const turnaround = toRows(turnaroundRow)[0]?.median_hours;

  return {
    submissionsPending: toRows(pendingRow)[0]?.c ?? 0,
    approvalRate30d: decided > 0 ? (Number(app.approved) || 0) / decided : null,
    medianTurnaroundHours: turnaround != null ? Number(turnaround) : null,
    advisorWauByTenant: toRows(advisorWauRow).map((r) => ({ tenantSlug: r.tenant_slug, count: Number(r.c) || 0 })),
  };
}

// ── 📈 Retention ─────────────────────────────────────────────────────────────

/**
 * Tiles 20-23. D1/D7/D30 use EXACT calendar-day-offset matching (a session on
 * first-visit-date + N days, not a ±1-day window) — the standard product-
 * analytics definition of N-day retention, chosen here since neither the spec
 * nor the review pinned down a tolerance. Each denominator excludes cohorts
 * too recent to have possibly reached that offset yet (e.g. a user who first
 * visited 3 days ago is excluded from the D7 denominator, not counted as
 * "not retained") — without this, D30 would be permanently diluted by the
 * last 29 days of new cohorts who couldn't have returned on day 30 yet.
 * Tile 23 (healthy cohort) ANDs four independent conditions per §9's
 * composite definition.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getRetentionTiles(db) {
  const [retentionRow, healthyRow] = await Promise.all([
    db.execute(sql`
      with ${firstVisitCte()}
      select
        count(*) filter (where fv.t0 <= now() - interval '1 day')::int as d1_cohort,
        count(*) filter (
          where fv.t0 <= now() - interval '1 day'
          and exists (select 1 from identified_sessions s where s.identity = fv.identity and s.created_at::date = (fv.t0::date + 1))
        )::int as d1_returned,
        count(*) filter (where fv.t0 <= now() - interval '7 days')::int as d7_cohort,
        count(*) filter (
          where fv.t0 <= now() - interval '7 days'
          and exists (select 1 from identified_sessions s where s.identity = fv.identity and s.created_at::date = (fv.t0::date + 7))
        )::int as d7_returned,
        count(*) filter (where fv.t0 <= now() - interval '30 days')::int as d30_cohort,
        count(*) filter (
          where fv.t0 <= now() - interval '30 days'
          and exists (select 1 from identified_sessions s where s.identity = fv.identity and s.created_at::date = (fv.t0::date + 30))
        )::int as d30_returned
      from first_visit fv
    `),
    db.execute(sql`
      with ${firstVisitCte()},
      d7_returned as (
        select fv.identity from first_visit fv
        where fv.t0 <= now() - interval '7 days'
          and exists (select 1 from identified_sessions s where s.identity = fv.identity and s.created_at::date = (fv.t0::date + 7))
      ),
      ai as (select distinct user_id as identity from events where type = 'ai_accepted' and ${NOT_PROBE}),
      sub as (select distinct user_id as identity from events where type = 'plan_submitted' and ${NOT_PROBE}),
      inbox as (select distinct user_id as identity from events where type = 'inbox_opened' and ${NOT_PROBE})
      select count(*)::int as c
      from d7_returned d
      join ai on ai.identity = d.identity
      join sub on sub.identity = d.identity
      join inbox on inbox.identity = d.identity
    `),
  ]);

  const r = toRows(retentionRow)[0] || {};
  const d1Cohort = Number(r.d1_cohort) || 0;
  const d7Cohort = Number(r.d7_cohort) || 0;
  const d30Cohort = Number(r.d30_cohort) || 0;

  return {
    d1Retention: d1Cohort > 0 ? (Number(r.d1_returned) || 0) / d1Cohort : null,
    d7Retention: d7Cohort > 0 ? (Number(r.d7_returned) || 0) / d7Cohort : null,
    d30Retention: d30Cohort > 0 ? (Number(r.d30_returned) || 0) / d30Cohort : null,
    healthyStudentCohortSize: toRows(healthyRow)[0]?.c ?? 0,
  };
}

// ── 🔧 Quality ───────────────────────────────────────────────────────────────

/**
 * Tile 24 only — tile 25 (Sentry crash count) was cut from this pass by the
 * Mode A review (Sentry's production DSN status is unverified; a permanent
 * "not connected" placeholder was judged scope debt). This is a COUNT, not a
 * rate — no honest request-count denominator exists anywhere in the event
 * catalog (page_view volume is not the same population as "requests").
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getQualityTiles(db) {
  const row = await db.execute(sql`
    select count(*)::int as c from events
    where type = 'quality_api_error' and created_at >= now() - interval '7 days' and ${NOT_PROBE}
  `);
  return { apiErrors7d: toRows(row)[0]?.c ?? 0 };
}

// ── Funnels (F1-F4, §6) ──────────────────────────────────────────────────────

/**
 * F1 Student core: session_started -> auth_sign_up -> profile_completed ->
 * course_added (first) -> plan_submitted -> plan_reviewed -> returned D7.
 * The first step uses the identity-stitch CTE (session_started is pre-auth);
 * every later step is user_id-native. The last step reuses the same D7
 * exact-day-offset logic as getRetentionTiles, scoped to this funnel's
 * cohort rather than the platform-wide first-visit cohort.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getFunnelF1(db) {
  const row = await db.execute(sql`
    with ${firstVisitCte()},
    s0 as (select identity as user_id, t0 as t from first_visit),
    s1 as (
      select s0.user_id, min(e.created_at) as t from s0
      join events e on e.user_id = s0.user_id and e.type = 'auth_sign_up' and e.created_at >= s0.t and ${NOT_PROBE}
      group by s0.user_id
    ),
    s2 as (
      select s1.user_id, min(e.created_at) as t from s1
      join events e on e.user_id = s1.user_id and e.type = 'profile_completed' and e.created_at >= s1.t and ${NOT_PROBE}
      group by s1.user_id
    ),
    s3 as (
      select s2.user_id, min(e.created_at) as t from s2
      join events e on e.user_id = s2.user_id and e.type = 'course_added' and e.created_at >= s2.t and ${NOT_PROBE}
      group by s2.user_id
    ),
    s4 as (
      select s3.user_id, min(e.created_at) as t from s3
      join events e on e.user_id = s3.user_id and e.type = 'plan_submitted' and e.created_at >= s3.t and ${NOT_PROBE}
      group by s3.user_id
    ),
    s5 as (
      select s4.user_id, min(e.created_at) as t from s4
      join events e on e.user_id = s4.user_id and e.type = 'plan_reviewed' and e.created_at >= s4.t and ${NOT_PROBE}
      group by s4.user_id
    ),
    s6 as (
      select s5.user_id from s5
      where exists (
        select 1 from identified_sessions se
        where se.identity = s5.user_id and se.created_at::date = (s5.t::date + 7)
      )
    )
    select
      (select count(*) from s0)::int as step0,
      (select count(*) from s1)::int as step1,
      (select count(*) from s2)::int as step2,
      (select count(*) from s3)::int as step3,
      (select count(*) from s4)::int as step4,
      (select count(*) from s5)::int as step5,
      (select count(*) from s6)::int as step6
  `);
  const r = toRows(row)[0] || {};
  return buildFunnelSteps(
    [
      "session_started",
      "auth_sign_up",
      "profile_completed",
      "course_added",
      "plan_submitted",
      "plan_reviewed",
      "returned_d7",
    ],
    [r.step0, r.step1, r.step2, r.step3, r.step4, r.step5, r.step6]
  );
}

/**
 * F2 Activation micro-funnel: track_selected -> profile_completed ->
 * planner_opened -> course_added (first). All four steps are user_id-native
 * (member-gated surfaces), no identity stitching needed.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getFunnelF2(db) {
  const row = await db.execute(sql`
    with s0 as (
      select user_id, min(created_at) as t from events
      where type = 'track_selected' and ${NOT_PROBE}
      group by user_id
    ),
    s1 as (
      select s0.user_id, min(e.created_at) as t from s0
      join events e on e.user_id = s0.user_id and e.type = 'profile_completed' and e.created_at >= s0.t and ${NOT_PROBE}
      group by s0.user_id
    ),
    s2 as (
      select s1.user_id, min(e.created_at) as t from s1
      join events e on e.user_id = s1.user_id and e.type = 'planner_opened' and e.created_at >= s1.t and ${NOT_PROBE}
      group by s1.user_id
    ),
    s3 as (
      select s2.user_id, min(e.created_at) as t from s2
      join events e on e.user_id = s2.user_id and e.type = 'course_added' and e.created_at >= s2.t and ${NOT_PROBE}
      group by s2.user_id
    )
    select
      (select count(*) from s0)::int as step0,
      (select count(*) from s1)::int as step1,
      (select count(*) from s2)::int as step2,
      (select count(*) from s3)::int as step3
  `);
  const r = toRows(row)[0] || {};
  return buildFunnelSteps(
    ["track_selected", "profile_completed", "planner_opened", "course_added"],
    [r.step0, r.step1, r.step2, r.step3]
  );
}

/**
 * F3 AI value funnel: ai_suggested -> ai_accepted (any) -> plan_submitted.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getFunnelF3(db) {
  const row = await db.execute(sql`
    with s0 as (
      select user_id, min(created_at) as t from events
      where type = 'ai_suggested' and ${NOT_PROBE}
      group by user_id
    ),
    s1 as (
      select s0.user_id, min(e.created_at) as t from s0
      join events e on e.user_id = s0.user_id and e.type = 'ai_accepted' and e.created_at >= s0.t and ${NOT_PROBE}
      group by s0.user_id
    ),
    s2 as (
      select s1.user_id, min(e.created_at) as t from s1
      join events e on e.user_id = s1.user_id and e.type = 'plan_submitted' and e.created_at >= s1.t and ${NOT_PROBE}
      group by s1.user_id
    )
    select
      (select count(*) from s0)::int as step0,
      (select count(*) from s1)::int as step1,
      (select count(*) from s2)::int as step2
  `);
  const r = toRows(row)[0] || {};
  return buildFunnelSteps(["ai_suggested", "ai_accepted", "plan_submitted"], [r.step0, r.step1, r.step2]);
}

/**
 * F4 Advisor funnel: admin_logged_in -> admin_submission_opened ->
 * admin_plan_viewed -> plan_reviewed. plan_reviewed.user_id is the
 * REVIEWING ADMIN, not the student (api/_lib/admin/submissions.js:222 sets
 * userId: user.id, the authenticated reviewer; the student is the separate
 * studentUserId payload field) — confirmed before writing this query, so all
 * four steps share one identity column.
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 */
export async function getFunnelF4(db) {
  const row = await db.execute(sql`
    with s0 as (
      select user_id, min(created_at) as t from events
      where type = 'admin_logged_in' and ${NOT_PROBE}
      group by user_id
    ),
    s1 as (
      select s0.user_id, min(e.created_at) as t from s0
      join events e on e.user_id = s0.user_id and e.type = 'admin_submission_opened' and e.created_at >= s0.t and ${NOT_PROBE}
      group by s0.user_id
    ),
    s2 as (
      select s1.user_id, min(e.created_at) as t from s1
      join events e on e.user_id = s1.user_id and e.type = 'admin_plan_viewed' and e.created_at >= s1.t and ${NOT_PROBE}
      group by s1.user_id
    ),
    s3 as (
      select s2.user_id, min(e.created_at) as t from s2
      join events e on e.user_id = s2.user_id and e.type = 'plan_reviewed' and e.created_at >= s2.t and ${NOT_PROBE}
      group by s2.user_id
    )
    select
      (select count(*) from s0)::int as step0,
      (select count(*) from s1)::int as step1,
      (select count(*) from s2)::int as step2,
      (select count(*) from s3)::int as step3
  `);
  const r = toRows(row)[0] || {};
  return buildFunnelSteps(
    ["admin_logged_in", "admin_submission_opened", "admin_plan_viewed", "plan_reviewed"],
    [r.step0, r.step1, r.step2, r.step3]
  );
}

/**
 * Shared shape for all four funnels: [{step, count, conversionFromPrevPct}],
 * where conversionFromPrevPct is null on the first step (nothing to convert
 * from) and count/prevCount when a previous step had zero.
 * @param {string[]} stepNames
 * @param {(number|null)[]} counts
 */
function buildFunnelSteps(stepNames, counts) {
  return stepNames.map((step, i) => {
    const count = Number(counts[i]) || 0;
    const prevCount = i === 0 ? null : Number(counts[i - 1]) || 0;
    return {
      step,
      count,
      conversionFromPrevPct: prevCount == null ? null : prevCount > 0 ? count / prevCount : null,
    };
  });
}
