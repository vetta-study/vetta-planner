#!/usr/bin/env node
// 0032-tudelft-quarter-shifts-and-ec.js
//
// Applies the current TU Delft study guide as ground truth for 7 tenant
// `tudelft` courses previously excluded from migration 0031 because the diff
// was a quarter SHIFT/removal or an EC/prereq change rather than a pure
// addition (scripts/catalogues/tudelft-fields-audit.json, regenerated
// 2026-09-11). Founder directive 2026-09-11: the study guide is the real
// source of data, unconditionally — fix all of them regardless of live
// enrollment, since we only support current/future students, not past
// cohorts scheduled under the old (wrong) slot.
//
// code -> field changes (only touched fields listed; blank = unchanged):
//   AE4ASM003   quarters [1]->[3]
//   AE4ASM005   quarters [1]->[2]
//   AE4302      quarters [1]->[2], ec 4->3
//   AE4ASM517   quarters [1,3,4]->[1,3], span 1->2, tracks ["ASM"]->["ASM","FPP"]
//               (tracks addition is a pure widening — type is "elective", so
//               isCompulsory() never fires on it; see src/lib/validation.js:117-122)
//   AE4ASM505   quarters [3]->[4], prereqs ["AE4ASM003"]->[] (the study guide
//               lists no prerequisite for this course — same "drop a
//               fabricated prereq" pattern as migration 0029)
//   AE4ASM526   quarters [4]->[3]
//   SET3135     quarters [3]->[2]
//
// Deliberately NOT touched here even though the study guide shows more:
//   - `tracks` additions for AE4ASM003 (SP/FPP) and AE4302 (SP): both are
//     type="core", so isCompulsory() treats every listed track as REQUIRED
//     (src/lib/validation.js:118). Adding a track there would make the
//     course compulsory for Space/FPP students, which the raw study-guide
//     rows do not support (those rows list it as an elective/"Preferred
//     Electives" page, not a core-curriculum page) — see the schema-gap
//     write-up in this session's report. Needs a schema change or a founder
//     call, not a bulk migration.
//   - `profiles` diffs on every one of these 7: TU Delft's "Preferred
//     Electives Profile X" pages list nearly a track's entire elective pool
//     under every profile, so the studyGuideOnlyHas profile codes are noise
//     for our narrower per-course profile tagging, not a correction.
//
// Live blast radius (informational only — founder has explicitly said not to
// gate on this): AE4ASM003 50 plans/16 students, AE4ASM005 45/12, AE4302
// 8/7, AE4ASM526 3/2, AE4ASM517 2/2, SET3135 1/1, AE4ASM505 0 (checked via
// plan_courses against tenant tudelft, 2026-09-11).
//
// src/data/courses.js was edited to the same values in the same change — the
// pattern migrations 0029/0031 used — this migration is what makes it live
// for students, who are served from the `courses` table, not the source file.
//
// Usage (up):      node scripts/migrations/0032-tudelft-quarter-shifts-and-ec.js
// Usage (dry run): node scripts/migrations/0032-tudelft-quarter-shifts-and-ec.js --dry-run
// Usage (down):    node scripts/migrations/0032-tudelft-quarter-shifts-and-ec.js --down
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
const BACKUP_SUFFIX = "-tudelft-quarter-shifts-and-ec.json";

// code -> desired final state for every touched column. Fields not listed
// here for a given code keep their current row value (read from `before`).
const NEW_VALUES = {
  AE4ASM003: { quarters: [3] },
  AE4ASM005: { quarters: [2] },
  AE4302: { quarters: [2], ec: 3 },
  AE4ASM517: { quarters: [1, 3], span: 2, tracksCodes: ["ASM", "FPP"] },
  AE4ASM505: { quarters: [4], prereqs: [] },
  AE4ASM526: { quarters: [3] },
  SET3135: { quarters: [2] },
};
const CODES = Object.keys(NEW_VALUES);

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      ec: schema.courses.ec,
      quarters: schema.courses.quarters,
      span: schema.courses.span,
      tracksCodes: schema.courses.tracksCodes,
      prereqs: schema.courses.prereqs,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

function desiredRow(row) {
  const patch = NEW_VALUES[row.code];
  return {
    ec: patch.ec ?? row.ec,
    quarters: patch.quarters ?? row.quarters,
    span: patch.span ?? row.span,
    tracksCodes: patch.tracksCodes ?? row.tracksCodes,
    prereqs: patch.prereqs ?? row.prereqs,
  };
}

