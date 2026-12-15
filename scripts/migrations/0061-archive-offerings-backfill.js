#!/usr/bin/env node
// Course archive A3 — data backfill for academic_terms, course_offerings and
// the course_changes baseline (docs/plans/2026-10-04-course-archive-spec.md
// §5.3 "<n>-archive-offerings-backfill.js"). Needs migration 0060.
//
// UP (default), per tenant, one import_runs row (kind `catalogue`, counts.actor
// "migration:0061") and ONE db.batch:
//   1. academic_terms from every timetable_terms row (tenant, academic_year,
//      catalogue_slot -> slot, label). Lecture dates are copied ONLY from a term
//      that is published or has >= 1 timetable_sessions row: a draft made just
//      for its label carries invented NOT NULL dates (D5: unknown = NULL). An
//      existing academic term keeps its label; NULL dates are filled.
//   2. academic_terms from docs/archive-data/academic-terms.json (validated
//      against the tenant's rulesConfig.timetable.slotsPerYear before any
//      write); on conflict the existing (timetable) label wins and only NULL
//      dates are filled.
//   3+6. `confirmed` offerings, source `timetable` (confirmed_by `timetable`,
//      as the link writers set it), for every (course, term)
//      with >= 1 timetable_sessions OR timetable_exams row, the course resolved
//      by (tenant, code) through course_code_aliases; fetched_at = the newest
//      row's updated_at.
//   4. `planned` offerings, source `catalogue_pattern`, for every
//      non-discontinued course x academic term whose slot is in
//      slotsOfPattern(quarters, S) (src/lib/timetable/offeringSlots.js); on
//      conflict nothing (confirmed wins). Tenants without slotsPerYear get none.
//   5. report: confirmed offerings in a slot the pattern lacks — data to triage
//      with /curriculum-data-fix, never "fixed" here.
//   7. report: orphans — timetable sessions/exams whose code resolves to no
//      course; they get no offering and must be gone (H1.2 purge or
//      /curriculum-data-fix) before 0062-timetable-archive-links.js, which
//      refuses while any exist.
// Idempotent: every insert is `on conflict`; a re-run only adds what is new
// (e.g. terms/rows written with featureFlags.archiveOfferings off since).
// Prints current_database() first and a post-check per tenant (must be 0:
// timetable terms without an academic term; timetabled (course, term) pairs
// without an offering; academic terms carrying dates of a label-only draft —
// dates academic-terms.json gave that (year, slot) are not counted).
// The up records what it created in
// scripts/migrations/backups/<ISO>-0061-archive-offerings-backfill.up.json.
//
// DOWN (--down [--manifest <file>]...):
//   1. prints current_database();
//   2. REFUSES while the timetable link columns exist (0062 --down first);
//   3. reads every up manifest in scripts/migrations/backups/ (or the given
//      ones) and REFUSES when there is none or one names another database;
//   4. dumps the rows it will delete/reset to <ISO>-0061-…down.json;
//   5. one batch: deletes the offerings the ups created, resets the dates the
//      ups filled, deletes the academic terms the ups created that no offering
//      references any more (a writer's later offering keeps its term — an
//      academic-term delete would cascade to it);
//   6. prints what remains. import_runs rows stay (they are the audit record).
//
// BASELINE (--baseline; run right after the PR declaring course_changes is on
// production, spec §5.3): per tenant without baseline rows, one course_changes
// row per course, source `baseline`, actor "migration:0061", every field as
// { before: null, after: <value> } (details.<field> when a details row
// exists). A tenant that already has baseline rows is skipped.
// --baseline --down: dumps and deletes exactly those rows.
//
// TENANT SCOPING: every statement filters tenant_id = $tenant on the table it
// writes and joins only that tenant's rows.
//
// Usage: node scripts/migrations/0061-archive-offerings-backfill.js [--down [--manifest <file>]]
//        node scripts/migrations/0061-archive-offerings-backfill.js --baseline [--down]

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { courseSnapshotDiffSql } from "../../api/_lib/archive/courseChangeDiff.js";
import { liveCode } from "../../api/_lib/archive/timetableLinks.js";
import { getDb } from "../../db/client.js";
import { slotsOfPattern } from "../../src/lib/timetable/offeringSlots.js";
import { slotsPerYearOf, validateAcademicTermsDoc } from "../lib/academicTerms.mjs";

