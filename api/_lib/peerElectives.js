// Shared peer-popularity query — most-chosen electives among students with
// the same track (+ optional profile) at a tenant. Extracted from
// api/peer-stats.js so both the public endpoint and the AI context-assembly
// layer (api/_lib/assembleContext.js) use one implementation. Privacy floor
// (MIN_STUDENTS) lives here, not at the caller, so every consumer gets it
// for free. Fire-and-forget safe: any DB error returns [], never throws.

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";
import { currentPlansCte, toRows } from "./admin/shared.js";

const MIN_STUDENTS = 3;
const MAX_RESULTS = 12;

/**
 * @param {number} tenantId
 * @param {string} trackCode
 * @param {string|null} [profileCode]
 * @returns {Promise<Array<{courseCode: string, studentCount: number}>>}
 */
export async function getPeerElectives(tenantId, trackCode, profileCode = null) {
  if (!tenantId || !trackCode) return [];
  try {
    const db = getDb();

    // Each student's CURRENT plan only (currentPlansCte: newest plan per
    // student, students only). Reading every plan row let a course that sat
    // only in an abandoned duplicate plan — or a track the student has since
    // left — still count toward its popularity (production had 33 plan rows
    // on one account, 2026-10-04). The variant is the one the student has
    // active, as in every admin aggregate built on the same CTE.
    // Only elective-type courses — compulsory courses (thesis, core pillar
    // modules) are the same for everyone and add no signal, so they're
    // excluded via displayType, matching the same "core"/"profile" exclusion
    // api/plans.js uses for the affinity-suggestion pipeline.
    const rows = toRows(
      await db.execute(sql`
        WITH ${currentPlansCte(tenantId)}
        SELECT pc.course_code AS "courseCode", count(DISTINCT cp.user_id)::int AS "studentCount"
        FROM current_plans cp
        JOIN plan_courses pc ON pc.plan_id = cp.id AND pc.variant = cp.active_variant
        WHERE cp.track_code = ${trackCode}
          ${profileCode ? sql`AND cp.profile_code = ${profileCode}` : sql``}
          AND pc.display_type NOT IN ('core', 'profile')
        GROUP BY pc.course_code
        ORDER BY 2 DESC, 1
        LIMIT ${MAX_RESULTS * 4}
      `)
    ); // fetch more, then filter below

    // Filter out courses chosen by fewer than MIN_STUDENTS to protect privacy.
    return rows
      .map((r) => ({ courseCode: r.courseCode, studentCount: Number(r.studentCount) }))
      .filter((r) => r.studentCount >= MIN_STUDENTS)
      .slice(0, MAX_RESULTS);
  } catch (err) {
    console.warn("[peerElectives.getPeerElectives] failed (non-fatal):", err.message);
    return [];
  }
}
