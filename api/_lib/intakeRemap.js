// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.
//
// Re-places every plan one student owns under a new intake offset.
//
// TWO CALLERS, ONE IMPLEMENTATION: the student declaring their own intake for
// the first time (POST /api/intake) and a tenant admin correcting it later
// (PATCH /api/admin/users). Both must move the same courses to the same
// columns; a second copy of this loop would drift, and the two paths write to
// the same rows.
//
// EVERY VARIANT, not just plans.activeVariant. The columns mean different
// calendar terms after the offset changes, so a variant left behind is
// silently illegal — and the student only finds out when they switch to the
// plan they were comparing against and it is full of findings nobody put
// there. remapPlacementsForOffset is per-entry, so variants remap in one pass.
//
// ONE db.batch() PER PLAN. neon-http has no interactive transactions, but
// batch() maps to the Neon HTTP transaction endpoint and wraps the array in a
// single BEGIN/COMMIT (see api/delete-account.js for the same reasoning). At
// offset 2 nearly every entry moves, so the alternative is dozens of serial
// round trips, any one of which could fail and leave a half-remapped plan — a
// state that looks like a legitimate plan and is not.
//
// IDEMPOTENT. remapPlacementsForOffset computes from the ABSOLUTE offset, not
// a delta from the previous one, so re-running this after a failure converges
// rather than compounding. A failed correction must be retried, never treated
// as done.
//
// Scoped by tenant throughout: plans by (userId, tenantId), courses by
// tenantId, and plan_courses rows only through those plan ids.

import { and, eq } from "drizzle-orm";
import { PLAN_COLUMNS, PLAN_COURSE_COLUMNS } from "../../db/columns.js";
import { remapPlacementsForOffset, sanitizePeriodCount } from "../../src/lib/planStructure.js";

/**
 * @param {object} db      drizzle client
 * @param {object} schema  db/client.js schema
 * @param {object} tenant  the resolved tenant (rulesConfig + featureFlags read here)
 * @param {string} userId  the plan OWNER, never the caller — an admin correcting
 *                         someone else's intake must move that student's plans
 * @param {number} offset  the student's new intake offset (0 = autumn)
 * @returns {Promise<{moved: number, stranded: string[]}>} how many entries moved,
 *   and the course codes that have no legal column at all under the new offset
 *   (returned UNMOVED and reported, never silently dropped)
 */
export async function remapPlansForOffset(db, schema, tenant, userId, offset) {
  const plans = await db
    .select(PLAN_COLUMNS)
    .from(schema.plans)
    .where(and(eq(schema.plans.userId, userId), eq(schema.plans.tenantId, tenant.id)));

  if (plans.length === 0) return { moved: 0, stranded: [] };

  const courseRows = await db
    .select({ code: schema.courses.code, quarters: schema.courses.quarters, span: schema.courses.span })
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tenant.id));
  const byCode = new Map(courseRows.map((c) => [c.code, c]));

  const planStructureRules = tenant.rulesConfig?.planStructure || {};
  const multiSemesterOn = tenant.featureFlags?.multiSemester === true;

  const stranded = [];
  let moved = 0;

  for (const plan of plans) {
    const rows = await db
      .select(PLAN_COURSE_COLUMNS)
      .from(schema.planCourses)
      .where(eq(schema.planCourses.planId, plan.id));
    const n = sanitizePeriodCount(multiSemesterOn ? plan.state?.periodCount : undefined, planStructureRules);
    const splitCourseCodes =
      multiSemesterOn && Array.isArray(plan.state?.splitCourseCodes) ? plan.state.splitCourseCodes : [];

    const entries = rows.map((r) => {
      const c = byCode.get(r.courseCode);
      return {
        rowId: r.id,
        assignedQ: r.assignedQ,
        course: {
          code: r.courseCode,
          quarters: Array.isArray(c?.quarters) ? c.quarters.map(Number) : undefined,
          span: Number.isInteger(Number(c?.span)) && Number(c.span) > 0 ? Number(c.span) : 1,
          category: r.displayType === "thesis" ? "thesis" : undefined,
        },
      };
    });

    const remapped = remapPlacementsForOffset(entries, n, offset, splitCourseCodes);
    stranded.push(...remapped.stranded.filter(Boolean));

    const updates = [];
    for (let i = 0; i < remapped.plan.length; i++) {
      const to = remapped.plan[i].assignedQ;
      if (to === entries[i].assignedQ) continue;
      updates.push(
        db.update(schema.planCourses).set({ assignedQ: to }).where(eq(schema.planCourses.id, entries[i].rowId))
      );
    }
    if (updates.length) {
      moved += updates.length;
      await db.batch(updates);
    }
  }

  return { moved, stranded: [...new Set(stranded)] };
}
