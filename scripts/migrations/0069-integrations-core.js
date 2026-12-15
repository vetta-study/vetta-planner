#!/usr/bin/env node
// Integration core tables (docs/integrations/03-spec.md §I1.2, 02-data-model.md §1).
//
//   integration_connections  one configured connection to an external system per
//                            (tenant, slug); its secret is AES-GCM sealed
//                            (api/_lib/secretBox.js), never plaintext
//   integration_runs         one dry or applying run; composite FK
//                            (connection_id, tenant_id) makes a run of another
//                            tenant's connection unrepresentable
//   external_ids             external id ↔ local row map, with the per-field
//                            hashes of what we last wrote (three-way merge base)
//   campus_rooms             room facts (stays empty until I2b NavigaTUM)
//
// No existing table is altered, so no hot table gets an unpushed column.
// Run on production and confirm `node scripts/schema-drift.mjs` exits 0 BEFORE
// the commit that declares these tables in db/schema.js is deployed.
//
// TRANSACTION: db.batch() is one BEGIN/COMMIT on Neon's HTTP endpoint (0047
// precedent), opened with `set local lock_timeout = '5s'` (the FKs to tenants
// take a brief lock). Every create is if-not-exists: a second run is a no-op.
// The provider CHECK is re-asserted (drop if exists + add) on every run, so a
// database that ran an earlier draft of this file — whose list still held
// 'personal-ical', dropped when I3 stopped using a provider row (spec review
// #5) — converges on the list below; the post-check verifies the definition.
//
// DOWN-STEP (--down):
//   1. prints current_database() and the row count of each table;
//   2. REFUSES while db/schema.js (read from disk) declares any of the four
//      tables — revert the declaring commit and deploy first;
//   3. REFUSES while a foreign key from any OTHER table references
//      integration_connections (a later stage's table: run its --down first);
//   4. dumps integration_connections WITHOUT secret_ciphertext (restore = enter
//      the secret again with scripts/integration-connection.mjs --secret-stdin),
//      external_ids, campus_rooms and the newest 1,000 integration_runs WITHOUT
//      preview, to scripts/migrations/backups/<ISO>-0069-integrations-core.json;
//   5. drops the four tables;
//   6. post-check: all four to_regclass are null.
// Vercel rollback reverts code, not schema.
//
// Usage (up):   node scripts/migrations/0069-integrations-core.js
// Usage (down): node scripts/migrations/0069-integrations-core.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0069]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0069-integrations-core.json";
const SCHEMA_PATH = resolve("db/schema.js");
const TABLES = ["integration_connections", "integration_runs", "external_ids", "campus_rooms"];
// integration_connections.provider values (docs/integrations/03-spec.md §I1.2).
export const PROVIDERS = ["campusonline", "navigatum", "timetable-feed", "oeapi", "fixture"];
const PROVIDER_CHECK = sql.raw(
  `constraint integration_connections_provider_check check (provider in (${PROVIDERS.map((p) => `'${p}'`).join(",")}))`
);

const CONSTRAINTS = [
  "integration_connections_provider_check",
  "integration_connections_status_check",
  "integration_connections_schedule_check",
  "integration_connections_slug_check",
  "integration_connections_config_object",
  "integration_connections_secret_pair",
  "integration_connections_secret_format",
  "integration_connections_tenant_slug_unique",
  "integration_connections_id_tenant_unique",
  "integration_runs_connection_fk",
  "integration_runs_trigger_check",
  "integration_runs_status_check",
  "integration_runs_json_check",
  "external_ids_key_unique",
  "external_ids_entity_check",
  "external_ids_local_table_check",
  "external_ids_local_check",
  "external_ids_applied_object",
  "campus_rooms_tenant_code_unique",
  "campus_rooms_source_check",
  "campus_rooms_seats_check",
  "campus_rooms_geo_check",
  "campus_rooms_url_check",
  "campus_rooms_attribution_check",
];
const INDEXES = [
  "integration_connections_due_idx",
  "integration_runs_connection_started_idx",
  "integration_runs_one_open_idx",
  "external_ids_local_idx",
  "external_ids_code_idx",
];

export const EXPECTED = { tables: 4, columns: 65, constraints: CONSTRAINTS.length, indexes: INDEXES.length };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const CONNECTIONS_DDL = sql`
  create table if not exists integration_connections (
    id                   serial       primary key,
    tenant_id            integer      not null references tenants(id) on delete cascade,
    provider             varchar(32)  not null,
    slug                 varchar(48)  not null,
    label                text         not null,
    status               varchar(12)  not null default 'off',
    config               jsonb        not null default '{}'::jsonb,
    secret_ciphertext    text,
    secret_key_version   smallint,
    secret_set_at        timestamptz,
    schedule             varchar(12)  not null default 'manual',
    next_run_at          timestamptz,
    lease_until          timestamptz,
    consecutive_failures smallint     not null default 0,
    created_at           timestamptz  not null default now(),
    updated_at           timestamptz  not null default now(),
    ${PROVIDER_CHECK},
    constraint integration_connections_status_check   check (status in ('off','dry_run','active','paused','error')),
    constraint integration_connections_schedule_check check (schedule in ('manual','hourly','daily','weekly')),
    constraint integration_connections_slug_check     check (slug ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
    constraint integration_connections_config_object  check (jsonb_typeof(config) = 'object'),
    constraint integration_connections_secret_pair    check ((secret_ciphertext is null) = (secret_key_version is null)),
    constraint integration_connections_secret_format  check (secret_ciphertext is null
      or secret_ciphertext ~ '^v[0-9]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$'),
    constraint integration_connections_tenant_slug_unique unique (tenant_id, slug),
    constraint integration_connections_id_tenant_unique   unique (id, tenant_id)
  )
`;

