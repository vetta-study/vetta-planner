#!/usr/bin/env node
// IDE course details from the 2026-27 study guide (docs/studyguide/06-spec.md
// §1.3, deliverable S-23; the spec calls it 0043, which another migration took).
//
// FILL-ONLY, one tenant (tudelft-ide). Input is the reviewed
// scripts/catalogues/tudelft-ide-details.json (built offline by
// scripts/build-ide-course-details.mjs). For every matched course it fills:
//   course_details  objectives, teaching method, contact hours, lecturers
//                   (names only), literature, exclusions, registration,
//                   languages, per-field blocks, provenance, source URL
//   courses         desc / assessment / expected_knowledge, only where empty
// A value is written only where the live one is null / "" / [] / {} (per key
// for blocks and field_sources), so admin edits and the G0 text are kept.
// content_hash is recomputed for every row touched. assessment_types is left
// alone: sqill has none and the spec wants them hand-reviewed.
//
// EMAILS: lecturers hold names only (parseLecturers drops the mailto: href);
// every text went through normalizeRichText, which redacts addresses; the
// course_details_lecturers_no_email check refuses any '@' anyway, and the
// validation below asserts 0 rows with '@' in lecturers.
//
// BACKUP FIRST: before writing, up() dumps, for every touched code, the
// current course_details row (null = no row) and courses.desc/assessment/
// expected_knowledge to scripts/migrations/backups/0044-tudelft-ide-course-details.json.
// An existing dump is kept (it holds the pre-migration state; a re-run must
// not overwrite it with the migrated state) and must cover every code.
//
// TRANSACTION: all writes go in one db.batch (one BEGIN/COMMIT on Neon HTTP),
// then the tenant's catalogue cache is busted.
//
// IDEMPOTENT: a re-run computes the same fill and writes nothing ("0 changed").
//
// DOWN (--down): refuses without the dump. Deletes the details rows that did
// not exist before, restores every other row and the three courses columns to
// the dumped values in one batch, busts the cache, validates, then renames
// the dump to *.restored-<ISO>.json so a later up takes a fresh one.
//
// Usage (up):   node scripts/migrations/0044-tudelft-ide-course-details.js
// Usage (down): node scripts/migrations/0044-tudelft-ide-course-details.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { COURSE_DETAILS_COLUMNS } from "../../api/_lib/admin/courseWrites.js";
import { bustCatalogue } from "../../api/_lib/courseRows.js";
import { getDb, schema } from "../../db/client.js";
import { planFill } from "../lib/ideCourseDetails.mjs";

const SLUG = "tudelft-ide";
const INPUT = "scripts/catalogues/tudelft-ide-details.json";
const BACKUP_DIR = "scripts/migrations/backups";
const BACKUP = `${BACKUP_DIR}/0044-tudelft-ide-course-details.json`;
const TAG = "[migration 0044]";

const C = schema.courses;
const D = schema.courseDetails;

const COURSE_COLUMNS = {
  id: C.id,
  code: C.code,
  name: C.name,
  ec: C.ec,
  quarters: C.quarters,
  span: C.span,
  desc: C.desc,
  assessment: C.assessment,
  expectedKnowledge: C.expectedKnowledge,
  i18n: C.i18n,
};
const DETAIL_COLUMNS = {
  ...COURSE_DETAILS_COLUMNS,
  courseId: D.courseId,
  sourceUrl: D.sourceUrl,
  sourceKind: D.sourceKind,
  retrievedAt: D.retrievedAt,
  contentHash: D.contentHash,
};

async function context(db) {
  const [{ current_database }] = (await db.execute(sql`select current_database()`)).rows;
  console.log(`${TAG} current_database(): ${current_database}`);
  const [tenant] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!tenant) throw new Error(`tenant ${SLUG} not found`);
  return tenant.id;
}

async function loadRows(db, tenantId, codes) {
  const courses = await db
    .select(COURSE_COLUMNS)
    .from(C)
    .where(and(eq(C.tenantId, tenantId), inArray(C.code, codes)));
  const ids = courses.map((c) => c.id);
  const details = ids.length
    ? await db
        .select(DETAIL_COLUMNS)
        .from(D)
        .where(and(eq(D.tenantId, tenantId), inArray(D.courseId, ids)))
    : [];
  const detailsById = new Map(details.map((d) => [d.courseId, d]));
  return { courses, detailsById };
}

function detailsUpsert(db, tenantId, courseId, values) {
  return db
    .insert(D)
    .values({ tenantId, courseId, ...values })
    .onConflictDoUpdate({ target: D.courseId, set: values, setWhere: eq(D.tenantId, tenantId) });
}

