// Enrich raw plan_courses rows with full course metadata from the courses table.
// plan_courses only stores courseCode + assignedQ + displayType + variant + note.
// Consumers (SharedPlan, usePlan hydration) need name, ec, type, category, etc.

import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

/**
 * @param {Array} planCourseRows  — rows from plan_courses table
 * @param {number} tenantId       — needed to scope the course lookup
 * @returns {Array} enriched rows: planCourse fields + name, ec, type, category, tags, prereqs, desc
 */
export async function enrichPlanCourses(planCourseRows, tenantId) {
  if (!planCourseRows?.length) return [];

  const codes = [...new Set(planCourseRows.map((r) => r.courseCode).filter(Boolean))];
  // No valid course codes → still return enriched-shaped rows so the frontend
  // can render placeholders rather than `undefined` fields.
  if (!codes.length) {
    return planCourseRows.map((pc) => ({
      ...pc,
      code: pc.courseCode || "—",
      name: pc.courseCode || "Unknown course",
      ec: 0,
      type: "elective",
      category: null,
      tags: [],
      prereqs: [],
    }));
  }

  const db = getDb();
  const courseRows = await db
    .select({
      code: schema.courses.code,
      name: schema.courses.name,
      ec: schema.courses.ec,
      type: schema.courses.type,
      category: schema.courses.category,
      tags: schema.courses.tags,
      prereqs: schema.courses.prereqs,
      desc: schema.courses.desc,
      quarters: schema.courses.quarters,
      span: schema.courses.span,
      // Bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM
      // Tenant" Phase 1) — carries translations into plan hydration/
      // SharedPlan so German renders there too, not just the catalogue.
      i18n: schema.courses.i18n,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tenantId), inArray(schema.courses.code, codes)));

  const byCode = {};
  courseRows.forEach((c) => {
    byCode[c.code] = c;
  });

  return enrichPlanCourseRows(planCourseRows, byCode);
}

/**
 * The DB-free half of enrichPlanCourses: maps plan_courses rows onto course
 * rows the caller already loaded. Exported for api/_lib/admin/exportGate.js,
 * which reads a whole cohort's plans at once and must not run one course
 * lookup per plan.
 *
 * @param {Array} planCourseRows  camelCase plan_courses rows
 * @param {Record<string, object>} byCode  course rows keyed by code
 */
export function enrichPlanCourseRows(planCourseRows, byCode) {
  return planCourseRows.map((pc) => {
    const detail = byCode[pc.courseCode] || {};
    // Custom course — a module from another Master's programme. There is no
    // `courses` row to enrich from (that is what makes it custom), so the row
    // enriches itself from the columns the student's own save wrote. Without
    // this branch the lookup misses and the entry renders as "Unknown course,
    // 0 EC", silently dropping its credits out of the EC total — the exact bug
    // that made the pre-0b2c8c7 version of this feature unusable.
    //
    // Keyed on customName, not on displayType: displayType is client-supplied
    // and an old row could carry "custom" with no metadata behind it, which
    // would yield a nameless 0-EC card. The name is written only by the
    // server-side sanitizer, so its presence is proof the rest is there too.
    if (pc.customName) {
      return {
        ...pc,
        code: pc.courseCode,
        name: pc.customName,
        ec: pc.customEc || 0,
        type: "custom",
        category: "custom",
        tags: ["custom"],
        prereqs: [],
        desc: null,
        quarters: [pc.assignedQ],
        span: pc.customSpan || 1,
        customLink: pc.customLink || null,
      };
    }
    return {
      ...pc,
      // Alias for SharedPlan / App.jsx compatibility
      code: pc.courseCode,
      name: detail.name || pc.courseCode,
      ec: detail.ec || 0,
      type: detail.type || "elective",
      category: detail.category || null,
      tags: detail.tags || [],
      prereqs: detail.prereqs || [],
      desc: detail.desc || null,
      quarters: detail.quarters || [pc.assignedQ],
      span: detail.span || 1,
      // See api/courses.js — same conditional-omit-when-null convention so
      // consumers with no translation get a shape identical to before.
      ...(detail.i18n ? { i18n: detail.i18n } : {}),
    };
  });
}
