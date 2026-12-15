#!/usr/bin/env node
// ID accounts (no name, no email) for the TU Delft IDE pilot — two NEW tables.
// Spec: docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S3, plus the
// `starts_on` column from docs/plans/2026-09-23-ide-tenant.md S12.
//
//   pseudonymous_cohort_codes  one row per faculty cohort code (hash only)
//   pseudonymous_credentials   one row per ID account (hash of its personal key)
//
// No existing table gains a column. Both tables are declared in db/schema.js
// by the same PR, and drizzle's select() enumerates every declared column, so
// this migration MUST run on production (and `node scripts/schema-drift.mjs`
// report CLEAN) BEFORE that PR merges. Nothing reads these tables until a
// tenant is flagged `featureFlags.pseudonymousStudents` (the only server gate,
// api/pseudonymous.js), so running it early is inert.
//
// TRANSACTION: db/client.js uses drizzle-orm/neon-http, which has no
// interactive transactions ("No transactions support in neon-http driver").
// db.batch() maps to Neon's HTTP transaction endpoint and wraps the array in
// one BEGIN/COMMIT, the precedent set by migration 0019 (raw db.execute DDL
// inside db.batch). Postgres DDL is transactional, so a failure on any
// statement leaves neither table behind. Every statement is also
// `if not exists` / `if exists`, so a re-run is a no-op.
//
// DOWN-STEP WARNING: --down drops pseudonymous_credentials, then
// pseudonymous_cohort_codes. After that, every existing ID-account student
// can no longer sign in on a new device (their key hash is gone), although
// their users row, plans and events stay. Run the down-step only BEFORE a
// pilot starts. The unique-constraint names match drizzle's defaults
// (`<table>_<column>_unique`) so a later `npm run db:push` sees no diff.
//
// Usage (up):   node scripts/migrations/0040-pseudonymous-accounts.js
// Usage (down): node scripts/migrations/0040-pseudonymous-accounts.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TABLES = ["pseudonymous_cohort_codes", "pseudonymous_credentials"];

async function printDatabase(db, tag) {
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log(`[migration 0040${tag}] current_database():`, dbNameRows.rows[0]);
}

async function postCheck(db, tag, expectation) {
  const post = await db.execute(sql`
    select table_name from information_schema.tables
    where table_schema = 'public'
      and table_name in ('pseudonymous_cohort_codes', 'pseudonymous_credentials')
    order by table_name
  `);
  console.log(`[migration 0040${tag}] post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(post.rows, null, 2));
}

async function up() {
  const db = getDb();
  await printDatabase(db, "");

  // Dependency order: credentials reference cohort codes.
  await db.batch([
    db.execute(sql`
      create table if not exists pseudonymous_cohort_codes (
        id          serial primary key,
        tenant_id   integer not null references tenants(id) on delete cascade,
        code_hash   varchar(64) not null,
        label       text not null,
        max_uses    integer not null check (max_uses > 0),
        uses        integer not null default 0 check (uses >= 0),
        expires_at  timestamp not null,
        starts_on   date not null,
        revoked_at  timestamp,
        created_at  timestamp not null default now(),
        constraint pseudonymous_cohort_codes_code_hash_unique unique (code_hash)
      )
    `),
    db.execute(sql`
      create index if not exists pseudonymous_cohort_codes_tenant_idx
      on pseudonymous_cohort_codes (tenant_id)
    `),
    db.execute(sql`
      create table if not exists pseudonymous_credentials (
        user_id        uuid primary key references users(id) on delete cascade,
        tenant_id      integer not null references tenants(id) on delete cascade,
        key_hash       varchar(64) not null,
        cohort_code_id integer references pseudonymous_cohort_codes(id) on delete set null,
        created_at     timestamp not null default now(),
        last_used_at   timestamp,
        constraint pseudonymous_credentials_key_hash_unique unique (key_hash)
      )
    `),
    db.execute(sql`
      create index if not exists pseudonymous_credentials_tenant_idx
      on pseudonymous_credentials (tenant_id)
    `),
  ]);
  console.log(`[migration 0040] created ${TABLES.join(" and ")} (or they already existed)`);

  await postCheck(db, "", "expect 2 rows");
}

async function down() {
  const db = getDb();
  await printDatabase(db, " down");

  // Reverse dependency order. Dropping a table drops its indexes and constraints.
  await db.batch([
    db.execute(sql`drop table if exists pseudonymous_credentials`),
    db.execute(sql`drop table if exists pseudonymous_cohort_codes`),
  ]);
  console.log("[migration 0040 down] dropped pseudonymous_credentials and pseudonymous_cohort_codes (if they existed)");

  await postCheck(db, " down", "should be empty");
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0040] failed:", err);
    process.exit(1);
  });