function rowsEqual(a, b) {
  return (
    a.ec === b.ec &&
    a.span === b.span &&
    JSON.stringify(a.quarters) === JSON.stringify(b.quarters) &&
    JSON.stringify(a.tracksCodes) === JSON.stringify(b.tracksCodes) &&
    JSON.stringify(a.prereqs) === JSON.stringify(b.prereqs)
  );
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0032] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0032] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0032] none of the 7 course codes exist for this tenant — nothing to do");
    return;
  }

  console.log("[migration 0032] before:");
  for (const r of before)
    console.log(
      `  ${r.code.padEnd(11)} ec=${r.ec} quarters=${JSON.stringify(r.quarters)} span=${r.span} tracks=${JSON.stringify(r.tracksCodes)} prereqs=${JSON.stringify(r.prereqs)}`
    );

  const toChange = before.filter((r) => !rowsEqual(r, desiredRow(r)));
  if (toChange.length === 0) {
    console.log("[migration 0032] every row already matches — already applied");
    return;
  }
  console.log(`[migration 0032] rows to update: ${toChange.length}`);

  if (dryRun) {
    console.log("[migration 0032] --dry-run: nothing written");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0032] backup written:", backupPath);

  // Single statement covering every matched row: neon-http has no transaction
  // support. Whole-row comparison in the WHERE guards against a re-run no-op.
  await db.execute(sql`
    update courses c
    set ec = v.ec, quarters = v.quarters, span = v.span, tracks_codes = v.tracks_codes, prereqs = v.prereqs
    from (values ${sql.join(
      toChange.map((r) => {
        const d = desiredRow(r);
        return sql`(${r.id}::int, ${d.ec}::real, ${JSON.stringify(d.quarters)}::jsonb, ${d.span}::int, ${JSON.stringify(d.tracksCodes)}::jsonb, ${JSON.stringify(d.prereqs)}::jsonb)`;
      }),
      sql`, `
    )}) as v(id, ec, quarters, span, tracks_codes, prereqs)
    where c.id = v.id
      and c.tenant_id = ${tid}
      and (c.ec is distinct from v.ec or c.quarters is distinct from v.quarters or c.span is distinct from v.span
           or c.tracks_codes is distinct from v.tracks_codes or c.prereqs is distinct from v.prereqs)
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0032] after:");
  for (const r of after)
    console.log(
      `  ${r.code.padEnd(11)} ec=${r.ec} quarters=${JSON.stringify(r.quarters)} span=${r.span} tracks=${JSON.stringify(r.tracksCodes)} prereqs=${JSON.stringify(r.prereqs)}`
    );

  const stillWrong = after.filter((r) => !rowsEqual(r, desiredRow(r)));
  if (stillWrong.length > 0)
    throw new Error(`[migration 0032] validation FAILED — did not take: ${stillWrong.map((r) => r.code).join(", ")}`);

  console.log(`[migration 0032] done — updated ${toChange.length} courses`);
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0032] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0032] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0032] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0032] restoring from:", path);

  await db.execute(sql`
    update courses c
    set ec = v.ec, quarters = v.quarters, span = v.span, tracks_codes = v.tracks_codes, prereqs = v.prereqs
    from (values ${sql.join(
      rows.map(
        (r) =>
          sql`(${r.id}::int, ${r.ec}::real, ${JSON.stringify(r.quarters)}::jsonb, ${r.span}::int, ${JSON.stringify(r.tracksCodes)}::jsonb, ${JSON.stringify(r.prereqs)}::jsonb)`
      ),
      sql`, `
    )}) as v(id, ec, quarters, span, tracks_codes, prereqs)
    where c.id = v.id
  `);

  const tid = await tenantId(db);
  const after = await affectedRows(db, tid);
  console.log("[migration 0032] after restore:");
  for (const r of after)
    console.log(`  ${r.code.padEnd(11)} ec=${r.ec} quarters=${JSON.stringify(r.quarters)} span=${r.span}`);

  const wantByRow = new Map(rows.map((r) => [r.id, r]));
  const mismatched = after.filter((r) => wantByRow.has(r.id) && !rowsEqual(r, wantByRow.get(r.id)));
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0032] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0032] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
