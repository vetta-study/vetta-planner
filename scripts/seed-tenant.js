#!/usr/bin/env node
// Generalised tenant seed — onboard any university from a JSON catalogue file.
//
// Usage:
//   node scripts/seed-tenant.js <slug> <catalogue.json>
//
// Examples:
//   node scripts/seed-tenant.js polimi scripts/catalogues/polimi.json
//   node scripts/seed-tenant.js tum    scripts/catalogues/tum.json
//
// The catalogue JSON must follow this schema (see scripts/catalogues/SCHEMA.md):
//
//   {
//     "tenant": {
//       "name": "Politecnico di Milano — MSc Aerospace Engineering",
//       "branding": { "primary": "#87003B" }   // optional
//     },
//     "tracks": {
//       "AEROSP": {
//         "name": "Aerospace Engineering",
//         "profiles": { "ASD": "Aeronautical Systems Design" }
//       }
//     },
//     "courses": [
//       {
//         "code": "AER-004",
//         "name": "Aerodynamics",
//         "ec": 8,
//         "quarters": [1],   // 1-based, maps to semester weeks
//         "span": 1,
//         "type": "core",    // "core" | "profile" | "elective"
//         "tracks": ["AEROSP"],
//         "profiles": ["ASD"],
//         "tags": ["aerodynamics"],
//         "prereqs": [],
//         "desc": "...",
//         "assessment": "Written exam.",
//         "expectedKnowledge": "Basic fluid mechanics."
//       }
//     ]
//   }
//
// The script is idempotent: re-running upserts on (tenant_id, code).

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";
import { validateTenantConfig } from "../api/_lib/tenantConfigSchema.js";
import { getDb, schema } from "../db/client.js";
import { TENANT_COLUMNS, TRACK_COLUMNS } from "../db/columns.js";
import { courseInsertValues, courseUpdateSet } from "./lib/seed-course-row.js";

// Validates one of the 3 optional tenant-level config blocks; on failure,
// warns and falls back to {} rather than crashing the whole seed over one
// bad tenant-level block (matches the script's existing per-course
// console.warn-and-skip pattern below).
function validatedBlock(catalogueTenant, blockName) {
  const block = catalogueTenant[blockName] || {};
  const { valid, errors } = validateTenantConfig(block, blockName);
  if (!valid) {
    console.warn(`[seed] tenant.${blockName} invalid, using {} instead:`, errors);
    return {};
  }
  return block;
}

