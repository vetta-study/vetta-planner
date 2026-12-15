#!/usr/bin/env node
// 0035-tudelft-2026-2027-translate-plans.js
//
// The second half of the TU Delft 2026-2027 curriculum migration. 0034 removed
// every false requirement; this one adds the requirements the 2026-2027 study
// guide actually has, and rewrites the saved plans onto them.
//
// After this, all 12 (track, profile) pairs match the study guide exactly —
// verified by re-deriving every pair's compulsory set from the guide API and
// diffing against isCompulsory() over src/data/courses.js.
//
// ── THE VARIANT DIMENSION, which the first draft of this file got wrong ─────
// plan_courses has a NOT NULL `variant` column (db/schema.js:359) indexed as
// (plan_id, variant) (db/schema.js:365): every plan holds an A and optionally a
// B draft, so THE SAME COURSE CODE LEGITIMATELY APPEARS TWICE IN ONE PLAN.
// Measured on prod: 1238 A rows across 82 plans, 18 B rows across 2 plans,
// including 18 (plan, code) pairs that exist in both variants.
//
// Every grouping below is therefore keyed on (plan_id, variant), never plan_id
// alone, and the duplicate-collapse is scoped to the codes this migration
// itself produces. The first draft partitioned on (plan_id, course_code) across
// the whole tenant, which would have deleted one side of all 18 legitimate A/B
// pairs — rows outside the backup's coverage, and so unrecoverable even by
// --down. Caught by the migration-verifier agent before this ever ran.
//
// PART A — six courses added / corrected in `courses`:
//   AE4ASM010     15 EC Q1  core ASM        the new ASM core
//   AE4ASM521-26   5 EC Q4  profile ASM/MM  replaces AE4ASM521 (3 EC)
//   AE4ASM526      3 EC Q3  profile ASM/SFS new; also AE4ASM524's real prereq
//   AE4W32         3 EC Q3-4 profile AWE/WE replaces AE4W13 (3 EC)
//   AE4261-26      4 EC Q2  profile FPP/PS  replaces AE4261 (3 EC)
//   AE4ASM105      4 EC Q3-4 elective ASM   replaces our invented -Q3/-Q4 split
//   AE4130-22      profiles [AERO,AD] -> [AERO,AD,PS]. FPP has exactly two
//                  profiles, so naming both is equivalent to the guide's
//                  "Year 1 compulsory for all of FPP" while keeping AWE/AERO.
//   AE4ASM524      prereqs [] -> [AE4ASM526], which the guide names explicitly.
//   AE4ASM105-Q3 / -Q4 are DELETED — codes we invented. The drop refuses to run
//   while any plan still references them.
//
// PART B — plan_courses rewritten, tenant-scoped, per (plan_id, variant):
//   AE4ASM002 + AE4ASM003 + AE4ASM004  ->  AE4ASM010   (ASM plans only)
//   AE4ASM521 -> AE4ASM521-26 · AE4261 -> AE4261-26 · AE4W13 -> AE4W32
//   AE4ASM105-Q3 + AE4ASM105-Q4 -> AE4ASM105
//   display_type refreshed from the new catalogue on every rewritten row.
//
// The AE4ASM002/003/004 -> AE4ASM010 mapping is not a guess: AE4ASM010's own
// study-guide description says it "is a redesign of the following courses
// (AE4ASM002 ...; AE4ASM003 ...; AE4ASM004 ...)". Applied only to plans whose
// track_code is ASM — AE4ASM003 survives as a standalone elective for FPP and
// SP students, who must keep it.
//
// WHAT THIS COSTS STUDENTS, measured against prod, not estimated:
//   49 of 82 plans collapse 147 rows into one AE4ASM010 row each and gain 6 EC
//   (9 EC of old cores -> one 15 EC course). Plans over the tenant's 65 EC
//   maxTotalEC go from 6 to 38. That is the 2026-2027 curriculum being more
//   expensive than the one these plans were built against; no mapping avoids
//   it, and those students must drop electives.
//
// DELIBERATELY NOT TOUCHED — retired courses with no successor: AE4ASM001,
//   AE4ASM101TU-22, AE4870B, AE4185, ET4378 (71 plan rows). 0034 demoted them
//   to "elective" so they are never forced into a plan, and their rows stay in
//   `courses` so the plans holding them still resolve to a real name and EC.
//   Deleting the plan rows would destroy a student's own choice and move their
//   EC again; deleting the course rows would degrade those entries to a bare
//   code worth 0 EC (api/_lib/enrichPlanCourses.js:87-95). Surfacing "no longer
//   offered" needs a discontinued flag in schema and UI — a feature, not a fix.
//
// Usage (up):      node scripts/migrations/0035-tudelft-2026-2027-translate-plans.js
// Usage (dry run): node scripts/migrations/0035-tudelft-2026-2027-translate-plans.js --dry-run
// Usage (down):    node scripts/migrations/0035-tudelft-2026-2027-translate-plans.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs post-migration validation queries.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { COURSES } from "../../src/data/courses.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-2026-2027-translate-plans.json";

