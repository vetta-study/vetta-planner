#!/usr/bin/env node
// FPSO §38(2): "At least one of the module examinations from the Master's
// Modules elective studies listed in columns 1 to 6 in Appendix 1 must be
// successfully completed by the end of the second semester." Adds
// rules_config.moduleColumnDeadlineQuarter to the TUM tenant, merged into
// the existing rules_config (same merge-only pattern as migration 0002).
//
// Reads the checked-in scripts/catalogues/tum.config.json.
//
// Usage (up):   node scripts/migrations/0003-column-deadline.js
// Usage (down): node scripts/migrations/0003-column-deadline.js --down
//   The down-step only DUMPS the current rules_config for slug='tum' to
//   scripts/migrations/backups/<ISO-timestamp>-tum-column-deadline.json — it
//   does NOT remove the field. To actually remove it, re-run with the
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
    throw new Error(`[migration 0003] ${SLUG}.rulesConfig failed validation: ${errors.join("; ")}`);
  }
  return raw;
}

async function up() {
  const db = getDb();

  const dbNameRows = await db.execute(sql`select current_database()`);
  console.log("[migration 0003] current_database():", dbNameRows.rows[0]);

  const cfg = loadConfig();
  const [existing] = await db.select().from(schema.tenants).where(eq(schema.tenants.slug, SLUG));
  if (!existing) {
    console.warn(`[migration 0003] no tenant row found for slug="${SLUG}" — skipped (run migration 0001 first)`);
    return;
  }

  const mergedRulesConfig = {
    ...(existing.rulesConfig || {}),
    moduleColumnDeadlineQuarter: cfg.rulesConfig.moduleColumnDeadlineQuarter,
  };

  const { valid, errors } = validateTenantConfig(mergedRulesConfig, "rulesConfig");
  if (!valid) {
    throw new Error(`[migration 0003] merged ${SLUG}.rulesConfig failed validation: ${errors.join("; ")}`);
  }

  const result = await db
    .update(schema.tenants)
    .set({ rulesConfig: mergedRulesConfig })
    .where(eq(schema.tenants.slug, SLUG))
    .returning({ id: schema.tenants.id, slug: schema.tenants.slug });
  console.log(`[migration 0003] updated tenant slug="${SLUG}" id=${result[0].id}`);

  const [post] = await db
    .select({ slug: schema.tenants.slug, rulesConfig: schema.tenants.rulesConfig })
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, SLUG));
  console.log("[migration 0003] post-migration validation query result:");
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
  const outPath = resolve(backupDir, `${stamp}-tum-column-deadline.json`);
  writeFileSync(outPath, `${JSON.stringify(row, null, 2)}\n`);
  console.log(`[migration 0003 down] dumped current config to ${outPath}`);
  console.log(
    "[migration 0003 down] this script does NOT remove the moduleColumnDeadlineQuarter field. " +
      "To roll back: restore rules_config from the dump above via a manual UPDATE."
  );
}

const isDown = process.argv.includes("--down");
(isDown ? down() : up())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[migration 0003] failed:", err);
    process.exit(1);
  });
