#!/usr/bin/env node
// Timetable archive links (docs/plans/2026-10-04-course-archive-spec.md §5.3
// "Timetable archive links", plan §6.1a "Timetable-link ownership"). The ONLY
// DDL for these columns and their backfill; timetable-next T5 adds no
// migration and only reads them.
//
//   timetable_terms.academic_term_id   -> academic_terms (id, tenant_id), NO ACTION;
//                                         unique where not null (one timetable per academic term)
//   timetable_sessions.offering_id     -> course_offerings (id, tenant_id),
//   timetable_exams.offering_id           ON DELETE SET NULL (offering_id)  [Postgres >= 15]
//
// All nullable, no default: metadata-only ADD COLUMN. timetable_trials gets none.
//
// ORDER: after 0060 (tables) and 0061 (academic terms + offerings for every
// timetabled (course, term)). Columns on timetable_* need H1.3 live (explicit
// column maps), and they are NOT declared in db/schema.js by this change
// ("migrate first, declare second"): run this on production and
// `node scripts/schema-drift.mjs` exit 0 before any PR declares them. The
// flag-gated writers (featureFlags.archiveOfferings, api/_lib/archive/
// timetableLinks.js) name these columns in raw SQL: flip the flag only after
// this ran.
//
// PRE-CHECKS (read-only, refuse before any write):
//   - Postgres >= 15 (column-list ON DELETE SET NULL; a plain SET NULL on the
//     composite FK would also null tenant_id, which is NOT NULL). Spec: paste
//     `select version()` from production into the A3 PR. No NO ACTION
//     fallback is built: with it, a course delete (which cascades to its
//     offerings) would fail on every linked session.
//   - orphans (backfill step 7): sessions/exams whose code resolves to no
//     course — listed; remove them first (H1.2 purge or /curriculum-data-fix);
//   - every timetable term has an academic term and every timetabled
//     (course, term) an offering — otherwise re-run 0061 (idempotent; rows
//     written with archiveOfferings off since its last run are what it adds).
//
// UP: one db.batch, lock_timeout 5s, current_database() printed first: the
// columns, FKs and indexes (if-not-exists / drop-if-exists + add), then the
// link backfill writing only NULL links (a re-run is a no-op), then an
// in-transaction assertion that rolls the whole batch back if any timetable
// row is left unlinked. Post-check printed per tenant (MUST be 0/0/0), plus the
// three columns and the three FKs with their confdeltype.
//
// DOWN (--down): refuses while db/schema.js still declares academicTermId on
// timetableTerms or offeringId on timetableSessions/timetableExams (undeclare
// first, drop second); dumps (table, id, link) for every non-NULL link to
// scripts/migrations/backups/<ISO>-0062-timetable-archive-links.json; drops
// the three columns (their FKs and indexes go with them). No --restore: a
// re-up recomputes every link from (year, slot) and (code, term).
//
// RELINK (--relink [--tenant <slug>]) — MANDATORY, right before flipping
// featureFlags.archiveOfferings on for a tenant (and again if the flag was
// ever turned off and timetable terms/rows were written meanwhile). While the
// flag is off the writers keep the links as they are, so a term whose
// academic_year / catalogue_slot changed keeps its old academic_term_id and
// its sessions/exams their old offering_id; the up only fills NULL links and
// cannot see that. --relink recomputes EVERY link of the tenant(s) with the
// writers' own statements (timetableLinkStatements(..., { allTerms: true }),
// api/_lib/archive/timetableLinks.js): find-or-create the academic terms and
// timetable offerings, clear and re-set every term link from its current
// (year, slot), every row link from its (live code, academic term), and demote
// timetable offerings left without rows (planned when the season pattern
// covers the slot, else removed). Refuses before any write unless the link
// columns exist and no orphan code exists. Per tenant one batch, lock_timeout
// 5s, an in-transaction guard that rolls the tenant back if any link is NULL
// or stale. Post-check: every tenant 0 unlinked, 0 stale. Idempotent: a second
// run changes nothing. No down of its own: the links are derived data, and a
// relink writes exactly the values (year, slot) and (code, term) define; the
// pre-relink links and the tenant's timetable-confirmed offerings (every column)
// are dumped to
// scripts/migrations/backups/<ISO>-0062-relink.json first (audit record, and
// the only copy of an offering it removes). To undo the columns: --down.
//
// Usage: node scripts/migrations/0062-timetable-archive-links.js [--down]
//        node scripts/migrations/0062-timetable-archive-links.js --relink [--tenant <slug>]
//        (or --tenant=<slug>; a --tenant without a slug, or any other argument,
//        refuses with exit 2 — it never means every tenant)

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import {
  currentAcademicTerm,
  liveCode,
  rowLinkTargets,
  timetableLinkStatements,
} from "../../api/_lib/archive/timetableLinks.js";
import { getDb } from "../../db/client.js";

