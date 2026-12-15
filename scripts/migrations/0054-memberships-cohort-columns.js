#!/usr/bin/env node
// Course-data archive A1, the memberships part: the student's cohort ("annata")
// columns (docs/plans/2026-10-04-course-archive-spec.md §5.1, plan §6.1a row
// "Student's cohort", amendments D2 intake_source and D13 programme_id as the
// scope of admin/staff rows).
//
//   programme_id   integer   -> programmes (id, tenant_id), NO ACTION
//   regulation_id  integer   -> regulations (id, programme_id, tenant_id), NO ACTION
//   intake_year    smallint  first term of study = (intake_year, intake_slot);
//   intake_slot    smallint  NOT the existing memberships.intake (autumn/spring)
//   intake_source  varchar(16) who set the start term: student | admin | sso |
//                  cohort_code | anchor ('sso' is reserved — login v1 writes none)
//
// DDL ONLY. The values come from 0055 (archive-backfill-cohorts). After this
// migration every row holds NULL in all five columns.
//
// NEEDS H1.3 LIVE. drizzle only names DECLARED columns, so adding these columns
// to the database changes no query. They are NOT declared in db/schema.js by
// the PR that adds this file: the spec (§5) declares them in a later PR, after
// this ran on production and `node scripts/schema-drift.mjs` exits 0, and the
// H1.3 guard (api/_lib/explicitColumns.test.js) keeps them out of
// MEMBERSHIP_COLUMNS even then. H1.3 protects SELECT/RETURNING only; a drizzle
// INSERT still names every declared column (H1 spec §7.1), which is why the
// declaration must never come before this migration. There is deliberately no
// grep for bare reads here — that is the H1.3 guard's job. The up-step prints
// the H1.3 commit production must be at or after, for the operator to confirm.
//
// TENANT SCOPING: both foreign keys are composite and include tenant_id, so a
// membership can only point at its own tenant's programme, and only at a
// regulation of that programme. A plain FK is MATCH SIMPLE, which skips the
// check when any referencing column is NULL — so `regulation_id` with a NULL
// `programme_id` would slip through; memberships_regulation_needs_programme
// closes that hole. NO ACTION (never RESTRICT): it is checked at statement end,
// so a tenant delete (scripts/offboard-tenant.mjs) still cascades through
// memberships and programmes in one statement. No row is written.
//
// LOCKING: ADD COLUMN takes ACCESS EXCLUSIVE on memberships and holds it to
// commit (metadata-only, no rewrite: no default); the FK validations scan the
// table once (every value NULL, so it is quick). Sign-ins queue behind it
// for that moment. The batch opens with
// `set local lock_timeout = '5s'` so a busy table fails the migration fast
// instead of queueing every sign-in behind it.
//
// TRANSACTION: db.batch() wraps the array in one BEGIN/COMMIT on Neon's HTTP
// transaction endpoint (precedent: 0041, 0042). Statements are `if not exists`
// or `drop constraint if exists` + `add`, so a second run is a no-op apart from
// re-validating the constraints.
//
// DOWN-STEP (--down):
//   1. prints current_database();
//   2. REFUSES while db/schema.js (read from disk) declares any of the five
//      columns on memberships — every drizzle INSERT into memberships would
//      name a dropped column. Revert the declaring commit and deploy first;
//   3. dumps every membership with a non-null value in any of the five columns
//      to scripts/migrations/backups/<ISO>-0054-memberships-cohort-columns.json,
//      keyed by user id + tenant slug, with the programme slug and regulation
//      code beside the ids (ids differ after 0053 is re-run); no file when
//      every value is NULL;
//   4. drops the index, the five constraints and the five columns in one batch;
//   5. runs the validation query again (expect nothing).
// Vercel rollback reverts code, not schema. The guard reads db/schema.js
// relative to the working directory, so run --down from an up-to-date main
// checkout (the code production runs).
//
// RESTORE (--restore <backup.json>, after a re-up): writes the dumped values
// back by (user id, tenant slug), resolving programme by slug and regulation by
// code — never by a dumped id — and only into memberships whose five columns
// are all still NULL. Memberships, tenants, programmes or regulations that no
// longer exist are counted and skipped, never guessed.
//
// Usage (up):      node scripts/migrations/0054-memberships-cohort-columns.js
// Usage (down):    node scripts/migrations/0054-memberships-cohort-columns.js --down
// Usage (restore): node scripts/migrations/0054-memberships-cohort-columns.js --restore scripts/migrations/backups/<file>.json

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0054]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0054-memberships-cohort-columns.json";
const SCHEMA_PATH = resolve("db/schema.js");
// The file whose arrival marks H1.3 on main: it lands with (after) the explicit
// column maps it guards.
const H1_3_MARKER = "api/_lib/explicitColumns.test.js";

