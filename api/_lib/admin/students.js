// Admin Students roster: one row per student account on the tenant, with the
// same per-plan verdicts the Overview counts (classifyPlans), so a "Needs
// attention" link lands on exactly the students it counted.
//
// Admin-only (founder decision 2026-09-29). Coordinators keep the
// submission-gated cohort in computeCohortStats — submitting is their
// consent to be seen by an advisor; university admins already see every
// student account under Settings → People & access.

import { sql } from "drizzle-orm";
import { pseudonymLabel } from "../../../src/lib/pseudonymous.js";
import { hardMaxOf } from "../../../src/lib/validation.js";
import { utcIso } from "../utcIso.js";
import { getPlanGateVerdicts } from "./exportGate.js";
import { getPerPlanCategoryEc } from "./institution.js";
import { classifyPlans, hasPpdBandOf, INACTIVE_DAYS } from "./overview.js";
import { currentPlansCte, safe, toRows } from "./shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;

async function getRosterRows(db, tid) {
  const res = await db.execute(sql`
    WITH ${currentPlansCte(tid)},
    last_seen AS (
      SELECT e.user_id, max(e.created_at) AS last_at
      FROM events e
      WHERE e.tenant_id = ${tid} AND e.user_id IS NOT NULL
      GROUP BY 1
    ),
    last_submission AS (
      SELECT DISTINCT ON (s.user_id) s.user_id, s.id, s.status, s.submitted_at
      FROM submissions s
      WHERE s.tenant_id = ${tid}
      ORDER BY s.user_id, s.submitted_at DESC
    )
    SELECT
      u.id AS user_id, u.name, u.email, m.created_at AS joined_at,
      cp.id AS plan_id, cp.track_code, cp.profile_code, cp.updated_at AS plan_updated_at,
      ls.last_at,
      sub.id AS submission_id, sub.status AS submission_status
    FROM memberships m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN current_plans cp ON cp.user_id = m.user_id
    LEFT JOIN last_seen ls ON ls.user_id = m.user_id
    LEFT JOIN last_submission sub ON sub.user_id = m.user_id
    WHERE m.tenant_id = ${tid} AND m.role = 'student'
    ORDER BY lower(coalesce(u.name, u.email))
  `);
  return toRows(res);
}

/**
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {number} tenantId
 * @param {object} rulesConfig
 * @param {{now?: Date, tenant?: object}} [options]  `tenant` (full row, id === tenantId)
 *   judges "blocked" with the student export gate, as the Overview does
 */
export async function getStudentRoster(db, tenantId, rulesConfig = {}, { now = new Date(), tenant = null } = {}) {
  const rules = rulesConfig || {};
  // The roster itself must load; the plan verdicts degrade to "unknown".
  const [rows, perPlan, gateVerdicts] = await Promise.all([
    getRosterRows(db, tenantId),
    safe("roster perPlan", getPerPlanCategoryEc(db, tenantId), null),
    tenant?.id === tenantId ? safe("roster planGate", getPlanGateVerdicts(db, tenant), null) : null,
  ]);
  const verdicts = perPlan ? classifyPlans(perPlan, rules, gateVerdicts) : null;
  const inactiveBefore = now.getTime() - INACTIVE_DAYS * DAY_MS;

  const students = rows.map((r) => {
    const v = r.plan_id && verdicts ? verdicts.get(r.plan_id) : null;
    const lastActiveAt = utcIso(r.last_at);
    // ID accounts: show the generated ID, never the meaningless address.
    const pseudonym = pseudonymLabel(r.email);
    return {
      userId: r.user_id,
      name: pseudonym ?? r.name ?? null,
      email: pseudonym ? null : r.email,
      planId: r.plan_id ?? null,
      trackCode: r.track_code ?? null,
      profileCode: r.profile_code ?? null,
      totalEc: v ? v.totalEc : null,
      hasPlan: Boolean(r.plan_id),
      complete: v ? v.complete : null,
      belowMinimum: v ? v.belowMinimum : null,
      overMaximum: v ? v.overMaximum : null,
      blocked: v ? v.blocked : null,
      lastActiveAt,
      inactive: lastActiveAt != null && new Date(lastActiveAt).getTime() < inactiveBefore,
      submission: r.submission_id ? { id: r.submission_id, status: r.submission_status } : null,
    };
  });

  const count = (fn) => students.filter(fn).length;
  return {
    computedAt: now.toISOString(),
    ecMin: rules.minTotalEC ?? null,
    ecMax: hardMaxOf(rules),
    hasPpdBand: hasPpdBandOf(rules),
    verdictsAvailable: verdicts != null,
    counts: {
      all: students.length,
      blocked: count((s) => s.blocked),
      belowMinimum: count((s) => s.belowMinimum),
      overMaximum: count((s) => s.overMaximum),
      complete: count((s) => s.complete),
      noPlan: count((s) => !s.hasPlan),
      inactive: count((s) => s.inactive),
    },
    students,
  };
}

export async function handleStudents(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const { db, tenant } = ctx;
  const data = await getStudentRoster(db, tenant.id, tenant.rulesConfig, { tenant });
  return res.status(200).json(data);
}
