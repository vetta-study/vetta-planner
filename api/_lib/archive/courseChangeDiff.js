// course_changes diff shape (docs/plans/2026-10-04-course-archive-spec.md §5.3,
// studyguide-next asks A-2, A-3, A-5):
//
//   { "<field>": { "before": …, "after": … } }
//
// changed fields only; every string in a before/after is well-formed (a lone
// surrogate becomes U+FFFD, ../textCut.js — jsonb refuses one); keys are the
// camelCase keys of COURSE_COLUMNS
// (db/columns.js) and `details.<field>` for course_details writes. Pure: no
// database access, so the admin writers, the H1.2 purge and the migrations'
// baseline rows share one field list and one comparison.
//
// Bulk writers (the courses import) log a long text value as a digest instead
// of the text — `{ "length": <n>, "sha256": "<hex of the UTF-8 text>",
// "head": "<first 120 characters (code points)>" }` — see boundLongText. A text field is
// never an object, so a digest is unambiguous: it says the text changed, how
// long it was and lets anyone holding the text verify it, without the log
// carrying every description twice more per import. Single-course writers (the
// admin PATCH, removals, baselines) log full values.
//
// Logged course_details fields are the ones a writer actually authors
// (DETAIL_LOG_FIELDS). blocks / field_sources / content_hash are derived from
// the plain text that IS logged (courses.desc, details.objectives, …), so they
// are left out — logging them would repeat every text change as a block tree.

import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { COURSE_COLUMNS } from "../../../db/columns.js";
import { cutCodePoints, wellFormedDeep } from "../textCut.js";

// Every catalogue field except the surrogate id: { key, column } with the SQL
// column name taken from the drizzle declaration, never retyped.
export const COURSE_LOG_FIELDS = Object.entries(COURSE_COLUMNS)
  .filter(([key]) => key !== "id")
  .map(([key, col]) => ({ key, column: col.name }));

// course_details fields an admin or importer authors, with the value a
// missing details row stands for (so creating the row with empty defaults is
// not logged as a change).
export const DETAIL_LOG_FIELDS = [
  { key: "objectives", column: "objectives", empty: null },
  { key: "teachingMethod", column: "teaching_method", empty: null },
  { key: "contactHours", column: "contact_hours", empty: null },
  { key: "languages", column: "languages", empty: [] },
  { key: "assessmentTypes", column: "assessment_types", empty: [] },
  { key: "lecturers", column: "lecturers", empty: [] },
  { key: "literature", column: "literature", empty: null },
  { key: "exclusions", column: "exclusions", empty: null },
  { key: "registration", column: "registration", empty: null },
];

// Key-order-independent JSON for equality (jsonb objects come back with their
// own key order).
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
    return out;
  }
  return value === undefined ? null : value;
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const orNull = (v) => (v === undefined ? null : v);

/**
 * The diff between two states of one course (and its details row).
 * `beforeCourse` null = the course did not exist; `afterCourse` null = it is
 * gone. Only the course fields present on either side are compared, so a
 * writer passes exactly the columns it read and wrote. Details: a missing row
 * counts as all-empty.
 * @returns {object} {} when nothing changed
 */
export function courseChangeDiff({ beforeCourse, afterCourse, beforeDetails, afterDetails } = {}) {
  const diff = {};
  for (const { key } of COURSE_LOG_FIELDS) {
    const inBefore = beforeCourse != null && key in beforeCourse;
    const inAfter = afterCourse != null && key in afterCourse;
    if (!inBefore && !inAfter) continue;
    const before = inBefore ? orNull(beforeCourse[key]) : null;
    const after = inAfter ? orNull(afterCourse[key]) : null;
    if (!same(before, after)) diff[key] = { before: wellFormedDeep(before), after: wellFormedDeep(after) };
  }
  if (beforeDetails !== undefined || afterDetails !== undefined) {
    for (const { key, empty } of DETAIL_LOG_FIELDS) {
      const before = beforeDetails?.[key] ?? empty;
      const after = afterDetails?.[key] ?? empty;
      if (!same(before, after))
        diff[`details.${key}`] = { before: wellFormedDeep(before), after: wellFormedDeep(after) };
    }
  }
  return diff;
}

