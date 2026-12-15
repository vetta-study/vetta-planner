#!/usr/bin/env node
// Data fix — Tier A of docs/plans/2026-09-11-tudelft-full-catalogue-fields.md.
// Fills `expected_knowledge` and `assessment` for tenant slug='tudelft' from the
// TU Delft study guide's `cr_expected_prior_knowledge_nld` and `toetsing` fields,
// already in scripts/catalogues/tudelft-descriptions.json (extended 2026-09-11 to
// carry both alongside `desc` — same fetch, same htmlToText pipeline, see
// scripts/fetch-tudelft-descriptions.mjs).
//
// Why this is Tier A (safe to bulk-apply) and EC/quarters/prereqs/tracks are
// NOT: both fields are purely additive display/AI-context text — `assessment`
// is read by api/courses.js and browse search (src/lib/search/fields.js, weight
// 1) but never by the AI pipeline (verified: not read by assembleContext.js);
// `expected_knowledge` is an AI-context hint (assembleContext.js), never
// enforced as a gate. Neither feeds src/lib/validation.js gate math or the plan
// solver, unlike `ec`, `quarters`, `span`, `prereqs`, `tracks`, `profiles`. See
// the plan's §1 risk tiering for the full argument.
//
// This migration ONLY fills rows where the target column is currently NULL or
// empty string — it never overwrites a non-empty value, whether that value came
// from a prior run of this migration or a manual admin edit through the
// catalogue UI. That makes it naturally idempotent without needing a
// before/after diff like 0028's `desc` migration (which had admin-edit
// collisions to worry about because `desc` already had rich hand-written text
// for every course; both these columns start uniformly empty).
//
// Reversible: up() dumps every tudelft course's current values for both columns
// to scripts/migrations/backups/<ISO-timestamp>-tudelft-descriptive-fields.json
// BEFORE mutating; --down restores verbatim from the newest such dump.
//
// Usage (up):      node scripts/migrations/0030-tudelft-descriptive-fields.js
// Usage (dry run): node scripts/migrations/0030-tudelft-descriptive-fields.js --dry-run
// Usage (down):    node scripts/migrations/0030-tudelft-descriptive-fields.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation and runs a post-migration validation query.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";
import { loadTudelftDescriptions } from "../tudelft-descriptions.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-descriptive-fields.json";

// column key (drizzle prop / artifact prop, both share the same camelCase name)
// -> raw SQL column name.
const FIELDS = [
  { key: "expectedKnowledge", sqlCol: "expected_knowledge" },
  { key: "assessment", sqlCol: "assessment" },
];

async function tenantId(db) {
  const [t] = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  return t?.id ?? null;
}

