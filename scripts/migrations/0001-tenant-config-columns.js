#!/usr/bin/env node
// docs/archive/multitenant-plan.md Phase 1 backfill — populates the 3 new jsonb
// columns (rules_config, feature_flags, display_config) on the `tenants`
// table for slug='tum' and slug='tudelft'.
//
// Self-contained by design: reads ONLY the checked-in JSON files under
// scripts/catalogues/{tum,tudelft}.config.json (produced once by
// scripts/generate-tenant-config-json.js), never the app's JS constants —
// so this script replays correctly in a fresh environment even after a
// later phase deletes the JS constants it was originally generated from.
//
// Usage (up):   node scripts/migrations/0001-tenant-config-columns.js
// Usage (down): node scripts/migrations/0001-tenant-config-columns.js --down
//   The down-step only DUMPS the current 3 columns per tenant to
//   scripts/migrations/backups/<ISO-timestamp>-tenant-config.json — it does
//   NOT drop the columns. Dropping the columns is a schema.js edit + a
//   `npm run db:push`, run manually after confirming the dump looks right
//   (see docs/archive/multitenant-plan.md Phase 1 runbook notes).
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.
//
// ID-account safety check (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md
// S7): before writing `featureFlags.pseudonymousStudents: true` to a tenant
// whose live value is not already true, this refuses — before ANY tenant is
// written — when that tenant has students with a real email address
// (countIdentifiedStudents > 0), unless `--force-pseudonymous` is passed.
// Flagging the wrong tenant would block every new student from joining it,
// and no canary can see that. A config without the flag (tum, tudelft,
// tum-sandbox today) never reaches the check, so their push is unchanged.
//   node scripts/migrations/0001-tenant-config-columns.js --force-pseudonymous

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { countIdentifiedStudents } from "../../api/_lib/pseudonymous.js";
import { validateTenantConfig } from "../../api/_lib/tenantConfigSchema.js";
import { getDb, schema } from "../../db/client.js";

// tum-sandbox is the disposable multi-semester test tenant (docs/plans/
// multi-semester-structure-plan.md §8). It has to be listed here or the
// plan's own "seed, then re-run 0001" step leaves its config columns empty —
// the exact backfill trap that broke TUM silently on 2026-08-19. A slug with
// no tenant row is warned-and-skipped below, so listing it before the sandbox
// is seeded is a no-op. The same holds for tudelft-ide (docs/plans/
// 2026-09-23-ide-tenant.md S1): listed now, a no-op until the founder seeds it.
export const SLUGS = ["tum", "tudelft", "tum-sandbox", "tudelft-ide"];

export function loadConfig(slug) {
  const path = resolve(`scripts/catalogues/${slug}.config.json`);
  const raw = JSON.parse(readFileSync(path, "utf-8"));
  for (const blockName of ["rulesConfig", "featureFlags", "displayConfig"]) {
    const { valid, errors } = validateTenantConfig(raw[blockName], blockName);
    if (!valid) {
      throw new Error(`[migration 0001] ${slug}.${blockName} failed validation: ${errors.join("; ")}`);
    }
  }
  return raw;
}

/**
 * Pure: the refusal message for turning on ID accounts over existing
 * identified students, or null when the write may go ahead.
 */
export function pseudonymousFlipRefusal({ slug, nextFlags, liveFlags, identifiedStudents, force }) {
  if (nextFlags?.pseudonymousStudents !== true) return null;
  if (liveFlags?.pseudonymousStudents === true) return null;
  if (!(identifiedStudents > 0) || force) return null;
  return (
    `[migration 0001] refusing to turn on featureFlags.pseudonymousStudents for "${slug}": ` +
    `it has ${identifiedStudents} student(s) with a real email address, and every new student ` +
    "would be blocked from joining. Pass --force-pseudonymous only if that is intended."
  );
}

// Runs before any write, so a refusal leaves every tenant untouched. Only a
// config that turns the flag on costs a query; tum/tudelft/tum-sandbox do not.
async function checkPseudonymousFlips(db, configs, force) {
  for (const [slug, cfg] of configs) {
    if (cfg.featureFlags?.pseudonymousStudents !== true) continue;
    const [live] = await db
      .select({ id: schema.tenants.id, featureFlags: schema.tenants.featureFlags })
      .from(schema.tenants)
      .where(eq(schema.tenants.slug, slug))
      .limit(1);
    if (!live || live.featureFlags?.pseudonymousStudents === true) continue;
    const identifiedStudents = await countIdentifiedStudents(db, live.id);
    const refusal = pseudonymousFlipRefusal({
      slug,
      nextFlags: cfg.featureFlags,
      liveFlags: live.featureFlags,
      identifiedStudents,
      force,
    });
    if (refusal) throw new Error(refusal);
    if (identifiedStudents > 0) {
      console.warn(
        `[migration 0001] --force-pseudonymous: turning on ID accounts for "${slug}" over ${identifiedStudents} identified student(s)`
      );
    }
  }
}

export async function up(db = getDb(), { slugs = SLUGS, force = false, loadConfigFn = loadConfig } = {}) {
  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0001] current_database():", dbNameRows.rows[0]);

  const configs = slugs.map((slug) => [slug, loadConfigFn(slug)]);
  await checkPseudonymousFlips(db, configs, force);

  for (const [slug, cfg] of configs) {
    const result = await db
      .update(schema.tenants)
      .set({
        rulesConfig: cfg.rulesConfig,
        featureFlags: cfg.featureFlags,
        displayConfig: cfg.displayConfig,
      })
      .where(eq(schema.tenants.slug, slug))
      .returning({ id: schema.tenants.id, slug: schema.tenants.slug });
    if (result.length === 0) {
      console.warn(`[migration 0001] no tenant row found for slug="${slug}" — skipped (seed it first)`);
    } else {
      console.log(`[migration 0001] updated tenant slug="${slug}" id=${result[0].id}`);
    }
  }

  const post = await db
    .select({
      slug: schema.tenants.slug,
      rulesConfig: schema.tenants.rulesConfig,
      featureFlags: schema.tenants.featureFlags,
      displayConfig: schema.tenants.displayConfig,
    })
    .from(schema.tenants)
    .where(inArray(schema.tenants.slug, slugs));
  console.log("[migration 0001] post-migration validation query result:");
  console.log(JSON.stringify(post, null, 2));
}

async function down() {
  const db = getDb();
  const rows = await db
    .select({
      slug: schema.tenants.slug,
      rulesConfig: schema.tenants.rulesConfig,
      featureFlags: schema.tenants.featureFlags,
      displayConfig: schema.tenants.displayConfig,
    })
    .from(schema.tenants)
    .where(inArray(schema.tenants.slug, SLUGS));

  const backupDir = resolve("scripts/migrations/backups");
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = resolve(backupDir, `${stamp}-tenant-config.json`);
  writeFileSync(outPath, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(`[migration 0001 down] dumped current config to ${outPath}`);
  console.log(
    "[migration 0001 down] this script does NOT drop columns. To actually drop rules_config/" +
      "feature_flags/display_config: remove them from db/schema.js, then run `npm run db:push` " +
      "and confirm the prompt. Only do this after confirming the dump above is correct."
  );
}

// Import-safe (the tests import up()); runs only when executed directly,
// which is how scripts/tenant-flag.mjs and the runbooks invoke it.
const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const isDown = process.argv.includes("--down");
  const force = process.argv.includes("--force-pseudonymous");
  (isDown ? down() : up(getDb(), { force }))
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[migration 0001] failed:", err);
      process.exit(1);
    });
}