async function validate(db, tenantId) {
  const { rows } = await db.execute(sql`
    select count(*)::int as details,
           count(*) filter (where d.objectives is not null)::int as with_objectives,
           count(*) filter (where jsonb_array_length(d.blocks->'description') > 0)::int as with_description_block,
           count(*) filter (where jsonb_array_length(d.lecturers) > 0)::int as with_lecturers,
           count(*) filter (where d.lecturers::text like '%@%')::int as lecturers_with_at,
           (select count(*)::int from courses where tenant_id = ${tenantId}) as courses
    from course_details d where d.tenant_id = ${tenantId}`);
  console.log(`${TAG} coverage on ${SLUG}:`, rows[0]);
  if (rows[0].lecturers_with_at !== 0) throw new Error("an '@' is stored in course_details.lecturers");
  return rows[0];
}

async function up() {
  const db = getDb();
  const tenantId = await context(db);
  const input = JSON.parse(readFileSync(INPUT, "utf8"));
  if (input.tenant !== SLUG) throw new Error(`${INPUT} is for ${input.tenant}, not ${SLUG}`);
  const codes = Object.keys(input.courses);

  const { courses, detailsById } = await loadRows(db, tenantId, codes);
  if (courses.length === 0) throw new Error(`${SLUG} has none of the ${codes.length} courses; seed the tenant first`);
  const missing = codes.filter((code) => !courses.some((c) => c.code === code));
  if (missing.length) console.log(`${TAG} not on ${SLUG} (skipped): ${missing.join(", ")}`);

  const dump = {
    tenant: SLUG,
    tenantId,
    takenAt: new Date().toISOString(),
    rows: courses.map((c) => ({
      code: c.code,
      course: { desc: c.desc, assessment: c.assessment, expectedKnowledge: c.expectedKnowledge },
      details: detailsById.get(c.id) ?? null,
    })),
  };
  if (existsSync(BACKUP)) {
    const saved = JSON.parse(readFileSync(BACKUP, "utf8"));
    const covered = new Set(saved.rows.map((r) => r.code));
    if (saved.tenantId !== tenantId || !courses.every((c) => covered.has(c.code)))
      throw new Error(`${BACKUP} does not cover every course this run touches; move it aside after checking it`);
    console.log(`${TAG} keeping the existing pre-migration dump ${BACKUP}`);
  } else {
    mkdirSync(BACKUP_DIR, { recursive: true });
    writeFileSync(BACKUP, JSON.stringify(dump, null, 2));
    console.log(`${TAG} dumped ${dump.rows.length} courses to ${BACKUP}`);
  }

  const statements = [];
  for (const course of courses) {
    const plan = planFill(course, detailsById.get(course.id) ?? null, input.courses[course.code], {
      retrievedAt: input.retrievedAt,
    });
    if (!plan.changed) continue;
    if (Object.keys(plan.courseSet).length) {
      statements.push(
        db
          .update(C)
          .set(plan.courseSet)
          .where(and(eq(C.id, course.id), eq(C.tenantId, tenantId)))
      );
    }
    statements.push(detailsUpsert(db, tenantId, course.id, plan.details));
  }
  console.log(`${TAG} ${statements.length} statement(s) for ${courses.length} courses`);
  if (statements.length) await db.batch(statements);
  await bustCatalogue(tenantId);
  await validate(db, tenantId);
}

async function down() {
  const db = getDb();
  const tenantId = await context(db);
  if (!existsSync(BACKUP)) throw new Error(`no dump at ${BACKUP}; refusing to guess the pre-migration state`);
  const saved = JSON.parse(readFileSync(BACKUP, "utf8"));
  if (saved.tenantId !== tenantId) throw new Error(`${BACKUP} is for tenant ${saved.tenantId}, not ${tenantId}`);

  const codes = saved.rows.map((r) => r.code);
  const live = await db
    .select({ id: C.id, code: C.code })
    .from(C)
    .where(and(eq(C.tenantId, tenantId), inArray(C.code, codes)));
  const idByCode = new Map(live.map((c) => [c.code, c.id]));

  const statements = [];
  const gone = [];
  for (const row of saved.rows) {
    const courseId = idByCode.get(row.code);
    if (!courseId) {
      gone.push(row.code);
      continue;
    }
    statements.push(
      db
        .update(C)
        .set(row.course)
        .where(and(eq(C.id, courseId), eq(C.tenantId, tenantId)))
    );
    if (row.details === null) {
      statements.push(db.delete(D).where(and(eq(D.courseId, courseId), eq(D.tenantId, tenantId))));
    } else {
      const { courseId: _id, ...values } = row.details;
      if (values.retrievedAt) values.retrievedAt = new Date(values.retrievedAt);
      statements.push(detailsUpsert(db, tenantId, courseId, values));
    }
  }
  if (gone.length) console.log(`${TAG} no longer on ${SLUG} (not restored): ${gone.join(", ")}`);
  console.log(`${TAG} restoring ${saved.rows.length - gone.length} courses in one batch`);
  if (statements.length) await db.batch(statements);
  await bustCatalogue(tenantId);
  await validate(db, tenantId);
  const done = `${BACKUP.replace(/\.json$/, "")}.restored-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  renameSync(BACKUP, done);
  console.log(`${TAG} dump moved to ${done}`);
}

(process.argv.includes("--down") ? down() : up()).catch((e) => {
  console.error(e);
  process.exit(1);
});
