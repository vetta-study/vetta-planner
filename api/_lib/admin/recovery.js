// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// ADVISOR-RECOVERY-WORKFLOW handlers (docs/archive/advisor-recovery-workflow-plan.md):
// `pacing-risk` (roster tiering) and `recovery-plan` (one student's concrete
// fix). Both advisor-scoped (ADVISOR_ACTIONS in api/admin/[action].js),
// track-guarded the same way handleCoachPlan already is.

import { sql } from "drizzle-orm";
import { buildRecoveryPlan } from "../../../src/lib/recoveryPlan.js";
import { guardAdvisorTrack } from "../auth.js";
import { computeCohortStats } from "../coordinatorStats.js";
import { hydratePlanForAdvisor } from "../hydratePlan.js";
import { computePacingTier, ROSTER_MODES, resolveRosterMode } from "../pacingRisk.js";
import { toRows } from "./shared.js";

// "all_plans" roster (plan §10/D1): every student with at least one placed
// course, latest plan per user, NOT gated on submission — this is the mode
// that would otherwise leave tum-sandbox's advisor view permanently empty
// (TUM's hideSubmit:true means students there rarely submit).
async function rosterAllPlans(db, tenantId, trackCode) {
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (p.user_id)
      p.user_id AS user_id, u.name AS user_name, p.id AS plan_id, p.track_code
    FROM plans p
    JOIN users u ON u.id = p.user_id
    WHERE p.tenant_id = ${tenantId}
      AND EXISTS (SELECT 1 FROM plan_courses pc WHERE pc.plan_id = p.id AND pc.variant = p.active_variant)
      ${trackCode ? sql`AND p.track_code = ${trackCode}` : sql``}
    ORDER BY p.user_id, p.updated_at DESC
  `);
  return toRows(rows).map((r) => ({
    userId: r.user_id,
    userName: r.user_name,
    planId: r.plan_id,
    trackCode: r.track_code,
  }));
}

// "opt_in" roster (plan §10/D1): the query branch ships now; the student-
// facing toggle that sets this flag is out of MVP scope (plan §12). Reads a
// plain jsonb marker on the plan's own `state` column — no migration needed.
async function rosterOptIn(db, tenantId, trackCode) {
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (p.user_id)
      p.user_id AS user_id, u.name AS user_name, p.id AS plan_id, p.track_code
    FROM plans p
    JOIN users u ON u.id = p.user_id
    WHERE p.tenant_id = ${tenantId}
      AND (p.state->>'advisorOptIn') = 'true'
      ${trackCode ? sql`AND p.track_code = ${trackCode}` : sql``}
    ORDER BY p.user_id, p.updated_at DESC
  `);
  return toRows(rows).map((r) => ({
    userId: r.user_id,
    userName: r.user_name,
    planId: r.plan_id,
    trackCode: r.track_code,
  }));
}

async function getAdvisorRoster(db, tenant, trackCode) {
  const mode = resolveRosterMode(tenant.rulesConfig);
  if (mode === ROSTER_MODES.ALL_PLANS) return { mode, roster: await rosterAllPlans(db, tenant.id, trackCode) };
  if (mode === ROSTER_MODES.OPT_IN) return { mode, roster: await rosterOptIn(db, tenant.id, trackCode) };
  // "submitted" (default): reuse the cohort dashboard's own submission-gated
  // query rather than duplicating it — same privacy model (submission =
  // consent to advisor visibility).
  const cohort = await computeCohortStats(db, tenant, trackCode);
  const roster = cohort.rows
    .filter((r) => r.submissionStatus)
    .map((r) => ({ userId: r.userId, userName: r.userName, planId: r.planId, trackCode: r.trackCode }));
  return { mode, roster };
}

// ---------- pacing-risk ----------
// GET /api/admin/pacing-risk — advisor's (or admin's) whole roster, tiered.
export async function handlePacingRisk(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });
  const { tenant, db } = ctx;
  const advisorTrack = ctx.role === "advisor" ? (ctx.trackCode ?? null) : null;

  const { mode, roster } = await getAdvisorRoster(db, tenant, advisorTrack);

  const rows = [];
  for (const student of roster) {
    const hydrated = await hydratePlanForAdvisor({ tenant, planId: student.planId });
    if (!hydrated.ok) continue; // plan disappeared between roster query and hydration — skip, not fatal
    const { tier, reasons } = computePacingTier({
      plan: hydrated.plan,
      rulesConfig: hydrated.rulesConfig,
      allCourses: hydrated.allCourses,
      track: hydrated.intent?.trackCode,
      profile: hydrated.intent?.profileCode,
      periodCount: hydrated.periodCount,
      completedCredits: hydrated.completedCredits,
      completedCodes: hydrated.completedCodes,
      // Resolved from the plan's OWNER, never the advisor viewing the roster
      // (api/_lib/hydratePlan.js:317). Each row on this dashboard belongs to a
      // different student, so this genuinely varies row to row.
      offset: hydrated.offset,
    });
    rows.push({
      userId: student.userId,
      userName: student.userName,
      planId: student.planId,
      trackCode: student.trackCode,
      tier,
      reasons,
    });
  }

  return res.status(200).json({ rows, rosterMode: mode, computedAt: new Date().toISOString() });
}

// ---------- recovery-plan ----------
// GET /api/admin/recovery-plan?planId=... — one student's concrete fix.
export async function handleRecoveryPlan(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const block = guardAdvisorTrack(ctx);
  if (block) return res.status(block.status).json({ error: block.error });
  const { tenant } = ctx;

  const planId = typeof req.query?.planId === "string" ? req.query.planId.trim() : "";
  if (!planId) return res.status(400).json({ error: "Missing planId" });

  const hydrated = await hydratePlanForAdvisor({ tenant, planId });
  if (!hydrated.ok) return res.status(hydrated.status).json({ error: hydrated.error });
  const { plan, rulesConfig, allCourses, intent, completedCredits, completedCodes, periodCount, offset } = hydrated;
  if (ctx.role === "advisor" && ctx.trackCode && intent?.trackCode !== ctx.trackCode) {
    return res.status(403).json({ error: "Access denied" });
  }

  const recovery = buildRecoveryPlan({
    plan,
    rulesConfig,
    allCourses,
    track: intent?.trackCode,
    profile: intent?.profileCode,
    completedCredits,
    completedCodes,
    periodCount,
    // hydratePlanForAdvisor resolves this from the plan's OWNER, never the
    // advisor making the request (api/_lib/hydratePlan.js:317).
    offset,
  });

  return res.status(200).json({ planId, ...recovery, computedAt: new Date().toISOString() });
}
