// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// The student export/submit gate, run server-side over every current plan of
// a tenant, so the admin "Plans blocked" figure (Overview tile + Students
// roster) counts exactly the plans the student app refuses to export.
//
// No rule lives here. Each plan is rebuilt by hydratePlan.js's
// assembleSavedPlan (the same code the AI coach uses on a saved plan), then
// judged by src/lib/validation.js's runValidation + getSubmissionGate — the
// pair src/App.jsx calls for exportGateState. That covers what the old
// EC-by-category SQL could not see: module-column min/max, the column total,
// the early-column exam deadline (FPSO §38(2)) and prerequisite ordering
// where the tenant enforces it.
//
// Three tenant-scoped reads for the whole cohort (plans, their courses, the
// catalogue), never one per plan.

import { sql } from "drizzle-orm";
import { exportBlockingTypes, getSubmissionGate, runValidation } from "../../../src/lib/validation.js";
import { enrichPlanCourseRows } from "../enrichPlanCourses.js";
import { assembleSavedPlan, ownerOffsetFor, reshapeCourseRows } from "../hydratePlan.js";
import { currentPlansCte, toRows } from "./shared.js";

async function loadCurrentPlans(db, tid) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tid)}
    SELECT cp.id AS "id", cp.track_code AS "trackCode", cp.profile_code AS "profileCode",
           pl.state AS "state", m.intake AS "intake"
    FROM current_plans cp
    JOIN plans pl       ON pl.id = cp.id AND pl.tenant_id = cp.tenant_id
    JOIN memberships m  ON m.user_id = cp.user_id AND m.tenant_id = cp.tenant_id
  `);
  return toRows(res);
}

async function loadCurrentPlanCourses(db, tid) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tid)}
    SELECT pc.plan_id AS "planId", pc.course_code AS "courseCode", pc.assigned_q AS "assignedQ",
           pc.display_type AS "displayType", pc.variant AS "variant",
           pc.custom_name AS "customName", pc.custom_ec AS "customEc",
           pc.custom_span AS "customSpan", pc.custom_link AS "customLink"
    FROM current_plans cp
    JOIN plan_courses pc ON pc.plan_id = cp.id AND pc.variant = cp.active_variant
    ORDER BY pc.plan_id, pc.id
  `);
  return toRows(res);
}

// Only the columns the plan rebuild and the validation read — the catalogue
// descriptions are the bulk of a courses row and nothing here needs them.
async function loadCatalogue(db, tid) {
  const res = await db.execute(sql`
    SELECT code, name, ec, quarters, span, type, category,
           tracks_codes AS "tracksCodes", profile_codes AS "profileCodes",
           tags, prereqs, replaces, meta
    FROM courses
    WHERE tenant_id = ${tid}
  `);
  return toRows(res);
}

// Same fallback as api/_lib/assembleContext.js / agentTools.js, and the same
// value src/lib/tenantFlags.js's _prereqsEnforced gives the browser.
const blockPrereqOrderingOf = (rulesConfig) =>
  rulesConfig?.prereqsEnforced !== undefined ? rulesConfig.prereqsEnforced : rulesConfig?.quarterLabel !== "Sem";

/**
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {{id: number, rulesConfig?: object, featureFlags?: object}} tenant  full tenant row
 * @returns {Promise<Map<string, {blocked: boolean, blockingTypes: string[]}>>}
 *   one entry per current plan that could be judged; a plan whose rebuild
 *   threw is left out, so its caller falls back for that plan only
 */
export async function getPlanGateVerdicts(db, tenant) {
  const tid = tenant.id;
  const [planRows, planCourseRows, courseRows] = await Promise.all([
    loadCurrentPlans(db, tid),
    loadCurrentPlanCourses(db, tid),
    loadCatalogue(db, tid),
  ]);

  const byCode = Object.fromEntries(courseRows.map((c) => [c.code, c]));
  const coursesByPlan = new Map();
  for (const row of planCourseRows) {
    if (!coursesByPlan.has(row.planId)) coursesByPlan.set(row.planId, []);
    coursesByPlan.get(row.planId).push(row);
  }

  // Built once for the cohort; assembleSavedPlan would otherwise reshape the
  // whole catalogue and re-derive the rules for every plan.
  const allCourses = reshapeCourseRows(courseRows);
  const rulesConfigCache = new Map();

  const verdicts = new Map();
  for (const planRow of planRows) {
    try {
      const enriched = enrichPlanCourseRows(coursesByPlan.get(planRow.id) || [], byCode);
      const { plan, rulesConfig, periodCount } = await assembleSavedPlan({
        tenant,
        planRow,
        enriched,
        courseRows,
        allCourses,
        rulesConfigCache,
        // The browser's plan entries are catalogue objects, tracks included;
        // without them every TUM pillar course falls into the track-less column.
        carryTracks: true,
      });
      // No completed-course source since the grade import was removed
      // (2026-09-23) — same empty pair hydratePlanRow returns.
      const validation = runValidation(
        plan,
        rulesConfig,
        [],
        new Set(),
        periodCount,
        ownerOffsetFor(tenant, planRow.intake)
      );
      const gate = getSubmissionGate(validation, {
        blockPrereqOrdering: blockPrereqOrderingOf(rulesConfig),
        blockingTypes: exportBlockingTypes(tenant.featureFlags?.exportAdvisoryOnly === true),
      });
      verdicts.set(planRow.id, {
        blocked: gate.status === "blocked",
        blockingTypes: [...new Set(gate.blocking.map((f) => f.type))],
      });
    } catch (e) {
      console.warn(`[admin] export gate failed for one plan of tenant ${tid}:`, e.message);
    }
  }
  return verdicts;
}