const TAG = "[migration 0061]";
const ACTOR = "migration:0061";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const TERMS_FILE = resolve("docs/archive-data/academic-terms.json");
const UP_SUFFIX = "-0061-archive-offerings-backfill.up.json";
const DOWN_SUFFIX = "-0061-archive-offerings-backfill.down.json";
const BASELINE_DOWN_SUFFIX = "-0061-archive-baseline.down.json";

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function currentDatabase(db, tag) {
  const rows = await db.execute(sql`select current_database()`);
  console.log(`${TAG}${tag} current_database():`, rows.rows[0]);
  return rows.rows[0]?.current_database;
}

async function requireTables(db, names) {
  const r = await db.execute(sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_name in (${sql.join(
      names.map((n) => sql`${n}`),
      sql`, `
    )})`);
  const have = new Set(r.rows.map((x) => x.table_name));
  const missing = names.filter((n) => !have.has(n));
  if (missing.length) {
    throw new Error(`${TAG} REFUSED before any write — missing: ${missing.join(", ")} (run 0047 and 0060 first)`);
  }
}

async function linkColumns(db) {
  const r = await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'timetable_terms' and column_name = 'academic_term_id')
        or (table_name in ('timetable_sessions', 'timetable_exams') and column_name = 'offering_id'))`);
  return r.rows;
}

// The live course code a timetable row's stored code stands for: liveCode()
// from api/_lib/archive/timetableLinks.js (shared with the writers and 0062).

// A term's lecture dates are real only once it is published or timetabled.
const datesKnown = sql`(tt.status = 'published' or exists (
  select 1 from timetable_sessions s where s.tenant_id = tt.tenant_id and s.term_id = tt.id))`;

/** Step 7: timetable rows whose code resolves to no course of the tenant. */
export async function findOrphans(db, tenantId) {
  const r = await db.execute(sql`
    select x.kind, x.course_code, count(*)::int as rows
    from (
      select 'session' as kind, course_code from timetable_sessions where tenant_id = ${tenantId}
      union all
      select 'exam' as kind, course_code from timetable_exams where tenant_id = ${tenantId}
    ) x
    where not exists (
      select 1 from courses c where c.tenant_id = ${tenantId} and c.code = ${liveCode(tenantId, sql`x.course_code`)})
    group by x.kind, x.course_code
    order by x.course_code, x.kind`);
  return r.rows;
}

/** Step 4 input: each distinct season pattern of the tenant with its slots. */
export function patternSlots(patterns, S) {
  return patterns
    .map((quarters) => ({ quarters, slots: slotsOfPattern(quarters, S) }))
    .filter((p) => p.slots.length > 0);
}