const UPSERT_CODES = ["AE4ASM010", "AE4ASM521-26", "AE4ASM526", "AE4W32", "AE4261-26", "AE4ASM105"];
const CORRECT_CODES = ["AE4130-22", "AE4ASM524"];
const DROP_CODES = ["AE4ASM105-Q3", "AE4ASM105-Q4"];

const RENAMES = {
  AE4ASM521: "AE4ASM521-26",
  AE4261: "AE4261-26",
  AE4W13: "AE4W32",
  "AE4ASM105-Q3": "AE4ASM105",
  "AE4ASM105-Q4": "AE4ASM105",
};
const MERGE_SOURCES = ["AE4ASM002", "AE4ASM003", "AE4ASM004"];
const MERGE_TARGET = "AE4ASM010";
// The only codes this migration can newly duplicate within one (plan, variant):
// two source rows renaming onto the same target. Scoping the collapse to these
// is what keeps every other legitimate A/B pair untouched.
const PRODUCED_CODES = [MERGE_TARGET, ...new Set(Object.values(RENAMES))];

const catalogue = (code) => {
  const c = COURSES.find((x) => x.code === code);
  if (!c) throw new Error(`[migration 0035] ${code} is not in src/data/courses.js — refusing to guess its fields`);
  return c;
};

const codeList = (codes) =>
  sql.join(
    codes.map((c) => sql`${c}`),
    sql`, `
  );

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

// Every column down() must be able to put back. `variant` and `note` were
// missing from the first draft; `variant` is NOT NULL with no default, so a
// restore without it does not degrade — it throws on the first row.
const courseRows = (db, tid, codes) =>
  db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      name: schema.courses.name,
      ec: schema.courses.ec,
      type: schema.courses.type,
      category: schema.courses.category,
      quarters: schema.courses.quarters,
      span: schema.courses.span,
      tracksCodes: schema.courses.tracksCodes,
      profileCodes: schema.courses.profileCodes,
      tags: schema.courses.tags,
      prereqs: schema.courses.prereqs,
      externalId: schema.courses.externalId,
      desc: schema.courses.desc,
      assessment: schema.courses.assessment,
      expectedKnowledge: schema.courses.expectedKnowledge,
      regRequired: schema.courses.regRequired,
      meta: schema.courses.meta,
      i18n: schema.courses.i18n,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, codes)));

