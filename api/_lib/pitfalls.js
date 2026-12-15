// Known-pitfalls aggregator.
//
// getKnownPitfalls(tenantId, { trackCode, profileCode }) mines the
// `plan_validation` events (anonymised, already shipped) to surface where
// students at this programme most often get stuck:
//   - top course codes appearing in prerequisiteConflicts
//   - most-omitted compulsory course codes (missingCompulsory)
//   - quarters most often overloaded (workloadIssues)
//
// This is injected into the AI coach prompt as "KNOWN PITFALLS" so the model
// steers students away from the same mistakes. Fire-and-forget safe: any DB
// error returns an empty result, never throws — the chat must keep working
// when there are no events yet or the query is slow.

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { toRows as rows } from "./admin/shared.js";

/**
 * @param {number} tenantId
 * @param {{ trackCode?: string, profileCode?: string }} filters
 * @returns {Promise<{
 *   prerequisiteConflicts: Array<{ code: string, count: number }>,
 *   missingCompulsory:     Array<{ code: string, count: number }>,
 *   overloadedQuarters:    Array<{ quarter: number, count: number }>,
 *   sampleSize:            number
 * }>}
 */
export async function getKnownPitfalls(tenantId, filters = {}) {
  const empty = {
    prerequisiteConflicts: [],
    missingCompulsory: [],
    overloadedQuarters: [],
    sampleSize: 0,
  };
  if (!tenantId) return empty;

  const { trackCode = null, profileCode = null } = filters;

  try {
    const db = getDb();

    // Optional track/profile narrowing. When a filter is null the SQL clause is
    // a no-op (matches all), so a coordinator viewing one track still benefits
    // from cross-track data when their own track has too few events.
    const trackClause = trackCode ? sql`AND payload->>'trackCode' = ${trackCode}` : sql``;
    const profileClause = profileCode ? sql`AND payload->>'profileCode' = ${profileCode}` : sql``;

    const [prereqRes, compRes, workloadRes, countRes] = await Promise.all([
      // Top prerequisite-conflict course codes.
      db.execute(sql`
        SELECT jsonb_array_elements_text(payload->'prerequisiteConflicts') AS code, COUNT(*) AS count
        FROM events
        WHERE tenant_id=${tenantId} AND type='plan_validation'
          AND payload->'prerequisiteConflicts' IS NOT NULL
          AND jsonb_array_length(payload->'prerequisiteConflicts') > 0
          ${trackClause} ${profileClause}
        GROUP BY code
        ORDER BY count DESC
        LIMIT 8
      `),
      // Most-omitted compulsory course codes.
      db.execute(sql`
        SELECT jsonb_array_elements_text(payload->'missingCompulsory') AS code, COUNT(*) AS count
        FROM events
        WHERE tenant_id=${tenantId} AND type='plan_validation'
          AND payload->'missingCompulsory' IS NOT NULL
          AND jsonb_array_length(payload->'missingCompulsory') > 0
          ${trackClause} ${profileClause}
        GROUP BY code
        ORDER BY count DESC
        LIMIT 8
      `),
      // Quarters most often overloaded — workloadIssues items carry a `quarter`.
      db.execute(sql`
        SELECT (item->>'quarter')::int AS quarter, COUNT(*) AS count
        FROM events,
             jsonb_array_elements(payload->'workloadIssues') AS item
        WHERE tenant_id=${tenantId} AND type='plan_validation'
          AND payload->'workloadIssues' IS NOT NULL
          AND jsonb_array_length(payload->'workloadIssues') > 0
          AND item->>'quarter' IS NOT NULL
          ${trackClause} ${profileClause}
        GROUP BY quarter
        ORDER BY count DESC
        LIMIT 4
      `),
      // Sample size — how many plan_validation events back this aggregate.
      db.execute(sql`
        SELECT COUNT(*) AS count
        FROM events
        WHERE tenant_id=${tenantId} AND type='plan_validation'
          ${trackClause} ${profileClause}
      `),
    ]);

    return {
      prerequisiteConflicts: rows(prereqRes).map((r) => ({
        code: r.code,
        count: Number(r.count) || 0,
      })),
      missingCompulsory: rows(compRes).map((r) => ({
        code: r.code,
        count: Number(r.count) || 0,
      })),
      overloadedQuarters: rows(workloadRes).map((r) => ({
        quarter: Number(r.quarter) || 0,
        count: Number(r.count) || 0,
      })),
      sampleSize: Number(rows(countRes)[0]?.count) || 0,
    };
  } catch (err) {
    console.warn("[pitfalls.getKnownPitfalls] failed (non-fatal):", err.message);
    return empty;
  }
}
