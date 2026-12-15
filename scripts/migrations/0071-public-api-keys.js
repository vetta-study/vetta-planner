#!/usr/bin/env node
// Public API keys (docs/integrations/03-spec.md §I4.2).
//
//   api_keys             one tenant API key: public lookup prefix + sha256 of the
//                        whole key (the key itself is shown once, never stored),
//                        scopes, per-minute rate, daily cap, expiry, revocation
//   api_key_usage_daily  per key per UTC day: requests served and denied; the
//                        composite FK (key_id, tenant_id) makes a usage row of
//                        another tenant's key unrepresentable
//
// No existing table is altered, so no hot table gets an unpushed column.
// Run on production and confirm `node scripts/schema-drift.mjs` exits 0 BEFORE
// the commit that declares these tables in db/schema.js is deployed.
//
// TRANSACTION: db.batch() is one BEGIN/COMMIT on Neon's HTTP endpoint (0047
// precedent), opened with `set local lock_timeout = '5s'` (the FK to tenants
// takes a brief lock). Every statement is if-not-exists: a second run is a no-op.
//
// DOWN-STEP (--down):
//   1. prints current_database() and the row count of each table;
//   2. REFUSES while db/schema.js (read from disk) declares either table —
//      revert the declaring commit and deploy first;
//   3. REFUSES while api_keys has a live key (not revoked, not expired), unless
//      --confirm-revoke-keys is passed: dropping the table revokes every issued
//      key at once, and the universities using them lose the API without
//      notice. The drop's transaction locks both tables and re-checks;
//   4. dumps api_keys WITHOUT key_hash (a restored key cannot authenticate: every
//      key must be re-issued) and api_key_usage_daily, to
//      scripts/migrations/backups/<ISO>-0071-public-api-keys.json;
//   5. drops both tables (every issued key stops working at once);
//   6. post-check: both to_regclass are null.
// Vercel rollback reverts code, not schema.
//
// Usage (up):   node scripts/migrations/0071-public-api-keys.js
// Usage (down): node scripts/migrations/0071-public-api-keys.js --down [--confirm-revoke-keys]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0071]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0071-public-api-keys.json";
const SCHEMA_PATH = resolve("db/schema.js");
const TABLES = ["api_keys", "api_key_usage_daily"];

const CONSTRAINTS = [
  "api_keys_prefix_unique",
  "api_keys_hash_unique",
  "api_keys_prefix_check",
  "api_keys_hash_check",
  "api_keys_label_check",
  "api_keys_scopes_check",
  "api_keys_rate_check",
  "api_keys_id_tenant_unique",
  "api_key_usage_daily_pkey",
  "api_key_usage_daily_key_fk",
  "api_key_usage_daily_counts_check",
];
const INDEXES = ["api_keys_tenant_idx", "api_key_usage_daily_tenant_day_idx"];

export const EXPECTED = { tables: 2, columns: 18, constraints: CONSTRAINTS.length, indexes: INDEXES.length };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

const KEYS_DDL = sql`
  create table if not exists api_keys (
    id           serial       primary key,
    tenant_id    integer      not null references tenants(id) on delete cascade,
    key_prefix   varchar(24)  not null,
    key_hash     varchar(64)  not null,
    label        text         not null,
    scopes       jsonb        not null default '[]'::jsonb,
    rate_per_min integer      not null default 60,
    daily_cap    integer      not null default 10000,
    created_by   varchar(64)  not null,
    created_at   timestamptz  not null default now(),
    last_used_at timestamptz,
    expires_at   timestamptz,
    revoked_at   timestamptz,
    constraint api_keys_prefix_unique unique (key_prefix),
    constraint api_keys_hash_unique   unique (key_hash),
    constraint api_keys_prefix_check  check (key_prefix ~ '^vk_(live|test)_[a-z2-7]{10}$'),
    constraint api_keys_hash_check    check (key_hash ~ '^[0-9a-f]{64}$'),
    constraint api_keys_label_check   check (char_length(label) between 1 and 80),
    constraint api_keys_scopes_check  check (jsonb_typeof(scopes) = 'array' and scopes <@
      '["catalogue:read","timetable:read","rooms:read","scheduling:read"]'::jsonb),
    constraint api_keys_rate_check    check (rate_per_min between 1 and 600 and daily_cap between 1 and 200000),
    constraint api_keys_id_tenant_unique unique (id, tenant_id)
  )
`;

