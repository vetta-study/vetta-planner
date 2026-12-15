#!/usr/bin/env node
// 0039-tudelft-discontinued-and-provenance.js
//
// The half of the 2026-2027 TU Delft curriculum migration that 0034/0035 left
// open, and the reason a student asks "why did my five ASM courses become one
// 15 EC box".
//
// 0035 remapped AE4ASM002 + AE4ASM003 + AE4ASM004 onto the new 15 EC
// AE4ASM010 core, exactly as the study guide says. What it deliberately did
// NOT do — its own comment calls it "a feature, not a fix" — is stop the
// retired courses being offered again. Ten rows were demoted to "elective"
// and left in `courses` so saved plans still resolve to a real name and EC
// (api/_lib/enrichPlanCourses.js:87-95 degrades a missing row to 0 EC). Being
// an ordinary elective, every one of them is still searchable in Browse and
// still a candidate for the AI. An ASM student can therefore add AE4ASM002
// and AE4ASM004 ON TOP of AE4ASM010 — 6 EC paid twice for content that is now
// inside the core — with nothing anywhere saying so.
//
// Re-verified against the study guide's own API on 2026-09-19, education
// 29666, the same source 0034 used:
//   POST https://curriculum.tudelft.nl/publisher/api/v0/opleidingen/items/search
//        ?size=100&offset=N&type_canonical_name=modules
//        {"query":"","filters":{"opleiding_filter":["29666"]},"language":"en"}
// 384 module rows, 201 distinct codes. Every code below is absent from all of
// them; AE4ASM003 is NOT (it survives under FPP and Space electives) and is
// deliberately not in this list.
//
// TWO COLUMNS, both additive and both defaulted, so every tenant that is not
// `tudelft` and every row not named here is byte-identical after this runs.
//
//   discontinued boolean  — no longer offered. Gated in ONE place per surface:
//                           src/lib/coursePool.js (AI, solver, agent tools)
//                           and src/lib/browse/filterPredicate.js (Browse).
//                           NOT gated in validation.js or enrichPlanCourses:
//                           a plan holding one must keep its name and its EC,
//                           or the student drops below minTotalEC on a change
//                           they did not make.
//   replaces     jsonb    — the codes this course was built out of. Drives the
//                           "replaces …" note on the card, and, read backwards
//                           over the catalogue, the "replaced by …" line on
//                           the discontinued one. One column, both directions.
//
// AE4ASM517 also has its span corrected here (2 -> 1). The guide gives it
// cr_course_duration 1 with two start periods, i.e. a one-quarter course
// offered in Q1 AND Q3; span 2 made the planner draw it across Q1-Q2 or
// Q3-Q4 and blocked a quarter the student actually has free. EC unchanged, so
// no plan total moves.
//
// src/data/courses.js (the offline fixture catalogue) is edited to the same
// values in the same change, as 0029-0038 did. That edit alone changes nothing
// for a signed-in student; api/courses.js reads this table.
//
// Usage (up):      node scripts/migrations/0039-tudelft-discontinued-and-provenance.js
// Usage (dry run): node scripts/migrations/0039-tudelft-discontinued-and-provenance.js --dry-run
// Usage (down):    node scripts/migrations/0039-tudelft-discontinued-and-provenance.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, dumps the prior rows for --down, runs a post-migration validation
// query. Idempotent: the DDL is IF NOT EXISTS and the UPDATE is a set to a
// fixed value, so re-running up() is a no-op.
//
// The down-step restores every dumped value AND drops both columns, so a
// Vercel code rollback (which reverts code but never schema) leaves a database
// this migration can fully undo. It refuses to guess: no dump, no down.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-discontinued.json";

