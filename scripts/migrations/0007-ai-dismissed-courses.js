#!/usr/bin/env node
// AI premium-audit improvement plan, W2-2 (H5) — per-student reject signal.
// Before this table, rejection was only ever inferred from the absence of an
// accept, and excludeCodes (the only "don't re-suggest this" mechanism) was
// Plan-B-only and session-only (see src/hooks/usePlanAI.js). Adds
// ai_dismissed_courses (tenant_id, user_id, course_code, dismissed_at),
// composite PK on (tenant_id, user_id, course_code) so a repeat dismiss is a
// no-op upsert, not a duplicate row. Genuine DDL (not a config backfill like
// 0001/0002/0006), so the down-step actually drops the table — see
// db/schema.js's aiDismissedCourses for the read/write consumers
// (api/_lib/dismissedCourses.js, api/_lib/assembleContext.js,
// api/_lib/courseRetrieval.js, api/ai-feedback.js).
//
// NOT YET RUN against any environment as of this commit — see the PR
// description. Run via /db-run discipline before the server-side dismiss
// persistence path can work in production; the client-side localStorage
// fallback (unauthenticated students) works regardless.
//
// Usage (up):   node scripts/migrations/0007-ai-dismissed-courses.js
// Usage (down): node scripts/migrations/0007-ai-dismissed-courses.js --down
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
      `[migration 0007] expected ${table}.${column} to be ${expectedType}, found ${found ?? "MISSING"} — aborting before CREATE TABLE`
    );
  }
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0007] current_database():", dbNameRows.rows[0]);

  await assertReferencedColumn(db, "tenants", "id", "integer");
  await assertReferencedColumn(db, "users", "id", "uuid");

  await db.execute(sql`
    create table if not exists ai_dismissed_courses (
      tenant_id integer not null references tenants(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      course_code varchar(64) not null,
      dismissed_at timestamp not null default now(),
      primary key (tenant_id, user_id, course_code)
    )
  `);
  await db.execute(sql`
    create index if not exists ai_dismissed_courses_user_tenant_idx
      on ai_dismissed_courses (user_id, tenant_id)
  `);

  console.log("[migration 0007] created ai_dismissed_courses (or already existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'ai_dismissed_courses'
  `);
  console.log("[migration 0007] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0007 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql`drop table if exists ai_dismissed_courses`);
  console.log("[migration 0007 down] dropped ai_dismissed_courses (if it existed)");

  const post = await db.execute(sql`
    select table_name from information_schema.tables where table_name = 'ai_dismissed_courses'
  `);
  console.log("[migration 0007 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0007] failed:", err);
    process.exit(1);
  });