// Strings longer than this are logged as a digest by boundLongText.
const LONG_TEXT_MAX = 256;
const LONG_TEXT_HEAD = 120;

const textDigest = (text) => ({
  length: text.length,
  sha256: createHash("sha256").update(text, "utf8").digest("hex"),
  // Code points, never UTF-16 units: a cut inside a surrogate pair would leave
  // a lone surrogate, which Postgres jsonb refuses (the whole batch fails).
  // A lone surrogate already in the text becomes U+FFFD for the same reason.
  head: cutCodePoints(text, LONG_TEXT_HEAD),
});

/**
 * A copy of a courseChangeDiff result with every string `before`/`after`
 * longer than 256 characters replaced by its digest `{ length, sha256, head }`
 * (shape in the header). Other values pass through unchanged.
 */
export function boundLongText(diff) {
  const bound = (v) => (typeof v === "string" && v.length > LONG_TEXT_MAX ? textDigest(v) : v);
  return Object.fromEntries(
    Object.entries(diff).map(([key, { before, after }]) => [key, { before: bound(before), after: bound(after) }])
  );
}

// jsonb_build_object takes at most 100 arguments; one object per field group
// keeps every call far below that.
function pairs(fields, prefix, columnExpr) {
  return fields.map(({ key, column }) => sql`${`${prefix}${key}`}::text, ${columnExpr(column)}`);
}

// The details fields whose empty value is not NULL — what a missing details
// row stands for in courseChangeDiff, so `[]` on the one side and "no row" on
// the other is no change.
const DETAIL_EMPTIES = Object.fromEntries(
  DETAIL_LOG_FIELDS.filter(({ empty }) => empty !== null).map(({ key, empty }) => [`details.${key}`, empty])
);

/**
 * A SQL jsonb expression holding the diff of a whole course row as one side
 * of a change: `side = 'after'` gives `{ field: { before: null, after: v } }`
 * (the baseline row), `side = 'before'` gives `{ field: { before: v, after:
 * null } }` (a removal — the H1.2 purge and the admin delete). `c` and `d` are
 * the SQL aliases of the courses row and the (left-joined, possibly NULL)
 * course_details row. Changed fields only, exactly as courseChangeDiff would
 * give for (null → row) or (row → null): a course field that is NULL is left
 * out (NULL on both sides), and so is a details field at its empty value
 * (NULL, or `[]` for the array fields); details fields only when the details
 * row exists. `{}` when every field is empty.
 */
export function courseSnapshotDiffSql({ side, courseAlias = "c", detailsAlias = "d" }) {
  if (side !== "before" && side !== "after") throw new Error(`courseSnapshotDiffSql: bad side ${side}`);
  const c = (column) => sql`to_jsonb(${sql.raw(`${courseAlias}.${column}`)})`;
  const d = (column) => sql`to_jsonb(${sql.raw(`${detailsAlias}.${column}`)})`;
  const courseObj = sql`jsonb_build_object(${sql.join(pairs(COURSE_LOG_FIELDS, "", c), sql`, `)})`;
  const detailsObj = sql`jsonb_build_object(${sql.join(pairs(DETAIL_LOG_FIELDS, "details.", d), sql`, `)})`;
  const values = sql`(${courseObj} || case when ${sql.raw(`${detailsAlias}.id`)} is null then '{}'::jsonb else ${detailsObj} end)`;
  const pair =
    side === "after"
      ? sql`jsonb_build_object('before', null, 'after', f.value)`
      : sql`jsonb_build_object('before', f.value, 'after', null)`;
  return sql`(select coalesce(jsonb_object_agg(f.key, ${pair}), '{}'::jsonb)
    from jsonb_each(${values}) f
    where f.value <> 'null'::jsonb and f.value is distinct from (${JSON.stringify(DETAIL_EMPTIES)}::jsonb -> f.key))`;
}