const USAGE_DDL = sql`
  create table if not exists api_key_usage_daily (
    key_id    integer not null,
    tenant_id integer not null,
    day       date    not null,
    requests  integer not null default 0,
    denied    integer not null default 0,
    constraint api_key_usage_daily_pkey primary key (key_id, day),
    constraint api_key_usage_daily_key_fk foreign key (key_id, tenant_id)
      references api_keys (id, tenant_id) on delete cascade,
    constraint api_key_usage_daily_counts_check check (requests >= 0 and denied >= 0)
  )
`;

/** The up statements, in order (exported for the shape test). */
export function upStatements(db) {
  return [
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(KEYS_DDL),
    db.execute(sql`create index if not exists api_keys_tenant_idx on api_keys (tenant_id)`),
    db.execute(USAGE_DDL),
    db.execute(
      sql`create index if not exists api_key_usage_daily_tenant_day_idx on api_key_usage_daily (tenant_id, day)`
    ),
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

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch(upStatements(db));
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// True while db/schema.js still declares one of the tables, so the down may not run.
export function declaresApiKeyTables(schemaSource) {
  return TABLES.some((t) => new RegExp(`pgTable\\(\\s*["']${t}["']`).test(schemaSource));
}

/** A dumped api_keys row (to_jsonb) that still authenticates: not revoked, not expired. */
const isLiveKey = (row, now = Date.now()) => !row?.revoked_at && (!row?.expires_at || Date.parse(row.expires_at) > now);

async function readDump(db) {
  const have = await present(db);
  const read = async (name, query) => (have.has(name) ? (await db.execute(query)).rows : []);
  return {
    migration: "0071",
    note: "key_hash is not backed up: restored keys cannot authenticate and must be re-issued",
    apiKeys: await read(
      "api_keys",
      sql`select t.slug as tenant_slug, to_jsonb(k) - 'key_hash' as row
          from api_keys k join tenants t on t.id = k.tenant_id order by k.id`
    ),
    apiKeyUsageDaily: await read(
      "api_key_usage_daily",
      sql`select t.slug as tenant_slug, to_jsonb(u) as row
          from api_key_usage_daily u join tenants t on t.id = u.tenant_id order by u.key_id, u.day`
    ),
  };
}

function writeBackup(dump, backupDir) {
  if (!dump.apiKeys.length && !dump.apiKeyUsageDaily.length) {
    console.log(`${TAG} down: nothing to back up — no backup file`);
    return;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify(dump, null, 2));
  console.log(`${TAG} down: backup written:`, path);
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR, confirmRevokeKeys = false } = {}) {
  await printDatabase(db, " down");
  const source = schemaSource ?? readFileSync(SCHEMA_PATH, "utf8");
  if (declaresApiKeyTables(source)) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares an api key table. ` +
        "Revert the declaring commit, deploy, then re-run --down."
    );
  }
  const dump = await readDump(db);
  console.log(`${TAG} down: row counts`, {
    apiKeys: dump.apiKeys.length,
    apiKeyUsageDaily: dump.apiKeyUsageDaily.length,
  });
  const live = dump.apiKeys.filter((k) => isLiveKey(k.row)).length;
  if (live && !confirmRevokeKeys) {
    throw new Error(
      `${TAG} down REFUSED: api_keys holds ${live} live key(s); dropping it revokes every one at once. ` +
        "Tell the universities using them, then pass --confirm-revoke-keys."
    );
  }
  writeBackup(dump, backupDir);
  const tables = await present(db);
  const both = tables.has("api_keys") && tables.has("api_key_usage_daily");
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    // No key can be issued between the check above and the drop: lock, then
    // re-check inside the same transaction (division by zero aborts it).
    ...(both ? [db.execute(sql`lock table api_keys, api_key_usage_daily in access exclusive mode`)] : []),
    ...(both && !confirmRevokeKeys
      ? [
          db.execute(
            sql`select 1 / (case when exists (select 1 from api_keys where revoked_at is null and (expires_at is null or expires_at > now())) then 0 else 1 end) as no_live_key`
          ),
        ]
      : []),
    db.execute(sql`drop table if exists api_key_usage_daily, api_keys`),
  ]);
  console.log(`${TAG} down: dropped both tables (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  (process.argv.includes("--down")
    ? down(undefined, { confirmRevokeKeys: process.argv.includes("--confirm-revoke-keys") })
    : up()
  )
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