const RUNS_DDL = sql`
  create table if not exists integration_runs (
    id            serial       primary key,
    tenant_id     integer      not null references tenants(id) on delete cascade,
    connection_id integer      not null,
    trigger       varchar(8)   not null,
    actor         varchar(64)  not null,
    dry_run       boolean      not null,
    status        varchar(12)  not null default 'queued',
    entities      jsonb        not null default '[]'::jsonb,
    cursor        jsonb        not null default '{}'::jsonb,
    counts        jsonb        not null default '{}'::jsonb,
    errors        jsonb        not null default '[]'::jsonb,
    preview       jsonb,
    import_run_id integer,
    ticks         integer      not null default 0,
    started_at    timestamptz  not null default now(),
    heartbeat_at  timestamptz,
    finished_at   timestamptz,
    constraint integration_runs_connection_fk foreign key (connection_id, tenant_id)
      references integration_connections (id, tenant_id) on delete cascade,
    constraint integration_runs_trigger_check check (trigger in ('cron','admin','cli')),
    constraint integration_runs_status_check  check (status in ('queued','running','paused','succeeded','failed','aborted')),
    constraint integration_runs_json_check    check (jsonb_typeof(entities) = 'array' and jsonb_typeof(cursor) = 'object'
      and jsonb_typeof(counts) = 'object' and jsonb_typeof(errors) = 'array')
  )
`;

const EXTERNAL_IDS_DDL = sql`
  create table if not exists external_ids (
    id               serial       primary key,
    tenant_id        integer      not null references tenants(id) on delete cascade,
    namespace        varchar(96)  not null,
    entity           varchar(16)  not null,
    external_id      varchar(128) not null,
    local_table      varchar(32)  not null,
    local_id         integer,
    local_code       varchar(64),
    remote_hash      varchar(64),
    applied          jsonb        not null default '{}'::jsonb,
    first_seen_at    timestamptz  not null default now(),
    last_seen_at     timestamptz  not null default now(),
    last_seen_run_id integer,
    retired_at       timestamptz,
    constraint external_ids_key_unique unique (tenant_id, namespace, entity, external_id),
    constraint external_ids_entity_check check (entity in ('course','offering','session','exam','room','building',
      'org_unit','programme','regulation','academic_term')),
    constraint external_ids_local_table_check check (local_table in ('courses','timetable_sessions','timetable_exams',
      'timetable_terms','campus_rooms','programmes','regulations','academic_terms','course_offerings')),
    constraint external_ids_local_check check (local_id is not null or local_code is not null),
    constraint external_ids_applied_object check (jsonb_typeof(applied) = 'object')
  )
`;

const CAMPUS_ROOMS_DDL = sql`
  create table if not exists campus_rooms (
    id            serial       primary key,
    tenant_id     integer      not null references tenants(id) on delete cascade,
    code          varchar(64)  not null,
    name          text,
    building_code varchar(32),
    building_name text,
    address       text,
    floor         varchar(16),
    lat           numeric(9,6),
    lng           numeric(9,6),
    seats         integer,
    usage         varchar(64),
    nav_url       text,
    source        varchar(16)  not null,
    attribution   varchar(128),
    fetched_at    timestamptz,
    created_at    timestamptz  not null default now(),
    updated_at    timestamptz  not null default now(),
    constraint campus_rooms_tenant_code_unique unique (tenant_id, code),
    constraint campus_rooms_source_check  check (source in ('navigatum','campusonline','manual')),
    constraint campus_rooms_seats_check   check (seats is null or seats >= 0),
    constraint campus_rooms_geo_check     check ((lat is null) = (lng is null) and coalesce(lat,0) between -90 and 90
                                                 and coalesce(lng,0) between -180 and 180),
    constraint campus_rooms_url_check     check (nav_url is null or nav_url like 'https://%'),
    constraint campus_rooms_attribution_check check (source <> 'navigatum' or attribution is not null)
  )
`;

