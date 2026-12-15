// Per-student AI dismiss/reject memory (H5 — AI premium-audit improvement
// plan, W2-2). Before this, `excludeCodes` (src/hooks/usePlanAI.js) was
// Plan-B-only and session-only, and every other AI "learning" signal was
// tenant-aggregate (course acceptance rates) — there was no per-student
// negative signal at all.
//
// Read: getDismissedCourseCodes, called from api/_lib/assembleContext.js's
// Promise.all whenever a userId is available, merged into the effective
// excludeCodes for the request and fed into api/_lib/courseRetrieval.js's
// retrieval-penalty scoring. Fails soft (returns []) — a missing/slow table
// must never break a suggestion request.
//
// Write: dismissCourse/undismissCourse, called from api/ai-feedback.js.
// These DO throw on failure (unlike the fire-and-forget writes in
// api/_lib/affinity.js) — the caller is a direct student action and needs to
// know whether it actually persisted, so api/ai-feedback.js's handler can
// answer with a 500 instead of silently reporting success.

import { and, eq } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

/**
 * All course codes this student has explicitly dismissed for this tenant.
 * @param {number|null} tenantId
 * @param {string|null} userId
 * @returns {Promise<string[]>} [] when tenantId/userId is missing or the
 *   query fails — read path, always fails soft.
 */
export async function getDismissedCourseCodes(tenantId, userId) {
  if (!tenantId || !userId) return [];
  try {
    const db = getDb();
    const rows = await db
      .select({ courseCode: schema.aiDismissedCourses.courseCode })
      .from(schema.aiDismissedCourses)
      .where(and(eq(schema.aiDismissedCourses.tenantId, tenantId), eq(schema.aiDismissedCourses.userId, userId)));
    return rows.map((r) => r.courseCode);
  } catch (err) {
    console.warn("[dismissedCourses.getDismissedCourseCodes] failed (non-fatal):", err.message);
    return [];
  }
}

/**
 * Record a dismissal. Idempotent — the composite primary key means a repeat
 * dismiss of the same course is a no-op, not a duplicate/error.
 */
export async function dismissCourse(tenantId, userId, courseCode) {
  const db = getDb();
  await db
    .insert(schema.aiDismissedCourses)
    .values({ tenantId, userId, courseCode })
    .onConflictDoNothing({
      target: [
        schema.aiDismissedCourses.tenantId,
        schema.aiDismissedCourses.userId,
        schema.aiDismissedCourses.courseCode,
      ],
    });
}

/** Remove a dismissal (undo). No-op if the course wasn't dismissed. */
export async function undismissCourse(tenantId, userId, courseCode) {
  const db = getDb();
  await db
    .delete(schema.aiDismissedCourses)
    .where(
      and(
        eq(schema.aiDismissedCourses.tenantId, tenantId),
        eq(schema.aiDismissedCourses.userId, userId),
        eq(schema.aiDismissedCourses.courseCode, courseCode)
      )
    );
}
