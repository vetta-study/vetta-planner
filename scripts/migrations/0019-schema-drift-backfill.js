#!/usr/bin/env node
// Schema-drift backfill — three columns declared in db/schema.js that were
// never pushed to the production database:
//
//   memberships.track_code     (db/schema.js:124, declared 2026-06-29)
//   messages.payload           (db/schema.js:455, declared 2026-06-29)
//   submissions.snapshot_courses (db/schema.js:415, declared 2026-06-30)
//
// Why this is urgent, not cosmetic: drizzle's `db.select().from(t)` emits an
// explicit column list built from the schema declaration, so a declared-but-
// absent column makes EVERY full-row read of that table throw
// `column "…" does not exist`. requireAdmin() in api/admin/[action].js does
// exactly that on `memberships` before it can grant access, so /api/admin/*
// 500'd for every admin on every tenant, and src/routeGuards.jsx's AdminGuard
// (which treats any non-2xx as "denied") bounced admins to the student
// planner. Same failure hit api/submissions/* (memberships) and, via the
// sibling professions drift, api/professions-lookup.
//
// All three are nullable with no default, so the up-step is additive and
// takes no table rewrite; the down-step is a clean drop. No data to backfill:
// nothing has ever been able to write these columns.
//
// Usage (up):   node scripts/migrations/0019-schema-drift-backfill.js
// Usage (down): node scripts/migrations/0019-schema-drift-backfill.js --down
//
// Companion migrations for the rest of the drift (already written, also never
// applied to prod): 0010-professions-agent-provenance.js and
// 0018-growth-drafts-scheduling.js. Run all three, then re-check with
// `node scripts/schema-drift.mjs`.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const COLUMNS = [
  ["memberships", "track_code", "varchar(32)"],
  ["messages", "payload", "jsonb"],
  ["submissions", "snapshot_courses", "jsonb"],
];

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0019] current_database():", dbNameRows.rows[0]);

  // db.batch(), not three sequential db.execute() calls: the neon-http driver
  // throws "No transactions support in neon-http driver" for db.transaction(),
  // but batch() maps to Neon's HTTP transaction endpoint, wrapping all three
  // ALTERs in one BEGIN/COMMIT round-trip — three separate statements each
  // committed on its own, so a failure on the second left the first applied
  // with no way to detect or undo it. `if not exists` still keeps the whole
  // batch idempotent on re-run.
  await db.batch([
    db.execute(sql`alter table memberships add column if not exists track_code varchar(32)`),
    db.execute(sql`alter table messages add column if not exists payload jsonb`),
    db.execute(sql`alter table submissions add column if not exists snapshot_courses jsonb`),
  ]);

  console.log("[migration 0019] added track_code/payload/snapshot_courses (or already existed)");

  const post = await db.execute(sql`
    select table_name, column_name, data_type, is_nullable
    from information_schema.columns
    where (table_name = 'memberships' and column_name = 'track_code')
       or (table_name = 'messages' and column_name = 'payload')
       or (table_name = 'submissions' and column_name = 'snapshot_courses')
    order by table_name
  `);
  console.log("[migration 0019] post-migration validation query result (expect 3 rows):");
  console.log(JSON.stringify(post.rows, null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0019 down] current_database():", dbNameRows.rows[0]);

  // Reverting re-breaks every full-row read of these tables (see header), so
  // this exists for rollback completeness, not as a routine operation.
  // Same db.batch() atomicity reasoning as up() — see that comment.
  await db.batch([
    db.execute(sql`alter table memberships drop column if exists track_code`),
    db.execute(sql`alter table messages drop column if exists payload`),
    db.execute(sql`alter table submissions drop column if exists snapshot_courses`),
  ]);
  console.log("[migration 0019 down] dropped the three columns (if they existed)");

  const post = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where (table_name = 'memberships' and column_name = 'track_code')
       or (table_name = 'messages' and column_name = 'payload')
       or (table_name = 'submissions' and column_name = 'snapshot_courses')
  `);
  console.log("[migration 0019 down] post-migration validation query result (should be empty):");
  console.log(JSON.stringify(post.rows, null, 2));
}

console.log(`[migration 0019] targets: ${COLUMNS.map(([t, c]) => `${t}.${c}`).join(", ")}`);

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0019] failed:", err);
    process.exit(1);
  });