export const COLUMNS = ["programme_id", "regulation_id", "intake_year", "intake_slot", "intake_source"];

export const NAMED_CONSTRAINTS = [
  "memberships_intake_source_check",
  "memberships_intake_term_check",
  "memberships_programme_fk",
  "memberships_regulation_fk",
  "memberships_regulation_needs_programme",
];

export const INDEX = "memberships_tenant_programme_idx";

// 5 columns; 5 named constraints (spec §5.1's post-check text says "four", its
// DDL names five — all five are checked); 2 foreign keys, both NO ACTION
// (confdeltype 'a'); 1 index.
export const EXPECTED = { columns: 5, constraints: 5, noActionForeignKeys: 2, indexes: 1 };

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

// The commit that added the H1.3 guard, from the operator's checkout. Printed,
// never enforced: only the operator can compare it with the deployed sha.
export function h13Commit(run = execFileSync) {
  try {
    const out = run("git", ["log", "--diff-filter=A", "--format=%h %s", "-1", "--", H1_3_MARKER], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function printH13Reminder() {
  const commit = h13Commit();
  console.log(
    `${TAG} PRECONDITION (operator confirms): production must be at or after the H1.3 commit ` +
      `${commit ? `"${commit}"` : `that added ${H1_3_MARKER} (not found in this checkout — do not run until it is on main)`}` +
      ` — check the deployed sha on the Vercel production deployment.`
  );
}

async function archiveTablesExist(db) {
  const rows = await db.execute(sql`
    select to_regclass('public.programmes') as programmes, to_regclass('public.regulations') as regulations
  `);
  const row = rows.rows[0] ?? {};
  return row.programmes != null && row.regulations != null;
}

async function existingColumns(db) {
  const rows = await db.execute(sql`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'memberships'
      and column_name in (select jsonb_array_elements_text(${JSON.stringify(COLUMNS)}::jsonb))
    order by 1
  `);
  return rows.rows.map((r) => r.column_name);
}

async function validation(db, tag, expectation) {
  const columns = await db.execute(sql`
    select column_name, data_type, character_maximum_length, is_nullable, column_default
    from information_schema.columns
    where table_schema = 'public' and table_name = 'memberships'
      and column_name in (select jsonb_array_elements_text(${JSON.stringify(COLUMNS)}::jsonb))
    order by ordinal_position
  `);
  const constraints = await db.execute(sql`
    select conname, contype, confdeltype, pg_get_constraintdef(oid) as definition
    from pg_constraint
    where conrelid = 'public.memberships'::regclass
      and conname in (select jsonb_array_elements_text(${JSON.stringify(NAMED_CONSTRAINTS)}::jsonb))
    order by conname
  `);
  const indexes = await db.execute(sql`
    select indexname, indexdef from pg_indexes where schemaname = 'public' and indexname = ${INDEX}
  `);
  const values = await db.execute(sql`
    select count(*)::int as memberships from memberships
  `);
  const result = {
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
    memberships: values.rows[0]?.memberships ?? null,
  };
  console.log(`${TAG}${tag} post-migration validation query result (${expectation}):`);
  console.log(JSON.stringify(result, null, 2));
  return {
    columns: result.columns.length,
    constraints: result.constraints.length,
    // Only NO ACTION FKs count: CASCADE or SET NULL here would let a programme
    // delete silently rewrite students' cohorts; RESTRICT would block the
    // one-statement tenant purge.
    noActionForeignKeys: result.constraints.filter((r) => r.contype === "f" && r.confdeltype === "a").length,
    indexes: result.indexes.length,
  };
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  printH13Reminder();
  if (!(await archiveTablesExist(db))) {
    throw new Error(
      `${TAG} REFUSED: programmes / regulations do not exist — run ` +
        "scripts/migrations/0053-archive-programmes-regulations.js first (the foreign keys point at them)."
    );
  }
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`alter table memberships add column if not exists programme_id integer`),
    db.execute(sql`alter table memberships add column if not exists regulation_id integer`),
    db.execute(sql`alter table memberships add column if not exists intake_year smallint`),
    db.execute(sql`alter table memberships add column if not exists intake_slot smallint`),
    db.execute(sql`alter table memberships add column if not exists intake_source varchar(16)`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_programme_fk`),
    db.execute(sql`
      alter table memberships add constraint memberships_programme_fk
        foreign key (programme_id, tenant_id) references programmes (id, tenant_id)
    `),
    db.execute(sql`alter table memberships drop constraint if exists memberships_regulation_fk`),
    db.execute(sql`
      alter table memberships add constraint memberships_regulation_fk
        foreign key (regulation_id, programme_id, tenant_id) references regulations (id, programme_id, tenant_id)
    `),
    db.execute(sql`alter table memberships drop constraint if exists memberships_regulation_needs_programme`),
    db.execute(sql`
      alter table memberships add constraint memberships_regulation_needs_programme
        check (regulation_id is null or programme_id is not null)
    `),
    db.execute(sql`alter table memberships drop constraint if exists memberships_intake_term_check`),
    db.execute(sql`
      alter table memberships add constraint memberships_intake_term_check
        check ((intake_year is null) = (intake_slot is null) and (intake_slot is null or intake_slot between 1 and 12))
    `),
    db.execute(sql`alter table memberships drop constraint if exists memberships_intake_source_check`),
    db.execute(sql`
      alter table memberships add constraint memberships_intake_source_check
        check (intake_source is null or intake_source in ('student','admin','sso','cohort_code','anchor'))
    `),
    db.execute(
      sql`create index if not exists memberships_tenant_programme_idx on memberships (tenant_id, programme_id)`
    ),
  ]);
  console.log(`${TAG} applied (or already present)`);
  const got = await validation(db, "", `expect ${JSON.stringify(EXPECTED)}`);
  if (JSON.stringify(got) !== JSON.stringify(EXPECTED)) {
    throw new Error(`${TAG} validation FAILED — expected ${JSON.stringify(EXPECTED)}, got ${JSON.stringify(got)}`);
  }
}

// The `pgTable("memberships", …)` call in db/schema.js. Throws when it cannot
// be found: the down guard must fail closed, never pass on a parse miss.
function membershipsBlock(schemaSource) {
  const m = /pgTable\(\s*["']memberships["']/.exec(schemaSource);
  if (!m) throw new Error(`${TAG} down REFUSED: cannot find pgTable("memberships") in db/schema.js`);
  let depth = 0;
  for (let i = m.index + m[0].indexOf("("); i < schemaSource.length; i++) {
    const ch = schemaSource[i];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return schemaSource.slice(m.index, i + 1);
  }
  return schemaSource.slice(m.index);
}

// SQL names of the cohort columns still declared on memberships, or [] when
// the down may run. Only the memberships table counts: A2 declares
// `tracks.programme_id`, which must not block this down.
export function declaredCohortColumns(schemaSource) {
  const block = membershipsBlock(schemaSource);
  return COLUMNS.filter((col) => new RegExp(`\\(\\s*["']${col}["']`).test(block));
}

async function dumpForDown(db, backupDir) {
  const rows = (
    await db.execute(sql`
      select m.user_id, t.slug as tenant_slug, m.tenant_id, m.role,
             m.programme_id, p.slug as programme_slug,
             m.regulation_id, r.code as regulation_code,
             m.intake_year, m.intake_slot, m.intake_source
      from memberships m
      join tenants t on t.id = m.tenant_id
      left join programmes p on p.id = m.programme_id and p.tenant_id = m.tenant_id
      left join regulations r on r.id = m.regulation_id and r.tenant_id = m.tenant_id
      where m.programme_id is not null or m.regulation_id is not null
         or m.intake_year is not null or m.intake_slot is not null or m.intake_source is not null
      order by t.slug, m.user_id
    `)
  ).rows;
  if (rows.length === 0) {
    console.log(`${TAG} down: every cohort value is NULL — no backup file`);
    return null;
  }
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  // User ids beside programme and start term: personal data, owner-only.
  writeFileSync(path, JSON.stringify({ migration: "0054", memberships: rows }, null, 2), { mode: 0o600 });
  console.log(`${TAG} down: backup written (${rows.length} memberships):`, path);
  return path;
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");

  const declared = declaredCohortColumns(schemaSource ?? readFileSync(SCHEMA_PATH, "utf8"));
  if (declared.length > 0) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares memberships.${declared.join(", memberships.")}. ` +
        "Every drizzle INSERT into memberships names declared columns. Revert the declaring commit, deploy, then re-run --down."
    );
  }

  const present = await existingColumns(db);
  if (present.length > 0) await dumpForDown(db, backupDir);

  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`drop index if exists memberships_tenant_programme_idx`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_intake_source_check`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_intake_term_check`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_regulation_needs_programme`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_regulation_fk`),
    db.execute(sql`alter table memberships drop constraint if exists memberships_programme_fk`),
    db.execute(sql`
      alter table memberships
        drop column if exists intake_source,
        drop column if exists intake_slot,
        drop column if exists intake_year,
        drop column if exists regulation_id,
        drop column if exists programme_id
    `),
  ]);
  console.log(`${TAG} down: dropped the cohort index, constraints and columns (if they existed)`);
  const got = await validation(db, " down", "should be empty");
  if (Object.values(got).some((n) => n > 0)) {
    throw new Error(`${TAG} down validation FAILED — objects remain: ${JSON.stringify(got)}`);
  }
}

const RESTORE_FIELDS = [
  "user_id",
  "tenant_slug",
  "programme_slug",
  "regulation_code",
  "intake_year",
  "intake_slot",
  "intake_source",
];

export async function restore(file, db = getDb()) {
  await printDatabase(db, " restore");
  if (!file || !existsSync(file)) throw new Error(`${TAG} restore: backup file not found: ${file}`);
  const present = await existingColumns(db);
  if (present.length !== COLUMNS.length) {
    throw new Error(`${TAG} restore: run the up-step first — memberships has only [${present.join(", ")}]`);
  }
  const dump = JSON.parse(readFileSync(file, "utf8"));
  const payload = (Array.isArray(dump.memberships) ? dump.memberships : []).map((row) => {
    const out = {};
    for (const f of RESTORE_FIELDS) out[f] = row[f] ?? null;
    return out;
  });

  // Tenant by slug, programme by (tenant, slug), regulation by (programme,
  // code): ids are never trusted across a down/up. A dumped programme or
  // regulation that no longer resolves leaves that row out entirely, so the
  // FKs and the needs-programme CHECK always hold. Only memberships with all
  // five columns NULL are written — a value set since the re-up wins.
  const [updated] = await db.batch([
    db.execute(sql`
      with x as (
        select e.*
        from jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) as e(
          user_id uuid, tenant_slug text, programme_slug text, regulation_code text,
          intake_year smallint, intake_slot smallint, intake_source text)
      ), resolved as (
        select x.user_id, t.id as tenant_id, p.id as programme_id, r.id as regulation_id,
               x.intake_year, x.intake_slot, x.intake_source
        from x
        join tenants t on t.slug = x.tenant_slug
        left join programmes p on p.tenant_id = t.id and p.slug = x.programme_slug
        left join regulations r on r.tenant_id = t.id and r.programme_id = p.id and r.code = x.regulation_code
        where (x.programme_slug is null or p.id is not null)
          and (x.regulation_code is null or r.id is not null)
      )
      update memberships m
      set programme_id = rs.programme_id, regulation_id = rs.regulation_id,
          intake_year = rs.intake_year, intake_slot = rs.intake_slot, intake_source = rs.intake_source
      from resolved rs
      where m.user_id = rs.user_id and m.tenant_id = rs.tenant_id
        and m.programme_id is null and m.regulation_id is null
        and m.intake_year is null and m.intake_slot is null and m.intake_source is null
      returning m.user_id, m.tenant_id
    `),
  ]);
  const restored = updated?.rows?.length ?? 0;
  console.log(
    `${TAG} restore: ${restored} of ${payload.length} memberships restored; ` +
      `${payload.length - restored} skipped (membership, tenant, programme or regulation gone, or a value already set)`
  );
  const check = await db.execute(sql`
    select t.slug as tenant, count(*) filter (where m.programme_id is not null)::int as programme_set,
           count(*) filter (where m.regulation_id is not null)::int as regulation_set,
           count(*) filter (where m.intake_year is not null)::int as intake_set
    from memberships m join tenants t on t.id = m.tenant_id
    group by t.slug order by t.slug
  `);
  console.log(`${TAG} restore: post-restore validation query result:`, check.rows);
  return restored;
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
