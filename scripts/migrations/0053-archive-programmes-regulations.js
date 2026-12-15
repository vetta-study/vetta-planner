#!/usr/bin/env node
// Course-data archive A1, tables only: `programmes` and `regulations`
// (docs/plans/2026-10-04-course-archive-spec.md §5.1, plan §6.1a rows
// Programme / Regulation, amendments D6 open windows, D8 legacyTrackCode in
// rules, D9 status values + timestamps, D10 rules stay {} until A2).
//
// DDL ONLY. The one-programme-one-regulation-per-tenant rows are NOT written
// here: §5.1 puts them in `<n>-archive-backfill-cohorts.js` (0055), together
// with the membership updates that need 0054's columns. After this migration
// both tables exist and are empty.
//
// INERT: nothing reads or writes these tables until db/schema.js declares them
// (a later PR, after this ran on production and `node scripts/schema-drift.mjs`
// exits 0). drizzle never sees an undeclared table and schema-drift lists
// undeclared tables as informational only, so running this early is inert.
//
// TENANT SCOPING: both tables carry tenant_id -> tenants(id) ON DELETE CASCADE.
// regulations references programmes through the composite (programme_id,
// tenant_id) FK, so a regulation can never point at another tenant's
// programme. The unique (id, tenant_id) and (id, programme_id, tenant_id)
// indexes are the targets of later composite FKs (memberships 0054,
// regulation_courses A2). No tenant data is written by the up-step.
//
// updated_at has a default only — no trigger (the spec's DDL has none).
// Writers arrive in 0055/A2 and must set it themselves.
//
// Overlapping validity windows inside one programme are NOT DB-enforced;
// scripts/archive-check.mjs (§7) reports them.
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0041, 0042). Every statement is
// if-not-exists, so a second run is a no-op. The batch opens with
// `set local lock_timeout = '5s'`: the FKs to tenants take a brief lock there,
// and failing fast beats queueing every tenant read behind a long transaction.
//
// DOWN-STEP (--down):
//   1. prints current_database();
//   2. REFUSES while db/schema.js (read from disk) still declares programmes or
//      regulations — dropping a declared table 500s whatever reads it. Revert
//      the declaring commit and deploy first;
//   3. REFUSES while any foreign key from another table references them
//      (memberships 0054, regulation_courses / tracks.programme_id A2): run
//      those migrations' --down first;
//   4. dumps every row (keyed by tenant slug and programme slug; ids differ
//      between databases) to
//      scripts/migrations/backups/<ISO>-0053-archive-programmes-regulations.json
//      (skipped when both tables are empty or absent);
//   5. drops both tables (indexes and constraints go with them);
//   6. runs the validation query again (expect nothing).
// Vercel rollback reverts code, not schema. The guard reads db/schema.js
// relative to the working directory, so run --down from an up-to-date main
// checkout (the code production runs).
//
// RESTORE (--restore <backup.json>, after a re-up): re-inserts programmes by
// (tenant slug, slug) and regulations by (tenant slug, programme slug, code),
// on conflict do nothing. Ids are NEW: anything that stored the old ids
// (memberships, 0054) must map through slug/code, never through the dumped id.
// Tenants that no longer exist are listed and skipped, never guessed.
//
// Usage (up):      node scripts/migrations/0053-archive-programmes-regulations.js
// Usage (down):    node scripts/migrations/0053-archive-programmes-regulations.js --down
// Usage (restore): node scripts/migrations/0053-archive-programmes-regulations.js --restore scripts/migrations/backups/<file>.json

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0053]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0053-archive-programmes-regulations.json";
const SCHEMA_PATH = resolve("db/schema.js");

export const NAMED_CONSTRAINTS = [
  "programmes_slug_check",
  "programmes_status_check",
  "regulations_from_pair",
  "regulations_programme_fk",
  "regulations_rules_object",
  "regulations_slot_range",
  "regulations_source_https",
  "regulations_status_check",
  "regulations_to_pair",
  "regulations_window",
];

export const INDEXES = [
  "programmes_id_tenant_idx",
  "programmes_tenant_slug_idx",
  "regulations_id_programme_tenant_idx",
  "regulations_id_tenant_idx",
  "regulations_programme_code_idx",
  "regulations_tenant_idx",
];

// 2 tables; 10 + 14 columns; the 10 named constraints; 3 FKs (two to tenants
// with cascade, one composite to programmes with cascade); the 6 indexes above.
export const EXPECTED = { tables: 2, columns: 24, constraints: 10, foreignKeys: 3, indexes: 6 };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

