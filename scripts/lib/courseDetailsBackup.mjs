// The course_details backup rule (docs/studyguide/06-spec.md §1.2).
//
// course_details rows cascade away with their course, so ANY migration whose
// up-step deletes (or deletes and re-inserts) `courses` rows must dump the
// details first and restore them in its down-step:
//
//   backup.courseDetails = await dumpCourseDetails(db, tenantId, codes);
//   ...
//   await restoreCourseDetails(db, backup.courseDetails, { mode: "replace" });
//
// Keyed by (tenant_id, code), never by courses.id: a re-inserted course gets a
// new id. Migration 0042 keeps its own self-contained dump; this module serves
// 0043 and later.

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../db/client.js";

const D = schema.courseDetails;
const C = schema.courses;

// Every course_details column except id/course_id, as drizzle keys.
export const DETAIL_FIELDS = [
  "tenantId",
  "objectives",
  "teachingMethod",
  "contactHours",
  "languages",
  "assessmentTypes",
  "lecturers",
  "literature",
  "exclusions",
  "registration",
  "blocks",
  "i18n",
  "sourceUrl",
  "sourceKind",
  "retrievedAt",
  "fieldSources",
  "contentHash",
  "createdAt",
  "updatedAt",
];

/**
 * @param {object} db  drizzle db
 * @param {number} tenantId
 * @param {string[]} [codes]  limit to these course codes (default: the whole tenant)
 * @returns {Promise<object[]>} [{ tenantId, code, ...every details column }]
 */
export async function dumpCourseDetails(db, tenantId, codes) {
  const select = { code: C.code };
  for (const f of DETAIL_FIELDS) select[f] = D[f];
  const where = [eq(D.tenantId, tenantId)];
  if (Array.isArray(codes)) {
    if (codes.length === 0) return [];
    where.push(inArray(C.code, codes));
  }
  return db
    .select(select)
    .from(D)
    .innerJoin(C, and(eq(C.id, D.courseId), eq(C.tenantId, D.tenantId)))
    .where(and(...where));
}

const isEmpty = (v) =>
  v == null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && Object.keys(v).length === 0);

/**
 * Re-inserts dumped rows by (tenant_id, code) → the course's CURRENT id.
 *
 * mode "replace": the dumped values win.
 * mode "fill":    only fields that are null / [] / {} on the live row are filled.
 * Codes that no longer exist are reported, never guessed.
 *
 * @returns {Promise<{ restored: number, skippedCodes: string[] }>}
 */
export async function restoreCourseDetails(db, dump, { mode }) {
  if (mode !== "fill" && mode !== "replace") throw new Error(`restoreCourseDetails: unknown mode ${mode}`);
  const rows = Array.isArray(dump) ? dump : [];
  if (rows.length === 0) return { restored: 0, skippedCodes: [] };

  const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
  const live = await db
    .select({ id: C.id, tenantId: C.tenantId, code: C.code })
    .from(C)
    .where(and(inArray(C.tenantId, tenantIds), inArray(C.code, [...new Set(rows.map((r) => r.code))])));
  const idByKey = new Map(live.map((r) => [`${r.tenantId}:${r.code}`, r.id]));

  let existingById = new Map();
  if (mode === "fill") {
    const ids = [...idByKey.values()];
    const existing = ids.length
      ? await db
          .select()
          .from(D)
          .where(and(inArray(D.tenantId, tenantIds), inArray(D.courseId, ids)))
      : [];
    existingById = new Map(existing.map((r) => [r.courseId, r]));
  }

  const skippedCodes = [];
  const statements = [];
  for (const row of rows) {
    const courseId = idByKey.get(`${row.tenantId}:${row.code}`);
    if (!courseId) {
      skippedCodes.push(row.code);
      continue;
    }
    const values = {};
    for (const f of DETAIL_FIELDS) if (row[f] !== undefined) values[f] = row[f];
    if (mode === "fill") {
      const current = existingById.get(courseId);
      if (current) {
        const fill = {};
        for (const f of DETAIL_FIELDS) {
          if (f === "tenantId" || f === "createdAt" || f === "updatedAt") continue;
          if (isEmpty(current[f]) && !isEmpty(values[f])) fill[f] = values[f];
        }
        if (Object.keys(fill).length > 0) {
          statements.push(
            db
              .update(D)
              .set(fill)
              .where(and(eq(D.courseId, courseId), eq(D.tenantId, row.tenantId)))
          );
        }
        continue;
      }
    }
    const { tenantId, createdAt: _c, updatedAt: _u, ...set } = values;
    statements.push(
      db
        .insert(D)
        .values({ ...values, tenantId, courseId })
        .onConflictDoUpdate({ target: D.courseId, set })
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return { restored: statements.length, skippedCodes };
}