// Retired for 2026-2027 — absent from every one of the 384 guide module rows.
// The successor column says what took its place, or null where TU Delft simply
// dropped the course. Kept here only as documentation; the machine-readable
// direction is REPLACES below, so there is one source for the pairing.
const DISCONTINUED = [
  "AE4ASM001", //                          dropped, no successor
  "AE4ASM002", //                          -> folded into AE4ASM010
  "AE4ASM004", //                          -> folded into AE4ASM010
  "AE4ASM101TU-22", //                     dropped, no successor
  "AE4ASM521", //                          -> AE4ASM521-26 (3 EC -> 5 EC)
  "AE4870B", //                            dropped, no successor
  "AE4W13", //                             -> AE4W32 (3 EC)
  "AE4261", //                             -> AE4261-26 (3 EC -> 4 EC)
  "AE4185", //                             dropped, no successor
  "ET4378", //                             dropped, no successor
];

// successor code -> the codes it was built out of. AE4ASM010's own study-guide
// entry names its three, verbatim: "a redesign of the following courses
// (AE4ASM002 …; AE4ASM003 …; AE4ASM004 …)". AE4ASM003 appears here although it
// is NOT discontinued — for an ASM student its content moved into the core,
// while an FPP or Space student still takes it standalone. The note is
// provenance, not a rule, so both readings stay true.
const REPLACES = {
  AE4ASM010: ["AE4ASM002", "AE4ASM003", "AE4ASM004"],
  "AE4ASM521-26": ["AE4ASM521"],
  AE4W32: ["AE4W13"],
  "AE4261-26": ["AE4261"],
};

// code -> corrected span. Only rows whose guide duration disagrees with ours.
const SPAN_FIX = { AE4ASM517: 1 };

const CODES = [...new Set([...DISCONTINUED, ...Object.keys(REPLACES), ...Object.keys(SPAN_FIX)])].sort();

async function tenantId(db) {
  const r = await db.execute(sql`select id from tenants where slug = ${SLUG} limit 1`);
  return r.rows[0]?.id ?? null;
}

// Both columns are added by up() before anything reads them, so this select is
// safe on a fresh database — but it runs in down() too, where the columns may
// already be gone. `to_jsonb(c) -> 'key'` returns NULL for an absent key
// instead of erroring, which a bare `c.discontinued` would not.
async function currentRows(db, tid) {
  const r = await db.execute(sql`
    select id, code, span,
           coalesce((to_jsonb(c) ->> 'discontinued')::boolean, false) as discontinued,
           coalesce(to_jsonb(c) -> 'replaces', '[]'::jsonb)           as replaces
    from courses c
    where tenant_id = ${tid} and code in (${sql.join(
      CODES.map((c) => sql`${c}`),
      sql`, `
    )})
    order by code
  `);
  return r.rows.map((x) => ({
    id: x.id,
    code: x.code,
    span: x.span,
    discontinued: x.discontinued === true,
    replaces: Array.isArray(x.replaces) ? x.replaces : [],
  }));
}

async function addColumns(db) {
  await db.execute(sql`alter table courses add column if not exists discontinued boolean not null default false`);
  await db.execute(sql`alter table courses add column if not exists replaces jsonb not null default '[]'::jsonb`);
}

// Single atomic multi-row UPDATE, tenant-scoped. Shared by up() and down() so
// the two directions cannot drift in how they write.
async function applyRows(db, tid, rows) {
  if (rows.length === 0) return;
  await db.execute(sql`
    update courses c
    set discontinued = v.discontinued, replaces = v.replaces, span = v.span
    from (values ${sql.join(
      rows.map(
        (r) => sql`(${r.id}::int, ${r.discontinued}::boolean, ${JSON.stringify(r.replaces)}::jsonb, ${r.span}::int)`
      ),
      sql`, `
    )}) as v(id, discontinued, replaces, span)
    where c.id = v.id
      and c.tenant_id = ${tid}
  `);
}

function targetFor(row) {
  return {
    id: row.id,
    code: row.code,
    discontinued: DISCONTINUED.includes(row.code),
    replaces: REPLACES[row.code] ?? [],
    span: SPAN_FIX[row.code] ?? row.span,
  };
}

