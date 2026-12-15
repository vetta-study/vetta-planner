#!/usr/bin/env node
// Studyguide core schema (docs/studyguide/06-spec.md §1.1, deliverable S-04).
//
//   courses.created_at / courses.updated_at   timestamps; updated_at is trigger-maintained
//   courses_touch_updated_at                  BEFORE UPDATE trigger (also bumps on seeds/migrations)
//   course_details                            one row per course: rich text blocks, lecturers
//                                             (names only), provenance, content hash
//   course_code_aliases                       old code -> new code, so guide URLs survive a rename
//
// Nothing reads these until the "studyguide 2/4" PR declares them in
// db/schema.js. drizzle's select() enumerates declared columns, so this
// migration MUST run on production (and `node scripts/schema-drift.mjs` exit
// 0) BEFORE that PR merges. drizzle never sees undeclared columns/tables, and
// schema-drift lists undeclared tables as informational only (exit code
// unaffected), so running this early is inert.
//
// TIMESTAMPS: existing rows get created_at = updated_at = the apply time (fast
// default, not a true creation time). --down drops both columns without a
// backup; a re-up resets them to the new apply time.
//
// TENANT SCOPING: both new tables carry tenant_id. course_details references
// courses through the composite (course_id, tenant_id) FK, which makes a
// cross-tenant details row unrepresentable. That FK needs a unique index on
// courses (id, tenant_id), created here. No tenant data is written by the
// up-step.
//
// EMAILS: course_details.lecturers holds names only. The check constraint
// course_details_lecturers_no_email refuses any '@' in the array (D3: emails
// are never stored or shown).
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0019, 0040, 0041). Every statement is
// if-not-exists / or-replace / drop-if-exists-then-create, so a re-run is a
// no-op. The batch opens with `set local lock_timeout = '5s'`: the first ALTER
// takes an ACCESS EXCLUSIVE lock on the hot `courses` table until COMMIT, and
// waiting behind a long transaction would queue every /api/courses read behind
// it. Better to fail fast and roll back.
//
// TRIGGER SELF-TEST: `when (old.* is distinct from new.*)` needs an equality
// operator for every column of the row. The last batch statement is a no-op
// update of one courses row that evaluates it, so a column type without
// equality rolls the whole migration back instead of failing every later
// UPDATE. It proves one row only (an empty courses table exercises nothing,
// and the run says so; a NULL in an exotic column would slip through). (Optional read-only pre-check: list courses' column types via
// information_schema.columns and expect no json/xml/geometric type.)
//
// DOWN-STEP (--down):
//   1. prints current_database();
//   2. REFUSES while db/schema.js (read from disk) still declares
//      course_details, course_code_aliases or courses.updated_at/created_at —
//      dropping a declared column 500s every select() on courses. Revert the
//      declaring commit and deploy first;
//   3. dumps every course_details row (all columns, incl. lecturers, joined to
//      courses.code) and every course_code_aliases row to
//      scripts/migrations/backups/<ISO>-0042-studyguide.json (skipped when both
//      are empty);
//   4. drops triggers, function, both tables, both indexes, both columns in one
//      batch;
//   5. runs the validation query again (expect no rows).
// Vercel rollback reverts code, not schema: run the down only after the code
// that reads these objects is reverted and deployed. The guard reads
// db/schema.js relative to the working directory, so run --down from an
// up-to-date main checkout (the code production runs).
//
// RESTORE (--restore <backup.json>, after a re-up): re-inserts course_details
// by (tenant slug, code) -> current courses.id, replacing an existing row for
// that course, and re-inserts the aliases. Codes or tenants that no longer
// exist are listed and skipped, never guessed. On the replace path the
// details trigger resets updated_at to now(). The dump uses this file's own
// snake_case keys; scripts/lib/courseDetailsBackup.mjs (a later PR) serves
// migrations 0043+ and does not read 0042 dumps.
//
// Usage (up):      node scripts/migrations/0042-studyguide-core.js
// Usage (down):    node scripts/migrations/0042-studyguide-core.js --down
// Usage (restore): node scripts/migrations/0042-studyguide-core.js --restore scripts/migrations/backups/<file>.json

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0042]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0042-studyguide.json";
const SCHEMA_PATH = resolve("db/schema.js");

// Every course_details column except id/course_id (the dump keys on code).
const DETAIL_COLUMNS = [
  "tenant_id",
  "objectives",
  "teaching_method",
  "contact_hours",
  "languages",
  "assessment_types",
  "lecturers",
  "literature",
  "exclusions",
  "registration",
  "blocks",
  "i18n",
  "source_url",
  "source_kind",
  "retrieved_at",
  "field_sources",
  "content_hash",
  "created_at",
  "updated_at",
];

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const EXPECTED = { columns: 27, triggers: 2, constraints: 4, indexes: 4 };

