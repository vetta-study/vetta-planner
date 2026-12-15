// Course-code renames (docs/studyguide/06-spec.md §2.8, S-10).
//
// A code is not identity: courses.id is. A rename must keep every reference
// that is stored BY CODE pointing at the course, and leave an alias so an old
// study-guide URL still resolves. Every statement is scoped by tenant_id, and
// they all run in ONE db.batch (one BEGIN/COMMIT on Neon's HTTP endpoint), so
// a failure leaves nothing half-renamed.
//
// Deliberately NOT rewritten (by-code references that keep the OLD code):
// plan_courses.course_code (a student's saved plan; resolving it through the
// aliases at read time is a follow-up, 05 §3.2), student_records,
// ai_dismissed_courses and course_keyword_affinity.

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { schema } from "../../../db/client.js";
import { courseSnapshotDiffSql } from "../archive/courseChangeDiff.js";
import { bustCatalogue } from "../courseRows.js";
import { normalizeRichText } from "../studyguide/richText.js";
import { cutUnits, wellFormed } from "../textCut.js";
import { bustTimetableCache } from "../timetableData.js";

// A jsonb string array (SQL expression) with one code replaced.
const replacedCode = (arrayExpr, oldCode, newCode) => sql`(
      select coalesce(jsonb_agg(case when e = to_jsonb(${oldCode}::text) then to_jsonb(${newCode}::text) else e end), '[]'::jsonb)
      from jsonb_array_elements(${arrayExpr}) e
    )`;

/**
 * The JS twin of replacedCode for the renamed course's OWN prereqs/replaces:
 * the rewrite statements hit every course of the tenant, the renamed one
 * included, so its single change-log row must show the rewritten list. A
 * value that is not an array is returned as is (the SQL leaves it alone too).
 */
export function replaceCodeInList(list, oldCode, newCode) {
  if (!Array.isArray(list) || !list.includes(oldCode)) return list;
  return list.map((e) => (e === oldCode ? newCode : e));
}

// Rewrites one code inside a jsonb string array column of the same tenant.
function rewriteCodeInArray(db, tenantId, column, oldCode, newCode) {
  const col = sql.raw(column);
  return db.execute(sql`
    update courses
    set ${col} = ${replacedCode(col, oldCode, newCode)}
    where tenant_id = ${tenantId} and ${col} @> jsonb_build_array(${oldCode}::text)
  `);
}

// One course_changes row per OTHER course of the tenant whose prereqs or
// replaces the rename rewrites (archive spec §5.3: every write to a course is
// logged). diff = only the array(s) holding the old code, before/after
// computed with the very expression the rewrite runs — so it must run BEFORE
// the rewrites in the same batch. The renamed course itself is excluded: its
// one row (code, its own rewritten prereqs/replaces via replaceCodeInList, and
// anything else the request changed) is the caller's.
function renameReferenceLogStatement(db, { tenantId, courseId, oldCode, newCode, actor, source }) {
  const holds = (col) => sql`${sql.raw(`c.${col}`)} @> jsonb_build_array(${oldCode}::text)`;
  const field = (col) =>
    sql`case when ${holds(col)} then jsonb_build_object(${sql.raw(`'${col}'`)}, jsonb_build_object('before', ${sql.raw(`c.${col}`)}, 'after', ${replacedCode(sql.raw(`c.${col}`), oldCode, newCode)})) else '{}'::jsonb end`;
  return db.execute(sql`
    insert into course_changes (tenant_id, course_id, course_code, actor, source, diff)
    select c.tenant_id, c.id, c.code, ${String(actor).slice(0, 64)}, ${source}, ${field("prereqs")} || ${field("replaces")}
    from courses c
    where c.tenant_id = ${tenantId} and c.id <> ${courseId} and (${holds("prereqs")} or ${holds("replaces")})
  `);
}

/**
 * The rename, as batchable statements, in order. Callers that write other
 * fields in the same request append their statements and run ONE db.batch.
 * With `log.actor`, the other courses whose prereqs/replaces the rename
 * rewrites get their change-log rows in the same batch (source `log.source`,
 * default 'admin'); without it the statements are exactly the nine below.
 */
