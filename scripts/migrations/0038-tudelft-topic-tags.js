#!/usr/bin/env node
// 0038-tudelft-topic-tags.js
//
// Adds the search tags TU Delft students typed and did not find. Of 338 Browse
// searches on this tenant (2026-09-02 → 2026-09-18, founder accounts excluded),
// 75 returned nothing; 52 of those had the "My profile" filter on (removed the
// same day via feature flag), and the remainder were topic words no course
// name or tag carried. Read-only prod check on 2026-09-18: wind (7 courses),
// CFD (4), helicopter (1) and propulsion (2) were already tagged; "drone" hit
// nothing although AE4317 is exactly that course, and three propulsion-track
// courses did not carry the word "propulsion" anywhere searchable.
//
// Only the `tags` jsonb column moves, only on these four rows, only for the
// `tudelft` tenant. Tags are appended, never replaced, so nothing that matches
// today stops matching. No EC, type, track or prerequisite changes.
//
//   AE4317     Autonomous Flight of Micro Air Vehicles   + drone, UAV
//   AE4206-24  Turbomachinery                            + propulsion
//   AE4262     Combustion for Propulsion and Power Tech. + propulsion
//   AE4238     Aero Engine Technology                    + propulsion
//
// src/data/courses.js (the offline fallback catalogue) was edited to the same
// values in the same change, as migrations 0029–0034 did. The source edit
// alone changes nothing for a signed-in student; api/courses.js reads this
// table.
//
// Usage (up):      node scripts/migrations/0038-tudelft-topic-tags.js
// Usage (dry run): node scripts/migrations/0038-tudelft-topic-tags.js --dry-run
// Usage (down):    node scripts/migrations/0038-tudelft-topic-tags.js --down
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, dumps the prior rows for --down, runs a post-migration validation
// query. Idempotent: re-running up() adds no duplicate tags.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../../db/client.js";

const SLUG = "tudelft";
const BACKUP_DIR = resolve("scripts/migrations/backups");
const BACKUP_SUFFIX = "-tudelft-topic-tags.json";

// code -> tags to ADD (set union with what the row already has).
const ADD = {
  AE4317: ["drone", "UAV"],
  "AE4206-24": ["propulsion"],
  AE4262: ["propulsion"],
  AE4238: ["propulsion"],
};
const CODES = Object.keys(ADD);

async function tenantId(db) {
  const r = await db.execute(sql`select id from tenants where slug = ${SLUG} limit 1`);
  return r.rows[0]?.id ?? null;
}

async function currentRows(db, tid) {
  const r = await db.execute(sql`
    select id, code, tags from courses
    where tenant_id = ${tid} and code in (${sql.join(
      CODES.map((c) => sql`${c}`),
      sql`, `
    )})
    order by code
  `);
  return r.rows.map((x) => ({ id: x.id, code: x.code, tags: Array.isArray(x.tags) ? x.tags : [] }));
}

// Single atomic multi-row UPDATE, tenant-scoped. Shared by up() and down() so
// the two directions cannot drift in how they write.
async function applyTags(db, tid, rows) {
  if (rows.length === 0) return;
  await db.execute(sql`
    update courses c
    set tags = v.tags
    from (values ${sql.join(
      rows.map((r) => sql`(${r.id}::int, ${JSON.stringify(r.tags)}::jsonb)`),
      sql`, `
    )}) as v(id, tags)
    where c.id = v.id
      and c.tenant_id = ${tid}
  `);
}

function union(existing, add) {
  const seen = new Set(existing.map((t) => String(t).toLowerCase()));
  const out = existing.slice();
  for (const t of add) if (!seen.has(t.toLowerCase())) out.push(t);
  return out;
}

async function up({ dryRun = false } = {}) {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[migration 0038] current_database():", dbName.rows[0]);

  const tid = await tenantId(db);
  if (!tid) throw new Error(`[migration 0038] no tenant row for slug="${SLUG}"`);

  const before = await currentRows(db, tid);
  const missing = CODES.filter((c) => !before.some((r) => r.code === c));
  if (missing.length > 0) throw new Error(`[migration 0038] courses not found on ${SLUG}: ${missing.join(", ")}`);

  const changes = before
    .map((r) => ({ ...r, next: union(r.tags, ADD[r.code]) }))
    .filter((r) => JSON.stringify(r.next) !== JSON.stringify(r.tags));
  for (const r of before) {
    const c = changes.find((x) => x.id === r.id);
    console.log(
      `  ${r.code}: ${JSON.stringify(r.tags)} -> ${JSON.stringify(c ? c.next : r.tags)}${c ? "" : "  (no change)"}`
    );
  }
  if (changes.length === 0) {
    console.log("[migration 0038] nothing to do — every tag already present");
    return;
  }
  if (dryRun) {
    console.log(`[migration 0038] dry run — ${changes.length} row(s) would change`);
    return;
  }

  if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = resolve(BACKUP_DIR, `${stamp}${BACKUP_SUFFIX}`);
  writeFileSync(backupPath, JSON.stringify({ tenantId: tid, rows: before }, null, 2));
  console.log("[migration 0038] backup written:", backupPath);

  // One statement, not a transaction: db/client.js uses drizzle's neon-http
  // driver, whose .transaction() always throws (same reason 0016 and 0034 use
  // a single multi-row UPDATE). A single UPDATE is atomic on its own.
  await applyTags(
    db,
    tid,
    changes.map((c) => ({ id: c.id, tags: c.next }))
  );

  const after = await currentRows(db, tid);
  const bad = after.filter((r) =>
    ADD[r.code].some((t) => !r.tags.map((x) => String(x).toLowerCase()).includes(t.toLowerCase()))
  );
  if (bad.length > 0)
    throw new Error(`[migration 0038] validation FAILED — tags missing on: ${bad.map((r) => r.code).join(", ")}`);
  console.log(`[migration 0038] done — ${changes.length} course(s) tagged; validation query passed`);
}

async function down() {
  const db = getDb();
  const dbName = await db.execute(sql`select current_database()`);
  console.log("[migration 0038] current_database():", dbName.rows[0]);

  if (!existsSync(BACKUP_DIR)) throw new Error("[migration 0038] no backups directory — refusing to guess prior state");
  const dumps = readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith(BACKUP_SUFFIX))
    .sort();
  if (dumps.length === 0) throw new Error("[migration 0038] no backup dump found — refusing to guess prior state");
  const path = resolve(BACKUP_DIR, dumps[dumps.length - 1]);
  const { tenantId: tid, rows } = JSON.parse(readFileSync(path, "utf8"));
  console.log("[migration 0038] restoring from:", path);

  await applyTags(
    db,
    tid,
    rows.map((r) => ({ id: r.id, tags: r.tags }))
  );

  const after = await currentRows(db, tid);
  const mismatched = after.filter((r) => {
    const want = rows.find((x) => x.id === r.id);
    return want && JSON.stringify(want.tags) !== JSON.stringify(r.tags);
  });
  if (mismatched.length > 0)
    throw new Error(
      `[migration 0038] restore FAILED — rows differ from the dump: ${mismatched.map((r) => r.code).join(", ")}`
    );
  console.log("[migration 0038] restore verified against the dump");
}

const isDown = process.argv.includes("--down");
const isDryRun = process.argv.includes("--dry-run");

(isDown ? down() : up({ dryRun: isDryRun })).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