/** The backfill statements of one tenant, in batch order (steps 1, 2, 3+6, 4). */
export function backfillStatements(db, { tenantId, terms, patterns }) {
  const out = [
    db.execute(sql`set local lock_timeout = '5s'`),
    // 1. academic terms from timetable terms
    db.execute(sql`
      insert into academic_terms (tenant_id, academic_year, slot, label, starts_on, ends_on)
      select tt.tenant_id, tt.academic_year, tt.catalogue_slot, tt.label,
             case when ${datesKnown} then tt.lecture_start end,
             case when ${datesKnown} then tt.lecture_end end
      from timetable_terms tt
      where tt.tenant_id = ${tenantId}
      on conflict (tenant_id, academic_year, slot) do update
        set starts_on = excluded.starts_on, ends_on = excluded.ends_on, updated_at = now()
        where academic_terms.tenant_id = ${tenantId}
          and academic_terms.starts_on is null and academic_terms.ends_on is null
          and excluded.starts_on is not null
      returning id, (xmax = 0) as inserted`),
    // 2. academic terms from docs/archive-data/academic-terms.json
    db.execute(sql`
      insert into academic_terms (tenant_id, academic_year, slot, label, starts_on, ends_on)
      select ${tenantId}, r."academicYear", r.slot, r.label, r."startsOn", r."endsOn"
      from jsonb_to_recordset(${JSON.stringify(terms)}::jsonb)
        as r("academicYear" smallint, slot smallint, label text, "startsOn" date, "endsOn" date)
      on conflict (tenant_id, academic_year, slot) do update
        set starts_on = excluded.starts_on, ends_on = excluded.ends_on, updated_at = now()
        where academic_terms.tenant_id = ${tenantId}
          and academic_terms.starts_on is null and academic_terms.ends_on is null
          and excluded.starts_on is not null
      returning id, (xmax = 0) as inserted`),
    // 3 + 6. confirmed offerings for every timetabled (course, term), sessions and exams
    db.execute(sql`
      insert into course_offerings (tenant_id, course_id, academic_term_id, status, source, confirmed_by, fetched_at)
      select c.tenant_id, c.id, at.id, 'confirmed', 'timetable', 'timetable', max(x.updated_at)
      from (
        select term_id, course_code, updated_at from timetable_sessions where tenant_id = ${tenantId}
        union all
        select term_id, course_code, updated_at from timetable_exams where tenant_id = ${tenantId}
      ) x
      join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = ${tenantId}
      join academic_terms at
        on at.tenant_id = ${tenantId} and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot
      join courses c on c.tenant_id = ${tenantId} and c.code = ${liveCode(tenantId, sql`x.course_code`)}
      group by c.tenant_id, c.id, at.id
      on conflict (course_id, academic_term_id) do nothing
      returning id`),
  ];
  // 4. planned offerings from the season pattern
  if (patterns.length > 0) {
    out.push(
      db.execute(sql`
        insert into course_offerings (tenant_id, course_id, academic_term_id, status, source)
        select c.tenant_id, c.id, at.id, 'planned', 'catalogue_pattern'
        from courses c
        join jsonb_to_recordset(${JSON.stringify(patterns)}::jsonb) as p(quarters jsonb, slots jsonb)
          on p.quarters = c.quarters
        join academic_terms at on at.tenant_id = c.tenant_id and p.slots @> to_jsonb(at.slot::int)
        where c.tenant_id = ${tenantId} and not c.discontinued
        on conflict (course_id, academic_term_id) do nothing
        returning id`)
    );
  }
  return out;
}

const rowsOf = (r) => r?.rows ?? [];
const ids = (r, pred = () => true) =>
  rowsOf(r)
    .filter(pred)
    .map((x) => Number(x.id));

/** Splits the batch results into what the up created (for the manifest). */
export function manifestEntry(slug, tenantId, importRunId, results) {
  const [, fromTimetable, fromFile, confirmed, planned] = results;
  const inserted = (x) => x.inserted === true || x.inserted === "t";
  return {
    slug,
    tenantId,
    importRunId,
    academicTermsCreated: [...ids(fromTimetable, inserted), ...ids(fromFile, inserted)],
    academicTermDatesFilled: [...ids(fromTimetable, (x) => !inserted(x)), ...ids(fromFile, (x) => !inserted(x))],
    offeringsCreated: [...ids(confirmed), ...ids(planned)],
    counts: {
      academicTermsFromTimetable: ids(fromTimetable, inserted).length,
      academicTermsFromFile: ids(fromFile, inserted).length,
      academicTermDatesFilled:
        ids(fromTimetable, (x) => !inserted(x)).length + ids(fromFile, (x) => !inserted(x)).length,
      confirmedOfferings: ids(confirmed).length,
      plannedOfferings: ids(planned).length,
    },
  };
}

async function mismatchReport(db, tenantId, S) {
  if (!S) return [];
  const r = await db.execute(sql`
    select c.code, c.quarters, at.academic_year, at.slot, at.label
    from course_offerings o
    join courses c on c.id = o.course_id and c.tenant_id = o.tenant_id
    join academic_terms at on at.id = o.academic_term_id and at.tenant_id = o.tenant_id
    where o.tenant_id = ${tenantId} and o.source = 'timetable'
    order by c.code, at.academic_year, at.slot`);
  return r.rows.filter((x) => !slotsOfPattern(x.quarters, S).includes(Number(x.slot)));
}

