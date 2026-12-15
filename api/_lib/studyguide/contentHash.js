// content_hash for a course (docs/studyguide/06-spec.md §3.4): sha256 hex over
// the canonical JSON of the fields a student reads. Keys are sorted
// recursively, arrays keep their order, null is kept. The admin writers
// recompute it and store it in course_details.content_hash; AI caches and
// embeddings key on it later (04 §4.4), so a scheme change bumps HASH_VERSION.
//
// FRESHNESS CONTRACT: seeds, catalogue sync and curriculum-data migrations
// also write hashed `courses` columns and do not recompute this. A stored hash
// is therefore authoritative ONLY when course_details.updated_at >=
// courses.updated_at (both trigger-maintained since 0042); a reader must
// recompute it otherwise.

import { createHash } from "node:crypto";

const HASH_VERSION = 1;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value === undefined ? null : value;
}

const orNull = (v) => (v === undefined ? null : v);

/**
 * @param {object} course   courses row (drizzle camelCase keys)
 * @param {object|null} details  course_details row (camelCase) or null
 * @returns {string} 64-char hex
 */
export function computeContentHash(course, details) {
  const d = details || {};
  const doc = {
    v: HASH_VERSION,
    code: orNull(course.code),
    name: orNull(course.name),
    ec: orNull(course.ec),
    quarters: orNull(course.quarters),
    span: orNull(course.span),
    desc: orNull(course.desc),
    assessment: orNull(course.assessment),
    expectedKnowledge: orNull(course.expectedKnowledge),
    i18n: orNull(course.i18n),
    details: {
      objectives: orNull(d.objectives),
      teachingMethod: orNull(d.teachingMethod),
      contactHours: orNull(d.contactHours),
      languages: d.languages ?? [],
      assessmentTypes: d.assessmentTypes ?? [],
      lecturers: d.lecturers ?? [],
      literature: orNull(d.literature),
      exclusions: orNull(d.exclusions),
      registration: orNull(d.registration),
      blocks: d.blocks ?? {},
      i18n: orNull(d.i18n),
    },
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(doc)))
    .digest("hex");
}
