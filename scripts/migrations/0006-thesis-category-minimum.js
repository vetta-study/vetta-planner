#!/usr/bin/env node
// Bug: "Ask AI to fix this" could satisfy TUM's 120 EC total + all other
// category minimums while never re-adding THESIS. Root cause: TUM's
// categoryMinimums (60+9+8+11+2=90 EC) omitted the 30-EC "thesis" category
// entirely, and rulesConfig.js skips the coarser expectedCompulsoryCodes
// cross-check whenever categoryMinimums is set (see docs/tum-fpso-rules-audit.md)
// — so nothing enforced THESIS specifically; any 30 EC of filler courses
// satisfied the total. Adds rules_config.categoryMinimums[thesis]={min:30,max:30},
// merged into the existing rules_config (same merge-only pattern as migration 0003).
//
// Reads the checked-in scripts/catalogues/tum.config.json.
//
// Usage (up):   node scripts/migrations/0006-thesis-category-minimum.js
// Usage (down): node scripts/migrations/0006-thesis-category-minimum.js --down
//   The down-step only DUMPS the current rules_config for slug='tum' to
//   scripts/migrations/backups/<ISO-timestamp>-tum-thesis-category-minimum.json —
//   it does NOT remove the field. To actually remove it, re-run with the
//   dumped values manually restored.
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
  const { valid, errors } = validateTenantConfig(raw.rulesConfig, "rulesConfig");
  if (!valid) {
    throw new Error(`[migration 0006] ${SLUG}.rulesConfig failed validation: ${errors.join("; ")}`);
  }
  return raw;
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0006] current_database():", dbNameRows.rows[0]);

  const cfg = loadConfig();
  const [existing] = await db.select().from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!existing) {
    console.warn(`[migration 0006] no tenant row found for slug="${SLUG}" — skipped (run migration 0001 first)`);
    return;
  }

  const mergedRulesConfig = {
    ...(existing.rulesConfig || {}),
    categoryMinimums: cfg.rulesConfig.categoryMinimums,
    i18n: {
      ...(existing.rulesConfig?.i18n || {}),
      de: {
        ...(existing.rulesConfig?.i18n?.de || {}),
        categoryMinimums: cfg.rulesConfig.i18n?.de?.categoryMinimums,
      },
    },
  };

  const { valid, errors } = validateTenantConfig(mergedRulesConfig, "rulesConfig");
  if (!valid) {
    throw new Error(`[migration 0006] merged ${SLUG}.rulesConfig failed validation: ${errors.join("; ")}`);
  }

  const result = await db
    .update(schema.tenants)
    .set({ rulesConfig: mergedRulesConfig })
    .where(eq(schema.tenants.slug, SLUG))
    .returning({ id: schema.tenants.id, slug: schema.tenants.slug });
  console.log(`[migration 0006] updated tenant slug="${SLUG}" id=${result[0].id}`);

  const [post] = await db
    .select({ slug: schema.tenants.slug, rulesConfig: schema.tenants.rulesConfig })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, SLUG));
  console.log("[migration 0006] post-migration validation query result:");
  console.log(JSON.stringify(post, null, 2));
}

async function down() {
  const db = getDb();
  const [row] = await db
    .select({ slug: schema.tenants.slug, rulesConfig: schema.tenants.rulesConfig })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, SLUG));

  const backupDir = resolve("scripts/migrations/backups");
  if (!existsSync(backupDir)) mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = resolve(backupDir, `${stamp}-tum-thesis-category-minimum.json`);
  writeFileSync(outPath, `${JSON.stringify(row, null, 2)}\n`);
  console.log(`[migration 0006 down] dumped current config to ${outPath}`);
  console.log(
    "[migration 0006 down] this script does NOT remove the thesis categoryMinimums entry. " +
      "To roll back: restore rules_config from the dump above via a manual UPDATE."
  );
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0006] failed:", err);
    process.exit(1);
  });
