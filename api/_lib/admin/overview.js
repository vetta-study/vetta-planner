// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Admin Overview payload — GET /api/admin/overview?tenant=<slug>&range=30|90|all.
// Contract: docs/design/admin-overview-contract.md.
//
// "Student" everywhere means a memberships row with role 'student' on this
// tenant; plan figures use one current plan per student (currentPlansCte).
// Every block is independently wrapped so one failing query nulls its own
// fields instead of 500ing the page.

import { sql } from "drizzle-orm";
import { appliesToTrack } from "../../../src/lib/scopeRules.js";
import { hardMaxOf } from "../../../src/lib/validation.js";
import { DASHBOARD_RANGES } from "../adminStats.js";
import { utcIso } from "../utcIso.js";
import { buildAttention } from "./attention.js";
import { getPlanGateVerdicts } from "./exportGate.js";
import { getPerPlanCategoryEc, getStudentAccountCount, summariseCohortProgress } from "./institution.js";
import { getElectiveDemandSummary } from "./institutionDemand.js";
import { isCompleteTotal, MIN_COHORT_K, num, safe, toRows } from "./shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKS = 12;
export const INACTIVE_DAYS = 14;

// Events by students of this tenant only — staff and anonymous rows never count.
const STUDENT_EVENTS = sql`events e
  JOIN memberships m ON m.user_id = e.user_id AND m.tenant_id = e.tenant_id AND m.role = 'student'`;

// `rangeDays: null` = all time, same convention as getDashboardStats.
const sinceCond = (rangeDays) =>
  rangeDays ? sql`e.created_at >= now() - (${Number(rangeDays)}::int * interval '1 day')` : sql`true`;

async function getActivityCounts(db, tid, rangeDays) {
  const res = await db.execute(sql`
    SELECT
      count(DISTINCT e.user_id)::int AS active,
      count(DISTINCT e.user_id) FILTER (WHERE e.type = 'ai_call')::int AS ai
    FROM ${STUDENT_EVENTS}
    WHERE e.tenant_id = ${tid} AND ${sinceCond(rangeDays)}
  `);
  const r = toRows(res)[0] || {};
  return { active: num(r.active), ai: num(r.ai) };
}

// Students who were active once but whose latest event is 14+ days old.
async function getInactiveCount(db, tid) {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM (
      SELECT e.user_id, max(e.created_at) AS last_at
      FROM ${STUDENT_EVENTS}
      WHERE e.tenant_id = ${tid}
      GROUP BY 1
    ) s
    WHERE s.last_at < now() - interval '${sql.raw(String(INACTIVE_DAYS))} days'
  `);
  return num(toRows(res)[0]?.n);
}

// Monday (UTC) of the week containing `d`, as YYYY-MM-DD — matches Postgres
// date_trunc('week', …) on the UTC session Neon runs.
function weekKey(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

export function lastWeekKeys(now = new Date(), weeks = WEEKS) {
  const current = new Date(`${weekKey(now)}T00:00:00Z`);
  return Array.from({ length: weeks }, (_, i) => weekKey(new Date(current.getTime() - (weeks - 1 - i) * 7 * DAY_MS)));
}

// 1..k-1 → null (too few to show); 0 stays 0. Applied per figure, not just
// to the cohort: 3 AI users in a cohort of 60 is still a group of 3.
const floorK = (n) => (n > 0 && n < MIN_COHORT_K ? null : n);

async function getWeeklyActive(db, tid, now) {
  const res = await db.execute(sql`
    SELECT to_char(date_trunc('week', e.created_at), 'YYYY-MM-DD') AS week,
           count(DISTINCT e.user_id)::int AS students
    FROM ${STUDENT_EVENTS}
    WHERE e.tenant_id = ${tid}
      AND e.created_at >= date_trunc('week', now()) - interval '${sql.raw(String(WEEKS - 1))} weeks'
    GROUP BY 1
    ORDER BY 1
  `);
  const byWeek = new Map(toRows(res).map((r) => [String(r.week), num(r.students)]));
  return lastWeekKeys(now).map((week) => ({ week, students: floorK(byWeek.get(week) ?? 0) }));
}

// Elective modules picked by ≥ k students: the top one plus how many qualify.
async function getPendingReviews(db, tid) {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n, min(submitted_at) AS oldest
    FROM submissions
    WHERE tenant_id = ${tid} AND status = 'pending'
  `);
  const r = toRows(res)[0] || {};
  // utcIso: a naive string would be read in the server's local zone below.
  return { count: num(r.n), oldest: utcIso(r.oldest) };
}