// `fileTerms` = this tenant's validated academic-terms.json entries: an
// academic term whose dates are the file's is never counted as carrying a
// label-only draft's dates, even when a draft timetable term at that (year,
// slot) has the same dates (review finding 6, PR #215).
async function postCheck(db, tenantId, fileTerms = []) {
  const fileDates = JSON.stringify(
    fileTerms
      .filter((t) => t.startsOn != null && t.endsOn != null)
      .map(({ academicYear, slot, startsOn, endsOn }) => ({ academicYear, slot, startsOn, endsOn }))
  );
  const r = await db.execute(sql`
    select
      (select count(*)::int from timetable_terms tt
        where tt.tenant_id = ${tenantId}
          and not exists (select 1 from academic_terms at where at.tenant_id = tt.tenant_id
                          and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot))
        as timetable_terms_without_academic_term,
      (select count(*)::int from (
         select distinct c.id, tt.academic_year, tt.catalogue_slot
         from (select term_id, course_code from timetable_sessions where tenant_id = ${tenantId}
               union select term_id, course_code from timetable_exams where tenant_id = ${tenantId}) x
         join timetable_terms tt on tt.id = x.term_id and tt.tenant_id = ${tenantId}
         join courses c on c.tenant_id = ${tenantId} and c.code = ${liveCode(tenantId, sql`x.course_code`)}
         where not exists (
           select 1 from course_offerings o join academic_terms at on at.id = o.academic_term_id
           where o.tenant_id = ${tenantId} and o.course_id = c.id
             and at.academic_year = tt.academic_year and at.slot = tt.catalogue_slot)) m)
        as timetabled_pairs_without_offering,
      (select count(*)::int from academic_terms at join timetable_terms tt
         on tt.tenant_id = at.tenant_id and tt.academic_year = at.academic_year and tt.catalogue_slot = at.slot
        where at.tenant_id = ${tenantId} and tt.status <> 'published'
          and at.starts_on = tt.lecture_start and at.ends_on = tt.lecture_end
          and not exists (select 1 from timetable_sessions s where s.tenant_id = tt.tenant_id and s.term_id = tt.id)
          and not exists (select 1 from jsonb_to_recordset(${fileDates}::jsonb)
                            as f("academicYear" smallint, slot smallint, "startsOn" date, "endsOn" date)
                          where f."academicYear" = at.academic_year and f.slot = at.slot
                            and f."startsOn" = at.starts_on and f."endsOn" = at.ends_on))
        as dates_from_label_only_drafts,
      (select count(*)::int from academic_terms where tenant_id = ${tenantId}) as academic_terms,
      (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (
         select status || '/' || source as k, count(*)::int as n from course_offerings
         where tenant_id = ${tenantId} group by 1) g) as offerings`);
  return r.rows[0];
}