async function validation(db, tag, expectation) {
  const columns = await db.execute(sql`
    select table_name, column_name, data_type, column_default
    from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'courses' and column_name in ('created_at', 'updated_at'))
        or table_name in ('course_details', 'course_code_aliases'))
    order by 1, 2
  `);
  const triggers = await db.execute(sql`
    select tgname from pg_trigger
    where tgname in ('courses_touch_updated_at', 'course_details_touch_updated_at')
    order by 1
  `);
  const constraints = await db.execute(sql`
    select conname from pg_constraint
    where conname in ('course_details_lecturers_array', 'course_details_lecturers_no_email',
                      'course_details_course_tenant_fk', 'course_code_aliases_distinct')
    order by 1
  `);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes
    where schemaname = 'public'
      and indexname in ('courses_tenant_updated_idx', 'courses_id_tenant_idx',
                        'course_details_tenant_idx', 'course_code_aliases_target_idx')
    order by 1
  `);
  const result = {
    columns: columns.rows,
    triggers: triggers.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return result;
}

function counts(result) {
  return {
    columns: result.columns.length,
    triggers: result.triggers.length,
    constraints: result.constraints.length,
    indexes: result.indexes.length,
  };
}

async function up() {
  const db = getDb();
  await printDatabase(db, "");
  const results = await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    // (a) course timestamps. now() is stable, so Postgres stores a fast
    // default: no table rewrite.
    db.execute(sql`alter table courses add column if not exists created_at timestamp not null default now()`),
    db.execute(sql`alter table courses add column if not exists updated_at timestamp not null default now()`),
    db.execute(sql`create index if not exists courses_tenant_updated_idx on courses (tenant_id, updated_at)`),
    // Target of the composite FK below; guarantees details.tenant_id = courses.tenant_id.
    db.execute(sql`create unique index if not exists courses_id_tenant_idx on courses (id, tenant_id)`),

    // (b) trigger-maintained updated_at. The WHEN clause keeps a no-op update
    // from bumping the timestamp.
    db.execute(sql`
      create or replace function studyguide_touch_updated_at() returns trigger
        language plpgsql as $$ begin new.updated_at := now(); return new; end $$
    `),
    db.execute(sql`drop trigger if exists courses_touch_updated_at on courses`),
    db.execute(sql`
      create trigger courses_touch_updated_at before update on courses
        for each row when (old.* is distinct from new.*) execute function studyguide_touch_updated_at()
    `),

    // (c) side table, one row per course, tenant-scoped.
    db.execute(sql`
      create table if not exists course_details (
        id               serial primary key,
        tenant_id        integer not null references tenants(id) on delete cascade,
        course_id        integer not null unique,
        objectives       text,
        teaching_method  text,
        contact_hours    text,
        languages        jsonb not null default '[]'::jsonb,
        assessment_types jsonb not null default '[]'::jsonb,
        lecturers        jsonb not null default '[]'::jsonb,
        literature       text,
        exclusions       text,
        registration     text,
        blocks           jsonb not null default '{}'::jsonb,
        i18n             jsonb,
        source_url       text,
        source_kind      varchar(16) not null default 'manual'
                         check (source_kind in ('official', 'manual', 'ai_extracted')),
        retrieved_at     timestamp,
        field_sources    jsonb not null default '{}'::jsonb,
        content_hash     varchar(64),
        created_at       timestamp not null default now(),
        updated_at       timestamp not null default now(),
        constraint course_details_lecturers_array check (jsonb_typeof(lecturers) = 'array'),
        constraint course_details_lecturers_no_email check (position('@' in lecturers::text) = 0),
        constraint course_details_course_tenant_fk foreign key (course_id, tenant_id)
          references courses (id, tenant_id) on delete cascade
      )
    `),
    db.execute(sql`create index if not exists course_details_tenant_idx on course_details (tenant_id)`),
    db.execute(sql`drop trigger if exists course_details_touch_updated_at on course_details`),
    db.execute(sql`
      create trigger course_details_touch_updated_at before update on course_details
        for each row when (old.* is distinct from new.*) execute function studyguide_touch_updated_at()
    `),

    // (d) stable URLs over renames.
    db.execute(sql`
      create table if not exists course_code_aliases (
        tenant_id  integer not null references tenants(id) on delete cascade,
        old_code   varchar(64) not null,
        new_code   varchar(64) not null,
        created_at timestamp not null default now(),
        primary key (tenant_id, old_code),
        constraint course_code_aliases_distinct check (old_code <> new_code)
      )
    `),
    db.execute(
      sql`create index if not exists course_code_aliases_target_idx on course_code_aliases (tenant_id, new_code)`
    ),

    // (e) trigger self-test (see header): evaluates the WHEN row comparison on
    // one real row. Deliberately unscoped (no tenant filter): a no-op on at
    // most one row of any tenant, so updated_at is not bumped. MUST stay the
    // last statement — an ALTER TABLE courses after it would fail with
    // "pending trigger events".
    db.execute(sql`update courses set tenant_id = tenant_id where id = (select min(id) from courses)`),
  ]);
  const selfTest = results.at(-1);
  const selfTestRows = selfTest?.rowCount ?? selfTest?.rows?.length ?? 0;
  if (selfTestRows === 0) {
    console.warn(`${TAG} trigger self-test touched 0 rows (courses is empty) — the WHEN clause was not exercised`);
  }
  console.log(`${TAG} applied (or already present)`);
  const got = counts(await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`));
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// Returns the names still declared in db/schema.js, or [] when the down may run.
function declaredStudyguideObjects(schemaSource) {
  const found = [];
  if (/pgTable\(\s*["']course_details["']/.test(schemaSource)) found.push("course_details");
  if (/pgTable\(\s*["']course_code_aliases["']/.test(schemaSource)) found.push("course_code_aliases");
  const coursesStart = schemaSource.search(/pgTable\(\s*["']courses["']/);
  if (coursesStart !== -1) {
    const rest = schemaSource.slice(coursesStart);
    const next = rest.slice(1).search(/\bpgTable\(/);
    const block = next === -1 ? rest : rest.slice(0, next + 1);
    if (/["']updated_at["']/.test(block)) found.push("courses.updated_at");
    if (/["']created_at["']/.test(block)) found.push("courses.created_at");
  }
  return found;
}

async function tableExists(db, name) {
  const rows = await db.execute(sql`select to_regclass(${`public.${name}`}) as reg`);
  return rows.rows[0]?.reg != null;
}

async function dumpForDown(db) {
  const hasDetails = await tableExists(db, "course_details");
  const hasAliases = await tableExists(db, "course_code_aliases");
  const details = hasDetails
    ? (
        await db.execute(sql`
          select t.slug as tenant_slug, c.code, to_jsonb(d) - 'id' - 'course_id' as row
          from course_details d
          join courses c on c.id = d.course_id and c.tenant_id = d.tenant_id
          join tenants t on t.id = d.tenant_id
          order by t.slug, c.code
        `)
      ).rows.map((r) => ({ tenant_slug: r.tenant_slug, code: r.code, ...r.row }))
    : [];
  const aliases = hasAliases
    ? (
        await db.execute(sql`
          select t.slug as tenant_slug, a.old_code, a.new_code, a.created_at::text as created_at
          from course_code_aliases a join tenants t on t.id = a.tenant_id
          order by t.slug, a.old_code
        `)
      ).rows
    : [];
  if (details.length === 0 && aliases.length === 0) {
    console.log(`${TAG} down: course_details and course_code_aliases are empty (or absent) — no backup file`);
    return;
  }
  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const path = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify({ migration: "0042", courseDetails: details, aliases }, null, 2));
  console.log(`${TAG} down: backup written (${details.length} details, ${aliases.length} aliases):`, path);
}

async function down() {
  const db = getDb();
  await printDatabase(db, " down");

  const declared = declaredStudyguideObjects(readFileSync(SCHEMA_PATH, "utf8"));
  if (declared.length > 0) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares ${declared.join(", ")}. ` +
        "Dropping a declared column 500s every select() on that table. Revert the declaring commit, deploy, then re-run --down."
    );
  }

  await dumpForDown(db);

  await db.batch([
    // Same lock-queue risk as the up-step: every drop below takes ACCESS
    // EXCLUSIVE on courses until COMMIT, and rollbacks tend to run mid-incident.
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop trigger if exists courses_touch_updated_at on courses`),
    db.execute(sql`drop table if exists course_details`),
    db.execute(sql`drop table if exists course_code_aliases`),
    db.execute(sql`drop function if exists studyguide_touch_updated_at()`),
    db.execute(sql`drop index if exists courses_id_tenant_idx, courses_tenant_updated_idx`),
    db.execute(sql`alter table courses drop column if exists updated_at, drop column if exists created_at`),
  ]);
  console.log(`${TAG} down: dropped the studyguide objects (if they existed)`);
  const got = counts(await validation(db, " down", "should be empty"));
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

async function restore(file) {
  const db = getDb();
  await printDatabase(db, " restore");
  if (!file || !existsSync(file)) throw new Error(`${TAG} restore: backup file not found: ${file}`);
  if (!(await tableExists(db, "course_details")) || !(await tableExists(db, "course_code_aliases"))) {
    throw new Error(`${TAG} restore: run the up-step first — course_details / course_code_aliases are missing`);
  }
  const dump = JSON.parse(readFileSync(file, "utf8"));
  const details = Array.isArray(dump.courseDetails) ? dump.courseDetails : [];
  const aliases = Array.isArray(dump.aliases) ? dump.aliases : [];

  // Tenant ids can differ between databases; the slug is the stable key.
  const slugs = [...new Set([...details, ...aliases].map((d) => d.tenant_slug))];
  const tenantRows = slugs.length
    ? (
        await db.execute(sql`
          select id, slug from tenants
          where slug in (select jsonb_array_elements_text(${JSON.stringify(slugs)}::jsonb))
        `)
      ).rows
    : [];
  const tenantIdBySlug = new Map(tenantRows.map((r) => [r.slug, r.id]));
  const tenantIds = [...tenantIdBySlug.values()];
  const live = tenantIds.length
    ? (
        await db.execute(sql`
          select id, tenant_id, code from courses
          where tenant_id in (select jsonb_array_elements_text(${JSON.stringify(tenantIds)}::jsonb)::int)
        `)
      ).rows
    : [];
  const idByKey = new Map(live.map((r) => [`${r.tenant_id}:${r.code}`, r.id]));

  const payload = [];
  const skippedCodes = [];
  for (const d of details) {
    const tenantId = tenantIdBySlug.get(d.tenant_slug);
    const courseId = tenantId && idByKey.get(`${tenantId}:${d.code}`);
    if (!courseId) {
      skippedCodes.push(`${d.tenant_slug}:${d.code}`);
      continue;
    }
    const row = { course_id: courseId };
    for (const col of DETAIL_COLUMNS) row[col] = d[col] ?? null;
    row.tenant_id = tenantId;
    payload.push(row);
  }
  const aliasPayload = [];
  for (const a of aliases) {
    const tenantId = tenantIdBySlug.get(a.tenant_slug);
    if (!tenantId) {
      skippedCodes.push(`${a.tenant_slug}:alias ${a.old_code}`);
      continue;
    }
    aliasPayload.push({ tenant_id: tenantId, old_code: a.old_code, new_code: a.new_code, created_at: a.created_at });
  }

  const cols = sql.raw(DETAIL_COLUMNS.join(", "));
  const updates = sql.raw(
    DETAIL_COLUMNS.filter((c) => c !== "tenant_id")
      .map((c) => `${c} = excluded.${c}`)
      .join(", ")
  );
  const statements = [];
  if (payload.length) {
    statements.push(
      db.execute(sql`
        insert into course_details (course_id, ${cols})
        select course_id, ${cols}
        from jsonb_populate_recordset(null::course_details, ${JSON.stringify(payload)}::jsonb)
        on conflict (course_id) do update set ${updates}
      `)
    );
  }
  if (aliasPayload.length) {
    statements.push(
      db.execute(sql`
        insert into course_code_aliases (tenant_id, old_code, new_code, created_at)
        select tenant_id, old_code, new_code, coalesce(created_at, now())
        from jsonb_populate_recordset(null::course_code_aliases, ${JSON.stringify(aliasPayload)}::jsonb)
        on conflict (tenant_id, old_code) do update set new_code = excluded.new_code
      `)
    );
  }
  if (statements.length) await db.batch(statements);
  console.log(
    `${TAG} restore: ${payload.length} course_details rows, ${aliasPayload.length} aliases restored; ` +
      `${skippedCodes.length} entries no longer present, skipped: ${skippedCodes.join(", ") || "none"}`
  );
  const totals = await db.execute(sql`
    select (select count(*) from course_details) as details, (select count(*) from course_code_aliases) as aliases
  `);
  console.log(`${TAG} restore: post-restore validation query result:`, totals.rows[0]);
}

function main(argv) {
  const restoreAt = argv.indexOf("--restore");
  if (restoreAt !== -1) return restore(argv[restoreAt + 1]);
  if (argv.includes("--down")) return down();
  return up();
}

main(process.argv)
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`${TAG} failed:`, err);
    process.exit(1);
  });