function differs(a, b) {
  return (
    a.discontinued !== b.discontinued || JSON.stringify(a.replaces) !== JSON.stringify(b.replaces) || a.span !== b.span
  );
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[migration 0039] current_database():", dbName.rows[0]);

  const tid = await tenantId(db);
  if (!tid) throw new Error(`[migration 0039] no tenant row for slug="${SLUG}"`);

  // The columns must exist before the first read, and adding them is itself
  // idempotent — so a dry run does add them. That is deliberate: a nullable
  // defaulted column no code reads yet is inert, and without it the dry run
  // could not show what the UPDATE would do.
  await addColumns(db);

  const before = await currentRows(db, tid);
  const missing = CODES.filter((c) => !before.some((r) => r.code === c));
  if (missing.length > 0) throw new Error(`[migration 0039] courses not found on ${SLUG}: ${missing.join(", ")}`);

  const changes = before.map(targetFor).filter((next) =>
    differs(
      next,
      before.find((r) => r.id === next.id)
    )
  );
  for (const r of before) {
    const next = targetFor(r);
    const mark = differs(next, r) ? "" : "  (no change)";
    console.log(
      `  ${r.code}: discontinued ${r.discontinued} -> ${next.discontinued}` +
        `, replaces ${JSON.stringify(r.replaces)} -> ${JSON.stringify(next.replaces)}` +
        `, span ${r.span} -> ${next.span}${mark}`
    );
  }
  if (changes.length === 0) {
    console.log("[migration 0039] nothing to do — every row already at target");
    return;
  }
  if (dryRun) {
    console.log(`[migration 0039] dry run — ${changes.length} row(s) would change`);
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = resolve(BACKUP_DIR, `${stamp}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ tenantId: tid, rows: before }, null, 2));
  console.log("[migration 0039] backup written:", backupPath);

  // One statement, not a transaction: db/client.js uses drizzle's neon-http
  // driver, whose .transaction() always throws (same reason 0016, 0034 and
  // 0038 use a single multi-row UPDATE). A single UPDATE is atomic on its own.
  await applyRows(db, tid, before.map(targetFor));

  // Post-migration validation, against the database and not against what we
  // just sent: every intended row at its target, and no row outside this
  // tenant's named set marked discontinued by accident.
  const after = await currentRows(db, tid);
  const bad = after.filter((r) => differs(targetFor(r), r));
  if (bad.length > 0)
    throw new Error(`[migration 0039] validation FAILED — rows not at target: ${bad.map((r) => r.code).join(", ")}`);
  const stray = await db.execute(sql`
    select code from courses
    where discontinued = true and (tenant_id <> ${tid} or code not in (${sql.join(
      DISCONTINUED.map((c) => sql`${c}`),
      sql`, `
    )}))
  `);
  if (stray.rows.length > 0)
    throw new Error(`[migration 0039] validation FAILED — unexpected discontinued rows: ${JSON.stringify(stray.rows)}`);
  console.log(
    `[migration 0039] done — ${DISCONTINUED.length} retired, ${Object.keys(REPLACES).length} with provenance, ` +
      `${Object.keys(SPAN_FIX).length} span fix; validation queries passed`
  );
}

async function down() {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[migration 0039] current_database():", dbName.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0039] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0039] no backup dump found — refusing to guess prior state");
  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { tenantId: tid, rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0039] restoring from:", path);

  // Restore the dumped values first and verify them, THEN drop the columns.
  // Verifying after the drop would be verifying nothing, and `span` survives
  // the drop, so it is the one value a wrong restore would leave behind.
  await addColumns(db); // no-op when they exist; makes --down re-runnable
  await applyRows(db, tid, rows);

  const after = await currentRows(db, tid);
  const mismatched = after.filter((r) => {
    const want = rows.find((x) => x.id === r.id);
    return want && differs(want, r);
  });
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0039] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0039] restore verified against the dump");

  await db.execute(sql`alter table courses drop column if exists discontinued`);
  await db.execute(sql`alter table courses drop column if exists replaces`);
  console.log("[migration 0039] columns dropped — schema back to pre-0039");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
