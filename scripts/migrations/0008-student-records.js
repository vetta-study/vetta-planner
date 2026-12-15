#!/usr/bin/env node
// SIS integration Phase 1 (Track A) — student's own academic-record store.
// The plans/plan_courses tables are aspirational placement only (where a course
// sits in a draft plan); nothing today records what a student has actually
// completed. This adds student_records (tenant_id, user_id, course_code, ec,
// grade, status, source, imported_at) — the ground-truth history a transcript
// upload (Track A) or a Student-Information-System pull (Track B: TUM
// wbservices / MyTimetable) writes into, and that the planner reconciles against
// to mark courses completed + recompute EC progress. Composite PK
// (tenant_id, user_id, course_code) makes re-import an idempotent upsert
// (ON CONFLICT), not a duplicate row — mirrors ai_dismissed_courses (0007).
//
// Record vs plan: student_records = actual academic history; plan_courses =
// aspiration. Grades are sensitive personal data → data-minimised by design:
// only code/ec/grade/status/source, never a raw transcript blob or SIS token.
//
// Two pgEnum types back status/source (student_record_status,
// student_record_source): created before the table, dropped after it.
//
// NOT YET RUN against any environment as of this commit — Phase 1 schema
// foundation only; the Track-A import route (T3) and TUM writer (T5) land later
// and are the write consumers. Run via /db-run discipline before those paths can
// persist in production.
//
// Usage (up):   node scripts/migrations/0008-student-records.js
// Usage (down): node scripts/migrations/0008-student-records.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

// Guards the two FKs below against schema drift (e.g. a fresh dev branch, or
// this migration replayed after a --down) — fails loudly before CREATE TABLE
// instead of either erroring confusingly mid-DDL or silently pointing a FK at
// the wrong column type. Expected types come from db/schema.js's source of
// truth: tenants.id is `serial` (information_schema reports this as
// "integer"), users.id is `uuid`.
async function assertReferencedColumn(db, table, column, expectedType) {
  const rows = await db.execute(sql`
    select data_type from information_schema.columns
    where table_name = ${table} and column_name = ${column}
  `);
  const found = rows.rows[0]?.data_type;
  if (found !== expectedType) {
    throw new Error(
      `[migration 0008] expected ${table}.${column} to be ${expectedType}, found ${found ?? "MISSING"} — aborting before CREATE TABLE`
    );
  }
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0008] current_database():", dbNameRows.rows[0]);

  await assertReferencedColumn(db, "tenants", "id", "integer");
  await assertReferencedColumn(db, "users", "id", "uuid");

  // Postgres has no CREATE TYPE IF NOT EXISTS — the DO/EXCEPTION block is the
  // idempotent idiom drizzle-kit itself emits for enums (safe to replay).
  await db.execute(sql`
    do $$ begin
      create type student_record_status as enum ('passed', 'planned', 'failed');
    exception
      when duplicate_object then null;
    end $$
  `);
  await db.execute(sql`
    do $$ begin
      create type student_record_source as enum ('upload', 'tum-wbservices', 'mytimetable');
    exception
      when duplicate_object then null;
    end $$
  `);

  await db.execute(sql`
    create table if not exists student_records (
      tenant_id integer not null references tenants(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      course_code varchar(64) not null,
      ec real,
      grade varchar(16),
      status student_record_status not null,
      source student_record_source not null,
      imported_at timestamp not null default now(),
      primary key (tenant_id, user_id, course_code)
    )
  `);

  console.log("[migration 0008] created student_records + enum types (or already existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'student_records'
  `);
  console.log("[migration 0008] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0008 down] current_database():", dbNameRows.rows[0]);

  // Reverse order: the table depends on the enum types, so drop it first, then
  // the two types (no dependency between them — either order works).
  await db.execute(sql`drop table if exists student_records`);
  await db.execute(sql`drop type if exists student_record_source`);
  await db.execute(sql`drop type if exists student_record_status`);
  console.log("[migration 0008 down] dropped student_records + enum types (if they existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'student_records'
  `);
  console.log("[migration 0008 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0008] failed:", err);
    process.exit(1);
  });