async function existingTables(db) {
  const rows = await db.execute(sql`
    select to_regclass('public.programmes') as programmes, to_regclass('public.regulations') as regulations
  `);
  const row = rows.rows[0] ?? {};
  return { programmes: row.programmes != null, regulations: row.regulations != null };
}

async function validation(db, tag, expectation) {
  const tables = await existingTables(db);
  const columns = await db.execute(sql`
    select table_name, column_name, data_type, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name in ('programmes', 'regulations')
    order by table_name, ordinal_position
  `);
  const constraints = await db.execute(sql`
    select conname from pg_constraint
    where conname in (select jsonb_array_elements_text(${JSON.stringify(NAMED_CONSTRAINTS)}::jsonb))
    order by 1
  `);
  // conrelid::regclass::text is only evaluated on rows that exist, so this is
  // safe while the tables are absent. confdeltype 'c' = ON DELETE CASCADE.
  const foreignKeys = await db.execute(sql`
    select conrelid::regclass::text as table_name, confrelid::regclass::text as references_table,
           conname, confdeltype
    from pg_constraint
    where contype = 'f' and conrelid::regclass::text in ('programmes', 'regulations')
    order by 1, 3
  `);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes
    where schemaname = 'public'
      and indexname in (select jsonb_array_elements_text(${JSON.stringify(INDEXES)}::jsonb))
    order by 1
  `);
  const rowCounts = await rowCountsPerTenant(db, tables);
  const result = {
    tables,
    columns: columns.rows,
    constraints: constraints.rows,
    foreignKeys: foreignKeys.rows,
    indexes: indexes.rows,
    rowCounts,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return {
    tables: Object.values(tables).filter(Boolean).length,
    columns: result.columns.length,
    constraints: result.constraints.length,
    // Only cascading FKs count: a NO ACTION FK here would block the tenant
    // purge in scripts/offboard-tenant.mjs.
    foreignKeys: result.foreignKeys.filter((r) => r.confdeltype === "c").length,
    indexes: result.indexes.length,
  };
}

async function rowCountsPerTenant(db, tables) {
  if (!tables.programmes || !tables.regulations) return [];
  const rows = await db.execute(sql`
    select t.slug as tenant,
           (select count(*) from programmes p where p.tenant_id = t.id)::int as programmes,
           (select count(*) from regulations r where r.tenant_id = t.id)::int as regulations
    from tenants t
    order by t.slug
  `);
  return rows.rows;
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`
      create table if not exists programmes (
        id         serial primary key,
        tenant_id  integer not null references tenants(id) on delete cascade,
        slug       varchar(48) not null,
        name       text not null,
        i18n       jsonb,
        degree     varchar(16),
        ects_total real,
        status     varchar(12) not null default 'active',
        created_at timestamp not null default now(),
        updated_at timestamp not null default now(),
        constraint programmes_status_check check (status in ('draft','active','retired')),
        constraint programmes_slug_check check (slug ~ '^[a-z0-9][a-z0-9-]{0,47}$')
      )
    `),
    db.execute(sql`create unique index if not exists programmes_tenant_slug_idx on programmes (tenant_id, slug)`),
    // Target of the composite FKs (regulations here, memberships in 0054).
    db.execute(sql`create unique index if not exists programmes_id_tenant_idx on programmes (id, tenant_id)`),
    db.execute(sql`
      create table if not exists regulations (
        id              serial primary key,
        tenant_id       integer not null references tenants(id) on delete cascade,
        programme_id    integer not null,
        code            varchar(48) not null,
        valid_from_year smallint,
        valid_from_slot smallint,
        valid_to_year   smallint,
        valid_to_slot   smallint,
        rules           jsonb not null default '{}'::jsonb,
        source_url      text,
        verified_at     timestamp,
        status          varchar(12) not null default 'active',
        created_at      timestamp not null default now(),
        updated_at      timestamp not null default now(),
        constraint regulations_programme_fk foreign key (programme_id, tenant_id)
          references programmes (id, tenant_id) on delete cascade,
        constraint regulations_status_check check (status in ('draft','active','retired')),
        constraint regulations_from_pair check ((valid_from_year is null) = (valid_from_slot is null)),
        constraint regulations_to_pair   check ((valid_to_year   is null) = (valid_to_slot   is null)),
        constraint regulations_slot_range check (coalesce(valid_from_slot,1) between 1 and 12
                                             and coalesce(valid_to_slot,1)   between 1 and 12),
        constraint regulations_window check (valid_from_year is null or valid_to_year is null
             or (valid_from_year, valid_from_slot) <= (valid_to_year, valid_to_slot)),
        constraint regulations_rules_object check (jsonb_typeof(rules) = 'object'),
        constraint regulations_source_https check (source_url is null or source_url like 'https://%')
      )
    `),
    db.execute(
      sql`create unique index if not exists regulations_programme_code_idx on regulations (programme_id, code)`
    ),
    db.execute(sql`create unique index if not exists regulations_id_tenant_idx on regulations (id, tenant_id)`),
    db.execute(sql`
      create unique index if not exists regulations_id_programme_tenant_idx
      on regulations (id, programme_id, tenant_id)
    `),
    db.execute(sql`create index if not exists regulations_tenant_idx on regulations (tenant_id)`),
  ]);
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// Names still declared in db/schema.js, or [] when the down may run.
export function declaredArchiveTables(schemaSource) {
  const found = [];
  for (const [table, ident] of [
    ["programmes", "programmes"],
    ["regulations", "regulations"],
  ]) {
    const byTable = new RegExp(`pgTable\\(\\s*["']${table}["']`).test(schemaSource);
    const byIdent = new RegExp(`export\\s+const\\s+${ident}\\b`).test(schemaSource);
    if (byTable || byIdent) found.push(table);
  }
  return found;
}

// Foreign keys from any OTHER table into programmes/regulations.
async function externalReferences(db, tables) {
  if (!tables.programmes && !tables.regulations) return [];
  const rows = await db.execute(sql`
    select conrelid::regclass::text as referencing_table, confrelid::regclass::text as referenced_table, conname
    from pg_constraint
    where contype = 'f'
      and confrelid::regclass::text in ('programmes', 'regulations')
      and conrelid::regclass::text not in ('programmes', 'regulations')
    order by 1, 3
  `);
  return rows.rows;
}

async function dumpForDown(db, tables, backupDir) {
  const programmes = tables.programmes
    ? (
        await db.execute(sql`
          select t.slug as tenant_slug, to_jsonb(p) - 'tenant_id' as row
          from programmes p join tenants t on t.id = p.tenant_id
          order by t.slug, p.slug
        `)
      ).rows.map((r) => ({ tenant_slug: r.tenant_slug, ...r.row }))
    : [];
  const regulations =
    tables.regulations && tables.programmes
      ? (
          await db.execute(sql`
            select t.slug as tenant_slug, p.slug as programme_slug, to_jsonb(r) - 'tenant_id' as row
            from regulations r
            join programmes p on p.id = r.programme_id and p.tenant_id = r.tenant_id
            join tenants t on t.id = r.tenant_id
            order by t.slug, p.slug, r.code
          `)
        ).rows.map((r) => ({ tenant_slug: r.tenant_slug, programme_slug: r.programme_slug, ...r.row }))
      : [];
  if (programmes.length === 0 && regulations.length === 0) {
    console.log(`${TAG} down: programmes and regulations are empty (or absent) — no backup file`);
    return null;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(path, JSON.stringify({ migration: "0053", programmes, regulations }, null, 2));
  console.log(
    `${TAG} down: backup written (${programmes.length} programmes, ${regulations.length} regulations):`,
    path
  );
  return path;
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");

  const declared = declaredArchiveTables(schemaSource ?? readFileSync(SCHEMA_PATH, "utf8"));
  if (declared.length > 0) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares ${declared.join(", ")}. ` +
        "Dropping a declared table 500s whatever reads it. Revert the declaring commit, deploy, then re-run --down."
    );
  }

  const tables = await existingTables(db);
  const refs = await externalReferences(db, tables);
  if (refs.length > 0) {
    throw new Error(
      `${TAG} down REFUSED: foreign keys still reference programmes/regulations ` +
        `(${refs.map((r) => `${r.referencing_table}.${r.conname} -> ${r.referenced_table}`).join(", ")}). ` +
        "Run the migrations that added them (memberships cohort columns, A2) with --down first."
    );
  }

  await dumpForDown(db, tables, backupDir);

  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop table if exists regulations, programmes`),
  ]);
  console.log(`${TAG} down: dropped regulations and programmes (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const PROGRAMME_FIELDS = ["slug", "name", "i18n", "degree", "ects_total", "status", "created_at", "updated_at"];
const REGULATION_FIELDS = [
  "code",
  "valid_from_year",
  "valid_from_slot",
  "valid_to_year",
  "valid_to_slot",
  "rules",
  "source_url",
  "verified_at",
  "status",
  "created_at",
  "updated_at",
];

function pick(row, fields) {
  const out = {};
  for (const f of fields) out[f] = row[f] ?? null;
  return out;
}

export async function restore(file, db = getDb()) {
  await printDatabase(db, " restore");
  if (!file || !existsSync(file)) throw new Error(`${TAG} restore: backup file not found: ${file}`);
  const tables = await existingTables(db);
  if (!tables.programmes || !tables.regulations) {
    throw new Error(`${TAG} restore: run the up-step first — programmes / regulations are missing`);
  }
  const dump = JSON.parse(readFileSync(file, "utf8"));
  const programmes = Array.isArray(dump.programmes) ? dump.programmes : [];
  const regulations = Array.isArray(dump.regulations) ? dump.regulations : [];

  // Tenant ids can differ between databases; the slug is the stable key.
  const slugs = [...new Set([...programmes, ...regulations].map((r) => r.tenant_slug))];
  const tenantRows = slugs.length
    ? (
        await db.execute(sql`
          select id, slug from tenants
          where slug in (select jsonb_array_elements_text(${JSON.stringify(slugs)}::jsonb))
        `)
      ).rows
    : [];
  const tenantIdBySlug = new Map(tenantRows.map((r) => [r.slug, r.id]));
  const skipped = slugs.filter((s) => !tenantIdBySlug.has(s));

  const programmePayload = programmes
    .filter((p) => tenantIdBySlug.has(p.tenant_slug))
    .map((p) => ({ tenant_id: tenantIdBySlug.get(p.tenant_slug), ...pick(p, PROGRAMME_FIELDS) }));
  const regulationPayload = regulations
    .filter((r) => tenantIdBySlug.has(r.tenant_slug))
    .map((r) => ({
      tenant_id: tenantIdBySlug.get(r.tenant_slug),
      programme_slug: r.programme_slug,
      ...pick(r, REGULATION_FIELDS),
    }));

  // One batch: the regulations insert sees the programmes inserted just before
  // it and resolves programme_id by (tenant_id, slug) — never by a dumped id.
  await db.batch([
    db.execute(sql`
      insert into programmes (tenant_id, slug, name, i18n, degree, ects_total, status, created_at, updated_at)
      select x.tenant_id, x.slug, x.name, x.i18n, x.degree, x.ects_total,
             coalesce(x.status, 'active'), coalesce(x.created_at, now()), coalesce(x.updated_at, now())
      from jsonb_populate_recordset(null::programmes, ${JSON.stringify(programmePayload)}::jsonb) x
      on conflict (tenant_id, slug) do nothing
    `),
    db.execute(sql`
      insert into regulations (tenant_id, programme_id, code, valid_from_year, valid_from_slot,
                               valid_to_year, valid_to_slot, rules, source_url, verified_at, status,
                               created_at, updated_at)
      select p.tenant_id, p.id, x.code, x.valid_from_year, x.valid_from_slot, x.valid_to_year, x.valid_to_slot,
             coalesce(x.rules, '{}'::jsonb), x.source_url, x.verified_at, coalesce(x.status, 'active'),
             coalesce(x.created_at, now()), coalesce(x.updated_at, now())
      from jsonb_array_elements(${JSON.stringify(regulationPayload)}::jsonb) e
      cross join lateral jsonb_populate_record(null::regulations, e) x
      join programmes p on p.tenant_id = x.tenant_id and p.slug = e->>'programme_slug'
      on conflict (programme_id, code) do nothing
    `),
  ]);
  console.log(
    `${TAG} restore: ${programmePayload.length} programmes and ${regulationPayload.length} regulations offered ` +
      `(existing rows kept); tenants no longer present, skipped: ${skipped.join(", ") || "none"}`
  );
  console.log(`${TAG} restore: post-restore validation query result:`, await rowCountsPerTenant(db, tables));
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argv = process.argv;
  const restoreAt = argv.indexOf("--restore");
  const run = restoreAt !== -1 ? restore(argv[restoreAt + 1]) : argv.includes("--down") ? down() : up();
  run
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
