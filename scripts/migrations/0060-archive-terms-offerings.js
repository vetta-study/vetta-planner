#!/usr/bin/env node
// Course archive A3 — three new tables (docs/plans/2026-10-04-course-archive-spec.md
// §5.3 "<n>-archive-terms-offerings.js"; plan §6.1a data contract, deviations
// D3/D5/D9/D12 in spec §17):
//
//   academic_terms    (tenant, academic_year, slot) — a term exists whatever any
//                     timetable says; starts_on/ends_on nullable = the lecture
//                     period, unknown = NULL (D5)
//   course_offerings  a course offered in an academic term (planned|confirmed|
//                     cancelled), lecturers names only (no '@', CHECK);
//                     confirmed_by = 'timetable' when the timetable link
//                     writers made it `confirmed` (NULL otherwise), so they can
//                     undo exactly their own confirmation of a planned
//                     manual/tumonline/studyguide row (review round 4); a
//                     future writer that confirms a row itself clears it
//   course_changes    the per-course change log: diff = changed fields only,
//                     course_id without FK so history outlives a delete (D3),
//                     import_run_id -> import_runs (migration 0047)
//
// ORDER: needs migration 0047 (import_runs, the course_changes FK target) and
// 0042 (courses_id_tenant_idx, the composite FK target); the up refuses
// otherwise. Then 0061 (backfill) and 0062 (timetable links).
//
// DECLARATION: the PR that declares course_changes in db/schema.js turns the
// admin change log on for every tenant (spec §6 A3), so that PR merges ONLY
// AFTER this migration ran on production and `node scripts/schema-drift.mjs`
// exits 0. academic_terms / course_offerings stay undeclared until a reader
// needs them (the flag-gated link writers use raw SQL).
//
// TENANT SCOPING: every table carries tenant_id -> tenants ON DELETE CASCADE;
// course_offerings reaches courses and academic_terms through composite
// (x_id, tenant_id) FKs, so a cross-tenant offering is unrepresentable. The
// up writes no rows.
//
// TRANSACTION: one db.batch (one BEGIN/COMMIT on Neon's HTTP transaction
// endpoint, precedent 0041/0042/0047) opening with `set local lock_timeout =
// '5s'`. Every statement is if-not-exists, so a second run is a no-op.
//
// DOWN-STEP (--down):
//   1. prints current_database();
//   2. REFUSES while db/schema.js (read from disk) declares any of the three
//      tables — undeclare, deploy, then drop;
//   3. REFUSES while the timetable link columns exist (their FKs reference
//      these tables): run 0062-timetable-archive-links.js --down first;
//   4. dumps all three tables (tenant slug, course code, year/slot — natural
//      keys, ids differ after a re-up) to
//      scripts/migrations/backups/<ISO>-0060-archive-terms-offerings.json;
//   5. drops course_changes, course_offerings, academic_terms;
//   6. runs the validation query again (expect nothing).
// RESTORE (--restore <file>, after a re-up): re-inserts by natural key —
// academic terms by (tenant slug, year, slot), offerings by (tenant slug,
// course code, year, slot), change-log rows by (tenant slug, course code,
// changed_at, source, actor). Rows whose tenant or course no longer exists are
// counted and skipped, never guessed; an import_run_id that no longer exists
// becomes NULL. Idempotent.
//
// Usage (up):      node scripts/migrations/0060-archive-terms-offerings.js
// Usage (down):    node scripts/migrations/0060-archive-terms-offerings.js --down
// Usage (restore): node scripts/migrations/0060-archive-terms-offerings.js --restore scripts/migrations/backups/<file>.json

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0060]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0060-archive-terms-offerings.json";
const SCHEMA_PATH = resolve("db/schema.js");

const TABLES = ["academic_terms", "course_offerings", "course_changes"];
const CONSTRAINTS = [
  "academic_terms_dates_check",
  "academic_terms_slot_check",
  "course_changes_diff_object",
  "course_changes_source_check",
  "course_offerings_capacity_check",
  "course_offerings_confirmed_by_check",
  "course_offerings_course_fk",
  "course_offerings_lecturers_array",
  "course_offerings_lecturers_no_email",
  "course_offerings_source_check",
  "course_offerings_status_check",
  "course_offerings_term_fk",
];
const INDEXES = [
  "academic_terms_id_tenant_idx",
  "academic_terms_tenant_year_slot_idx",
  "course_changes_tenant_code_idx",
  "course_offerings_course_term_idx",
  "course_offerings_id_tenant_idx",
  "course_offerings_tenant_term_idx",
];

