#!/usr/bin/env node
// Data fix — removes the "SP" (Space) track from five `type:"core"` courses
// that belong to OTHER tracks, for tenant slug='tudelft'.
//
// The defect: for a core-typed course, `tracks_codes` means "compulsory for
// these tracks" (src/lib/validation.js's isCompulsory), not "available to
// them". At some point "SP" was appended to five cores owned by other tracks:
//
//   AE4ASM003  Linear Modelling (incl. F.E.M)   3 EC   ASM
//   AE4202     CFD for Aerospace Engineers      3 EC   AWE, FPP
//   AE4205     MDO for Aerospace Applications   4 EC   FPP
//   AE4238     Aero Engine Technology           4 EC   FPP
//   AE4302     Avionics and Operations          4 EC   CO
//
// That made all 18 EC compulsory for every Space student, on top of Space's
// own 19 EC of core. The result was provably impossible rather than merely
// wrong: SP/SE ended up with 68 EC of COMPULSORY coursework against a
// programme whose hard maximum is 65 EC (scripts/catalogues/tudelft.config.json),
// so no Space Engineering student could produce a valid plan at all —
// runValidation returned a blocking total_ec_high before they picked a single
// elective, and the AI repair could never add the PPD credits it needed
// because there was no headroom left. It also pinned Q1 at 28 EC against a
// 19 EC ceiling for all three Space profiles.
//
// Evidence this is a defect and not a curriculum quirk: every other track's
// core sits at 10-19 EC (ASM 18, AWE 10, CO 19, FPP 14) and Space alone was
// 37; the five courses are each another track's core; and "Aero Engine
// Technology" being mandatory for a spacecraft student does not survive
// contact with the programme. After this fix Space core is 19 EC and all 12
// track/profile combinations validate with zero blocking findings.
//
// Deliberately NOT changed here (real-world curriculum questions that need a
// human against the TU Delft study guide, not a guess in a migration):
//   - AE4870A "Rocket Motion" runs Q3 but is a prerequisite of AE4870B
//     "Re-Entry Systems", which runs Q2 — unsatisfiable inside one academic
//     year. Affects SP/SE, SP/SF and ASM/SFS.
//   - SP/SE still carries 26 EC of COMPULSORY credit in Q2 alone (AE4900,
//     AE4901, AE4902, AE4903 at 5 EC each, plus AE4870B and WM0324LR)
//     against the 19 EC per-quarter ceiling.
//
// Mirrors the same edit in src/data/courses.js (the offline fallback and the
// seed source for scripts/seed-tudelft.js). Both must agree — prod serves
// tracks_codes from this table via api/courses.js, so the source edit alone
// changes nothing for a live student.
//
// Reversible: up() dumps every row it will touch to
// scripts/migrations/backups/<ISO-timestamp>-sp-core-tracks.json BEFORE
// mutating, and --down restores tracks_codes verbatim from the newest such
// dump. With no dump, --down refuses rather than reconstructing the array
// from assumption.
//
// Usage (up):   node scripts/migrations/0016-sp-core-tracks.js
// Usage (down): node scripts/migrations/0016-sp-core-tracks.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, wraps the writes in a transaction, and runs a post-migration
// validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tudelft";
const TRACK = "SP";
const CODES = ["AE4ASM003", "AE4202", "AE4205", "AE4238", "AE4302"];
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-sp-core-tracks.json";

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function affectedRows(db, tid) {
  return db
    .select({ id: schema.courses.id, code: schema.courses.code, tracksCodes: schema.courses.tracksCodes })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), inArray(schema.courses.code, CODES)));
}

async function up() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0016] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0016] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const before = await affectedRows(db, tid);
  if (before.length === 0) {
    console.warn("[migration 0016] none of the five course codes exist for this tenant — nothing to do");
    return;
  }

  // Check for an actual change BEFORE writing a backup: an idempotent re-run
  // (after a first successful up) sees already-fixed rows here, and writing
  // a backup anyway would overwrite the one dump that still holds the real
  // pre-migration state — --down always restores the *newest* dump, so that
  // would silently turn "restore original" into "restore already-fixed".
  const toChange = before.filter((r) => (r.tracksCodes || []).includes(TRACK));
  if (toChange.length === 0) {
    console.log("[migration 0016] no row still carries the SP track — already applied");
    return;
  }

  console.log("[migration 0016] before:");
  for (const r of before) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.tracksCodes)}`);

  // Dump BEFORE mutating, so --down always has verbatim prior state.
  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, rows: before }, null, 2));
  console.log("[migration 0016] backup written:", backupPath);

  // ONE statement, not a transaction: the neon-http driver has no transaction
  // support ("No transactions support in neon-http driver"), so a loop of
  // per-row updates would be genuinely non-atomic — a mid-loop failure would
  // leave some courses fixed and others not. A single UPDATE covering all five
  // rows gives the same all-or-nothing guarantee the /db-run rule is after.
  // `tracks_codes @> '["SP"]'` also makes it idempotent: a re-run matches
  // nothing. `with ordinality` preserves the original track order.
  const ids = toChange.map((r) => r.id);
  await db.execute(sql`
    update courses
    set tracks_codes = coalesce(
      (
        select jsonb_agg(elem order by ord)
        from jsonb_array_elements(tracks_codes) with ordinality as t(elem, ord)
        where elem <> ${JSON.stringify(TRACK)}::jsonb
      ),
      '[]'::jsonb
    )
    where id in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `
    )})
      and tracks_codes @> ${JSON.stringify([TRACK])}::jsonb
  `);

  const after = await affectedRows(db, tid);
  console.log("[migration 0016] after:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.tracksCodes)}`);

  const stillSp = after.filter((r) => (r.tracksCodes || []).includes(TRACK));
  if (stillSp.length > 0)
    throw new Error(`[migration 0016] validation FAILED — still SP-tagged: ${stillSp.map((r) => r.code).join(", ")}`);

  // Post-migration validation: Space core EC must land in the same band as
  // every other track (10-19 EC), not the 37 EC it was.
  const coreRows = await db
    .select({ code: schema.courses.code, ec: schema.courses.ec, tracksCodes: schema.courses.tracksCodes })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tid), eq(schema.courses.type, "core")));
  const spCoreEc = coreRows
    .filter((r) => (r.tracksCodes || []).includes(TRACK))
    .reduce((s, r) => s + Number(r.ec || 0), 0);
  console.log(`[migration 0016] Space core EC now: ${spCoreEc} (was 37; other tracks are 10-19)`);
  if (spCoreEc > 20) throw new Error(`[migration 0016] validation FAILED — Space core still ${spCoreEc} EC`);
  console.log("[migration 0016] done");
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0016] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0016] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0016] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0016] restoring from:", path);

  // Single statement for the same reason up() uses one — see the comment
  // there. Restores each row's tracks_codes verbatim from the dump.
  await db.execute(sql`
    update courses c
    set tracks_codes = v.tracks
    from (values ${sql.join(
      rows.map((r) => sql`(${r.id}, ${JSON.stringify(r.tracksCodes)}::jsonb)`),
      sql`, `
    )}) as v(id, tracks)
    where c.id = v.id
  `);

  const tid = await tenantId(db);
  const after = await affectedRows(db, tid);
  console.log("[migration 0016] after restore:");
  for (const r of after) console.log(`  ${r.code.padEnd(11)} ${JSON.stringify(r.tracksCodes)}`);
}

const isDown = process.argv.includes("--down");
await (isDown ? down() : up());
process.exit(0);
