#!/usr/bin/env node
// 0036-tudelft-remove-discontinued-unused-courses.js
//
// Removes two tenant `tudelft` course rows that TU Delft no longer publishes
// for academic year 2026-2027 and that NO saved plan references.
//
//   AE4138-18  CFD 4: Uncertainty Quantification   3 EC, elective, 0 plan rows
//   AE4W30     Wind Resource and Wind Farm Yield   4 EC, elective, 0 plan rows
//
// AE4138-18 is the student report that started this whole line of work
// ("cfd 4 does not exist anymore"). They were right. Migrations 0034 and 0035
// rebuilt the catalogue against the 2026-2027 guide but neither actually
// removed it — 0034 only ever loosened requirements and renamed things, and
// 0035 only touched the six courses it was translating. So CFD 4 kept being
// served to students as a selectable elective after the fix that was supposed
// to address it. This closes that.
//
// Source of truth, re-read 2026-09-12 from the same study-guide dump that
// migrations 0034/0035 were derived from (the `modules` + `program_part`
// search over education 29666, saved during that session):
//   POST https://curriculum.tudelft.nl/publisher/api/v0/opleidingen/items/search
//        ?size=100&offset=N&type_canonical_name=modules|program_part
//        body {"query":"","filters":{"opleiding_filter":["29666"]},"language":"en"}
//
// The dump carries 111 distinct AE4* codes. A bare substring search over the
// whole 3.8 MB payload finds AE4135, AE4136-24 and AE4139 — CFD 4's immediate
// neighbours, and every course 0035 added — but no "AE4138" anywhere. A
// negative from a text search is only worth anything if the haystack is known
// to contain the positives, which is why the neighbours are named here.
//
// SCOPE — deliberately ONLY the two courses with zero plan rows. Five more
// AE4* courses are equally absent from the 2026-2027 guide but ARE held in
// live plans, and they stay exactly as they are:
//
//   AE4ASM001       Design of Lightweight Structures I   49 plan rows
//   AE4ASM101TU-22  Polymer Science                      30 plan rows
//   AE4185          Fluid Flow Data Processing           25 plan rows
//   AE4870B         Re-Entry Systems                     15 plan rows
//   ET4378          Photovoltaic Systems                  1 plan row
//
// Deleting those would orphan 120 plan_courses rows and silently shrink real
// students' plans. Doing it properly needs a `discontinued` flag on courses
// plus UI that renders such a course as held-but-no-longer-offered, which is
// a schema change and a student-facing change, not a data fix. Until then
// they stay listed as electives so the plans that hold them still resolve.
//
// Both deleted courses are type "elective", so no (track, profile) pair's
// compulsory EC total moves and no plan's EC total moves. Nothing in the
// catalogue names either as a prerequisite — asserted in up() before the
// delete rather than trusted, because a dangling prereq is exactly the kind
// of breakage that only shows up later as an unschedulable-pair warning.
//
// src/data/courses.js is edited to match in the same change — the source file
// is the seed, the `courses` table is what api/courses.js actually serves, and
// editing only one of them is how a fix reads as live without being live.
// Specifically: scripts/seed-tudelft.js upserts every row of COURSES with
// onConflictDoUpdate, so a code left in the source but deleted here finds no
// conflicting row on the next reseed and is silently re-INSERTED. Removing
// CFD 4 from the table alone would last exactly until the next seed run.
//
// Usage (up):   node scripts/migrations/0036-tudelft-remove-discontinued-unused-courses.js
//               node scripts/migrations/0036-tudelft-remove-discontinued-unused-courses.js --dry-run
// Usage (down): node scripts/migrations/0036-tudelft-remove-discontinued-unused-courses.js --down

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-remove-discontinued-unused-courses.json";

// The only two codes this migration may ever touch.
const CODES = ["AE4138-18", "AE4W30"];

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