const TAG = "[migration 0062]";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-0062-timetable-archive-links.json";
const RELINK_SUFFIX = "-0062-relink.json";
const SCHEMA_PATH = resolve("db/schema.js");
const MIN_SERVER_VERSION = 150000;

export const EXPECTED = { columns: 3, fks: 3, indexes: 3 };
const FK_ACTIONS = {
  timetable_terms_academic_term_fk: "a", // NO ACTION
  timetable_sessions_offering_fk: "n", // SET NULL (offering_id)
  timetable_exams_offering_fk: "n",
};

async function printDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
}

/** Read-only: everything that would stay unlinked, by tenant. */
export async function unresolvable(db) {
  const orphans = await db.execute(sql`
    select t.slug, x.kind, x.course_code, count(*)::int as rows
    from (
      select 'session' as kind, tenant_id, course_code from timetable_sessions
      union all
      select 'exam' as kind, tenant_id, course_code from timetable_exams
    ) x join tenants t on t.id = x.tenant_id
    where not exists (
      select 1 from courses c where c.tenant_id = x.tenant_id and c.code = ${liveCode(sql`x.tenant_id`, sql`x.course_code`)})
    group by t.slug, x.kind, x.course_code order by 1, 3, 2`);
  const termsWithoutAcademic = await db.execute(sql`
    select t.slug, tt.id, tt.academic_year, tt.catalogue_slot, tt.label
    from timetable_terms tt join tenants t on t.id = tt.tenant_id
    where not exists (select 1 from academic_terms at where at.tenant_id = tt.tenant_id
                      and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot)
    order by 1, 3, 4`);
  const pairsWithoutOffering = await db.execute(sql`
    select distinct t.slug, c.code, tt.academic_year, tt.catalogue_slot
    from (select tenant_id, term_id, course_code from timetable_sessions
          union select tenant_id, term_id, course_code from timetable_exams) x
    join tenants t on t.id = x.tenant_id
    join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = x.tenant_id
    join courses c on c.tenant_id = x.tenant_id and c.code = ${liveCode(sql`x.tenant_id`, sql`x.course_code`)}
    where not exists (
      select 1 from course_offerings o join academic_terms at on at.id = o.academic_term_id and at.tenant_id = o.tenant_id
      where o.tenant_id = x.tenant_id and o.course_id = c.id
        and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot)
    order by 1, 2, 3, 4`);
  return {
    orphans: orphans.rows,
    termsWithoutAcademic: termsWithoutAcademic.rows,
    pairsWithoutOffering: pairsWithoutOffering.rows,
  };
}

function linkRowsStatement(table) {
  const t = sql.raw(table);
  return sql`
    update ${t} x set offering_id = o.id
    from timetable_terms tt, courses c, course_offerings o
    where tt.id = x.term_id and tt.tenant_id = x.tenant_id
      and c.tenant_id = x.tenant_id and c.code = ${liveCode(sql`x.tenant_id`, sql`x.course_code`)}
      and o.tenant_id = x.tenant_id and o.course_id = c.id and o.academic_term_id = tt.academic_term_id
      and x.offering_id is null`;
}

