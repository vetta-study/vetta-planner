#!/usr/bin/env node
// docs/archive/owner-command-center-plan.md Phase B.6 — adds a composite index on
// events(type, created_at).
//
// The owner Command Center's cross-tenant queries (DAU/WAU/MAU, month-of-
// ai_call token sums) filter by `type` and a `created_at >=` window with NO
// tenant_id predicate, so none of the existing indexes (events_type_idx
// alone, or the tenant/user/anon-scoped composites) cover them — bare
// events_type_idx forces a scan of every row of that type ever written.
// This is a genuine DDL migration (unlike 0001/0002, which only touch
// tenant config JSON) — the down-step actually drops the index, since
// undoing a CREATE INDEX has no meaningful "backup the old value" step.
//
// Usage (up):   node scripts/migrations/0003-events-type-created-index.js
// Usage (down): node scripts/migrations/0003-events-type-created-index.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const INDEX_NAME = "events_type_created_idx";

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0003] current_database():", dbNameRows.rows[0]);

  // CONCURRENTLY avoids locking the events table for writes while the index
  // builds — events is a high-write table (every AI call, cache hit, and
  // rate-limit hit inserts into it). Cannot run inside a transaction block,
  // which is fine here since this script issues one statement at a time.
  await db.execute(sql.raw(`create index concurrently if not exists ${INDEX_NAME} on events (type, created_at)`));
  console.log(`[migration 0003] created index ${INDEX_NAME} (or already existed)`);

  const post = await db.execute(sql`
    select indexname, indexdef from pg_indexes
    where tablename = 'events' and indexname = ${INDEX_NAME}
  `);
  console.log("[migration 0003] post-migration validation query result:");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  // Drops the index but NOT the `typeCreatedIdx` entry in db/schema.js — the
  // schema file and live DB diverge after a down-run until someone also
  // reverts that hunk (or reruns `drizzle-kit push`, which would recreate the
  // index from the still-present schema definition). Not auto-reverted here
  // because this script has no write access to db/schema.js.
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0003 down] current_database():", dbNameRows.rows[0]);

  await db.execute(sql.raw(`drop index concurrently if exists ${INDEX_NAME}`));
  console.log(`[migration 0003 down] dropped index ${INDEX_NAME} (if it existed)`);

  const post = await db.execute(sql`
    select indexname from pg_indexes
    where tablename = 'events' and indexname = ${INDEX_NAME}
  `);
  console.log("[migration 0003 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0003] failed:", err);
    process.exit(1);
  });