export function renameCourseStatements(db, tenantId, courseId, oldCode, newCode, log = {}) {
  const A = schema.courseCodeAliases;
  return [
    // 1. the course itself
    db
      .update(schema.courses)
      .set({ code: newCode })
      .where(and(eq(schema.courses.id, courseId), eq(schema.courses.tenantId, tenantId))),
    // 2. repoint alias chains X → old to X → new. Skips the alias FROM the new
    // code (renaming back, A→B then B→A): repointing it would make A→A and
    // trip course_code_aliases_distinct; step 4 deletes it instead.
    db
      .update(A)
      .set({ newCode })
      .where(and(eq(A.tenantId, tenantId), eq(A.newCode, oldCode), ne(A.oldCode, newCode))),
    // 3. old → new (a later rename away from `old` wins)
    db
      .insert(A)
      .values({ tenantId, oldCode, newCode })
      .onConflictDoUpdate({ target: [A.tenantId, A.oldCode], set: { newCode, createdAt: sql`now()` } }),
    // 4. the live code wins: an alias FROM the new code is dead
    db.delete(A).where(and(eq(A.tenantId, tenantId), eq(A.oldCode, newCode))),
    // 5-6. timetable rows are stored by code
    db
      .update(schema.timetableSessions)
      .set({ courseCode: newCode })
      .where(and(eq(schema.timetableSessions.tenantId, tenantId), eq(schema.timetableSessions.courseCode, oldCode))),
    db
      .update(schema.timetableExams)
      .set({ courseCode: newCode })
      .where(and(eq(schema.timetableExams.tenantId, tenantId), eq(schema.timetableExams.courseCode, oldCode))),
    // 7. other courses' prerequisites and "replaces" lists (spec addition),
    // logged first while the old arrays are still there
    ...(log.actor == null
      ? []
      : [
          renameReferenceLogStatement(db, {
            tenantId,
            courseId,
            oldCode,
            newCode,
            actor: log.actor,
            source: log.source ?? "admin",
          }),
        ]),
    rewriteCodeInArray(db, tenantId, "prereqs", oldCode, newCode),
    rewriteCodeInArray(db, tenantId, "replaces", oldCode, newCode),
    // 8. integration links that name the course or its timetable rows by code
    // (docs/integrations/02-data-model.md §1.6); courses themselves map by id.
    db
      .update(schema.externalIds)
      .set({ localCode: newCode })
      .where(
        and(
          eq(schema.externalIds.tenantId, tenantId),
          eq(schema.externalIds.localCode, oldCode),
          inArray(schema.externalIds.localTable, ["courses", "timetable_sessions", "timetable_exams"])
        )
      ),
  ];
}

/** Drops the caches a rename invalidates. Call only after the batch succeeded. */
export async function bustAfterRename(tenantId) {
  await bustCatalogue(tenantId);
  await bustTimetableCache(tenantId);
}

/** The rename on its own: one batch, then the cache busts. */
export async function renameCourseBatch(db, tenantId, courseId, oldCode, newCode) {
  await db.batch(renameCourseStatements(db, tenantId, courseId, oldCode, newCode));
  await bustAfterRename(tenantId);
}

// ── Course text + details from an admin write (06-spec §2.8) ─────────────────
// Every text field goes through normalizeRichText (email redaction included):
// the plain derivation lands in the column the planner, search and the AI
// read; the structured blocks land in course_details.blocks[fieldKey].

const MAX_TEXT = 5000;

// body key → where it is stored. `course` = a courses column (plain text);
// `details` = a course_details column; `block` = the blocks/field_sources key.
const TEXT_FIELDS = [
  { body: "desc", course: "desc", block: "description" },
  { body: "assessment", course: "assessment", block: "assessment" },
  { body: "expectedKnowledge", course: "expectedKnowledge", block: "priorKnowledge" },
  { body: "objectives", details: "objectives", block: "objectives" },
  { body: "teachingMethod", details: "teachingMethod", block: "teaching" },
  { body: "literature", details: "literature", block: "literature" },
  { body: "exclusions", details: "exclusions", block: "exclusions" },
  { body: "registration", details: "registration", block: "registration" },
  // Prose ("In Q1: 8 uur"), shown in "At a glance", never a section.
  { body: "contactHours", details: "contactHours", block: null, sourceKey: "contactHours" },
];

export const ASSESSMENT_TYPES = ["written_exam", "oral", "project", "assignment", "mixed"];
const LECTURER_ROLES = new Set(["responsible", "lecturer", null]);

function parseLecturers(value) {
  if (!Array.isArray(value) || value.length > 12) return null;
  const out = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const name = typeof entry.name === "string" ? wellFormed(entry.name.trim()) : "";
    const role = entry.role === undefined ? null : entry.role;
    // The DB check (course_details_lecturers_no_email) would refuse an "@"
    // anyway; refusing here gives the admin a readable error first.
    // NFKC folds the fullwidth "＠" and friends onto "@" before the check.
    if (!name || name.length > 120 || name.normalize("NFKC").includes("@") || !LECTURER_ROLES.has(role)) return null;
    out.push({ name, role });
  }
  return out;
}