/** The up batch, in order (exported for the SQL-shape test). */
export function upStatements(db) {
  return [
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`alter table timetable_terms    add column if not exists academic_term_id integer`),
    db.execute(sql`alter table timetable_sessions add column if not exists offering_id      integer`),
    db.execute(sql`alter table timetable_exams    add column if not exists offering_id      integer`),
    db.execute(sql`alter table timetable_terms drop constraint if exists timetable_terms_academic_term_fk`),
    db.execute(sql`
      alter table timetable_terms add constraint timetable_terms_academic_term_fk
        foreign key (academic_term_id, tenant_id) references academic_terms (id, tenant_id)`),
    db.execute(sql`
      create unique index if not exists timetable_terms_academic_term_idx
        on timetable_terms (academic_term_id) where academic_term_id is not null`),
    db.execute(sql`alter table timetable_sessions drop constraint if exists timetable_sessions_offering_fk`),
    db.execute(sql`
      alter table timetable_sessions add constraint timetable_sessions_offering_fk
        foreign key (offering_id, tenant_id) references course_offerings (id, tenant_id)
        on delete set null (offering_id)`),
    db.execute(sql`alter table timetable_exams drop constraint if exists timetable_exams_offering_fk`),
    db.execute(sql`
      alter table timetable_exams add constraint timetable_exams_offering_fk
        foreign key (offering_id, tenant_id) references course_offerings (id, tenant_id)
        on delete set null (offering_id)`),
    db.execute(sql`
      create index if not exists timetable_sessions_offering_idx
        on timetable_sessions (offering_id) where offering_id is not null`),
    db.execute(sql`
      create index if not exists timetable_exams_offering_idx
        on timetable_exams (offering_id) where offering_id is not null`),
    // link backfill — only NULL links are written, so a re-run is a no-op
    db.execute(sql`
      update timetable_terms tt set academic_term_id = at.id
      from academic_terms at
      where at.tenant_id = tt.tenant_id and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot
        and tt.academic_term_id is null`),
    db.execute(linkRowsStatement("timetable_sessions")),
    db.execute(linkRowsStatement("timetable_exams")),
    // in-transaction guard: any unlinked row rolls the whole batch back
    db.execute(sql`
      do $$ begin
        if exists (select 1 from timetable_terms where academic_term_id is null)
           or exists (select 1 from timetable_sessions where offering_id is null)
           or exists (select 1 from timetable_exams where offering_id is null) then
          raise exception 'migration 0062: unlinked timetable rows remain — rolled back (re-run 0061, remove orphans)';
        end if;
      end $$`),
  ];
}

async function postCheck(db, tag, { perTenant: withTenants = true } = {}) {
  const perTenant = withTenants
    ? await db.execute(sql`
    select t.slug,
      (select count(*)::int from timetable_terms    x where x.tenant_id = t.id and x.academic_term_id is null) as terms_unlinked,
      (select count(*)::int from timetable_sessions x where x.tenant_id = t.id and x.offering_id      is null) as sessions_unlinked,
      (select count(*)::int from timetable_exams    x where x.tenant_id = t.id and x.offering_id      is null) as exams_unlinked
    from tenants t order by t.slug`)
    : { rows: [] };
  const columns = await db.execute(sql`
    select table_name, column_name, data_type, is_nullable from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))
    order by 1`);
  const fks = await db.execute(sql`
    select conname, confdeltype, pg_get_constraintdef(oid) as def from pg_constraint
    where conname in ('timetable_terms_academic_term_fk', 'timetable_sessions_offering_fk', 'timetable_exams_offering_fk')
    order by 1`);
  const indexes = await db.execute(sql`
    select indexname from pg_indexes where schemaname = 'public'
      and indexname in ('timetable_terms_academic_term_idx', 'timetable_sessions_offering_idx', 'timetable_exams_offering_idx')
    order by 1`);
  const result = { perTenant: perTenant.rows, columns: columns.rows, fks: fks.rows, indexes: indexes.rows };
  console.log(`${TAG}${tag} post-migration validation query result:`);
  console.log(JSON.stringify(result, null, 2));
  return result;
}