/** True when the tenant's rules define a PPD band (TU Delft); drives the "Blocked" wording. */
export const hasPpdBandOf = (rules) => rules?.ppdMin != null || rules?.ppdMax != null;

/**
 * Per current plan: total EC and whether it is complete / below / over / blocked.
 *
 * "Blocked" is the student's own export/submit gate when `gateVerdicts`
 * (exportGate.js's getPlanGateVerdicts) has the plan: runValidation +
 * getSubmissionGate, module columns, column total, exam deadline and
 * prerequisite ordering included. Without a verdict for a plan (the gate
 * query failed, or the plan appeared between the two reads) it falls back to
 * the checks per-plan category rows can see — total outside
 * [minTotalEC, hardMax], PPD outside [ppdMin, ppdMax], or a category outside
 * its min/max. That is a subset of the gate with one exception: on a tenant
 * whose export lets an over-cap plan through (TUM, since 2026-10-11) the
 * fallback still counts it, so there it can overcount by those plans. The
 * fallback only runs when the gate read fails, so it stays EC-only on purpose.
 *
 * "Complete" is summariseCohortProgress's rule, so it cannot drift from the
 * Curriculum page. classifyPlans is the per-plan form (Students roster);
 * summarisePlans counts it.
 */
export function classifyPlans(perPlan, rules = {}, gateVerdicts = null) {
  const plans = new Map();
  for (const r of perPlan) {
    if (!plans.has(r.planId)) plans.set(r.planId, { track: r.trackCode ?? null, total: 0, cats: new Map() });
    const p = plans.get(r.planId);
    p.total += r.ec;
    p.cats.set(r.category, (p.cats.get(r.category) || 0) + r.ec);
  }
  const min = rules.minTotalEC ?? null;
  const max = hardMaxOf(rules);
  const catRules = (Array.isArray(rules.categoryMinimums) ? rules.categoryMinimums : []).filter(
    (c) => c.min != null || c.max != null
  );
  const outside = (ec, lo, hi) => (lo != null && ec < lo) || (hi != null && ec > hi);
  const ppdMin = rules.ppdMin ?? null;
  const ppdMax = rules.ppdMax ?? null;

  const out = new Map();
  for (const [planId, p] of plans) {
    const belowMinimum = min != null && p.total < min;
    const overMaximum = max != null && p.total > max;
    const catFail = catRules.some(
      (rule) => appliesToTrack(rule, p.track) && outside(p.cats.get(rule.category) || 0, rule.min, rule.max)
    );
    const ppdFail = (ppdMin != null || ppdMax != null) && outside(p.cats.get("ppd") || 0, ppdMin, ppdMax);
    const gate = gateVerdicts?.get(planId);
    out.set(planId, {
      totalEc: p.total,
      complete: isCompleteTotal(p.total, rules),
      belowMinimum,
      overMaximum,
      blocked: gate ? gate.blocked : belowMinimum || overMaximum || catFail || ppdFail,
    });
  }
  return out;
}

export function summarisePlans(perPlan, rules = {}, gateVerdicts = null) {
  const plans = [...classifyPlans(perPlan, rules, gateVerdicts).values()];
  const count = (key) => plans.filter((p) => p[key]).length;
  return {
    studentsWithPlan: plans.length,
    completeStudents: summariseCohortProgress(perPlan, rules).completePlans,
    belowMinimum: rules.minTotalEC == null ? null : count("belowMinimum"),
    overMaximum: hardMaxOf(rules) == null ? null : count("overMaximum"),
    blockedStudents: count("blocked"),
  };
}

