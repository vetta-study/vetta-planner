#!/usr/bin/env node
// docs plan "Bilingual EN/DE Toggle — TUM Tenant" Phase 1 backfill — upserts
// the German `i18n` blob from scripts/catalogues/tum.json's per-course/
// per-track `i18n` fields (populated by scripts/recover-tum-de.js and
// scripts/translate-en-to-de.js — run those first, review the resulting
// `git diff scripts/catalogues/tum.json`, THEN run this script) into the new
// `courses.i18n` / `tracks.i18n` / `profiles.i18n` columns (migration 0020),
// scoped to the `tum` tenant only. Every other tenant is untouched by
// construction (this script never queries outside slug='tum').
//
// Unlike scripts/seed-tenant.js (which rewrites every catalogue-sourced
// field on every run), this is a narrow, targeted upsert of ONLY the i18n
// column — safe to re-run after a translation-script pass without touching
// name/ec/quarters/etc, and easy to reason about for the down-step.
//
// Usage (up):   node scripts/migrations/0005-tum-de-backfill.js
// Usage (down): node scripts/migrations/0005-tum-de-backfill.js --down
//   The down-step dumps the current i18n values for every TUM row to
//   scripts/migrations/backups/<ISO-timestamp>-tum-de-backfill.json, THEN
//   nulls the i18n column for TUM rows only (courses, tracks, profiles).
//   Fully reversible: re-run `up()` to restore from the catalogue JSON (or
//   restore the exact prior values from the dump via a manual UPDATE).
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tum";
const CATALOGUE_PATH = resolve("scripts/catalogues/tum.json");

function loadCatalogue() {
  return JSON.parse(readFileSync(CATALOGUE_PATH, "utf-8"));
}

async function getTumTenant(db) {
  const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!tenant) {
    throw new Error(`[migration 0005] no tenant row found for slug="${SLUG}" — seed it first`);
  }
  return tenant;
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0005] current_database():", dbNameRows.rows[0]);

  const tenant = await getTumTenant(db);
  const catalogue = loadCatalogue();

  let coursesUpdated = 0;
  for (const course of catalogue.courses || []) {
    if (!course.i18n) continue;
    const result = await db
      .update(schema.courses)
      .set({ i18n: course.i18n })
      .where(and(eq(schema.courses.tenantId, tenant.id), eq(schema.courses.code, course.code)))
      .returning({ code: schema.courses.code });
    if (result.length === 0) {
      console.warn(`[migration 0005] course code="${course.code}" has i18n in the catalogue but no matching DB row`);
    } else {
      coursesUpdated++;
    }
  }
  console.log(`[migration 0005] courses.i18n updated: ${coursesUpdated}`);

  let tracksUpdated = 0;
  let profilesUpdated = 0;
  const tracks = catalogue.tracks || {};
  for (const [trackCode, track] of Object.entries(tracks)) {
    if (track.i18n) {
      const result = await db
        .update(schema.tracks)
        .set({ i18n: track.i18n })
        .where(and(eq(schema.tracks.tenantId, tenant.id), eq(schema.tracks.code, trackCode)))
        .returning({ id: schema.tracks.id, code: schema.tracks.code });
      if (result.length === 0) {
        console.warn(`[migration 0005] track code="${trackCode}" has i18n in the catalogue but no matching DB row`);
      } else {
        tracksUpdated++;
        // Defensive: TUM's catalogue has no per-track `profiles` map today
        // (module-column pillars, not sub-specializations — see tum.json's
        // header note), but honor it if a future catalogue revision adds one.
        for (const [profCode, prof] of Object.entries(track.profiles || {})) {
          if (!prof?.i18n) continue;
          const profResult = await db
            .update(schema.profiles)
            .set({ i18n: prof.i18n })
            .where(and(eq(schema.profiles.trackId, result[0].id), eq(schema.profiles.code, profCode)))
            .returning({ code: schema.profiles.code });
          if (profResult.length > 0) profilesUpdated++;
        }
      }
    }
  }
  console.log(`[migration 0005] tracks.i18n updated: ${tracksUpdated}`);
  console.log(`[migration 0005] profiles.i18n updated: ${profilesUpdated}`);

  const post = await db.execute(sql`
    select
      (select count(*)::int from courses where tenant_id = ${tenant.id} and i18n is not null) as courses_with_i18n,
      (select count(*)::int from tracks where tenant_id = ${tenant.id} and i18n is not null) as tracks_with_i18n,
      (select count(*)::int
         from profiles p join tracks t on t.id = p.track_id
         where t.tenant_id = ${tenant.id} and p.i18n is not null) as profiles_with_i18n
  `);
  console.log("[migration 0005] post-migration validation query result:");
  console.log(JSON.stringify(post.rows[0], null, 2));
}

async function down() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0005 down] current_database():", dbNameRows.rows[0]);

  const tenant = await getTumTenant(db);

  const courseRows = await db
    .select({ code: schema.courses.code, i18n: schema.courses.i18n })
    .from(schema.courses)
    .where(and(eq(schema.courses.tenantId, tenant.id), isNotNull(schema.courses.i18n)));
  const trackRows = await db
    .select({ id: schema.tracks.id, code: schema.tracks.code, i18n: schema.tracks.i18n })
    .from(schema.tracks)
    .where(and(eq(schema.tracks.tenantId, tenant.id), isNotNull(schema.tracks.i18n)));
  const profileRows = await db.execute(sql`
    select p.code, p.track_id as "trackId", p.i18n
    from profiles p join tracks t on t.id = p.track_id
    where t.tenant_id = ${tenant.id} and p.i18n is not null
  `);

  const backupDir = resolve("scripts/migrations/backups");
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = resolve(backupDir, `${stamp}-tum-de-backfill.json`);
  writeFileSync(
    outPath,
    `${JSON.stringify({ courses: courseRows, tracks: trackRows, profiles: profileRows.rows }, null, 2)}\n`
  );
  console.log(`[migration 0005 down] dumped current i18n values to ${outPath}`);

  const courseResult = await db
    .update(schema.courses)
    .set({ i18n: null })
    .where(eq(schema.courses.tenantId, tenant.id))
    .returning({ code: schema.courses.code });
  const trackResult = await db
    .update(schema.tracks)
    .set({ i18n: null })
    .where(eq(schema.tracks.tenantId, tenant.id))
    .returning({ code: schema.tracks.code });
  const profileResult = await db.execute(sql`
    update profiles set i18n = null
    where track_id in (select id from tracks where tenant_id = ${tenant.id})
    returning code
  `);
  console.log(
    `[migration 0005 down] nulled i18n on ${courseResult.length} courses, ${trackResult.length} tracks, ` +
      `${profileResult.rows.length} profiles (tum tenant only)`
  );

  const post = await db.execute(sql`
    select
      (select count(*)::int from courses where tenant_id = ${tenant.id} and i18n is not null) as courses_with_i18n,
      (select count(*)::int from tracks where tenant_id = ${tenant.id} and i18n is not null) as tracks_with_i18n
  `);
  console.log("[migration 0005 down] post-migration validation query result (both should be 0):");
  console.log(JSON.stringify(post.rows[0], null, 2));
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0005] failed:", err);
    process.exit(1);
  });