export async function up(db = getDb()) {
  await printDatabase(db, "");
  const v = await db.execute(sql`select current_setting('server_version_num')::int as num, version() as version`);
  console.log(`${TAG} server:`, v.rows[0]?.version);
  if (Number(v.rows[0]?.num) < MIN_SERVER_VERSION) {
    throw new Error(`${TAG} REFUSED before any write: ON DELETE SET NULL (offering_id) needs Postgres >= 15`);
  }
  const reg = await db.execute(sql`
    select to_regclass('public.academic_terms') as at, to_regclass('public.course_offerings') as co`);
  if (reg.rows[0]?.at == null || reg.rows[0]?.co == null) {
    throw new Error(`${TAG} REFUSED before any write: run 0060 and 0061 first`);
  }
  const u = await unresolvable(db);
  if (u.orphans.length || u.termsWithoutAcademic.length || u.pairsWithoutOffering.length) {
    console.log(`${TAG} rows that would stay unlinked:`);
    console.log(JSON.stringify(u, null, 2));
    throw new Error(
      `${TAG} REFUSED before any write: ${u.orphans.length} orphan code(s) (remove them), ` +
        `${u.termsWithoutAcademic.length} term(s) without academic term and ${u.pairsWithoutOffering.length} ` +
        "timetabled (course, term) pair(s) without offering (re-run 0061)"
    );
  }

  await db.batch(upStatements(db));
  console.log(`${TAG} applied (or already present)`);
  const r = await postCheck(db, "");
  const unlinked = r.perTenant.filter((t) => t.terms_unlinked || t.sessions_unlinked || t.exams_unlinked);
  const fkOk = r.fks.length === EXPECTED.fks && r.fks.every((f) => FK_ACTIONS[f.conname] === f.confdeltype);
  if (r.columns.length !== EXPECTED.columns || !fkOk || r.indexes.length !== EXPECTED.indexes || unlinked.length) {
    throw new Error(`${TAG} validation FAILED — expected 0/0/0 for every tenant and ${JSON.stringify(EXPECTED)}`);
  }
}

// Pulls one pgTable(...) declaration's text out of db/schema.js.
function tableBlock(schemaSource, table) {
  const start = schemaSource.search(new RegExp(`pgTable\\(\\s*["']${table}["']`));
  if (start === -1) return "";
  const next = schemaSource.slice(start + 8).search(/pgTable\(/);
  return next === -1 ? schemaSource.slice(start) : schemaSource.slice(start, start + 8 + next);
}

/** The link columns db/schema.js still declares (the down refuses while any is). */
export function declaredLinkColumns(schemaSource) {
  const found = [];
  if (/academic_term_id|academicTermId/.test(tableBlock(schemaSource, "timetable_terms")))
    found.push("timetable_terms.academic_term_id");
  for (const table of ["timetable_sessions", "timetable_exams"]) {
    if (/offering_id|offeringId/.test(tableBlock(schemaSource, table))) found.push(`${table}.offering_id`);
  }
  return found;
}

export async function down(db = getDb(), { schemaSource, backupDir = BACKUP_DIR } = {}) {
  await printDatabase(db, " down");
  const declared = declaredLinkColumns(schemaSource ?? readFileSync(SCHEMA_PATH, "utf8"));
  if (declared.length) {
    throw new Error(
      `${TAG} down REFUSED: db/schema.js still declares ${declared.join(", ")}. ` +
        "Undeclare first (revert the declaring commit, deploy), drop second."
    );
  }
  const cols = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))`);
  const has = new Set(cols.rows.map((c) => `${c.table_name}.${c.column_name}`));
  const parts = [];
  if (has.has("timetable_terms.academic_term_id"))
    parts.push(
      sql`select 'timetable_terms' as tbl, id, academic_term_id as link from timetable_terms where academic_term_id is not null`
    );
  if (has.has("timetable_sessions.offering_id"))
    parts.push(
      sql`select 'timetable_sessions' as tbl, id, offering_id as link from timetable_sessions where offering_id is not null`
    );
  if (has.has("timetable_exams.offering_id"))
    parts.push(
      sql`select 'timetable_exams' as tbl, id, offering_id as link from timetable_exams where offering_id is not null`
    );
  const links = parts.length ? (await db.execute(sql.join(parts, sql` union all `))).rows : [];
  if (links.length) {
    if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
    const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
    writeFileSync(path, JSON.stringify({ migration: "0062", links }, null, 2));
    console.log(`${TAG} down: ${links.length} link(s) dumped to`, path);
  } else {
    console.log(`${TAG} down: no non-NULL links — no backup file`);
  }
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`alter table timetable_exams    drop column if exists offering_id`),
    db.execute(sql`alter table timetable_sessions drop column if exists offering_id`),
    db.execute(sql`alter table timetable_terms    drop column if exists academic_term_id`),
  ]);
  console.log(`${TAG} down: dropped the three link columns (if they existed)`);
  const r = await postCheck(db, " down", { perTenant: false });
  if (r.columns.length || r.fks.length || r.indexes.length) {
    throw new Error(`${TAG} down validation FAILED — objects remain`);
  }
}

// ── --relink ────────────────────────────────────────────────────────────────

async function linkColumnsPresent(db) {
  const cols = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))`);
  return cols.rows.length;
}