/**
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {object} rulesConfig
 * @param {{rangeDays?: number|null, hideSubmit?: boolean, slug?: string, now?: Date, tenant?: object}} [options]
 *   `tenant` (the full row, id === tenantId) turns on the real export-gate
 *   verdict for "Plans blocked"; without it the EC-only fallback is used.
 */
export async function getOverviewStats(db, tenantId, rulesConfig = {}, options = {}) {
  const { rangeDays = 30, hideSubmit = false, slug, now = new Date(), tenant = null } = options;
  const rules = rulesConfig || {};

  const [studentAccounts, perPlan, activity, inactive, weekly, demand, pending, gateVerdicts] = await Promise.all([
    safe("studentAccounts", getStudentAccountCount(db, tenantId)),
    safe("perPlan", getPerPlanCategoryEc(db, tenantId)),
    safe("activity", getActivityCounts(db, tenantId, rangeDays)),
    safe("inactive", getInactiveCount(db, tenantId)),
    safe("weeklyActive", getWeeklyActive(db, tenantId, now)),
    safe("moduleDemand", getElectiveDemandSummary(db, tenantId)),
    hideSubmit ? null : safe("pendingReviews", getPendingReviews(db, tenantId)),
    tenant?.id === tenantId ? safe("planGate", getPlanGateVerdicts(db, tenant)) : null,
  ]);

  const plans = perPlan ? summarisePlans(perPlan, rules, gateVerdicts) : null;
  const studentsWithPlan = plans?.studentsWithPlan ?? null;
  const suppressed = studentsWithPlan == null || studentsWithPlan < MIN_COHORT_K;
  const completeStudents = plans?.completeStudents ?? null;
  const pctComplete =
    suppressed || completeStudents == null || !studentAccounts
      ? null
      : Math.round((completeStudents / studentAccounts) * 100);

  const tiles = suppressed
    ? { activeStudents: null, blockedStudents: null, topModule: null, modulesInDemand: null, aiStudents: null }
    : {
        activeStudents: floorK(activity?.active ?? null),
        blockedStudents: floorK(plans.blockedStudents),
        topModule: demand ? demand.topModule : null,
        modulesInDemand: demand ? demand.modulesInDemand : null,
        aiStudents: floorK(activity?.ai ?? null),
      };

  const oldestDays = pending?.oldest
    ? Math.max(0, Math.floor((now.getTime() - new Date(pending.oldest).getTime()) / DAY_MS))
    : null;
  const noPlan =
    studentAccounts == null || studentsWithPlan == null ? null : Math.max(0, studentAccounts - studentsWithPlan);

  return {
    rangeDays: rangeDays ?? null,
    computedAt: now.toISOString(),
    cohort: {
      studentAccounts,
      studentsWithPlan,
      completeStudents,
      pctComplete,
      ecMin: rules.minTotalEC ?? null,
      ecMax: hardMaxOf(rules) ?? null,
      hasPpdBand: hasPpdBandOf(rules),
      suppressed,
    },
    tiles,
    weeklyActive: weekly ?? lastWeekKeys(now).map((week) => ({ week, students: null })),
    attention: buildAttention(
      {
        pendingReviews: pending ? { count: pending.count, oldestDays } : null,
        belowMinimum: plans?.belowMinimum,
        overMaximum: plans?.overMaximum,
        inactive,
        noPlan,
      },
      { slug, hideSubmit }
    ),
  };
}

// GET /api/admin/overview — admin-only (not an ADVISOR_ACTION).
export async function handleOverview(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { tenant, db, slug } = ctx;
  const range = req.query?.range ?? "30";
  if (!Object.hasOwn(DASHBOARD_RANGES, range)) {
    return res
      .status(400)
      .json({ error: `Invalid range. Must be one of: ${Object.keys(DASHBOARD_RANGES).join(", ")}` });
  }
  const stats = await getOverviewStats(db, tenant.id, tenant.rulesConfig || {}, {
    rangeDays: DASHBOARD_RANGES[range],
    hideSubmit: Boolean(tenant.featureFlags?.hideSubmit),
    slug,
    tenant,
  });
  return res.status(200).json(stats);
}
