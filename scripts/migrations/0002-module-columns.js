#!/usr/bin/env node
// docs/archive/tum-module-columns-plan.md backfill — adds the SPO Appendix-1
// elective master's-module column model to the TUM tenant's rules_config
// (moduleColumns, moduleColumnMinTotal) and feature_flags
// (moduleColumnsPage), plus the shared column color already present in
// display_config.categoryColors.mastermodule.
//
// Reads the checked-in scripts/catalogues/tum.config.json (the same source
// migration 0001 consumed), but MERGES into the tenant's existing
// rules_config/feature_flags/display_config rather than overwriting them
// wholesale — so any fields the tenant row has picked up since 0001 (via the
// admin UI or a later migration) are preserved.
//
// Usage (up):   node scripts/migrations/0002-module-columns.js
// Usage (down): node scripts/migrations/0002-module-columns.js --down
//   The down-step only DUMPS the current 3 columns for slug='tum' to
//   scripts/migrations/backups/<ISO-timestamp>-tum-module-columns.json — it
//   does NOT remove the fields. To actually remove them, re-run with the
//   dumped values manually restored (see docs/archive/tum-module-columns-plan.md).
//
// Follows /db-run discipline: prints `select current_database()` before any
// mutation, and a post-migration validation query after.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { validateTenantConfig } from "../../api/_lib/tenantConfigSchema.js";
import { getDb, schema } from "../../db/client.js";

const SLUG = "tum";

function loadConfig() {
  const path = resolve(`scripts/catalogues/${SLUG}.config.json`);
  const raw = JSON.parse(readFileSync(path, "utf-8"));
  for (const blockName of ["rulesConfig", "featureFlags", "displayConfig"]) {
    const { valid, errors } = validateTenantConfig(raw[blockName], blockName);
    if (!valid) {
      throw new Error(`[migration 0002] ${SLUG}.${blockName} failed validation: ${errors.join("; ")}`);
    }
  }
  return raw;
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0002] current_database():", dbNameRows.rows[0]);

  const cfg = loadConfig();
  const [existing] = await db.select().from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!existing) {
    console.warn(`[migration 0002] no tenant row found for slug="${SLUG}" — skipped (run migration 0001 first)`);
    return;
  }

  const mergedRulesConfig = {
    ...(existing.rulesConfig || {}),
    moduleColumns: cfg.rulesConfig.moduleColumns,
    moduleColumnMinTotal: cfg.rulesConfig.moduleColumnMinTotal,
  };
  const mergedFeatureFlags = {
    ...(existing.featureFlags || {}),
    moduleColumnsPage: cfg.featureFlags.moduleColumnsPage,
  };
  const mergedDisplayConfig = {
    ...(existing.displayConfig || {}),
    categoryColors: {
      ...(existing.displayConfig?.categoryColors || {}),
      mastermodule: cfg.displayConfig.categoryColors.mastermodule,
    },
  };

  for (const [blockName, block] of [
    ["rulesConfig", mergedRulesConfig],
    ["featureFlags", mergedFeatureFlags],
    ["displayConfig", mergedDisplayConfig],
  ]) {
    const { valid, errors } = validateTenantConfig(block, blockName);
    if (!valid) {
      throw new Error(`[migration 0002] merged ${SLUG}.${blockName} failed validation: ${errors.join("; ")}`);
    }
  }

  const result = await db
    .update(schema.tenants)
    .set({ rulesConfig: mergedRulesConfig, featureFlags: mergedFeatureFlags, displayConfig: mergedDisplayConfig })
    .where(eq(schema.tenants.slug, SLUG))
    .returning({ id: schema.tenants.id, slug: schema.tenants.slug });
  console.log(`[migration 0002] updated tenant slug="${SLUG}" id=${result[0].id}`);

  const [post] = await db
    .select({
      slug: schema.tenants.slug,
      rulesConfig: schema.tenants.rulesConfig,
      featureFlags: schema.tenants.featureFlags,
      displayConfig: schema.tenants.displayConfig,
    })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, SLUG));
  console.log("[migration 0002] post-migration validation query result:");
  console.log(JSON.stringify(post, null, 2));
}

async function down() {
  const db = getDb();
  const [row] = await db
    .select({
      slug: schema.tenants.slug,
      rulesConfig: schema.tenants.rulesConfig,
      featureFlags: schema.tenants.featureFlags,
      displayConfig: schema.tenants.displayConfig,
    })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, SLUG));

  const backupDir = resolve("scripts/migrations/backups");
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = resolve(backupDir, `${stamp}-tum-module-columns.json`);
  writeFileSync(outPath, `${JSON.stringify(row, null, 2)}\n`);
  console.log(`[migration 0002 down] dumped current config to ${outPath}`);
  console.log(
    "[migration 0002 down] this script does NOT remove the moduleColumns/moduleColumnsPage fields. " +
      "To roll back: restore rulesConfig/featureFlags/displayConfig from the dump above via a manual UPDATE."
  );
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0002] failed:", err);
    process.exit(1);
  });