const idList = (ids) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `
  );

// The relink guard, inside the tenant's transaction. A DO block takes no bind
// parameters, so the tenant id goes in as a validated integer literal.
function relinkGuard(tenantId) {
  const id = sql.raw(String(tenantId));
  return sql`
    do $$ begin
      if exists (select 1 from timetable_terms tt where tt.tenant_id = ${id} and tt.academic_term_id is null)
         or exists (select 1 from timetable_sessions x where x.tenant_id = ${id} and x.offering_id is null)
         or exists (select 1 from timetable_exams x where x.tenant_id = ${id} and x.offering_id is null)
         or exists (select 1 from timetable_terms tt left join academic_terms at on ${currentAcademicTerm()}
                    where tt.tenant_id = ${id} and tt.academic_term_id is distinct from at.id)
         or exists (select 1 from ${rowLinkTargets("timetable_sessions", id)} and x.offering_id is distinct from o.id)
         or exists (select 1 from ${rowLinkTargets("timetable_exams", id)} and x.offering_id is distinct from o.id) then
        raise exception 'migration 0062 --relink: tenant % still has NULL or stale links — rolled back', ${id};
      end if;
    end $$`;
}

/** One tenant's relink batch, in order (exported for the SQL-shape test). */
export function relinkStatements(db, tenantId) {
  if (!Number.isInteger(tenantId)) throw new Error(`${TAG} relinkStatements: tenantId must be an integer`);
  return [
    db.execute(sql`set local lock_timeout = '5s'`),
    ...timetableLinkStatements(db, { tenantId, allTerms: true }),
    db.execute(relinkGuard(tenantId)),
  ];
}

async function linkHealth(db, ids) {
  const r = await db.execute(sql`
    select t.slug,
      (select count(*)::int from timetable_terms    x where x.tenant_id = t.id and x.academic_term_id is null) as terms_unlinked,
      (select count(*)::int from timetable_sessions x where x.tenant_id = t.id and x.offering_id      is null) as sessions_unlinked,
      (select count(*)::int from timetable_exams    x where x.tenant_id = t.id and x.offering_id      is null) as exams_unlinked,
      (select count(*)::int from timetable_terms tt
         left join academic_terms at on ${currentAcademicTerm()}
        where tt.tenant_id = t.id and tt.academic_term_id is not null and tt.academic_term_id is distinct from at.id) as terms_stale,
      (select count(*)::int from ${rowLinkTargets("timetable_sessions", sql`t.id`)}
          and x.offering_id is not null and x.offering_id is distinct from o.id) as sessions_stale,
      (select count(*)::int from ${rowLinkTargets("timetable_exams", sql`t.id`)}
          and x.offering_id is not null and x.offering_id is distinct from o.id) as exams_stale
    from tenants t where t.id in (${idList(ids)}) order by t.slug`);
  return r.rows;
}

const HEALTH_KEYS = [
  "terms_unlinked",
  "sessions_unlinked",
  "exams_unlinked",
  "terms_stale",
  "sessions_stale",
  "exams_stale",
];

export async function relink(db = getDb(), { slug = null, backupDir = BACKUP_DIR } = {}) {
  const database = (await db.execute(sql`select current_database()`)).rows[0];
  console.log(`${TAG} relink current_database():`, database);
  if ((await linkColumnsPresent(db)) !== EXPECTED.columns) {
    throw new Error(`${TAG} relink REFUSED before any write: the link columns are missing — run the 0062 up first`);
  }
  const tenants = (
    await db.execute(
      slug == null
        ? sql`select id, slug from tenants order by slug`
        : sql`select id, slug from tenants where slug = ${slug} order by slug`
    )
  ).rows.map((t) => ({ id: Number(t.id), slug: t.slug }));
  if (tenants.length === 0) throw new Error(`${TAG} relink REFUSED: no tenant "${slug}"`);
  const slugs = new Set(tenants.map((t) => t.slug));
  const ids = tenants.map((t) => t.id);
  const orphans = (await unresolvable(db)).orphans.filter((o) => slugs.has(o.slug));
  if (orphans.length) {
    console.log(`${TAG} relink: orphan codes (they could never be linked):`, JSON.stringify(orphans, null, 2));
    throw new Error(`${TAG} relink REFUSED before any write: ${orphans.length} orphan code(s) (remove them)`);
  }
  console.log(`${TAG} relink: links before (stale = not what (year, slot) and (code, term) define):`);
  console.log(JSON.stringify(await linkHealth(db, ids), null, 2));

  const links = await db.execute(sql`
    select 'timetable_terms' as tbl, id, academic_term_id as link from timetable_terms
      where tenant_id in (${idList(ids)}) and academic_term_id is not null
    union all
    select 'timetable_sessions' as tbl, id, offering_id as link from timetable_sessions
      where tenant_id in (${idList(ids)}) and offering_id is not null
    union all
    select 'timetable_exams' as tbl, id, offering_id as link from timetable_exams
      where tenant_id in (${idList(ids)}) and offering_id is not null`);
  const offerings = await db.execute(sql`
    select o.* from course_offerings o
    where o.tenant_id in (${idList(ids)}) and o.status = 'confirmed'
      and (o.source = 'timetable' or o.confirmed_by = 'timetable')
    order by o.id`);
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const path = resolve(backupDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${RELINK_SUFFIX}`);
  writeFileSync(
    path,
    JSON.stringify(
      { migration: "0062", mode: "relink", database, tenants, links: links.rows, offerings: offerings.rows },
      null,
      2
    )
  );
  console.log(`${TAG} relink: ${links.rows.length} link(s) and ${offerings.rows.length} offering(s) dumped to`, path);

  for (const t of tenants) {
    await db.batch(relinkStatements(db, t.id));
    console.log(`${TAG} relink ${t.slug}: applied`);
  }
  const after = await linkHealth(db, ids);
  console.log(`${TAG} relink post-migration validation query result (every count MUST be 0):`);
  console.log(JSON.stringify(after, null, 2));
  const bad = after.filter((row) => HEALTH_KEYS.some((k) => Number(row[k]) !== 0));
  if (bad.length) {
    throw new Error(`${TAG} relink validation FAILED for ${bad.map((b) => b.slug).join(", ")} — expected 0 everywhere`);
  }
}

