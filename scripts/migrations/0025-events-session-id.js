#!/usr/bin/env node
// docs/archive/analytics-coverage-plan.md W1 — gives `events` a session concept
// so SQL-side funnels, drop-off and session-duration queries stop needing
// PostHog. Adds a nullable `session_id` column plus one composite index.
//
// INDEX SHAPE — (tenant_id, session_id, created_at): every analytics read in
// this repo is tenant-scoped, so tenant_id has to lead (same shape and same
// reason as the existing events_tenant_anon_time_idx, which indexes the other
// identity dimension); session_id groups or looks up a session; created_at
// orders events inside a session and serves the `created_at >= …` window that
// every funnel query carries. A bare (session_id) index would serve only the
// single-session lookup and none of the aggregates the plan is actually for.
//
// NOT DECLARED IN db/schema.js YET, ON PURPOSE. drizzle's select() enumerates
// every declared column, so a column declared before it exists in the database
// 500s EVERY query against `events`, not just the new feature — that has
// shipped three times (2026-07-27, 2026-08-19, 2026-08-28). Until this
// migration has run against production the client writes the session id into
// the `payload` jsonb column, which already exists. Adoption order is:
// run this migration -> declare events.sessionId in db/schema.js -> switch the
// write in api/analytics.js from payload to the column.
//
// NO TRANSACTION, DELIBERATELY. db/client.js uses drizzle-orm/neon-http, which
// has no interactive transactions, and `create index concurrently` cannot run
// inside a transaction block regardless. Migrations 0003 and 0013 set the
// precedent of issuing statements one at a time; every statement below is
// independently idempotent (`if not exists` / `if exists`), so a run that dies
// halfway is safe to simply re-run.
//
// Usage (up):   node scripts/migrations/0025-events-session-id.js
// Usage (down): node scripts/migrations/0025-events-session-id.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const INDEX_NAME = "events_tenant_session_time_idx";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0025] current_database():", dbNameRows.rows[0]);

  // varchar(64) rather than text to match `anon_id`, the neighbouring identity
  // column, and to bound what drizzle will declare at the adoption step. A
  // nullable column with no default is a metadata-only change on PG 11+, so
  // this does not rewrite the table.
  await db.execute(sql`alter table events add column if not exists session_id varchar(64)`);
  console.log("[migration 0025] added events.session_id (or it already existed)");

  // CONCURRENTLY for the same reason as migration 0003 on this same table:
  // `events` is high-write (every client event, AI call and rate-limit hit
  // inserts into it) and a plain CREATE INDEX would lock it against writes for
  // the whole build.
  await db.execute(
    sql.raw(`create index concurrently if not exists ${INDEX_NAME} on events (tenant_id, session_id, created_at)`)
  );
  console.log(`[migration 0025] created index ${INDEX_NAME} (or it already existed)`);

  // `index_valid` is not decoration. CREATE INDEX CONCURRENTLY leaves an
  // INVALID index behind if it is interrupted mid-build, and `if not exists` on
  // the next run sees the name, skips the rebuild, and reports success over an
  // index Postgres will never use. Asserting it is the difference between a
  // migration that verified itself and one that only looked like it did.
  // (Migration 0003 shares this gap on the same table; closed here, not there.)
  const post = await db.execute(sql`
    select
      (select data_type from information_schema.columns
        where table_name = 'events' and column_name = 'session_id') as session_id_type,
      (select indexdef from pg_indexes
        where tablename = 'events' and indexname = ${INDEX_NAME}) as index_def,
      (select i.indisvalid from pg_index i
        join pg_class c on c.oid = i.indexrelid
        where c.relname = ${INDEX_NAME}) as index_valid
  `);
  console.log("[migration 0025] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));

  if (post.rows[0]?.index_valid === false) {
    throw new Error(
      `${INDEX_NAME} exists but is INVALID — an earlier CONCURRENTLY build was interrupted, ` +
        `and 'if not exists' skipped the rebuild. Postgres will not use it. ` +
        `Fix with: reindex index concurrently ${INDEX_NAME};`
    );
  }
}

async function down() {
  // Genuinely reverses the up-step: drops the index AND the column, leaving
  // `events` exactly as it was.
  //
  // Lossless at the moment this migration ships, because the client writes the
  // session id into `payload.session_id` and the column is empty — nothing to
  // lose. It stops being lossless once the adoption step switches the write to
  // the column, which is why that step should dual-write to `payload` for one
  // deploy before dropping the jsonb copy.
  //
  // Does NOT revert db/schema.js. Nothing to revert today (the column is
  // deliberately undeclared); after adoption, a down-run must be paired with
  // reverting the `sessionId` line in db/schema.js or the next `db:push` will
  // recreate the column from the still-present declaration.
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0025 down] current_database():", dbNameRows.rows[0]);

  // Index first: dropping the column would cascade-drop it anyway, but doing it
  // explicitly and CONCURRENTLY keeps the write lock off `events`.
  await db.execute(sql.raw(`drop index concurrently if exists ${INDEX_NAME}`));
  console.log(`[migration 0025 down] dropped index ${INDEX_NAME} (if it existed)`);

  await db.execute(sql`alter table events drop column if exists session_id`);
  console.log("[migration 0025 down] dropped events.session_id (if it existed)");

  const post = await db.execute(sql`
    select
      (select count(*) from information_schema.columns
        where table_name = 'events' and column_name = 'session_id') as session_id_columns,
      (select count(*) from pg_indexes
        where tablename = 'events' and indexname = ${INDEX_NAME}) as matching_indexes
  `);
  console.log("[migration 0025 down] post-migration validation query result (both counts should be 0):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0025] failed:", err);
    process.exit(1);
  });
