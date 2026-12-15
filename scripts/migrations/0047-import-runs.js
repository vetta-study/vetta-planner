#!/usr/bin/env node
// import_runs (docs/plans/2026-10-04-course-archive-spec.md §5.3, "import_runs").
//
// The ONLY DDL for import_runs. Every importer (TUMonline fetch, Modulhandbuch,
// CSV, timetable exams/details) inserts one row `running` and updates it once to
// its final status with finished_at. Who ran it (counts.actor) and the first
// error line (counts.error) live in the counts jsonb — no actor/error columns,
// so no second migration can ever create the table with different types.
//
// Nothing reads or writes this table until db/schema.js declares importRuns
// (a later PR). drizzle never sees an undeclared table and schema-drift lists
// undeclared tables as informational only, so running this early is inert. Run
// `node scripts/schema-drift.mjs` (exit 0) on production BEFORE declaring it.
// It must be on prod before the studyguide-next S1 `tum` run, the
// timetable-next T1 live exam import and the archive-terms-offerings migration
// (course_changes.import_run_id references it).
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0019, 0040, 0041, 0042). Every statement is
// if-not-exists, so a second run is a no-op. The batch opens with
// `set local lock_timeout = '5s'`: the FK to tenants takes a brief lock there,
// and failing fast beats queueing every tenant read behind a long transaction.
//
// DOWN-STEP (--down):
//   1. prints current_database();
//   2. REFUSES while db/schema.js (read from disk) still declares importRuns /
//      "import_runs" — dropping a declared table 500s whatever reads it. Revert
//      the declaring commit and deploy first;
//   3. REFUSES while any foreign key references import_runs (i.e. course_changes
//      exists: run the archive-terms-offerings migration --down first);
//   4. dumps every row (with the tenant slug, tenant ids differ between
//      databases) to scripts/migrations/backups/<ISO>-0047-import-runs.json
//      (skipped when the table is empty or absent);
//   5. drops the table (its index and CHECKs go with it);
//   6. runs the validation query again (expect nothing).
// Vercel rollback reverts code, not schema. The guard reads db/schema.js
// relative to the working directory, so run --down from an up-to-date main
// checkout (the code production runs).
//
// Usage (up):   node scripts/migrations/0047-import-runs.js
// Usage (down): node scripts/migrations/0047-import-runs.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0047]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0047-import-runs.json";
const SCHEMA_PATH = resolve("db/schema.js");

export const EXPECTED = { table: 1, columns: 9, constraints: 3, indexes: 1 };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

async function validation(db, tag, expectation) {
  const table = await db.execute(sql`select to_regclass('public.import_runs') as reg`);
  const columns = await db.execute(sql`
    select column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = 'import_runs'
    order by ordinal_position
  `);
  const constraints = await db.execute(sql`
    select conname from pg_constraint
    where conname in ('import_runs_kind_check', 'import_runs_status_check', 'import_runs_counts_object')
    order by 1
  `);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes
    where schemaname = 'public' and indexname = 'import_runs_tenant_kind_started_idx'
  `);
  const result = {
    table: table.rows.filter((r) => r.reg != null).length,
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return {
    table: result.table,
    columns: result.columns.length,
    constraints: result.constraints.length,
    indexes: result.indexes.length,
  };
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`
      create table if not exists import_runs (
        id          serial primary key,
        tenant_id   integer not null references tenants(id) on delete cascade,
        kind        varchar(16) not null,
        source      text not null,
        dry_run     boolean not null,
        status      varchar(12) not null default 'running',
        counts      jsonb not null default '{}'::jsonb,
        started_at  timestamp not null default now(),
        finished_at timestamp,
        constraint import_runs_kind_check   check (kind in ('catalogue','timetable','exams','details')),
        constraint import_runs_status_check check (status in ('running','succeeded','failed','aborted')),
        constraint import_runs_counts_object check (jsonb_typeof(counts) = 'object')
      )
    `),
    db.execute(sql`
      create index if not exists import_runs_tenant_kind_started_idx
      on import_runs (tenant_id, kind, started_at desc)
    `),
  ]);
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// True while db/schema.js still declares the table, so the down may not run.
export function declaresImportRuns(schemaSource) {
  return /\bimportRuns\b/.test(schemaSource) || /pgTable\(\s*["']import_runs["']/.test(schemaSource);
}

async function dumpForDown(db, backupDir) {
  const reg = await db.execute(sql`select to_regclass('public.import_runs') as reg`);
  if (reg.rows[0]?.reg == null) {
    console.log(`${TAG} down: import_runs is absent — no backup file`);
    return;
  }
  const rows = (
    await db.execute(sql`
      select t.slug as tenant_slug, to_jsonb(r) as row
      from import_runs r join tenants t on t.id = r.tenant_id
      order by r.id
    `)
  ).rows.map((r) => ({ tenant_slug: r.tenant_slug, ...r.row }));
  if (rows.length === 0) {
    console.log(`${TAG} down: import_runs is empty — no backup file`);
    return;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify({ migration: "0047", importRuns: rows }, null, 2));
  console.log(`${TAG} down: backup written (${rows.length} rows):`, path);
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");

  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresImportRuns(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares importRuns. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }

  const reg = await db.execute(sql`select to_regclass('public.import_runs') as reg`);
  if (reg.rows[0]?.reg != null) {
    const refs = await db.execute(sql`
      select conrelid::regclass::text as referencing_table, conname
      from pg_constraint where confrelid = 'public.import_runs'::regclass
    `);
    if (refs.rows.length > 0) {
      throw new Error(
        `${TAG} down REFUSED: foreign keys still reference import_runs ` +
          `(${refs.rows.map((r) => `${r.referencing_table}.${r.conname}`).join(", ")}). ` +
          "Run the archive-terms-offerings migration --down first."
      );
    }
  }

  await dumpForDown(db, backupDir);

  await db.batch([db.execute(sql`set local lock_timeout = '5s'`), db.execute(sql`drop table if exists import_runs`)]);
  console.log(`${TAG} down: dropped import_runs (if it existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  (process.argv.includes("--down") ? down() : up())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