/**
 * --relink's arguments (argv = process.argv): no --tenant = every tenant;
 * `--tenant <slug>` or `--tenant=<slug>` = that one. Anything else refuses
 * with exit 2 — a missing or empty slug, a second --tenant, an unknown or
 * misspelt flag, a stray word: none may silently widen the relink to every
 * tenant.
 */
export function parseRelinkArgs(argv) {
  const refuse = (why) => ({
    error: `${TAG} --relink: ${why} (usage: --relink [--tenant <slug>]; omit --tenant to relink every tenant)`,
    exitCode: 2,
  });
  const args = argv.slice(2);
  let slug = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--relink") continue;
    let value;
    if (a === "--tenant") value = args[++i];
    else if (a.startsWith("--tenant=")) value = a.slice("--tenant=".length);
    else return refuse(`unknown argument "${a}"`);
    if (slug !== null) return refuse("--tenant given twice");
    if (typeof value !== "string" || value.trim() === "" || value.startsWith("--")) {
      return refuse("--tenant needs a slug");
    }
    slug = value;
  }
  return { slug };
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argv = process.argv;
  const relinkArgs = argv.includes("--relink") ? parseRelinkArgs(argv) : null;
  if (relinkArgs?.error) {
    console.error(relinkArgs.error);
    process.exit(relinkArgs.exitCode);
  }
  (relinkArgs ? relink(getDb(), { slug: relinkArgs.slug }) : argv.includes("--down") ? down() : up())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