/**
 * Validates and normalises the text + details fields of an admin course write.
 * Only keys present in `body` are touched; `null` clears a field.
 *
 * @returns {{ error: string } | {
 *   courseUpdates: object,   // plain text for courses.desc/assessment/expectedKnowledge
 *   detailUpdates: object,   // course_details columns (camelCase)
 *   blockUpdates: object,    // { blockKey: Block[] | null }
 *   sourceUpdates: object,   // { fieldKey: { kind, truncated?, emailsRemoved? } | null }
 *   fields: string[],        // body keys that were present (for the audit event)
 * }}
 */
export function parseCourseTextFields(body) {
  const courseUpdates = {};
  const detailUpdates = {};
  const blockUpdates = {};
  const sourceUpdates = {};
  const fields = [];
  for (const f of TEXT_FIELDS) {
    const raw = body?.[f.body];
    if (raw === undefined) continue;
    if (raw !== null && typeof raw !== "string") return { error: `${f.body} must be a string` };
    fields.push(f.body);
    const { blocks, plain, truncated, emailsRemoved } = normalizeRichText(
      raw === null ? null : cutUnits(raw, MAX_TEXT),
      {
        from: "plain",
      }
    );
    if (f.course) courseUpdates[f.course] = plain;
    if (f.details) detailUpdates[f.details] = plain;
    if (f.block) blockUpdates[f.block] = blocks.length ? blocks : null;
    const sourceKey = f.block || f.sourceKey;
    sourceUpdates[sourceKey] =
      plain === null
        ? null
        : { kind: "manual", ...(truncated ? { truncated: true } : {}), ...(emailsRemoved ? { emailsRemoved } : {}) };
  }
  if (body?.languages !== undefined) {
    const langs = body.languages;
    if (!Array.isArray(langs) || langs.length > 5 || !langs.every((l) => typeof l === "string" && /^[a-z]{2}$/.test(l)))
      return { error: "invalid_languages" };
    detailUpdates.languages = [...new Set(langs)];
    fields.push("languages");
  }
  if (body?.assessmentTypes !== undefined) {
    const types = body.assessmentTypes;
    if (!Array.isArray(types) || !types.every((v) => ASSESSMENT_TYPES.includes(v)))
      return { error: "invalid_assessment_types" };
    detailUpdates.assessmentTypes = ASSESSMENT_TYPES.filter((v) => types.includes(v));
    fields.push("assessmentTypes");
  }
  if (body?.lecturers !== undefined) {
    const lecturers = parseLecturers(body.lecturers);
    if (!lecturers) return { error: "invalid_lecturers" };
    detailUpdates.lecturers = lecturers;
    fields.push("lecturers");
  }
  return { courseUpdates, detailUpdates, blockUpdates, sourceUpdates, fields };
}

const DETAIL_KEYS = [
  "objectives",
  "teachingMethod",
  "contactHours",
  "languages",
  "assessmentTypes",
  "lecturers",
  "literature",
  "exclusions",
  "registration",
];