// 9 + 13 + 9 columns; course_changes.import_run_id -> import_runs ON DELETE SET NULL.
export const EXPECTED = { tables: 3, columns: 31, constraints: 12, indexes: 6, importRunFk: 1 };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const tableList = sql.join(
  TABLES.map((t) => sql`${t}`),
  sql`, `
);

async function validation(db, tag, expectation) {
  const tables = await db.execute(sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name in (${tableList}) order by 1`);
  const columns = await db.execute(sql`
    select table_name, column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name in (${tableList})
    order by table_name, ordinal_position`);
  const constraints = await db.execute(sql`
    select conname, contype from pg_constraint
    where conname in (${sql.join(
      CONSTRAINTS.map((c) => sql`${c}`),
      sql`, `
    )}) order by 1`);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes
    where schemaname = 'public' and indexname in (${sql.join(
      INDEXES.map((i) => sql`${i}`),
      sql`, `
    )}) order by 1`);
  const importRunFk = await db.execute(sql`
    select conname, confdeltype from pg_constraint
    where contype = 'f' and conrelid = to_regclass('public.course_changes')
      and confrelid = to_regclass('public.import_runs')`);
  const result = {
    tables: tables.rows,
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
    importRunFk: importRunFk.rows,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return {
    tables: result.tables.length,
    columns: result.columns.length,
    constraints: result.constraints.length,
    indexes: result.indexes.length,
    importRunFk: result.importRunFk.filter((r) => r.confdeltype === "n").length,
  };
}

async function preconditions(db) {
  const r = await db.execute(sql`
    select to_regclass('public.import_runs') as import_runs,
           to_regclass('public.courses_id_tenant_idx') as courses_id_tenant_idx`);
  const row = r.rows[0] || {};
  const missing = [];
  if (row.import_runs == null) missing.push("import_runs (run scripts/migrations/0047-import-runs.js first)");
  if (row.courses_id_tenant_idx == null) missing.push("courses_id_tenant_idx (migration 0042)");
  if (missing.length) throw new Error(`${TAG} REFUSED before any write — missing: ${missing.join("; ")}`);
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await preconditions(db);
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`
      create table if not exists academic_terms (
        id            serial primary key,
        tenant_id     integer not null references tenants(id) on delete cascade,
        academic_year smallint not null,
        slot          smallint not null,
        label         varchar(64) not null,
        starts_on     date,
        ends_on       date,
        created_at    timestamp not null default now(),
        updated_at    timestamp not null default now(),
        constraint academic_terms_slot_check  check (slot between 1 and 12),
        constraint academic_terms_dates_check check (starts_on is null or ends_on is null or starts_on <= ends_on)
      )`),
    db.execute(sql`
      create unique index if not exists academic_terms_tenant_year_slot_idx
      on academic_terms (tenant_id, academic_year, slot)`),
    db.execute(sql`create unique index if not exists academic_terms_id_tenant_idx on academic_terms (id, tenant_id)`),
    db.execute(sql`
      create table if not exists course_offerings (
        id               serial primary key,
        tenant_id        integer not null references tenants(id) on delete cascade,
        course_id        integer not null,
        academic_term_id integer not null,
        status           varchar(12) not null default 'planned',
        language         varchar(8),
        capacity         integer,
        lecturers        jsonb not null default '[]'::jsonb,
        source           varchar(24) not null,
        confirmed_by     varchar(16),
        fetched_at       timestamp,
        created_at       timestamp not null default now(),
        updated_at       timestamp not null default now(),
        constraint course_offerings_course_fk foreign key (course_id, tenant_id)
          references courses (id, tenant_id) on delete cascade,
        constraint course_offerings_term_fk foreign key (academic_term_id, tenant_id)
          references academic_terms (id, tenant_id) on delete cascade,
        constraint course_offerings_status_check   check (status in ('planned','confirmed','cancelled')),
        constraint course_offerings_source_check   check (source in ('catalogue_pattern','timetable','tumonline','studyguide','manual')),
        constraint course_offerings_capacity_check check (capacity is null or capacity >= 0),
        constraint course_offerings_confirmed_by_check check (confirmed_by is null or confirmed_by = 'timetable'),
        constraint course_offerings_lecturers_array    check (jsonb_typeof(lecturers) = 'array'),
        constraint course_offerings_lecturers_no_email check (position('@' in lecturers::text) = 0)
      )`),
    // confirmed_by (review round 4): also onto a course_offerings created by an
    // earlier version of this up (a dev branch); idempotent.
    db.execute(sql`alter table course_offerings add column if not exists confirmed_by varchar(16)`),
    db.execute(sql`alter table course_offerings drop constraint if exists course_offerings_confirmed_by_check`),
    db.execute(sql`
      alter table course_offerings add constraint course_offerings_confirmed_by_check
        check (confirmed_by is null or confirmed_by = 'timetable')`),
    db.execute(sql`
      create unique index if not exists course_offerings_course_term_idx
      on course_offerings (course_id, academic_term_id)`),
    db.execute(
      sql`create unique index if not exists course_offerings_id_tenant_idx on course_offerings (id, tenant_id)`
    ),
    db.execute(sql`
      create index if not exists course_offerings_tenant_term_idx
      on course_offerings (tenant_id, academic_term_id)`),
    db.execute(sql`
      create table if not exists course_changes (
        id            bigserial primary key,
        tenant_id     integer not null references tenants(id) on delete cascade,
        course_id     integer,
        course_code   varchar(64) not null,
        changed_at    timestamp not null default now(),
        actor         varchar(64) not null,
        source        varchar(24) not null,
        import_run_id integer references import_runs(id) on delete set null,
        diff          jsonb not null,
        constraint course_changes_source_check check (source in ('baseline','admin','import','catalogue-patch','migration','seed')),
        constraint course_changes_diff_object  check (jsonb_typeof(diff) = 'object')
      )`),
    db.execute(sql`
      create index if not exists course_changes_tenant_code_idx
      on course_changes (tenant_id, course_code, changed_at desc)`),
  ]);
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// True while db/schema.js still declares one of the three tables.
export function declaredArchiveTables(schemaSource) {
  const found = [];
  const byName = {
    academic_terms: "academicTerms",
    course_offerings: "courseOfferings",
    course_changes: "courseChanges",
  };
  for (const [table, exportName] of Object.entries(byName)) {
    const pg = new RegExp(`pgTable\\(\\s*["']${table}["']`);
    const ex = new RegExp(`export\\s+const\\s+${exportName}\\b`);
    if (pg.test(schemaSource) || ex.test(schemaSource)) found.push(table);
  }
  return found;
}