function writeJson(dir, suffix, data) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${stamp()}${suffix}`);
  writeFileSync(path, JSON.stringify(data, null, 2));
  return path;
}

export async function up(db = getDb(), { termsDoc, backupDir = BACKUP_DIR } = {}) {
  const database = await currentDatabase(db, "");
  await requireTables(db, ["import_runs", "academic_terms", "course_offerings"]);

  const tenants = (await db.execute(sql`select id, slug, rules_config from tenants order by slug`)).rows;
  const slotsByTenant = new Map(tenants.map((t) => [t.slug, slotsPerYearOf(t.rules_config)]));
  const doc = termsDoc ?? JSON.parse(readFileSync(TERMS_FILE, "utf8"));
  // The file may name tenants this database does not have (a dev branch):
  // those entries are skipped and listed, never an error.
  const known = { ...doc, terms: (doc.terms || []).filter((t) => slotsByTenant.has(t?.tenant)) };
  const skippedTenants = [...new Set((doc.terms || []).map((t) => t?.tenant).filter((s) => !slotsByTenant.has(s)))];
  if (skippedTenants.length) console.log(`${TAG} academic-terms.json: no such tenant here, skipped:`, skippedTenants);
  const { terms, errors } = validateAcademicTermsDoc(known, slotsByTenant);
  if (errors.length)
    throw new Error(`${TAG} REFUSED before any write — academic-terms.json:\n  ${errors.join("\n  ")}`);

  const manifest = { migration: "0061", database, startedAt: new Date().toISOString(), tenants: [] };
  let manifestPath = null;
  const failures = [];
  for (const t of tenants) {
    const tenantId = Number(t.id);
    const S = slotsByTenant.get(t.slug);
    const fileTerms = terms.filter((x) => x.tenant === t.slug).map(({ tenant: _t, ...rest }) => rest);
    const ttCount = (
      await db.execute(sql`select count(*)::int as n from timetable_terms where tenant_id = ${tenantId}`)
    ).rows[0].n;
    if (!S && fileTerms.length === 0 && Number(ttCount) === 0) {
      console.log(`${TAG} ${t.slug}: no slotsPerYear, no timetable terms, no file terms — nothing to backfill`);
      continue;
    }
    const orphans = await findOrphans(db, tenantId);
    const patternRows = (
      await db.execute(sql`select distinct quarters from courses where tenant_id = ${tenantId} and not discontinued`)
    ).rows;
    const patterns = S
      ? patternSlots(
          patternRows.map((p) => p.quarters),
          S
        )
      : [];

    const run = await db.execute(sql`
      insert into import_runs (tenant_id, kind, source, dry_run, status, counts)
      values (${tenantId}, 'catalogue', ${`${ACTOR} academic terms + offerings backfill`}, false, 'running',
              ${JSON.stringify({ actor: ACTOR })}::jsonb)
      returning id`);
    const importRunId = Number(run.rows[0].id);
    let entry;
    try {
      const results = await db.batch(backfillStatements(db, { tenantId, terms: fileTerms, patterns }));
      entry = manifestEntry(t.slug, tenantId, importRunId, results);
    } catch (err) {
      const msg = String(err?.cause?.message || err?.message || err).split("\n")[0];
      await db.execute(sql`
        update import_runs set status = 'failed', finished_at = now(),
          counts = counts || ${JSON.stringify({ error: msg })}::jsonb
        where id = ${importRunId} and tenant_id = ${tenantId}`);
      console.error(`${TAG} ${t.slug}: FAILED, rolled back: ${msg}`);
      failures.push(t.slug);
      continue;
    }
    // The batch has committed: record it in the manifest BEFORE anything else
    // can fail, or the rows could never be undone by --down.
    manifest.tenants.push(entry);
    manifestPath = manifestPath ?? resolve(backupDir, `${stamp()}${UP_SUFFIX}`);
    if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const mismatches = await mismatchReport(db, tenantId, S);
    const counts = { actor: ACTOR, ...entry.counts, orphans: orphans.length, patternMismatches: mismatches.length };
    await db.execute(sql`
      update import_runs set status = 'succeeded', finished_at = now(), counts = ${JSON.stringify(counts)}::jsonb
      where id = ${importRunId} and tenant_id = ${tenantId}`);

    console.log(`${TAG} ${t.slug} (S = ${S ?? "unset"}, import run ${importRunId}):`, entry.counts);
    if (orphans.length) {
      console.log(`${TAG} ${t.slug}: ${orphans.length} ORPHAN code(s) — no course, no offering; remove before 0062:`);
      for (const o of orphans) console.log(`    ${o.kind} ${o.course_code} (${o.rows} rows)`);
    }
    if (mismatches.length) {
      console.log(
        `${TAG} ${t.slug}: ${mismatches.length} timetabled offering(s) in a slot the pattern lacks (triage):`
      );
      for (const m of mismatches) console.log(`    ${m.code} quarters=${JSON.stringify(m.quarters)} in ${m.label}`);
    }
  }
  if (manifestPath) console.log(`${TAG} up manifest:`, manifestPath);

  console.log(`${TAG} post-migration validation query result (the first three must be 0):`);
  const bad = [];
  for (const t of tenants) {
    const pc = await postCheck(
      db,
      Number(t.id),
      terms.filter((x) => x.tenant === t.slug)
    );
    console.log(`    ${t.slug}:`, JSON.stringify(pc));
    if (
      pc.timetable_terms_without_academic_term ||
      pc.timetabled_pairs_without_offering ||
      pc.dates_from_label_only_drafts
    )
      bad.push(t.slug);
  }
  if (failures.length || bad.length) {
    throw new Error(`${TAG} validation FAILED — batch failed: [${failures}], post-check not 0: [${bad}]`);
  }
  return manifest;
}

function readManifests(backupDir, files) {
  const paths = files?.length
    ? files.map((f) => resolve(f))
    : existsSync(backupDir)
      ? readdirSync(backupDir)
          .filter((f) => f.endsWith(UP_SUFFIX))
          .sort()
          .map((f) => resolve(backupDir, f))
      : [];
  return paths.map((p) => ({ path: p, ...JSON.parse(readFileSync(p, "utf8")) }));
}

export async function down(db = getDb(), { backupDir = BACKUP_DIR, manifests: files } = {}) {
  const database = await currentDatabase(db, " down");
  const links = await linkColumns(db);
  if (links.length) {
    throw new Error(
      `${TAG} down REFUSED: the timetable link columns still exist ` +
        `(${links.map((l) => `${l.table_name}.${l.column_name}`).join(", ")}). ` +
        "Run scripts/migrations/0062-timetable-archive-links.js --down first."
    );
  }
  const manifests = readManifests(backupDir, files);
  if (manifests.length === 0) {
    throw new Error(`${TAG} down REFUSED: no up manifest (*${UP_SUFFIX}) in ${backupDir}; pass --manifest <file>`);
  }
  const foreign = manifests.filter((m) => m.migration !== "0061" || m.database !== database);
  if (foreign.length) {
    throw new Error(
      `${TAG} down REFUSED: manifest(s) for another database or migration: ${foreign.map((m) => m.path).join(", ")}`
    );
  }
  // Merge per tenant (several ups may have run).
  const byTenant = new Map();
  for (const m of manifests) {
    for (const e of m.tenants || []) {
      const cur = byTenant.get(e.tenantId) ?? { slug: e.slug, terms: [], filled: [], offerings: [] };
      cur.terms.push(...e.academicTermsCreated);
      cur.filled.push(...e.academicTermDatesFilled);
      cur.offerings.push(...e.offeringsCreated);
      byTenant.set(e.tenantId, cur);
    }
  }
  const dump = { migration: "0061", database, manifests: manifests.map((m) => m.path), tenants: [] };
  const statements = [db.execute(sql`set local lock_timeout = '5s'`)];
  for (const [tenantId, e] of byTenant) {
    const offeringIds = JSON.stringify(e.offerings);
    const termIds = JSON.stringify(e.terms);
    const filledIds = JSON.stringify(e.filled);
    const offerings = await db.execute(sql`
      select o.* from course_offerings o
      where o.tenant_id = ${tenantId} and o.id in (select (jsonb_array_elements_text(${offeringIds}::jsonb))::int)`);
    const terms = await db.execute(sql`
      select a.id, a.academic_year, a.slot, a.label, a.starts_on::text as starts_on, a.ends_on::text as ends_on
      from academic_terms a
      where a.tenant_id = ${tenantId}
        and a.id in (select (jsonb_array_elements_text(${termIds}::jsonb || ${filledIds}::jsonb))::int)`);
    dump.tenants.push({ slug: e.slug, tenantId, offerings: offerings.rows, academicTerms: terms.rows });
    statements.push(
      db.execute(sql`
        delete from course_offerings
        where tenant_id = ${tenantId} and id in (select (jsonb_array_elements_text(${offeringIds}::jsonb))::int)`),
      db.execute(sql`
        update academic_terms set starts_on = null, ends_on = null, updated_at = now()
        where tenant_id = ${tenantId} and id in (select (jsonb_array_elements_text(${filledIds}::jsonb))::int)`),
      db.execute(sql`
        delete from academic_terms a
        where a.tenant_id = ${tenantId} and a.id in (select (jsonb_array_elements_text(${termIds}::jsonb))::int)
          and not exists (select 1 from course_offerings o where o.tenant_id = a.tenant_id and o.academic_term_id = a.id)`)
    );
  }
  const dumpPath = writeJson(backupDir, DOWN_SUFFIX, dump);
  console.log(`${TAG} down: rows to delete/reset dumped to`, dumpPath);
  await db.batch(statements);
  console.log(`${TAG} down: applied. Post-down validation query result (what the ups created and still exists):`);
  for (const [tenantId, e] of byTenant) {
    const r = await db.execute(sql`
      select
        (select count(*)::int from course_offerings where tenant_id = ${tenantId}
           and id in (select (jsonb_array_elements_text(${JSON.stringify(e.offerings)}::jsonb))::int)) as offerings_left,
        (select count(*)::int from academic_terms where tenant_id = ${tenantId}
           and id in (select (jsonb_array_elements_text(${JSON.stringify(e.terms)}::jsonb))::int)) as terms_kept_referenced`);
    console.log(`    ${e.slug}:`, JSON.stringify(r.rows[0]));
    if (r.rows[0].offerings_left) throw new Error(`${TAG} down validation FAILED for ${e.slug}`);
  }
  // Consumed: a manifest drives one down only (ids are serials; after a re-create
  // of the tables a stale manifest would name other rows).
  for (const m of manifests) renameSync(m.path, `${m.path}.done`);
  console.log(`${TAG} down: manifests renamed to *.done; import_runs rows of the ups are kept as the audit record.`);
}

/** --baseline: one `baseline` change-log row per course per tenant (spec §5.3). */
export async function baseline(db = getDb()) {
  await currentDatabase(db, " baseline");
  await requireTables(db, ["course_changes"]);
  const tenants = (await db.execute(sql`select id, slug from tenants order by slug`)).rows;
  for (const t of tenants) {
    const tenantId = Number(t.id);
    const r = await db.execute(sql`
      insert into course_changes (tenant_id, course_id, course_code, actor, source, diff)
      select c.tenant_id, c.id, c.code, ${ACTOR}, 'baseline', ${courseSnapshotDiffSql({ side: "after" })}
      from courses c
      left join course_details d on d.course_id = c.id and d.tenant_id = c.tenant_id
      where c.tenant_id = ${tenantId}
        and not exists (select 1 from course_changes x where x.tenant_id = ${tenantId} and x.source = 'baseline')
      returning id`);
    console.log(
      `${TAG} baseline ${t.slug}: ${r.rows.length} row(s) written (0 = already had a baseline, or no courses)`
    );
  }
  const check = await db.execute(sql`
    select t.slug,
      (select count(*)::int from courses c where c.tenant_id = t.id) as courses,
      (select count(*)::int from course_changes x where x.tenant_id = t.id and x.source = 'baseline') as baseline_rows,
      (select count(*)::int from courses c where c.tenant_id = t.id and not exists (
         select 1 from course_changes x where x.tenant_id = t.id and x.source = 'baseline' and x.course_id = c.id))
        as courses_without_baseline
    from tenants t order by t.slug`);
  console.log(`${TAG} baseline post-migration validation query result (courses_without_baseline must be 0):`);
  for (const row of check.rows) console.log("   ", JSON.stringify(row));
  return check.rows;
}

export async function baselineDown(db = getDb(), { backupDir = BACKUP_DIR } = {}) {
  await currentDatabase(db, " baseline down");
  await requireTables(db, ["course_changes"]);
  const rows = (
    await db.execute(sql`
      select t.slug as tenant_slug, x.course_id, x.course_code, x.changed_at, x.diff
      from course_changes x join tenants t on t.id = x.tenant_id
      where x.source = 'baseline' and x.actor = ${ACTOR} order by x.id`)
  ).rows;
  if (rows.length) console.log(`${TAG} baseline down: dumped to`, writeJson(backupDir, BASELINE_DOWN_SUFFIX, rows));
  await db.batch([
    db.execute(sql`set local lock_timeout = '5s'`),
    db.execute(sql`delete from course_changes where source = 'baseline' and actor = ${ACTOR}`),
  ]);
  const left = await db.execute(
    sql`select count(*)::int as n from course_changes where source = 'baseline' and actor = ${ACTOR}`
  );
  console.log(`${TAG} baseline down: post-down validation query result:`, left.rows[0]);
  if (left.rows[0].n) throw new Error(`${TAG} baseline down validation FAILED`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const argv = process.argv;
  const manifests = argv.flatMap((a, i) => (a === "--manifest" && argv[i + 1] ? [argv[i + 1]] : []));
  const isDown = argv.includes("--down");
  const run = argv.includes("--baseline")
    ? isDown
      ? baselineDown()
      : baseline()
    : isDown
      ? down(getDb(), { manifests })
      : up();
  run
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`${TAG} failed:`, err);
      process.exit(1);
    });
}