// Every column, so down() can put the rows back byte-for-byte. tenant_id is
// omitted on purpose and reconstructed from the slug at restore time.
const courseRows = (db, tid, codes) =>
  db
    .select({
      code: schema.courses.code,
      name: schema.courses.name,
      ec: schema.courses.ec,
      quarters: schema.courses.quarters,
      span: schema.courses.span,
      type: schema.courses.type,
      category: schema.courses.category,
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

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0036] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0036] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await courseRows(db, tid, CODES);
  console.log(
    `[migration 0036] found ${before.length} of ${CODES.length} target courses:`,
    before.map((r) => r.code)
  );

  // Already-applied guard. Without it a second up() overwrites the backup with
  // post-migration state (both rows gone) and destroys the ability to roll
  // back — down() always restores the newest dump. Same guard as 0034/0035.
  if (before.length === 0) {
    console.log("[migration 0036] neither course is present — already applied");
    return;
  }

  // SAFETY 1 — refuse if any plan holds either course. The whole justification
  // for deleting rather than flagging these two is that nobody has them; if
  // that stopped being true between writing this and running it, deleting
  // would orphan a real student's plan row. Re-checked at run time, not
  // trusted from the analysis that motivated the migration.
  const held = await db.execute(sql`
    select pc.course_code, count(*) n
    from plan_courses pc
    join plans p on p.id = pc.plan_id
    where p.tenant_id = ${tid} and pc.course_code in ${CODES}
    group by pc.course_code
  `);
  if (held.rows.length > 0) {
    throw new Error(
      `[migration 0036] refusing to delete — these courses are held in saved plans: ${JSON.stringify(held.rows)}`
    );
  }
  console.log("[migration 0036] confirmed: 0 plan_courses rows reference either course");

  // SAFETY 2 — refuse if any surviving course names one as a prerequisite.
  // Deleting a prereq target leaves a dangling edge that renders as a
  // permanent "missing from plan" warning the student cannot act on.
  const referenced = await db.execute(sql`
    select code, prereqs
    from courses
    where tenant_id = ${tid}
      and prereqs is not null
      and exists (
        select 1 from jsonb_array_elements_text(prereqs) pr(v)
        where pr.v in ${CODES}
      )
  `);
  if (referenced.rows.length > 0) {
    throw new Error(
      `[migration 0036] refusing to delete — still named as a prerequisite by: ${JSON.stringify(referenced.rows)}`
    );
  }
  console.log("[migration 0036] confirmed: no course names either as a prerequisite");

  if (dryRun) {
    console.log(
      "[migration 0036] --dry-run, stopping before any write. Would delete:",
      before.map((r) => r.code)
    );
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, tenantId: tid, courses: before }, null, 2));
  console.log("[migration 0036] backup written:", backupPath);

  // One statement covering every affected row. The neon-http driver has no
  // interactive transactions (that is what aborted 0016 on its first prod
  // run), so atomicity has to come from the statement itself rather than a
  // BEGIN/COMMIT around several of them.
  const del = await db.execute(sql`
    delete from courses where tenant_id = ${tid} and code in ${CODES}
  `);
  console.log(`[migration 0036] deleted ${del.rowCount ?? "?"} course rows`);

  const after = await courseRows(db, tid, CODES);
  const total = await db.execute(sql`select count(*) n from courses where tenant_id = ${tid}`);
  const orphans = await db.execute(sql`
    select count(*) n
    from plan_courses pc
    join plans p on p.id = pc.plan_id
    left join courses c on c.code = pc.course_code and c.tenant_id = p.tenant_id
    where p.tenant_id = ${tid} and c.code is null
  `);
  console.log("[migration 0036] post-migration validation:", {
    target_rows_remaining: after.length,
    total_courses_for_tenant: Number(total.rows[0].n),
    orphaned_plan_rows: Number(orphans.rows[0].n),
  });
  if (after.length !== 0) throw new Error("[migration 0036] a target course survived the delete");
  if (Number(orphans.rows[0].n) !== 0) throw new Error("[migration 0036] left orphaned plan rows behind");
  console.log("[migration 0036] done");
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0036] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) throw new Error(`[migration 0036] no tenant row for slug="${SLUG}" — refusing to restore`);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0036] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0036] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const dump = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0036] restoring from:", path);
  if (dump.tenantId !== tid) throw new Error("[migration 0036] backup tenant id does not match — refusing to restore");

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
  console.log(`[migration 0036] restored ${dump.courses.length} course rows`);

  const check = await courseRows(db, tid, CODES);
  console.log("[migration 0036] restore verified:", { target_rows_present: check.length });
  if (check.length !== dump.courses.length) throw new Error("[migration 0036] restore did not bring every row back");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