async function seedTenant(slug, cataloguePath) {
  const raw = readFileSync(resolve(cataloguePath), "utf-8");
  const catalogue = JSON.parse(raw);
  const db = getDb();

  console.log(`[seed] target tenant slug=${slug}`);
  console.log(
    `[seed] catalogue: ${catalogue.courses?.length ?? 0} courses, ${Object.keys(catalogue.tracks || {}).length} tracks`
  );

  // 1. Tenant
  // Course catalogues (this file) and tenant config (scripts/catalogues/
  // {slug}.config.json, applied by scripts/migrations/0001+) are two
  // separate sources. A catalogue with no `tenant.rulesConfig/featureFlags/
  // displayConfig` key must NOT clobber whatever the config migrations
  // already wrote to those DB columns — only overwrite a block when the
  // catalogue actually specifies it.
  const [existingTenant] = await db
    .select(TENANT_COLUMNS)
    .from(schema.tenants)
    .where(sql`${schema.tenants.slug} = ${slug}`);
  const tenantData = catalogue.tenant || {};
  const rulesConfig =
    tenantData.rulesConfig !== undefined
      ? validatedBlock(tenantData, "rulesConfig")
      : existingTenant?.rulesConfig || {};
  const featureFlags =
    tenantData.featureFlags !== undefined
      ? validatedBlock(tenantData, "featureFlags")
      : existingTenant?.featureFlags || {};
  const displayConfig =
    tenantData.displayConfig !== undefined
      ? validatedBlock(tenantData, "displayConfig")
      : existingTenant?.displayConfig || {};
  const [tenant] = await db
    .insert(schema.tenants)
    .values({
      slug,
      name: tenantData.name || slug,
      branding: tenantData.branding || {},
      rulesConfig,
      featureFlags,
      displayConfig,
    })
    .onConflictDoUpdate({
      target: schema.tenants.slug,
      set: {
        name: tenantData.name || slug,
        branding: tenantData.branding || {},
        rulesConfig,
        featureFlags,
        displayConfig,
      },
    })
    .returning(TENANT_COLUMNS);
  console.log(`[seed] tenant id=${tenant.id} name="${tenant.name}"`);

  // 2. Tracks + profiles
  const tracks = catalogue.tracks || {};
  let trackCount = 0;
  let profCount = 0;
  for (const [trackCode, t] of Object.entries(tracks)) {
    // Bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM
    // Tenant" Phase 1): `i18n` is optional and additive — when a catalogue
    // (e.g. tudelft's) has no `i18n` field on a track/profile, the key is
    // simply omitted from `values`/`set` below, so the column is never
    // touched and existing DB state (including a value written separately
    // by scripts/migrations/0005-tum-de-backfill.js) survives a reseed.
    const [track] = await db
      .insert(schema.tracks)
      .values({
        tenantId: tenant.id,
        code: trackCode,
        name: t.name || trackCode,
        ...(t.i18n !== undefined ? { i18n: t.i18n } : {}),
      })
      .onConflictDoUpdate({
        target: [schema.tracks.tenantId, schema.tracks.code],
        set: { name: t.name || trackCode, ...(t.i18n !== undefined ? { i18n: t.i18n } : {}) },
      })
      .returning(TRACK_COLUMNS);
    trackCount++;
    // `profiles` is a flat {code: "Display name"} map (SCHEMA.md) with no
    // room for a sibling `i18n` field per entry — a per-profile translation
    // (when present) lives at `profilesI18n.de.{code}` alongside it (see
    // scripts/translate-en-to-de.js).
    for (const [profCode, profName] of Object.entries(t.profiles || {})) {
      const profI18n =
        t.profilesI18n?.de?.[profCode] !== undefined ? { de: { name: t.profilesI18n.de[profCode] } } : undefined;
      await db
        .insert(schema.profiles)
        .values({
          trackId: track.id,
          code: profCode,
          name: profName,
          ...(profI18n !== undefined ? { i18n: profI18n } : {}),
        })
        .onConflictDoUpdate({
          target: [schema.profiles.trackId, schema.profiles.code],
          set: { name: profName, ...(profI18n !== undefined ? { i18n: profI18n } : {}) },
        });
      profCount++;
    }
  }
  console.log(`[seed] tracks: ${trackCount}, profiles: ${profCount}`);

  // 3. Courses
  const courses = catalogue.courses || [];
  let inserted = 0;
  for (const c of courses) {
    if (!c.code || !c.name) {
      console.warn(`[seed] skipping invalid course:`, c);
      continue;
    }
    // `i18n`, `discontinued`, `replaces` and (on update) `externalId`/
    // `regRequired`/`meta` are optional/additive, same convention as
    // tracks/profiles above: omitted entirely (not set to null) when the
    // catalogue doesn't specify them, so a reseed never wipes out data a
    // migration wrote. See scripts/lib/seed-course-row.js.
    await db
      .insert(schema.courses)
      .values(courseInsertValues(c, tenant.id))
      .onConflictDoUpdate({
        target: [schema.courses.tenantId, schema.courses.code],
        set: courseUpdateSet(c),
      });
    inserted++;
  }
  console.log(`[seed] courses upserted: ${inserted}`);

  // 4. Sanity check
  const countResult = await db.execute(sql`select count(*)::int as count from courses where tenant_id = ${tenant.id}`);
  const count = countResult.rows[0]?.count ?? 0;
  console.log(`[seed] verified row count = ${count}`);
}

// ── CLI entry ─────────────────────────────────────────────────────────────────

const [, , slug, cataloguePath] = process.argv;
if (!slug || !cataloguePath) {
  console.error("Usage: node scripts/seed-tenant.js <slug> <catalogue.json>");
  process.exit(1);
}

seedTenant(slug, cataloguePath)
  .then(() => {
    console.log("[seed] done");
    process.exit(0);
  })
  .catch((err) => {
    console.error("[seed] failed:", err);
    process.exit(1);
  });
