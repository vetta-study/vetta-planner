#!/usr/bin/env node
// Timetable rebuild (docs/superpowers/specs/2026-09-27-timetable-design.md
// §4) — SIX new tables, no column on any existing table.
//
//   timetable_terms          published teaching periods per tenant
//   timetable_sessions       weekly slots per course per term
//   timetable_exams          one-off exam events per course per term
//   timetable_plan_settings  one row per plan: anchor + chosen groups
//   timetable_trials         Phase 2 ("try a course"); created now so Phase 2 needs no migration
//   calendar_feeds           Phase 2 (subscribable feed); same reason
//
// db/schema.js declares the first four in the same PR. drizzle's select()
// enumerates declared columns, so this migration MUST run on production (and
// schema-drift report CLEAN) BEFORE that PR merges. Nothing reads these tables
// until an admin publishes a term AND a tenant has featureFlags.timetable, so
// running it early is inert.
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0019, 0040). Every statement is
// if-not-exists / if-exists, so a re-run is a no-op.
//
// DOWN-STEP: drops all six tables (dependency order). Any timetable data
// entered by admins, and every student's anchor/group choices, are lost.
// Safe before the flag is on; after that, export first.
//
// Usage (up):   node scripts/migrations/0041-timetable.js
// Usage (down): node scripts/migrations/0041-timetable.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TABLES = [
  "calendar_feeds",
  "timetable_exams",
  "timetable_plan_settings",
  "timetable_sessions",
  "timetable_terms",
  "timetable_trials",
];

async function printDatabase(db, tag) {
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log(`[migration 0041${tag}] current_database():`, dbNameRows.rows[0]);
}

async function postCheck(db, tag, expectation) {
  const post = await db.execute(sql`
    select table_name from information_schema.tables
    where table_schema = 'public'
      and table_name in ('calendar_feeds','timetable_exams','timetable_plan_settings','timetable_sessions','timetable_terms','timetable_trials')
    order by table_name
  `);
  console.log(`[migration 0041${tag}] post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(post.rows, null, 2));
}

async function up() {
  const db = getDb();
  await printDatabase(db, "");
  await db.batch([
    db.execute(sql`
      create table if not exists timetable_terms (
        id              serial primary key,
        tenant_id       integer not null references tenants(id) on delete cascade,
        label           varchar(64) not null,
        academic_year   integer not null,
        catalogue_slot  integer not null check (catalogue_slot between 1 and 12),
        lecture_start   date not null,
        lecture_end     date not null,
        holidays        jsonb not null default '[]'::jsonb,
        timezone        varchar(40) not null,
        status          varchar(12) not null default 'draft' check (status in ('draft','published')),
        published_at    timestamp,
        created_at      timestamp not null default now(),
        updated_at      timestamp not null default now(),
        constraint timetable_terms_dates_check check (lecture_end >= lecture_start)
      )
    `),
    db.execute(sql`
      create unique index if not exists timetable_terms_tenant_year_slot_idx
      on timetable_terms (tenant_id, academic_year, catalogue_slot)
    `),
    db.execute(sql`
      create table if not exists timetable_sessions (
        id           serial primary key,
        tenant_id    integer not null references tenants(id) on delete cascade,
        term_id      integer not null references timetable_terms(id) on delete cascade,
        course_code  varchar(64) not null,
        kind         varchar(12) not null check (kind in ('lecture','tutorial','lab')),
        group_label  varchar(16),
        weekday      integer not null check (weekday between 1 and 6),
        start_min    integer not null,
        end_min      integer not null,
        weeks        integer[],
        room         varchar(128),
        note         varchar(200),
        revision     integer not null default 0,
        created_at   timestamp not null default now(),
        updated_at   timestamp not null default now(),
        constraint timetable_sessions_time_check check (start_min >= 0 and start_min < end_min and end_min <= 1440)
      )
    `),
    db.execute(sql`
      create index if not exists timetable_sessions_tenant_term_code_idx
      on timetable_sessions (tenant_id, term_id, course_code)
    `),
    db.execute(sql`
      create table if not exists timetable_exams (
        id           serial primary key,
        tenant_id    integer not null references tenants(id) on delete cascade,
        term_id      integer not null references timetable_terms(id) on delete cascade,
        course_code  varchar(64) not null,
        date         date not null,
        start_min    integer not null,
        end_min      integer not null,
        room         varchar(128),
        label        varchar(64),
        revision     integer not null default 0,
        created_at   timestamp not null default now(),
        updated_at   timestamp not null default now(),
        constraint timetable_exams_time_check check (start_min >= 0 and start_min < end_min and end_min <= 1440)
      )
    `),
    db.execute(sql`
      create index if not exists timetable_exams_tenant_term_code_idx
      on timetable_exams (tenant_id, term_id, course_code)
    `),
    db.execute(sql`
      create table if not exists timetable_plan_settings (
        plan_id     uuid primary key references plans(id) on delete cascade,
        tenant_id   integer not null references tenants(id) on delete cascade,
        anchor      jsonb,
        groups      jsonb not null default '{}'::jsonb,
        updated_at  timestamp not null default now()
      )
    `),
    db.execute(sql`
      create table if not exists timetable_trials (
        id           serial primary key,
        tenant_id    integer not null references tenants(id) on delete cascade,
        plan_id      uuid not null references plans(id) on delete cascade,
        term_id      integer not null references timetable_terms(id) on delete cascade,
        course_code  varchar(64) not null,
        active       boolean not null default true,
        groups       jsonb not null default '{}'::jsonb,
        created_at   timestamp not null default now()
      )
    `),
    db.execute(sql`
      create unique index if not exists timetable_trials_plan_code_term_idx
      on timetable_trials (plan_id, course_code, term_id)
    `),
    db.execute(sql`
      create table if not exists calendar_feeds (
        id               serial primary key,
        tenant_id        integer not null references tenants(id) on delete cascade,
        plan_id          uuid not null references plans(id) on delete cascade,
        token_hash       varchar(64) not null,
        created_at       timestamp not null default now(),
        revoked_at       timestamp,
        last_fetched_at  timestamp,
        constraint calendar_feeds_token_hash_unique unique (token_hash)
      )
    `),
    db.execute(sql`
      create unique index if not exists calendar_feeds_one_active_idx
      on calendar_feeds (plan_id) where revoked_at is null
    `),
  ]);
  console.log(`[migration 0041] created ${TABLES.join(", ")} (or they already existed)`);
  await postCheck(db, "", "expect 6 rows");
}

async function down() {
  const db = getDb();
  await printDatabase(db, " down");
  await db.batch([
    db.execute(sql`drop table if exists calendar_feeds`),
    db.execute(sql`drop table if exists timetable_trials`),
    db.execute(sql`drop table if exists timetable_plan_settings`),
    db.execute(sql`drop table if exists timetable_exams`),
    db.execute(sql`drop table if exists timetable_sessions`),
    db.execute(sql`drop table if exists timetable_terms`),
  ]);
  console.log("[migration 0041 down] dropped the six timetable tables (if they existed)");
  await postCheck(db, " down", "should be empty");
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0041] failed:", err);
    process.exit(1);
  });
