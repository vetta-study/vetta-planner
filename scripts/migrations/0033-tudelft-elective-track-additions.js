#!/usr/bin/env node
// 0033-tudelft-elective-track-additions.js
//
// Widens `tracks_codes` for 10 tenant `tudelft` elective courses whose row
// undercounts which tracks' students can take them, per the current TU Delft
// study guide (scripts/catalogues/tudelft-fields-audit.json, regenerated
// 2026-09-11). Founder directive 2026-09-11: the study guide is the real
// source of data — this is the safe subset of the 103-diff tracks/profiles
// backlog: every course here has type="elective", so widening tracks_codes
// can only ADD candidate-pool eligibility via isEligibleForStudent()
// (src/lib/validation.js:141-147) and never invalidates a plan, because
// isCompulsory() (src/lib/validation.js:117-122) never fires for type
// "elective" regardless of what's in tracks_codes.
//
// code -> tracks_codes change (superset of the current one):
//   AE4117       [AWE]        -> [ASM,AWE]
//   AE4138-18    [AWE]        -> [AWE,FPP]
//   AE4139       [AWE]        -> [AWE,FPP]
//   AE4260A      [AWE]        -> [AWE,CO,FPP]
//   AE4260B      [AWE]        -> [AWE,CO,FPP]
//   AE4314-21    [CO]         -> [CO,FPP]
//   AE4350       [CO,SP]      -> [ASM,CO,FPP,SP]
//   ME46060      [AWE,SP]     -> [AWE,FPP,SP]
//   MS43310      [FPP,SP]     -> [ASM,FPP,SP]
//   ME45165SET   [SP]         -> [ASM,SP]
//
// Deliberately EXCLUDED from this "safe" bucket, unlike migration 0032 which
// fixes everything regardless of risk class:
//   - AE4446, AE4465, AE4463P-23, AE4324: study guide shows tracks_codes
//     [] -> [some tracks]. Our tracks_codes=[] currently means "open to
//     ALL tracks" per isEligibleForStudent's documented semantics — writing
//     a non-empty array would NARROW eligibility, not widen it. That is the
//     opposite of a pure addition and needs a human read of whether TU Delft
//     genuinely restricts these or just doesn't advertise them under every
//     track's page.
//   - AE4ASM003, AE4302, and 19 other type="core"/"profile" courses whose
//     studyGuideOnlyHas tracks would flip isCompulsory() on for a track the
//     raw data does not actually require it for (see migration 0032's
//     comment and this session's report) — a schema question, not a bulk fix.
//   - Every `profiles` diff on every course: TU Delft's "Preferred Electives
//     Profile X" pages list nearly a whole track's elective pool under every
//     profile in it, so studyGuideOnlyHas profile codes are page-design
//     noise, not a narrow per-course signal.
//   - The 2 apparent track REMOVALS (weOnlyHave): AE4ASM003's is a confirmed
//     artifact (its core/compulsory listing page carries no `programmaonderdelen`
//     label at all, so the audit script can't see it — not a real removal).
//     ME45026's is a genuine "not listed under any AE track page" signal but
//     removing it would, per the same open/restricted semantics above, need
//     its own read rather than a bulk rule.
//
// AE4ASM517 also gets a tracks_codes addition (ASM -> ASM,FPP) but is folded
// into migration 0032 instead, since that course also needs a quarters/span
// shift in the same row.
//
// Live blast radius (informational only — not why this bucket was chosen;
// the "safe" classification comes from the elective/isCompulsory argument
// above, which holds regardless of usage): checked against plan_courses for
// tenant tudelft, 2026-09-11. AE4260A 1 plan/1 student, AE4314-21 3/2, AE4350
// 4/2, MS43310 1/1; AE4117, AE4138-18, AE4139, AE4260B, ME46060, ME45165SET
// have zero. None of these students lose anything either way: widening
// tracks_codes only ever adds eligibility, it never removes a course from a
// plan that already has it.
//
// src/data/courses.js was edited to the same values in the same change — the
// pattern migrations 0029/0031/0032 used.
//
// Usage (up):      node scripts/migrations/0033-tudelft-elective-track-additions.js
// Usage (dry run): node scripts/migrations/0033-tudelft-elective-track-additions.js --dry-run
// Usage (down):    node scripts/migrations/0033-tudelft-elective-track-additions.js --down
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
const BACKUP_SUFFIX = "-tudelft-elective-track-additions.json";