/** The up statements, in order (exported for the shape test). */
export function upStatements(db) {
  return [
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(CONNECTIONS_DDL),
    db.execute(
      sql`alter table integration_connections drop constraint if exists integration_connections_provider_check`
    ),
    db.execute(sql`alter table integration_connections add ${PROVIDER_CHECK}`),
    db.execute(sql`create index if not exists integration_connections_due_idx
      on integration_connections (next_run_at) where status in ('dry_run','active')`),
    db.execute(RUNS_DDL),
    db.execute(sql`create index if not exists integration_runs_connection_started_idx
      on integration_runs (connection_id, started_at desc)`),
    db.execute(sql`create unique index if not exists integration_runs_one_open_idx
      on integration_runs (connection_id) where status in ('queued','running','paused')`),
    db.execute(EXTERNAL_IDS_DDL),
    db.execute(
      sql`create index if not exists external_ids_local_idx on external_ids (tenant_id, local_table, local_id)`
    ),
    db.execute(sql`create index if not exists external_ids_code_idx
      on external_ids (tenant_id, local_table, local_code) where local_code is not null`),
    db.execute(CAMPUS_ROOMS_DDL),
  ];
}

// Names of the four tables that exist right now (one to_regclass each).
async function present(db) {
  const have = new Set();
  for (const t of TABLES) {
    const reg = await db.execute(sql`select to_regclass(${`public.${t}`}) as reg`);
    if (reg.rows[0]?.reg != null) have.add(t);
  }
  return have;
}

// drizzle expands a JS array into "($1, $2, …)", which is exactly an IN list.
async function validation(db, tag, expectation) {
  const have = await present(db);
  const columns = await db.execute(sql`
    select table_name, column_name, data_type from information_schema.columns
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
  console.log(JSON.stringify({ ...got, constraintNames: constraints.rows.map((r) => r.conname) }, null, 2));
  return got;
}

/** The provider values a CHECK definition (pg_get_constraintdef) allows, sorted. */
export function providersInCheck(def) {
  return [...String(def || "").matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
}

// The live provider CHECK must allow exactly PROVIDERS (no 'personal-ical').
async function checkProviderList(db) {
  const rows = await db.execute(sql`
    select pg_get_constraintdef(c.oid) as def from pg_constraint c
    where c.conname = 'integration_connections_provider_check'
  `);
  const got = providersInCheck(rows.rows[0]?.def);
  console.log(`${TAG} provider CHECK allows:`, got);
  if (JSON.stringify(got) !== JSON.stringify([...PROVIDERS].sort())) {
    throw new Error(`${TAG} validation FAILED — provider CHECK allows ${JSON.stringify(got)}`);
  }
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch(upStatements(db));
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
  await checkProviderList(db);
}

// True while db/schema.js still declares one of the tables, so the down may not run.
export function declaresIntegrationTables(schemaSource) {
  return TABLES.some((t) => new RegExp(`pgTable\\(\\s*["']${t}["']`).test(schemaSource));
}

async function refuseForeignReferences(db) {
  const reg = await db.execute(sql`select to_regclass('public.integration_connections') as reg`);
  if (reg.rows[0]?.reg == null) return;
  const refs = await db.execute(sql`
    select conrelid::regclass::text as referencing_table, conname
    from pg_constraint
    where confrelid = 'public.integration_connections'::regclass and conrelid::regclass::text <> 'integration_runs'
  `);
  if (refs.rows.length > 0) {
    const list = refs.rows.map((r) => `${r.referencing_table}.${r.conname}`).join(", ");
    throw new Error(`${TAG} down REFUSED: foreign keys still reference integration_connections (${list}). `);
  }
}

async function dumpForDown(db, backupDir) {
  const have = await present(db);
  const read = async (name, query) => (have.has(name) ? (await db.execute(query)).rows : []);
  const dump = {
    migration: "0069",
    integrationConnections: await read(
      "integration_connections",
      sql`select t.slug as tenant_slug, to_jsonb(c) - 'secret_ciphertext' as row
          from integration_connections c join tenants t on t.id = c.tenant_id order by c.id`
    ),
    externalIds: await read(
      "external_ids",
      sql`select t.slug as tenant_slug, to_jsonb(e) as row
          from external_ids e join tenants t on t.id = e.tenant_id order by e.id`
    ),
    campusRooms: await read(
      "campus_rooms",
      sql`select t.slug as tenant_slug, to_jsonb(r) as row
          from campus_rooms r join tenants t on t.id = r.tenant_id order by r.id`
    ),
    integrationRuns: await read(
      "integration_runs",
      sql`select t.slug as tenant_slug, to_jsonb(r) - 'preview' as row
          from integration_runs r join tenants t on t.id = r.tenant_id order by r.id desc limit 1000`
    ),
  };
  const counts = Object.fromEntries(
    Object.entries(dump)
      .filter(([k]) => k !== "migration")
      .map(([k, v]) => [k, v.length])
  );
  console.log(`${TAG} down: row counts`, counts);
  if (Object.values(counts).every((n) => n === 0)) {
    console.log(`${TAG} down: nothing to back up — no backup file`);
    return;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify(dump, null, 2));
  console.log(`${TAG} down: backup written:`, path);
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");
  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresIntegrationTables(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares an integration table. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }
  await refuseForeignReferences(db);
  await dumpForDown(db, backupDir);
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists campus_rooms, external_ids, integration_runs, integration_connections`),
  ]);
  console.log(`${TAG} down: dropped the four tables (if they existed)`);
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
