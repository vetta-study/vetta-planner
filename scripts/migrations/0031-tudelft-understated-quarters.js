#!/usr/bin/env node
// 0031-tudelft-understated-quarters.js
//
// Widens `quarters` for 15 tenant `tudelft` courses whose row understates when
// the course is actually offered, per the current TU Delft study guide
// (scripts/catalogues/tudelft-fields-audit.json, regenerated 2026-09-11 against
// src/data/courses.js post-PR-115). All 15 are span=1 courses where the study
// guide lists more DISTINCT starting quarters than we have — this is a pure
// addition (our quarters is a strict subset of the study guide's), so it can
// only ADD legal placements via allowedPeriods()
// (src/lib/planStructure.js:95) and can never invalidate an existing plan.
//
// Excluded from the audit's raw 69 quarters/span diffs, deliberately:
//   - 27 span=2 courses where the "diff" is only the study guide listing both
//     occupied periods (start + span - 1) while ours lists just the start —
//     already fully correct once span is accounted for (verified against
//     migration 0029's own confirmation for AE4263: official periods [2,3]
//     match quarters=[2],span=2 exactly).
//   - 20 span=1 courses flagged as "span differs" where span=1 with
//     quarters.length>1 is the deliberate isPickOne semantic
//     (src/lib/courseHelpers.js:23) — "take it in any ONE of these quarters" —
//     not a bug.
//   - 7 courses where the study guide shows a full quarter SHIFT or a
//     REMOVAL rather than a pure addition (AE4ASM003, AE4ASM005, AE4302,
//     AE4ASM517, AE4ASM505, AE4ASM526, SET3135): shifting or removing a slot
//     CAN invalidate a plan already scheduled there, and touches the "which
//     academic year" question already open in NEXT-STEPS. Left for a founder
//     read via /curriculum-data-fix, not bulk-applied here.
//
// Live blast radius (informational only — every change here is additive):
//   AE4422-20 has 2 plans/2 students; the other 14 have zero live usage
//   (checked via plan_courses against tenant tudelft, 2026-09-11).
//
// code -> new quarters array (superset of the current one, same span=1):
//   AE4422-20   [3]   -> [3,4]
//   TPM414A     [1]   -> [1,3]
//   ME45042     [1]   -> [1,2]
//   ME41056     [3]   -> [3,4]
//   BM41040     [3]   -> [3,4]
//   ME41096     [1]   -> [1,2]
//   ME46115-25  [1]   -> [1,2]
//   ME41085     [3]   -> [3,4]
//   ME46015-23  [3]   -> [3,4]
//   ME45155     [3]   -> [3,4]
//   ME46110     [1]   -> [1,2,3,4]
//   ME46310-25  [3]   -> [3,4]
//   ME46072     [3]   -> [3,4]
//   ME44110     [3]   -> [3,4]
//   ME44311     [3]   -> [3,4]
//
// src/data/courses.js was edited to the same values in the same change (the
// pattern PR #115 used for migration 0029) — this migration is what makes it
// live for students, who are served from the `courses` table, not the source
// file.
//
// Usage (up):      node scripts/migrations/0031-tudelft-understated-quarters.js
// Usage (dry run): node scripts/migrations/0031-tudelft-understated-quarters.js --dry-run
// Usage (down):    node scripts/migrations/0031-tudelft-understated-quarters.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-understated-quarters.json";

// code -> new quarters array (superset of the row's current one; span stays 1).
const NEW_QUARTERS = {
  "AE4422-20": [3, 4],
  TPM414A: [1, 3],
  ME45042: [1, 2],
  ME41056: [3, 4],
  BM41040: [3, 4],
  ME41096: [1, 2],
  "ME46115-25": [1, 2],
  ME41085: [3, 4],
  "ME46015-23": [3, 4],
  ME45155: [3, 4],
  ME46110: [1, 2, 3, 4],
  "ME46310-25": [3, 4],
  ME46072: [3, 4],
  ME44110: [3, 4],
  ME44311: [3, 4],
};
const CODES = Object.keys(NEW_QUARTERS);

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      quarters: schema.courses.quarters,
      span: schema.courses.span,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0031] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0031] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0031] none of the 15 course codes exist for this tenant — nothing to do");
    return;
  }

  console.log("[migration 0031] before:");
  for (const r of before) console.log(`  ${r.code.padEnd(11)} quarters=${JSON.stringify(r.quarters)} span=${r.span}`);

  const toChange = before.filter((r) => JSON.stringify(r.quarters) !== JSON.stringify(NEW_QUARTERS[r.code]));
  if (toChange.length === 0) {
    console.log("[migration 0031] every row already matches — already applied");
    return;
  }
  console.log(`[migration 0031] rows to update: ${toChange.length}`);

  if (dryRun) {
    console.log("[migration 0031] --dry-run: nothing written");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0031] backup written:", backupPath);

  // Single statement covering every matched row: neon-http has no transaction
  // support. `quarters is distinct from` guards each arm so a re-run is a
  // no-op.
  await db.execute(sql`
    update courses c
    set quarters = v.q
    from (values ${sql.join(
      toChange.map((r) => sql`(${r.id}::int, ${JSON.stringify(NEW_QUARTERS[r.code])}::jsonb)`),
      sql`, `
    )}) as v(id, q)
    where c.id = v.id
      and c.tenant_id = ${tid}
      and c.quarters is distinct from v.q
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0031] after:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} quarters=${JSON.stringify(r.quarters)} span=${r.span}`);

  const stillWrong = after.filter((r) => JSON.stringify(r.quarters) !== JSON.stringify(NEW_QUARTERS[r.code]));
  if (stillWrong.length > 0)
    throw new Error(`[migration 0031] validation FAILED — did not take: ${stillWrong.map((r) => r.code).join(", ")}`);

  // Every touched row must still have span consistent with the widened
  // quarters array under the isPickOne semantic (span=1, quarters.length may
  // be >1) — none of these 15 should have picked up a stray span change.
  const wrongSpan = after.filter((r) => r.span !== 1);
  if (wrongSpan.length > 0)
    throw new Error(
      `[migration 0031] validation FAILED — span changed unexpectedly: ${wrongSpan.map((r) => r.code).join(", ")}`
    );

  console.log(`[migration 0031] done — widened quarters for ${toChange.length} courses`);
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0031] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0031] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0031] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0031] restoring from:", path);

  await db.execute(sql`
    update courses c
    set quarters = v.q
    from (values ${sql.join(
      rows.map((r) => sql`(${r.id}::int, ${JSON.stringify(r.quarters)}::jsonb)`),
      sql`, `
    )}) as v(id, q)
    where c.id = v.id
  `);

  const tid = await tenantId(db);
  const after = await affectedRows(db, tid);
  console.log("[migration 0031] after restore:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} quarters=${JSON.stringify(r.quarters)}`);

  const want = new Map(rows.map((r) => [r.id, JSON.stringify(r.quarters)]));
  const mismatched = after.filter((r) => want.has(r.id) && JSON.stringify(r.quarters) !== want.get(r.id));
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0031] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0031] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