function mergeKeyed(existing, updates) {
  const out = { ...(existing || {}) };
  for (const [k, v] of Object.entries(updates)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** The full course_details values after applying a parsed write to the row. */
export function mergeCourseDetails(existing, parsed) {
  const merged = {};
  for (const k of DETAIL_KEYS) {
    merged[k] = k in parsed.detailUpdates ? parsed.detailUpdates[k] : (existing?.[k] ?? null);
  }
  merged.languages ??= [];
  merged.assessmentTypes ??= [];
  merged.lecturers ??= [];
  merged.blocks = mergeKeyed(existing?.blocks, parsed.blockUpdates);
  merged.fieldSources = mergeKeyed(existing?.fieldSources, parsed.sourceUpdates);
  merged.i18n = existing?.i18n ?? null;
  return merged;
}

/**
 * Batchable upsert of one course's details row. The insert is tenant-scoped by
 * the composite FK; the conflict path is guarded explicitly, because the FK is
 * not re-evaluated when DO UPDATE leaves course_id/tenant_id untouched.
 */
export function courseDetailsUpsert(db, tenantId, courseId, merged, contentHash) {
  const { i18n: _keep, ...values } = merged;
  return db
    .insert(schema.courseDetails)
    .values({ tenantId, courseId, ...values, contentHash })
    .onConflictDoUpdate({
      target: schema.courseDetails.courseId,
      set: { ...values, contentHash },
      setWhere: eq(schema.courseDetails.tenantId, tenantId),
    });
}

/**
 * Drops text fields whose incoming value equals what is stored. The admin
 * editor resends every text field on every save; re-parsing an unchanged one
 * would overwrite richer stored blocks (an official import's tables and links)
 * with plain paragraphs and flip its provenance to "manual".
 */
export function dropUnchangedText(body, course, details) {
  const out = { ...(body || {}) };
  const norm = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : null);
  for (const f of TEXT_FIELDS) {
    if (out[f.body] === undefined) continue;
    const stored = f.course ? course?.[f.course] : details?.[f.details];
    const incoming = norm(out[f.body]);
    if (incoming !== null && incoming === norm(stored)) delete out[f.body];
  }
  return out;
}

// Explicit column map for reading a details row back (never a bare select():
// drizzle enumerates declared columns, so one unpushed column would 500 it).
export const COURSE_DETAILS_COLUMNS = {
  objectives: schema.courseDetails.objectives,
  teachingMethod: schema.courseDetails.teachingMethod,
  contactHours: schema.courseDetails.contactHours,
  languages: schema.courseDetails.languages,
  assessmentTypes: schema.courseDetails.assessmentTypes,
  lecturers: schema.courseDetails.lecturers,
  literature: schema.courseDetails.literature,
  exclusions: schema.courseDetails.exclusions,
  registration: schema.courseDetails.registration,
  blocks: schema.courseDetails.blocks,
  fieldSources: schema.courseDetails.fieldSources,
  i18n: schema.courseDetails.i18n,
};

/**
 * Batchable upsert of many details rows by course CODE (the bulk import).
 * Joined by code, not id, so a course inserted by an earlier statement of the
 * same batch (same transaction) gets its details row too; the join is on this
 * tenant's courses only.
 * @param {Array<{code, blocks, field_sources, content_hash}>} payload
 */
export function courseDetailsUpsertByCode(db, tenantId, payload) {
  return db.execute(sql`
    insert into course_details (tenant_id, course_id, blocks, field_sources, content_hash)
    select c.tenant_id, c.id, r.blocks, r.field_sources, r.content_hash
    from jsonb_to_recordset(${JSON.stringify(payload)}::jsonb)
      as r(code text, blocks jsonb, field_sources jsonb, content_hash text)
    join courses c on c.tenant_id = ${tenantId} and c.code = r.code
    on conflict (course_id) do update
      set blocks = excluded.blocks, field_sources = excluded.field_sources, content_hash = excluded.content_hash
      where course_details.tenant_id = ${tenantId}
  `);
}

// ── Change log (docs/plans/2026-10-04-course-archive-spec.md §5.3, §6 A3) ─────
// Every admin course / course_details write appends ONE course_changes
// statement to its own batch, for every tenant, whatever
// featureFlags.catalogueDbMaster says: that flag decides which side (JSON or
// DB) is the master copy, never whether a write is logged. The diff shape and
// field list live in ../archive/courseChangeDiff.js.

/**
 * Batchable insert of one course_changes row. `diff` must be non-empty (the
 * caller skips the statement when nothing changed).
 */
export function courseChangeStatement(db, { tenantId, courseId, courseCode, actor, source, diff, importRunId = null }) {
  return db.insert(schema.courseChanges).values({
    tenantId,
    courseId,
    courseCode,
    actor: String(actor).slice(0, 64),
    source,
    importRunId,
    diff,
  });
}

/**
 * Batchable: logs the removal of one course as every field `{ before, after:
 * null }`, read from the live row (and its details row) — so it must run
 * BEFORE the delete in the same batch. Inserts nothing when the course is not
 * this tenant's (the select finds no row).
 */
export function courseRemovalLogStatement(db, { tenantId, courseId, actor, source = "admin" }) {
  return db.execute(sql`
    insert into course_changes (tenant_id, course_id, course_code, actor, source, diff)
    select c.tenant_id, c.id, c.code, ${String(actor).slice(0, 64)}, ${source},
           ${courseSnapshotDiffSql({ side: "before" })}
    from courses c
    left join course_details d on d.course_id = c.id and d.tenant_id = c.tenant_id
    where c.id = ${courseId} and c.tenant_id = ${tenantId}
  `);
}

/**
 * Batchable: one course_changes row per entry `{ code, diff }`, the course id
 * resolved by (tenant, code) at execution time — so it must run AFTER the
 * upsert in the same batch, which is how a course inserted by that upsert gets
 * its id. A code with no course row (cannot happen after the upsert) is logged
 * with course_id NULL rather than dropped.
 */
export function courseImportLogStatement(db, { tenantId, actor, source = "admin", entries }) {
  return db.execute(sql`
    insert into course_changes (tenant_id, course_id, course_code, actor, source, diff)
    select ${tenantId}, c.id, r.code, ${String(actor).slice(0, 64)}, ${source}, r.diff
    from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as r(code text, diff jsonb)
    left join courses c on c.tenant_id = ${tenantId} and c.code = r.code
  `);
}
