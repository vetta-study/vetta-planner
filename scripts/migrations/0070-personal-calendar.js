#!/usr/bin/env node
// Personal TUMonline calendar tables (docs/integrations/03-spec.md §I3.2, with
// the 2026-10-19 review changes: no connection_id, no personal-ical provider —
// the host allowlist is the tenant config key rulesConfig.personalCalendar).
//
//   personal_calendar_sources  one pasted feed URL per (user, tenant). The URL
//                              is a bearer secret: AES-GCM sealed
//                              (api/_lib/secretBox.js, purpose PERSONAL_FEED),
//                              plus an HMAC fingerprint. Never plaintext.
//   personal_calendar_events   the parsed, minimised events of that feed
//                              (no DESCRIPTION/ATTENDEE/ORGANIZER/ALARM).
//                              Its source is referenced by the composite
//                              (source_id, tenant_id, user_id) → sources
//                              (id, tenant_id, user_id), so an event row can
//                              never point at another student's or another
//                              tenant's source, whatever the writing code does.
//
// Both are student personal data (C3/C4): user FK on delete cascade, so
// /api/delete-account erases them; tenant FK on delete cascade.
// No existing table is altered, so no hot table gets an unpushed column.
// Run on production and confirm `node scripts/schema-drift.mjs` exits 0 BEFORE
// the commit that declares these tables in db/schema.js is deployed.
//
// TRANSACTION: db.batch() is one BEGIN/COMMIT on Neon's HTTP endpoint (0047
// precedent), opened with `set local lock_timeout = '5s'`. Every statement is
// if-not-exists: a second run is a no-op.
//
// DOWN-STEP (--down):
//   1. prints current_database() and the row count of each table;
//   2. REFUSES while db/schema.js (read from disk) declares either table —
//      revert the declaring commit and deploy first;
//   3. REFUSES while personal_calendar_sources has rows, unless
//      --confirm-drop-personal is passed (students then re-paste their link);
//   4. writes NO backup file, on purpose: the rows are personal data and the
//      URLs are bearer secrets; nothing here is unrecoverable for us (the
//      student re-connects);
//   5. drops both tables; 6. post-check: both to_regclass are null.
// Vercel rollback reverts code, not schema.
//
// Usage (up):   node scripts/migrations/0070-personal-calendar.js
// Usage (down): node scripts/migrations/0070-personal-calendar.js --down [--confirm-drop-personal]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0070]";
const SCHEMA_PATH = resolve("db/schema.js");
const TABLES = ["personal_calendar_sources", "personal_calendar_events"];

export const LAST_ERROR_CODES = [
  "http_401",
  "http_403",
  "http_404",
  "http_410",
  "http_4xx",
  "http_5xx",
  "network",
  "timeout",
  "too_large",
  "not_ical",
  "host_refused",
  "too_many_events",
  // The stored link cannot be opened any more (re-keyed, copied, corrupt): reconnect.
  "auth_failed",
  "bad_format",
];

const CONSTRAINTS = [
  "personal_calendar_sources_user_tenant_unique",
  "personal_calendar_sources_owner_unique",
  "personal_calendar_sources_status_check",
  "personal_calendar_sources_error_check",
  "personal_calendar_sources_url_format",
  "personal_calendar_sources_fp_format",
  "personal_calendar_sources_count_check",
  "personal_calendar_events_source_owner_fk",
  "personal_calendar_events_uid_unique",
  "personal_calendar_events_time_check",
  "personal_calendar_events_status_check",
  "personal_calendar_events_kind_check",
  "personal_calendar_events_match_check",
];
const INDEXES = ["personal_calendar_sources_tenant_idx", "personal_calendar_events_user_idx"];

export const EXPECTED = { tables: 2, columns: 30, constraints: CONSTRAINTS.length, indexes: INDEXES.length };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const ERROR_LIST = sql.raw(LAST_ERROR_CODES.map((c) => `'${c}'`).join(","));

// personal_calendar_sources_owner_unique (id, tenant_id, user_id) is the target
// of the events' composite FK: id alone is already unique, this adds the owner
// so the FK can carry tenant and user.
const SOURCES_DDL = sql`
  create table if not exists personal_calendar_sources (
    id              serial       primary key,
    tenant_id       integer      not null references tenants(id) on delete cascade,
    user_id         uuid         not null references users(id) on delete cascade,
    url_ciphertext  text         not null,
    url_key_version smallint     not null,
    url_fingerprint varchar(64)  not null,
    host            varchar(128) not null,
    status          varchar(12)  not null default 'pending',
    last_error      varchar(32),
    etag            varchar(128),
    last_modified   varchar(64),
    event_count     integer      not null default 0,
    last_fetched_at timestamptz,
    last_success_at timestamptz,
    last_used_at    timestamptz  not null default now(),
    created_at      timestamptz  not null default now(),
    constraint personal_calendar_sources_user_tenant_unique unique (user_id, tenant_id),
    constraint personal_calendar_sources_owner_unique unique (id, tenant_id, user_id),
    constraint personal_calendar_sources_status_check check (status in ('pending','ok','error')),
    constraint personal_calendar_sources_error_check  check (last_error is null or last_error in (${ERROR_LIST})),
    constraint personal_calendar_sources_url_format   check (url_ciphertext ~ '^v[0-9]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$'),
    constraint personal_calendar_sources_fp_format    check (url_fingerprint ~ '^[0-9a-f]{64}$'),
    constraint personal_calendar_sources_count_check  check (event_count >= 0)
  )
`;