function currentRows(db, tid) {
  return db
    .select({
      id: schema.courses.id,
      code: schema.courses.code,
      expectedKnowledge: schema.courses.expectedKnowledge,
      assessment: schema.courses.assessment,
    })
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tid));
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0030] current_database():", dbNameRows.rows[0]);

  const tid = await tenantId(db);
  if (!tid) {
    console.warn(`[migration 0030] no tenant row for slug="${SLUG}" — nothing to do`);
    return;
  }

  const artifact = loadTudelftDescriptions();
  console.log(
    `[migration 0030] artifact generated ${artifact.generatedAt}, years ${artifact.years.join(" + ")}, ` +
      `${artifact.counts.resolved}/${artifact.counts.catalogue} resolved`
  );

  const before = await currentRows(db, tid);
  console.log(`[migration 0030] tudelft courses in DB: ${before.length}`);
  for (const { key } of FIELDS) {
    const filled = before.filter((r) => r[key]).length;
    console.log(`[migration 0030] before, rows with non-empty ${key}: ${filled}/${before.length}`);
  }

  // Per field: only rows currently empty AND the study guide has real text for —
  // never overwrite an existing value, whoever wrote it. One VALUES-based bulk
  // UPDATE per field, not a per-row loop.
  const updatesByField = FIELDS.map(({ key, sqlCol }) => ({
    key,
    sqlCol,
    updates: before
      .filter((row) => !row[key])
      .map((row) => ({ id: row.id, code: row.code, value: artifact.courses[row.code]?.[key] || null }))
      .filter((u) => u.value),
  }));

  const totalUpdates = updatesByField.reduce((n, f) => n + f.updates.length, 0);
  if (totalUpdates === 0) {
    console.log("[migration 0030] nothing to fill — either already applied or the artifact has no new text");
    return;
  }
  for (const f of updatesByField) console.log(`[migration 0030] ${f.key}: rows to fill: ${f.updates.length}`);

  if (dryRun) {
    console.log("[migration 0030] --dry-run: nothing written");
    return;
  }

  // Dump every row's current values BEFORE mutating (not just the ones
  // changing), so --down restores a complete, verbatim snapshot.
  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = resolve(BACKUP_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ slug: SLUG, tenantId: tid, rows: before }, null, 2));
  console.log("[migration 0030] backup written:", backupPath);

  for (const f of updatesByField) {
    if (f.updates.length === 0) continue;
    // Same reason as 0028/expected_knowledge: the neon-http driver has no
    // transaction support, so a single UPDATE ... FROM (VALUES ...) is the only
    // all-or-nothing option per field. The `<col> is null or = ''` predicate is
    // belt-and-braces on top of the pre-filter above, in case a concurrent write
    // filled a row between the select and this statement.
    await db.execute(sql`
      update courses c
      set ${sql.raw(f.sqlCol)} = v.val
      from (values ${sql.join(
        f.updates.map((u) => sql`(${u.id}::int, ${u.value}::text)`),
        sql`, `
      )}) as v(id, val)
      where c.id = v.id and c.tenant_id = ${tid} and (${sql.raw(f.sqlCol)} is null or ${sql.raw(f.sqlCol)} = '')
    `);
  }

  const after = await currentRows(db, tid);
  for (const f of updatesByField) {
    const afterFilled = after.filter((r) => r[f.key]).length;
    const beforeFilled = before.filter((r) => r[f.key]).length;
    console.log(`[migration 0030] ${f.key}: after, non-empty ${afterFilled}/${after.length} (was ${beforeFilled})`);
    const stillEmpty = f.updates.filter((u) => !after.find((r) => r.id === u.id)?.[f.key]);
    if (stillEmpty.length > 0) {
      throw new Error(
        `[migration 0030] validation FAILED — ${f.key}: ${stillEmpty.length} rows did not take: ${stillEmpty.map((u) => u.code).join(", ")}`
      );
    }
  }
  console.log(`[migration 0030] done — filled ${totalUpdates} field values across ${before.length} courses`);
}

async function down() {
  const db = getDb();
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0030] current_database():", dbNameRows.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0030] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0030] no backup dump found — refusing to guess prior state");

  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { rows, tenantId: tid } = JSON.parse(readFileSync(path, "utf8"));
  console.log(`[migration 0030] restoring ${rows.length} rows from:`, path);

  for (const { key, sqlCol } of FIELDS) {
    await db.execute(sql`
      update courses c
      set ${sql.raw(sqlCol)} = v.val
      from (values ${sql.join(
        rows.map((r) => sql`(${r.id}::int, ${r[key] === null ? sql`null` : sql`${r[key]}`}::text)`),
        sql`, `
      )}) as v(id, val)
      where c.id = v.id and c.tenant_id = ${tid}
    `);
  }

  const after = await db
    .select({
      id: schema.courses.id,
      expectedKnowledge: schema.courses.expectedKnowledge,
      assessment: schema.courses.assessment,
    })
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tid));
  const mismatched = after.filter((r) => {
    const want = rows.find((b) => b.id === r.id);
    if (!want) return false;
    return FIELDS.some((f) => (want[f.key] || null) !== (r[f.key] || null));
  });
  if (mismatched.length > 0) {
    throw new Error(`[migration 0030] restore FAILED — ${mismatched.length} rows differ from the dump`);
  }
  console.log("[migration 0030] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

// process.exit() here aborts with a libuv assertion on Windows while the
// neon-http fetch handle is still closing — see 0028 for the same note. Set
// the code and let the loop drain instead.
(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
