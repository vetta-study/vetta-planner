// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Shared admin-handler helpers/constants extracted from api/admin/[action].js
// that are used by more than one of the per-domain modules under
// api/_lib/admin/ (ai.js, submissions.js, monitor.js). Pure extraction — no
// logic change.

import { sql } from "drizzle-orm";
import { hardMaxOf } from "../../../src/lib/validation.js";

export const DEFAULT_ADMIN_MAX_HOPS = Number(process.env.AI_ADMIN_MAX_HOPS) || 4;

// Tenants with feature_flags.hideReviewDecisions (e.g. TUM) don't use the
// approve/reject review workflow, the admin AI coach, or the supervisor<->
// student reply thread — reject these actions server-side even though the
// UI already hides them. docs/archive/multitenant-plan.md Phase 2: reads the flag
// from the DB row instead of a hardcoded slug check.
export function guardReviewWorkflowEnabled(ctx) {
  if (ctx.tenant?.featureFlags?.hideReviewDecisions) return { status: 404, error: "Not found" };
  return null;
}

// ── Query-result helpers ─────────────────────────────────────────────────────
// Previously copy-pasted into api/_lib/admin/institution.js, recovery.js,
// api/_lib/coordinatorStats.js, api/_lib/adminStats.js and several other
// api/_lib readers of `db.execute(...)` results. One definition, no drift.

// drizzle's neon-http driver returns `{ rows: [...] }` from `db.execute`;
// some call sites pass an already-unwrapped array. `res` is always the
// truthy return value of a `db.execute`/query call in every caller of this
// helper, so the optional-chaining form here is behaviourally identical to
// every inline copy it replaces (including the ones that wrote `res.rows`
// without the `?.`).
export const toRows = (res) => res?.rows || res || [];

// A `?limit=`/`?offset=` query value. `?limit=abc` used to reach `.limit(NaN)`
// and a negative one `.limit(-5)`; Postgres rejects both, so a typo in an admin
// URL became a 500 and an incident (CTL-50). Anything that is not an integer
// >= `min` gets the fallback; the rest is capped at `max` (default 1e6, so a
// 20-digit offset cannot reach Postgres as an out-of-range bigint).
export function intParam(raw, fallback, { min = 0, max = 1_000_000 } = {}) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min) return fallback;
  return Math.min(n, max);
}

export const num = (v) => (v == null ? 0 : Number(v));

export const round1 = (v) => Math.round(Number(v) * 10) / 10;

// ── Cohort privacy floor ─────────────────────────────────────────────────────
// The one minimum group size for every aggregate a university admin (or a
// forwarded report) can see. Always applied to DISTINCT STUDENTS, never to
// plans or events — five plans from two students must not pass. Lowering it
// needs a privacy review, not a code review.
export const MIN_COHORT_K = 5;

// ── One current plan per student ─────────────────────────────────────────────
// `plans` has no one-per-student constraint (db/schema.js plans_user_tenant_idx
// is not unique), so any "how many students…" figure read straight off `plans`
// counts a student with three plans three times. This CTE picks the plan the
// student app itself opens — the most recently saved one (src/App.jsx sorts by
// updatedAt; api/plans.js bumps updated_at on every save) — and only for
// accounts that are students on this tenant, so staff test plans don't count.
// Use as: sql`WITH ${currentPlansCte(tid)} SELECT … FROM current_plans cp …`.
export function currentPlansCte(tenantId) {
  return sql`current_plans AS (
    SELECT DISTINCT ON (p.user_id)
      p.id, p.user_id, p.tenant_id, p.track_code, p.profile_code, p.active_variant, p.updated_at
    FROM plans p
    JOIN memberships m ON m.user_id = p.user_id AND m.tenant_id = p.tenant_id AND m.role = 'student'
    WHERE p.tenant_id = ${tenantId}
    ORDER BY p.user_id, p.updated_at DESC, p.id
  )`;
}

// ── Is this planned course compulsory for this student? ──────────────────────
// Mirrors isCompulsory() in src/lib/validation.js: a core course is compulsory
// on the tracks it is tagged with, a profile course only on a matching track
// AND profile — so a module core on one track is an elective pick on another.
// Expects the plan aliased `p` (a current_plans row) and the course `c`.
// Shared by the demand forecast and the Overview so the two never disagree.
// A function, not a constant: building sql`` at import time breaks every test
// that mocks drizzle-orm without `sql` and imports this module transitively.
export function compulsoryForPlanSql() {
  return sql`(
  (c.type = 'core' AND c.tracks_codes @> jsonb_build_array(p.track_code))
  OR (c.type = 'profile'
      AND c.tracks_codes @> jsonb_build_array(p.track_code)
      AND c.profile_codes @> jsonb_build_array(p.profile_code))
) IS TRUE`;
}

// ── Per-block degradation ────────────────────────────────────────────────────
// One failing aggregate returns `fallback` (and a warning) instead of failing
// the whole admin response, so one bad query blanks one panel, not the page.
export async function safe(label, promise, fallback = null) {
  try {
    return await promise;
  } catch (e) {
    console.warn(`[admin] ${label} failed:`, e.message);
    return fallback;
  }
}

// ── "Complete" ───────────────────────────────────────────────────────────────
// A plan total within [minTotalEC, hardMaxOf(rules)] — the student's own
// submission ceiling, so TUM's 121–124 EC plans count. The one definition used
// by the Overview headline, the Curriculum page and the Students roster.
export function isCompleteTotal(total, rules = {}) {
  const min = rules.minTotalEC ?? null;
  if (min == null) return false;
  const max = hardMaxOf(rules);
  return total >= min && (max == null || total <= max);
}