// The 0062 link columns, which reference these tables.
async function linkColumns(db) {
  const r = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))
    order by 1`);
  return r.rows;
}

async function present(db) {
  const r = await db.execute(sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name in (${tableList})`);
  return new Set(r.rows.map((x) => x.table_name));
}

async function dumpForDown(db, backupDir) {
  const have = await present(db);
  const dump = { migration: "0060", academicTerms: [], courseOfferings: [], courseChanges: [] };
  if (have.has("academic_terms")) {
    dump.academicTerms = (
      await db.execute(sql`
        select t.slug as tenant_slug, a.academic_year, a.slot, a.label, a.starts_on::text as starts_on,
               a.ends_on::text as ends_on, a.created_at, a.updated_at
        from academic_terms a join tenants t on t.id = a.tenant_id order by t.slug, a.academic_year, a.slot`)
    ).rows;
  }
  if (have.has("course_offerings")) {
    dump.courseOfferings = (
      await db.execute(sql`
        select t.slug as tenant_slug, c.code as course_code, a.academic_year, a.slot, o.status, o.language,
               o.capacity, o.lecturers, o.source, o.confirmed_by, o.fetched_at, o.created_at, o.updated_at
        from course_offerings o
        join tenants t on t.id = o.tenant_id
        join courses c on c.id = o.course_id and c.tenant_id = o.tenant_id
        join academic_terms a on a.id = o.academic_term_id and a.tenant_id = o.tenant_id
        order by t.slug, c.code, a.academic_year, a.slot`)
    ).rows;
  }
  if (have.has("course_changes")) {
    dump.courseChanges = (
      await db.execute(sql`
        select t.slug as tenant_slug, x.course_id, x.course_code, x.changed_at, x.actor, x.source,
               x.import_run_id, x.diff
        from course_changes x join tenants t on t.id = x.tenant_id order by x.id`)
    ).rows;
  }
  const n = dump.academicTerms.length + dump.courseOfferings.length + dump.courseChanges.length;
  if (n === 0) {
    console.log(`${TAG} down: all three tables empty or absent — no backup file`);
    return null;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify(dump, null, 2));
  console.log(
    `${TAG} down: backup written (${dump.academicTerms.length} terms, ${dump.courseOfferings.length} offerings, ` +
      `${dump.courseChanges.length} change rows):`,
    path
  );
  return path;
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");

  const declared = declaredArchiveTables(schemaSource ?? readFileSync(SCHEMA_PATH, "utf8"));
  if (declared.length) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares ${declared.join(", ")}. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }
  const links = await linkColumns(db);
  if (links.length) {
    throw new Error(
      `${TAG} down REFUSED: the timetable link columns still exist ` +
        `(${links.map((l) => `${l.table_name}.${l.column_name}`).join(", ")}). ` +
        "Run scripts/migrations/0062-timetable-archive-links.js --down first."
    );
  }

  await dumpForDown(db, backupDir);

  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists course_changes`),
    db.execute(sql`drop table if exists course_offerings`),
    db.execute(sql`drop table if exists academic_terms`),
  ]);
  console.log(`${TAG} down: dropped course_changes, course_offerings, academic_terms (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

export async function restore(db = getDb(), file) {
  await printDatabase(db, " restore");
  const have = await present(db);
  if (have.size !== 3) throw new Error(`${TAG} restore REFUSED: re-run the up-step first (tables missing)`);
  const dump = JSON.parse(readFileSync(file, "utf8"));
  if (dump.migration !== "0060") throw new Error(`${TAG} restore REFUSED: ${file} is not a 0060 backup`);
  const json = (rows) => JSON.stringify(rows || []);
  const [terms, offerings, changes] = await db.batch([
    db.execute(sql`
      insert into academic_terms (tenant_id, academic_year, slot, label, starts_on, ends_on, created_at, updated_at)
      select t.id, r.academic_year, r.slot, r.label, r.starts_on, r.ends_on, r.created_at, r.updated_at
      from jsonb_to_recordset(${json(dump.academicTerms)}::jsonb) as r(
        tenant_slug text, academic_year smallint, slot smallint, label text, starts_on date, ends_on date,
        created_at timestamp, updated_at timestamp)
      join tenants t on t.slug = r.tenant_slug
      on conflict (tenant_id, academic_year, slot) do nothing
      returning id`),
    db.execute(sql`
      insert into course_offerings (tenant_id, course_id, academic_term_id, status, language, capacity, lecturers,
                                    source, confirmed_by, fetched_at, created_at, updated_at)
      select t.id, c.id, a.id, r.status, r.language, r.capacity, r.lecturers, r.source, r.confirmed_by, r.fetched_at,
             r.created_at, r.updated_at
      from jsonb_to_recordset(${json(dump.courseOfferings)}::jsonb) as r(
        tenant_slug text, course_code text, academic_year smallint, slot smallint, status text, language text,
        capacity integer, lecturers jsonb, source text, confirmed_by text, fetched_at timestamp, created_at timestamp,
        updated_at timestamp)
      join tenants t on t.slug = r.tenant_slug
      join courses c on c.tenant_id = t.id and c.code = r.course_code
      join academic_terms a on a.tenant_id = t.id and a.academic_year = r.academic_year and a.slot = r.slot
      on conflict (course_id, academic_term_id) do nothing
      returning id`),
    db.execute(sql`
      insert into course_changes (tenant_id, course_id, course_code, changed_at, actor, source, import_run_id, diff)
      select t.id, r.course_id, r.course_code, r.changed_at, r.actor, r.source,
             (select ir.id from import_runs ir where ir.id = r.import_run_id and ir.tenant_id = t.id), r.diff
      from jsonb_to_recordset(${json(dump.courseChanges)}::jsonb) as r(
        tenant_slug text, course_id integer, course_code text, changed_at timestamp, actor text, source text,
        import_run_id integer, diff jsonb)
      join tenants t on t.slug = r.tenant_slug
      where not exists (
        select 1 from course_changes x
        where x.tenant_id = t.id and x.course_code = r.course_code and x.changed_at = r.changed_at
          and x.source = r.source and x.actor = r.actor)
      returning id`),
  ]);
  const counts = {
    academicTerms: { inDump: dump.academicTerms?.length ?? 0, inserted: terms?.rows?.length ?? 0 },
    courseOfferings: { inDump: dump.courseOfferings?.length ?? 0, inserted: offerings?.rows?.length ?? 0 },
    courseChanges: { inDump: dump.courseChanges?.length ?? 0, inserted: changes?.rows?.length ?? 0 },
  };
  console.log(`${TAG} restore: inserted vs dumped (the rest already present, or tenant/course gone):`);
  console.log(JSON.stringify(counts, null, 2));
  return counts;
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const restoreAt = process.argv.indexOf("--restore");
  const run =
    restoreAt !== -1 ? restore(getDb(), process.argv[restoreAt + 1]) : process.argv.includes("--down") ? down() : up();
  run
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