// code -> new tracks_codes array (superset of the row's current one; type
// stays "elective" for every one of these — never touches isCompulsory()).
const NEW_TRACKS = {
  AE4117: ["ASM", "AWE"],
  "AE4138-18": ["AWE", "FPP"],
  AE4139: ["AWE", "FPP"],
  AE4260A: ["AWE", "CO", "FPP"],
  AE4260B: ["AWE", "CO", "FPP"],
  "AE4314-21": ["CO", "FPP"],
  AE4350: ["ASM", "CO", "FPP", "SP"],
  ME46060: ["AWE", "FPP", "SP"],
  MS43310: ["ASM", "FPP", "SP"],
  ME45165SET: ["ASM", "SP"],
};
const CODES = Object.keys(NEW_TRACKS);

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      tracksCodes: schema.courses.tracksCodes,
      type: schema.courses.type,
    })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0033] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0033] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0033] none of the 10 course codes exist for this tenant — nothing to do");
    return;
  }

  console.log("[migration 0033] before:");
  for (const r of before) console.log(`  ${r.code.padEnd(11)} type=${r.type} tracks=${JSON.stringify(r.tracksCodes)}`);

  const nonElective = before.filter((r) => r.type !== "elective");
  if (nonElective.length > 0)
    throw new Error(
      `[migration 0033] refusing to run — expected every row to be type="elective" but found: ${nonElective.map((r) => `${r.code}(${r.type})`).join(", ")}`
    );

  const toChange = before.filter((r) => JSON.stringify(r.tracksCodes) !== JSON.stringify(NEW_TRACKS[r.code]));
  if (toChange.length === 0) {
    console.log("[migration 0033] every row already matches — already applied");
    return;
  }
  console.log(`[migration 0033] rows to update: ${toChange.length}`);

  if (dryRun) {
    console.log("[migration 0033] --dry-run: nothing written");
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0033] backup written:", backupPath);

  // Single statement covering every matched row: neon-http has no transaction
  // support. `tracks_codes is distinct from` guards each arm so a re-run is a
  // no-op.
  await db.execute(sql`
    update courses c
    set tracks_codes = v.t
    from (values ${sql.join(
      toChange.map((r) => sql`(${r.id}::int, ${JSON.stringify(NEW_TRACKS[r.code])}::jsonb)`),
      sql`, `
    )}) as v(id, t)
    where c.id = v.id
      and c.tenant_id = ${tid}
      and c.tracks_codes is distinct from v.t
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0033] after:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} type=${r.type} tracks=${JSON.stringify(r.tracksCodes)}`);

  const stillWrong = after.filter((r) => JSON.stringify(r.tracksCodes) !== JSON.stringify(NEW_TRACKS[r.code]));
  if (stillWrong.length > 0)
    throw new Error(`[migration 0033] validation FAILED — did not take: ${stillWrong.map((r) => r.code).join(", ")}`);

  const wrongType = after.filter((r) => r.type !== "elective");
  if (wrongType.length > 0)
    throw new Error(
      `[migration 0033] validation FAILED — type changed unexpectedly: ${wrongType.map((r) => r.code).join(", ")}`
    );

  console.log(`[migration 0033] done — widened tracks_codes for ${toChange.length} courses`);
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0033] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0033] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0033] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0033] restoring from:", path);

  await db.execute(sql`
    update courses c
    set tracks_codes = v.t
    from (values ${sql.join(
      rows.map((r) => sql`(${r.id}::int, ${JSON.stringify(r.tracksCodes)}::jsonb)`),
      sql`, `
    )}) as v(id, t)
    where c.id = v.id
  `);

  const tid = await tenantId(db);
  const after = await affectedRows(db, tid);
  console.log("[migration 0033] after restore:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} tracks=${JSON.stringify(r.tracksCodes)}`);

  const want = new Map(rows.map((r) => [r.id, JSON.stringify(r.tracksCodes)]));
  const mismatched = after.filter((r) => want.has(r.id) && JSON.stringify(r.tracksCodes) !== want.get(r.id));
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0033] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0033] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