const EVENTS_DDL = sql`
  create table if not exists personal_calendar_events (
    id          bigserial    primary key,
    source_id   integer      not null,
    tenant_id   integer      not null references tenants(id) on delete cascade,
    user_id     uuid         not null references users(id) on delete cascade,
    uid_hash    varchar(64)  not null,
    starts_at   timestamptz  not null,
    ends_at     timestamptz  not null,
    all_day     boolean      not null default false,
    title       varchar(200) not null,
    location    varchar(128),
    status      varchar(12)  not null default 'confirmed',
    kind        varchar(12),
    course_code varchar(64),
    match_kind  varchar(12),
    constraint personal_calendar_events_source_owner_fk foreign key (source_id, tenant_id, user_id)
      references personal_calendar_sources (id, tenant_id, user_id) on delete cascade,
    constraint personal_calendar_events_uid_unique unique (source_id, uid_hash),
    constraint personal_calendar_events_time_check check (ends_at >= starts_at),
    constraint personal_calendar_events_status_check check (status in ('confirmed','tentative','cancelled')),
    constraint personal_calendar_events_kind_check check (kind is null or kind in ('lecture','tutorial','lab','exam','other')),
    constraint personal_calendar_events_match_check check ((course_code is null) = (match_kind is null)
      and (match_kind is null or match_kind in ('code','offering','title')))
  )
`;

/** The up statements, in order (exported for the shape test). */
export function upStatements(db) {
  return [
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(SOURCES_DDL),
    db.execute(
      sql`create index if not exists personal_calendar_sources_tenant_idx on personal_calendar_sources (tenant_id)`
    ),
    db.execute(EVENTS_DDL),
    db.execute(sql`create index if not exists personal_calendar_events_user_idx
      on personal_calendar_events (tenant_id, user_id, starts_at)`),
  ];
}

async function present(db) {
  const have = new Set();
  for (const t of TABLES) {
    const reg = await db.execute(sql`select to_regclass(${`public.${t}`}) as reg`);
    if (reg.rows[0]?.reg != null) have.add(t);
  }
  return have;
}

async function validation(db, tag, expectation) {
  const have = await present(db);
  const columns = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' and table_name in ${TABLES}
    order by table_name, ordinal_position
  `);
  const constraints = await db.execute(
    sql`select conname from pg_constraint where conname in ${CONSTRAINTS} order by 1`
  );
  const indexes = await db.execute(sql`
    select indexname from pg_indexes where schemaname = 'public' and indexname in ${INDEXES} order by 1
  `);
  const got = {
    tables: have.size,
    columns: columns.rows.length,
    constraints: constraints.rows.length,
    indexes: indexes.rows.length,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(got, null, 2));
  return got;
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch(upStatements(db));
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

/** True while db/schema.js still declares one of the tables, so the down may not run. */
export function declaresPersonalCalendarTables(schemaSource) {
  return TABLES.some((t) => new RegExp(`pgTable\\(\\s*["']${t}["']`).test(schemaSource));
}

async function rowCounts(db) {
  const have = await present(db);
  const counts = {};
  for (const t of TABLES) {
    if (!have.has(t)) {
      counts[t] = 0;
      continue;
    }
    const r = await db.execute(sql`select count(*)::int as n from ${sql.identifier(t)}`);
    counts[t] = Number(r.rows[0]?.n ?? 0);
  }
  return counts;
}

export async function down(db = getDb(), { schemaSource, confirmDropPersonal = false } = {}) {
  await printDatabase(db, " down");
  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresPersonalCalendarTables(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares a personal_calendar table. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }
  const counts = await rowCounts(db);
  console.log(`${TAG} down: row counts`, counts);
  if (counts.personal_calendar_sources > 0 && !confirmDropPersonal) {
    throw new Error(
      `${TAG} down REFUSED: ${counts.personal_calendar_sources} students have a connected calendar. ` +
        "Pass --confirm-drop-personal to drop them (they must re-paste their link). No backup is written."
    );
  }
  console.log(`${TAG} down: no backup file (personal data and bearer secrets are never dumped)`);
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists personal_calendar_events, personal_calendar_sources`),
  ]);
  console.log(`${TAG} down: dropped both tables (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const run = process.argv.includes("--down")
    ? down(undefined, { confirmDropPersonal: process.argv.includes("--confirm-drop-personal") })
    : up();
  run
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
