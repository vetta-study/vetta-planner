#!/usr/bin/env node
// 0029-tudelft-drop-fabricated-prereqs.js
//
// Removes four prerequisite edges on tenant `tudelft` that the official TU Delft
// study guide does not publish, and that are additionally impossible to satisfy
// in ANY ordering because the prerequisite is never offered strictly before the
// course requiring it (`orderingIsSchedulable`, src/lib/validation.js:250 —
// min(prereq periods) < max(dependent periods)):
//
//   AE4870B    "Re-Entry Systems"                      Q2    <- AE4870A    Q3
//   AE4263     "Modelling, Simulation and Application…" Q2+Q3 <- AE4206-24  Q3
//   AE4351     "Robust Flight Control"                 Q4    <- AE4311     Q4
//   AE4463P-23 "Advanced Aircraft Noise Modelling…"    Q2    <- AE4260A    Q2
//
// These are the only four such edges among the catalogue's 38. The other 34 are
// left untouched, including AE4351's SECOND prerequisite AE4301, which the study
// guide does list as mandatory and which is schedulable.
//
// Evidence, read off the official curriculum API
// (https://curriculum.tudelft.nl/publisher/api/v0/opleidingen — the same source
// scripts/fetch-tudelft-descriptions.mjs uses) for BOTH published academic years
// 2025-2026 and 2026-2027. All four have an empty cr_required_course, and their
// published expected prior knowledge names something else entirely:
//
//   AE4870B     "AE3212-I Aerospace Flight Dynamics & Simulation"  (a BSc course)
//   AE4263      AE1241 / AE2230-II / AE1205 / ME45001              (all BSc)
//   AE4351      "Mandatory: WI2056LR, AE4301, MATLAB/Simulink"     (AE4311 absent)
//   AE4463P-23  publishes nothing at all
//
// The quarters were checked in the same pass and are CORRECT (official periods:
// AE4870A [3], AE4870B [2], AE4206-24 [3], AE4263 [2,3], AE4311 [4], AE4351 [4],
// AE4260A [2], AE4463P-23 [2]), so this is a prerequisite-data defect and NOT
// the "swap the quarters" fix NEXT-STEPS.md hypothesised.
//
// Impact if left, and it differs by pair (getConflicts' isRemediable,
// src/lib/validation.js:275):
//   - AE4351 and AE4463P-23 are ELECTIVES on both sides, so the pair stays
//     "remediable" and getSubmissionGate reports prerequisite_ordering as HARD
//     BLOCKING. A student holding either pair cannot submit at all, and the only
//     remedy offered is to drop a course they are entitled to take.
//   - AE4870B and AE4263 are compulsory on both sides, so they are downgraded to
//     an acknowledgement — a permanent warning the student can never clear.
//
// Usage (up):   node scripts/migrations/0029-tudelft-drop-fabricated-prereqs.js
// Usage (down): node scripts/migrations/0029-tudelft-drop-fabricated-prereqs.js --down
//
// Follows /db-run discipline: prints the current database before any mutation,
// mutates in ONE statement (neon-http has no transaction support), dumps the
// prior rows verbatim before writing, and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tudelft";
// code -> the single fabricated prereq to drop from that course's array
const DROP = {
  AE4870B: "AE4870A",
  AE4263: "AE4206-24",
  AE4351: "AE4311",
  "AE4463P-23": "AE4260A",
};
const CODES = Object.keys(DROP);
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-drop-fabricated-prereqs.json";

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({ id: schema.courses.id, code: schema.courses.code, prereqs: schema.courses.prereqs })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

async function up() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0029] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0029] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0029] none of the four course codes exist for this tenant — nothing to do");
    return;
  }

  console.log("[migration 0029] before:");
  for (const r of before) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.prereqs)}`);

  // Decide on a real change BEFORE writing a backup — see 0016's comment: an
  // idempotent re-run would otherwise overwrite the one dump holding the true
  // pre-migration state, and --down restores the newest dump.
  const toChange = before.filter((r) => (r.prereqs || []).includes(DROP[r.code]));
  if (toChange.length === 0) {
    console.log("[migration 0029] no row still carries its fabricated prereq — already applied");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0029] backup written:", backupPath);

  // ONE statement covering every matched row: neon-http throws on
  // db.transaction(), so a per-row loop would be genuinely non-atomic. The
  // `prereqs @> drop_code` guard makes each arm idempotent — a re-run matches
  // nothing. Only the named code is removed; any other prereq on the row keeps
  // its original position (`with ordinality` + `order by ord`).
  await db.execute(sql`
    update courses c
    set prereqs = coalesce(
      (
        select jsonb_agg(elem order by ord)
        from jsonb_array_elements(c.prereqs) with ordinality as t(elem, ord)
        where elem <> v.drop_code
      ),
      '[]'::jsonb
    )
    from (values ${sql.join(
      toChange.map((r) => sql`(${r.id}::int, ${JSON.stringify(DROP[r.code])}::jsonb)`),
      sql`, `
    )}) as v(id, drop_code)
    where c.id = v.id
      and c.prereqs @> v.drop_code
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0029] after:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.prereqs)}`);

  const stillWrong = after.filter((r) => (r.prereqs || []).includes(DROP[r.code]));
  if (stillWrong.length > 0)
    throw new Error(
      `[migration 0029] validation FAILED — still carrying it: ${stillWrong.map((r) => r.code).join(", ")}`
    );

  // Post-migration validation over the WHOLE tenant catalogue, not just the four
  // rows: no prerequisite anywhere may be unsatisfiable. Mirrors
  // orderingIsSchedulable exactly — min(prereq periods) < max(dependent
  // periods) — so a same-quarter pair counts as unsatisfiable too, which is how
  // AE4351 and AE4463P-23 were found in the first place.
  const all = await db
    .select({ code: schema.courses.code, quarters: schema.courses.quarters, prereqs: schema.courses.prereqs })
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tid));
  const byCode = new Map(all.map((r) => [r.code, r]));
  const backwards = [];
  for (const dep of all) {
    for (const p of dep.prereqs || []) {
      const req = byCode.get(p);
      if (!req?.quarters?.length || !dep.quarters?.length) continue;
      if (!(Math.min(...req.quarters) < Math.max(...dep.quarters))) backwards.push(`${dep.code} <- ${p}`);
    }
  }
  console.log(
    `[migration 0029] unsatisfiable prereq edges remaining: ${backwards.length}${backwards.length ? ` (${backwards.join(", ")})` : ""}`
  );
  if (backwards.length > 0)
    throw new Error("[migration 0029] validation FAILED — an unsatisfiable prereq edge remains");
  console.log("[migration 0029] done");
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0029] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0029] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0029] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0029] restoring from:", path);

  // Single statement, same reason as up(). Restores each row's prereqs verbatim.
  await db.execute(sql`
    update courses c
    set prereqs = v.p
    from (values ${sql.join(
      rows.map((r) => sql`(${r.id}::int, ${JSON.stringify(r.prereqs)}::jsonb)`),
      sql`, `
    )}) as v(id, p)
    where c.id = v.id
  `);

  const tid = await tenantId(db);
  const after = await affectedRows(db, tid);
  console.log("[migration 0029] after restore:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.prereqs)}`);

  // Assert the restore actually landed, rather than only printing it — a silent
  // partial restore would otherwise read as success (0028's down() pattern).
  const want = new Map(rows.map((r) => [r.id, JSON.stringify(r.prereqs)]));
  const mismatched = after.filter((r) => want.has(r.id) && JSON.stringify(r.prereqs) !== want.get(r.id));
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0029] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0029] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());
process.exit(0);