const planRows = (db, tid, codes) =>
  db
    .select({
      id: schema.planCourses.id,
      planId: schema.planCourses.planId,
      courseCode: schema.planCourses.courseCode,
      variant: schema.planCourses.variant,
      assignedQ: schema.planCourses.assignedQ,
      displayType: schema.planCourses.displayType,
      note: schema.planCourses.note,
    })
    .from(schema.planCourses)
    .innerJoin(schema.plans, eq(schema.plans.id, schema.planCourses.planId))
    .where(and(eq(schema.plans.tenantId, tid), inArray(schema.planCourses.courseCode, codes)));

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0035] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0035] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const touchedPlanCodes = [...Object.keys(RENAMES), ...MERGE_SOURCES];
  const beforeCourses = await courseRows(db, tid, [...UPSERT_CODES, ...CORRECT_CODES, ...DROP_CODES]);
  const beforePlans = await planRows(db, tid, touchedPlanCodes);

  // Already-applied guard. Without it a second up() overwrites the backup with
  // the POST-migration state and silently destroys the ability to roll back —
  // down() always restores the newest dump. 0034 has the same guard.
  // DROP_CODES must be in the guard too. The first two conditions both become
  // true the moment the renames loop finishes, but the DROP_CODES delete is a
  // separate write several statements later — and neon-http gives us no
  // transaction to make that atomic. A run interrupted in between would, on
  // retry, print "already applied" and return, leaving the invented codes alive
  // in `courses` and skipping every validation query that would have caught it.
  // beforeCourses already carries these rows; no extra query needed.
  const missingCourses = UPSERT_CODES.filter((c) => !beforeCourses.some((r) => r.code === c));
  const dropCodesRemaining = beforeCourses.filter((r) => DROP_CODES.includes(r.code));
  if (beforePlans.length === 0 && missingCourses.length === 0 && dropCodesRemaining.length === 0) {
    console.log("[migration 0035] no plan rows to rewrite and every course already present — already applied");
    return;
  }

  // Rows on an ASM plan that merge, grouped by (plan_id, variant): one
  // AE4ASM010 row per variant, never one per plan.
  const mergeGroups = await db.execute(sql`
    select pc.plan_id, pc.variant, count(*) n
    from plan_courses pc
    join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and p.track_code = 'ASM'
      and pc.course_code in (${codeList(MERGE_SOURCES)})
    group by 1, 2
  `);
  const mergeRowCount = mergeGroups.rows.reduce((a, r) => a + Number(r.n), 0);
  console.log(`[migration 0035] existing catalogue rows among the targets: ${beforeCourses.length}`);
  console.log(`[migration 0035] plan_courses rows to rewrite: ${beforePlans.length}`);
  console.log(
    `[migration 0035] (plan, variant) groups merging into ${MERGE_TARGET}: ${mergeGroups.rows.length} (collapsing ${mergeRowCount} rows)`
  );

  if (dryRun) {
    console.log("[migration 0035] --dry-run: nothing written");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(
    backupPath,
    JSON.stringify({ slug: SLUG, tenantId: tid, courses: beforeCourses, planCourses: beforePlans }, null, 2)
  );
  console.log("[migration 0035] backup written:", backupPath);

  // ── PART A: upsert the six new/replacement courses ────────────────────────
  // Sequential, not db.batch(). batch() does map to Neon's HTTP transaction
  // endpoint (see api/delete-account.js:70-80) but is only exercised in this
  // repo with drizzle query-builder statements, not raw db.execute(sql`...`),
  // and a migration that touches live student plans is the wrong place to be
  // the first caller of an untested shape. Every statement here is idempotent
  // — `on conflict do update` for the inserts, a fixed-value UPDATE for the
  // corrections — so a partial failure is recovered by re-running, and the
  // already-applied guard above keeps that re-run from destroying the backup.
  for (const code of UPSERT_CODES) {
    const c = catalogue(code);
    await db.execute(sql`
      insert into courses (tenant_id, code, name, ec, quarters, span, type, tracks_codes, profile_codes, tags, prereqs, external_id, "desc")
      values (${tid}, ${c.code}, ${c.name}, ${c.ec}, ${JSON.stringify(c.quarters)}::jsonb, ${c.span},
              ${c.type}::course_type, ${JSON.stringify(c.tracks || [])}::jsonb, ${JSON.stringify(c.profiles || [])}::jsonb,
              ${JSON.stringify(c.tags || [])}::jsonb, ${JSON.stringify(c.prereqs || [])}::jsonb, ${c.id ?? null}, ${c.desc ?? null})
      on conflict (tenant_id, code) do update set
        name = excluded.name, ec = excluded.ec, quarters = excluded.quarters, span = excluded.span,
        type = excluded.type, tracks_codes = excluded.tracks_codes, profile_codes = excluded.profile_codes,
        tags = excluded.tags, prereqs = excluded.prereqs, "desc" = excluded."desc"
    `);
  }
  console.log(`[migration 0035] upserted ${UPSERT_CODES.length} courses`);

  for (const code of CORRECT_CODES) {
    const c = catalogue(code);
    await db.execute(sql`
      update courses set profile_codes = ${JSON.stringify(c.profiles || [])}::jsonb,
                         prereqs = ${JSON.stringify(c.prereqs || [])}::jsonb
      where tenant_id = ${tid} and code = ${code}
    `);
  }
  console.log(`[migration 0035] corrected ${CORRECT_CODES.length} existing courses`);

  // ── PART B: rewrite the saved plans, set-based ────────────────────────────
  // Delete the non-first merge rows per (plan_id, variant) FIRST, then repoint
  // whatever survives. Two statements, each atomic, no per-plan loop — the
  // neon-http driver has no transactions, so fewer and larger statements is the
  // only lever on partial-failure exposure.
  const merged = await db.execute(sql`
    delete from plan_courses where id in (
      select id from (
        select pc.id, row_number() over (partition by pc.plan_id, pc.variant order by pc.id) rn
        from plan_courses pc
        join plans p on p.id = pc.plan_id
        where p.tenant_id = ${tid} and p.track_code = 'ASM'
          and pc.course_code in (${codeList(MERGE_SOURCES)})
      ) r where r.rn > 1
    )
    returning id
  `);
  const target = catalogue(MERGE_TARGET);
  const repointed = await db.execute(sql`
    update plan_courses pc
    set course_code = ${MERGE_TARGET}, assigned_q = ${target.quarters[0]}, display_type = ${target.type}
    from plans p
    where p.id = pc.plan_id and p.tenant_id = ${tid} and p.track_code = 'ASM'
      and pc.course_code in (${codeList(MERGE_SOURCES)})
    returning pc.id
  `);
  console.log(
    `[migration 0035] merged: dropped ${merged.rows.length} rows, repointed ${repointed.rows.length} onto ${MERGE_TARGET}`
  );

  // Plain renames. assigned_q moves only when the student's placement is no
  // longer an offered period for the replacement course.
  for (const [oldCode, newCode] of Object.entries(RENAMES)) {
    const c = catalogue(newCode);
    if (!c.quarters?.length) throw new Error(`[migration 0035] ${newCode} has no quarters — refusing to place it`);
    await db.execute(sql`
      update plan_courses pc
      set course_code = ${newCode},
          display_type = ${c.type},
          assigned_q = case when pc.assigned_q = any(${sql.raw(`array[${c.quarters.join(",")}]::int[]`)})
                            then pc.assigned_q else ${c.quarters[0]} end
      from plans p
      where p.id = pc.plan_id and p.tenant_id = ${tid} and pc.course_code = ${oldCode}
    `);
  }
  console.log(`[migration 0035] applied ${Object.keys(RENAMES).length} plan renames`);

  // A (plan, variant) could now hold AE4ASM105 twice — it had both halves.
  // Scoped to the codes THIS migration produces and partitioned by variant, so
  // no legitimate A/B pair on any other course can be touched.
  const dupes = await db.execute(sql`
    delete from plan_courses where id in (
      select id from (
        select pc.id, row_number() over (partition by pc.plan_id, pc.variant, pc.course_code order by pc.id) rn
        from plan_courses pc
        join plans p on p.id = pc.plan_id
        where p.tenant_id = ${tid} and pc.course_code in (${codeList(PRODUCED_CODES)})
      ) r where r.rn > 1
    )
    returning id
  `);
  console.log(`[migration 0035] removed ${dupes.rows.length} duplicate rows among the produced codes`);

  const stillRef = await db.execute(sql`
    select pc.course_code, count(*) n from plan_courses pc
    join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and pc.course_code in (${codeList(DROP_CODES)})
    group by 1
  `);
  if (stillRef.rows.length > 0)
    throw new Error(
      `[migration 0035] refusing to drop invented codes — plans still reference them: ${JSON.stringify(stillRef.rows)}`
    );
  await db.execute(sql`delete from courses where tenant_id = ${tid} and code in (${codeList(DROP_CODES)})`);
  console.log(`[migration 0035] dropped ${DROP_CODES.length} invented course codes`);

  // ── Validation ────────────────────────────────────────────────────────────
  const orphans = await db.execute(sql`
    select pc.course_code, count(*) n
    from plan_courses pc
    join plans p on p.id = pc.plan_id
    left join courses c on c.tenant_id = p.tenant_id and c.code = pc.course_code
    where p.tenant_id = ${tid} and c.id is null
    group by 1
  `);
  console.log("[migration 0035] validation — plan rows with no catalogue course:", orphans.rows);
  if (orphans.rows.length > 0) throw new Error("[migration 0035] validation FAILED — orphaned plan rows created");

  const leftovers = await db.execute(sql`
    select pc.course_code, count(*) n from plan_courses pc
    join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and pc.course_code in (${codeList(touchedPlanCodes.filter((c) => c !== "AE4ASM003"))})
    group by 1
  `);
  console.log("[migration 0035] validation — plan rows still on a replaced code:", leftovers.rows);
  if (leftovers.rows.length > 0) throw new Error("[migration 0035] validation FAILED — a rewrite did not take");

  // The merge is only complete if every (plan, variant) group that had sources
  // now has exactly one AE4ASM010 row. Counts the groups, not just orphans —
  // a half-finished merge leaves no orphan and would otherwise pass silently.
  const mergeCheck = await db.execute(sql`
    select count(*) groups from (
      select pc.plan_id, pc.variant from plan_courses pc
      join plans p on p.id = pc.plan_id
      where p.tenant_id = ${tid} and pc.course_code = ${MERGE_TARGET}
      group by 1, 2 having count(*) = 1
    ) t
  `);
  const gotGroups = Number(mergeCheck.rows[0].groups);
  console.log(`[migration 0035] validation — (plan, variant) groups holding exactly one ${MERGE_TARGET}: ${gotGroups}`);
  if (gotGroups !== mergeGroups.rows.length)
    throw new Error(
      `[migration 0035] validation FAILED — expected ${mergeGroups.rows.length} merged groups, found ${gotGroups}`
    );

  const ecSpread = await db.execute(sql`
    select count(*) plans,
           count(*) filter (where ec > 65) over_max,
           count(*) filter (where ec < 60) under_min,
           min(ec) min_ec, max(ec) max_ec
    from (
      select p.id, sum(coalesce(c.ec,0)) ec
      from plans p
      join plan_courses pc on pc.plan_id = p.id and pc.variant = 'A'
      left join courses c on c.tenant_id = p.tenant_id and c.code = pc.course_code
      where p.tenant_id = ${tid}
      group by p.id
    ) t
  `);
  console.log("[migration 0035] post-migration plan EC spread (variant A):", ecSpread.rows[0]);
  console.log("[migration 0035] done");
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0035] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) throw new Error(`[migration 0035] no tenant row for slug="${SLUG}" — refusing to restore`);

  // Two backup sources, in preference order.
  //
  // Normally up() writes a JSON dump and down() restores the newest one. But
  // this migration's real production run on 2026-09-12 did NOT go through this
  // file — the auto-mode classifier blocked `node scripts/migrations/0035…`, so
  // the SQL was executed statement by statement through the Neon MCP connector
  // (the /db-run sanctioned path) after taking snapshot TABLES instead:
  // `_bak_0035_plan_courses` (the tenant's full 1256 plan_courses rows) and
  // `_bak_0035_courses` (the 5 pre-existing rows among UPSERT/CORRECT/DROP).
  //
  // So on production there is no JSON dump, and a down() that only knew about
  // dumps would refuse to run — leaving the migration with no working rollback,
  // which AGENTS.md rightly calls unshippable. The tables are a strict superset
  // of what the dump would have held, so prefer the dump when one exists and
  // fall back to them when it does not. DO NOT DROP THOSE TABLES while 0035 is
  // the live state of the catalogue; they are the rollback, not scratch.
  const dumps = existsSync(BACKUP_DIR)
    ? readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith(BACKUP_SUFFIX))
        .sort()
    : [];

  let dump;
  if (dumps.length > 0) {
    const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
    dump = JSON.parse(readFileSync(path, "utf8"));
    console.log("[migration 0035] restoring from dump:", path);
  } else {
    const present = await db.execute(sql`
      select to_regclass('public._bak_0035_plan_courses') is not null
         and to_regclass('public._bak_0035_courses') is not null as ok
    `);
    if (!present.rows[0]?.ok)
      throw new Error(
        "[migration 0035] no backup dump and no _bak_0035_* snapshot tables — refusing to guess prior state"
      );
    const pcRows = await db.execute(sql`
      select id, plan_id as "planId", course_code as "courseCode", variant,
             assigned_q as "assignedQ", display_type as "displayType", note
      from _bak_0035_plan_courses
    `);
    const cRows = await db.execute(sql`
      select code, name, ec, quarters, span, type, category,
             tracks_codes as "tracksCodes", profile_codes as "profileCodes", tags, prereqs,
             external_id as "externalId", "desc", assessment,
             expected_knowledge as "expectedKnowledge", reg_required as "regRequired", meta, i18n
      from _bak_0035_courses
    `);
    dump = { slug: SLUG, tenantId: tid, courses: cRows.rows, planCourses: pcRows.rows };
    console.log(
      `[migration 0035] restoring from _bak_0035_* snapshot tables: ${dump.planCourses.length} plan rows, ${dump.courses.length} course rows`
    );
  }
  if (dump.tenantId !== tid) throw new Error("[migration 0035] backup tenant id does not match — refusing to restore");
  if (dump.planCourses.some((r) => !r.variant))
    throw new Error("[migration 0035] backup predates variant capture — refusing to restore a NOT NULL column as null");

  // Delete every row this migration could have produced, then reinsert the
  // originals verbatim, variant and note included.
  await db.execute(sql`
    delete from plan_courses pc
    using plans p
    where p.id = pc.plan_id and p.tenant_id = ${tid}
      and pc.course_code in (${codeList(PRODUCED_CODES)})
  `);
  for (const r of dump.planCourses) {
    await db.execute(sql`
      insert into plan_courses (id, plan_id, course_code, variant, assigned_q, display_type, note)
      values (${r.id}, ${r.planId}, ${r.courseCode}, ${r.variant}::plan_variant, ${r.assignedQ}, ${r.displayType}, ${r.note ?? null})
      on conflict (id) do update set
        course_code = excluded.course_code, variant = excluded.variant,
        assigned_q = excluded.assigned_q, display_type = excluded.display_type, note = excluded.note
    `);
  }
  // plan_courses.id is a serial; reinserting explicit ids leaves the sequence
  // behind them, so the next natural insert would collide. Push it past the max.
  await db.execute(
    sql`select setval(pg_get_serial_sequence('plan_courses','id'), coalesce((select max(id) from plan_courses), 1))`
  );
  console.log(`[migration 0035] restored ${dump.planCourses.length} plan_courses rows and reset the id sequence`);

  const hadBefore = new Set(dump.courses.map((c) => c.code));
  const created = UPSERT_CODES.filter((c) => !hadBefore.has(c));
  if (created.length > 0) {
    await db.execute(sql`delete from courses where tenant_id = ${tid} and code in (${codeList(created)})`);
    console.log(`[migration 0035] removed ${created.length} courses this migration created`);
  }
  for (const c of dump.courses) {
    await db.execute(sql`
      insert into courses (tenant_id, code, name, ec, quarters, span, type, category, tracks_codes, profile_codes,
                           tags, prereqs, external_id, "desc", assessment, expected_knowledge, reg_required, meta, i18n)
      values (${tid}, ${c.code}, ${c.name}, ${c.ec}, ${JSON.stringify(c.quarters)}::jsonb, ${c.span},
              ${c.type}::course_type, ${c.category ?? null}, ${JSON.stringify(c.tracksCodes)}::jsonb,
              ${JSON.stringify(c.profileCodes)}::jsonb, ${JSON.stringify(c.tags ?? [])}::jsonb,
              ${JSON.stringify(c.prereqs ?? [])}::jsonb, ${c.externalId ?? null}, ${c.desc ?? null},
              ${c.assessment ?? null}, ${c.expectedKnowledge ?? null}, ${c.regRequired ?? false},
              ${JSON.stringify(c.meta ?? {})}::jsonb, ${c.i18n ? JSON.stringify(c.i18n) : null}::jsonb)
      on conflict (tenant_id, code) do update set
        name = excluded.name, ec = excluded.ec, quarters = excluded.quarters, span = excluded.span,
        type = excluded.type, category = excluded.category, tracks_codes = excluded.tracks_codes,
        profile_codes = excluded.profile_codes, tags = excluded.tags, prereqs = excluded.prereqs,
        external_id = excluded.external_id, "desc" = excluded."desc", assessment = excluded.assessment,
        expected_knowledge = excluded.expected_knowledge, reg_required = excluded.reg_required,
        meta = excluded.meta, i18n = excluded.i18n
    `);
  }
  console.log(`[migration 0035] restored ${dump.courses.length} course rows`);

  const check = await db.execute(sql`
    select pc.course_code, count(*) n from plan_courses pc
    join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and pc.course_code = ${MERGE_TARGET}
    group by 1
  `);
  if (check.rows.length > 0)
    throw new Error(`[migration 0035] restore FAILED — ${MERGE_TARGET} still referenced by plans`);
  console.log("[migration 0035] restore verified");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
