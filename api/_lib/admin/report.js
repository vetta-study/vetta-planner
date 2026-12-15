// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// GET /api/admin/report?tenant=<slug>&range=30|90|all — the report blocks the
// overview and institution payloads do not carry (plan §6): review turnaround,
// activity by event type, and ID-account cohort-code usage.
//
// A forwarded PDF is built from this, so it returns aggregates only: no names,
// emails, user ids or per-student rows, and every group of people passes the
// k = 5 floor on DISTINCT students. It never calls computeCohortStats, whose
// rows carry emails. Each block degrades on its own via safe().

import { sql } from "drizzle-orm";
import { aggregateEvents, DASHBOARD_RANGES } from "../adminStats.js";
import { getReviewTurnaround } from "../coordinatorStats.js";
import { MIN_COHORT_K, num, safe, toRows } from "./shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// aggregateEvents clamps anything older than a year; "all time" asks for that.
const ALL_TIME_DAYS = 365;

const tooFew = (n, k) => n > 0 && n < k;

/**
 * Review turnaround, floored. The average needs at least k reviewed students
 * behind it, and the oldest wait at least k pending ones (with fewer, it is
 * one student's submission age). Student counts of 1..k-1 are withheld; 0
 * stays 0. The event count of reviews is dropped because one student
 * reviewed four times would pass as four.
 */
export function floorTurnaround(t, k = MIN_COHORT_K) {
  if (!t) return null;
  const reviewed = num(t.studentsReviewed);
  const pending = num(t.pendingStudents);
  const out = {
    avgHours: reviewed < k ? null : (t.avgHours ?? null),
    studentsReviewed: tooFew(reviewed, k) ? null : reviewed,
    oldestPendingHours: pending < k ? null : (t.oldestPendingHours ?? null),
    pendingStudents: tooFew(pending, k) ? null : pending,
  };
  if (tooFew(reviewed, k) || tooFew(pending, k)) out.suppressed = true;
  return out;
}

/**
 * Cohort-code usage, floored like the faculty report
 * (scripts/pilot-cohort-report.mjs --faculty): a code under k students shows
 * no figures, and a cell is withheld when it or its complement (joined minus
 * the cell) is 1..k-1, so neither half can be worked out by subtraction. A
 * total is withheld when it would reveal a hidden cell the same way.
 */
export function floorCohortCodes(rows, k = MIN_COHORT_K) {
  if (!rows?.length) return { codes: [], total: null };
  const raw = rows.map((r) => ({
    label: r.label,
    maxUses: r.max_uses == null ? null : Number(r.max_uses),
    startsOn: r.starts_on ?? null,
    closed: Boolean(r.closed),
    joined: num(r.joined),
    withPlan: num(r.with_plan),
    active: num(r.active),
  }));

  const codes = raw.map((r) => {
    if (tooFew(r.joined, k)) return { ...r, joined: null, withPlan: null, active: null, suppressed: true };
    const cell = (v) => (tooFew(v, k) || tooFew(r.joined - v, k) ? null : v);
    return { ...r, withPlan: cell(r.withPlan), active: cell(r.active) };
  });

  const sum = (key, list) => list.reduce((a, r) => a + (r[key] ?? 0), 0);
  const totalJoined = sum("joined", raw);
  const totalCell = (key) => {
    const total = sum(key, raw);
    const hidden = total - sum(key, codes);
    if (tooFew(total, k) || tooFew(hidden, k)) return null;
    if (key !== "joined" && tooFew(totalJoined - total, k)) return null;
    return total;
  };
  return {
    codes,
    total: { joined: totalCell("joined"), withPlan: totalCell("withPlan"), active: totalCell("active") },
  };
}

async function getCohortCodeRows(db, tenantId, sinceDate) {
  // expires_at is a UTC wall-clock timestamp without time zone (db/schema.js).
  return toRows(
    await db.execute(sql`
      SELECT cc.label, cc.max_uses, cc.starts_on::text AS starts_on,
        (cc.revoked_at IS NOT NULL OR cc.expires_at < (now() AT TIME ZONE 'UTC')) AS closed,
        count(DISTINCT c.user_id)::int AS joined,
        count(DISTINCT c.user_id) FILTER (WHERE EXISTS (
          SELECT 1 FROM plans p WHERE p.user_id = c.user_id AND p.tenant_id = c.tenant_id
        ))::int AS with_plan,
        count(DISTINCT c.user_id) FILTER (WHERE EXISTS (
          SELECT 1 FROM events e
          WHERE e.user_id = c.user_id AND e.tenant_id = c.tenant_id AND e.created_at >= ${sinceDate}
        ))::int AS active
      FROM pseudonymous_cohort_codes cc
      LEFT JOIN pseudonymous_credentials c
        ON c.cohort_code_id = cc.id AND c.tenant_id = cc.tenant_id
        AND EXISTS (
          SELECT 1 FROM memberships m
          WHERE m.user_id = c.user_id AND m.tenant_id = c.tenant_id AND m.role = 'student'
        )
      WHERE cc.tenant_id = ${tenantId}
      GROUP BY cc.id
      ORDER BY cc.starts_on, cc.id
    `)
  );
}

/**
 * @param {import("drizzle-orm/neon-http").NeonHttpDatabase} db
 * @param {{id: number, featureFlags?: object}} tenant
 * @param {{rangeDays?: number|null, now?: Date}} [options]
 */
export async function getReportExtras(db, tenant, { rangeDays = 30, now = new Date() } = {}) {
  const tid = tenant.id;
  const sinceDate = new Date(now.getTime() - (rangeDays ?? ALL_TIME_DAYS) * DAY_MS);

  const [turnaround, byType, codeRows] = await Promise.all([
    safe("report turnaround", getReviewTurnaround(db, tid)),
    // aggregateEvents floors each group at k distinct people in SQL.
    safe("report events", aggregateEvents(db, tid, { groupBy: "type", since: sinceDate.toISOString(), limit: 50 })),
    safe("report cohort codes", getCohortCodeRows(db, tid, sinceDate)),
  ]);

  return {
    rangeDays: rangeDays ?? null,
    hideSubmit: Boolean(tenant.featureFlags?.hideSubmit),
    reviewTurnaround: floorTurnaround(turnaround),
    // `actions` is an event count, not people: the floor only decides which
    // types are listed.
    activityByType: byType ? byType.rows.map((r) => ({ type: r.group, actions: r.count })) : null,
    cohortCodes: codeRows ? floorCohortCodes(codeRows) : null,
    computedAt: now.toISOString(),
  };
}

// GET /api/admin/report — admin-only (not an ADVISOR_ACTION).
export async function handleReport(req, res, ctx) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const range = req.query?.range ?? "30";
  if (!Object.hasOwn(DASHBOARD_RANGES, range)) {
    return res
      .status(400)
      .json({ error: `Invalid range. Must be one of: ${Object.keys(DASHBOARD_RANGES).join(", ")}` });
  }
  const extras = await getReportExtras(ctx.db, ctx.tenant, { rangeDays: DASHBOARD_RANGES[range] });
  return res.status(200).json(extras);
}
