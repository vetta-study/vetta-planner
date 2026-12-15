#!/usr/bin/env node
// Flip a single boolean in a tenant's featureFlags block, end to end:
// edit scripts/catalogues/<slug>.config.json -> validate -> run migration
// 0001 to push to prod -> live-verify via GET /api/tenants?slug=<slug>.
//
// This replaces the 3-step manual ritual (edit JSON, remember to run
// migration 0001, curl to check) that has been done by hand at least twice
// (a feature-flag toggle, 2026-07-26 / 2026-07-27). Never use scripts/seed-tenant.js
// for flag changes on an existing tenant — it reseeds the whole tenant row.
//
// Usage:
//   node scripts/tenant-flag.mjs <slug> --list
//   node scripts/tenant-flag.mjs <slug> <flagKey> <true|false> [--dry-run] [--base <url>]
//
// --dry-run: writes the JSON and validates it, but skips the migration
//   (prod write) and the live-verify HTTP call.
// --force-pseudonymous: passed straight through to migration 0001, which
//   owns the ID-account safety check (it refuses to turn on
//   pseudonymousStudents over existing identified students). This script
//   has no DB access and carries no check of its own.

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validateTenantConfig } from "../api/_lib/tenantConfigSchema.js";

export const DEFAULT_BASE = "https://www.vetta.study";

const MIGRATION_0001 = "scripts/migrations/0001-tenant-config-columns.js";

/** Pure: argv for the migration 0001 child process. */
export function migrationArgs(args) {
  return args.includes("--force-pseudonymous") ? [MIGRATION_0001, "--force-pseudonymous"] : [MIGRATION_0001];
}

/**
 * Pure parse of CLI args against the current featureFlags map. No I/O.
 * Returns either { mode: "list" }, { mode: "error", message }, { mode: "noop", ... },
 * or { mode: "set", flagKey, flagValue, before, nextFlags, dryRun, base }.
 */
export function planFlagChange(args, flags) {
  const dryRun = args.includes("--dry-run");
  const baseIdx = args.indexOf("--base");
  const base = baseIdx !== -1 ? args[baseIdx + 1] : process.env.CANARY_BASE || DEFAULT_BASE;

  if (args.includes("--list")) return { mode: "list", flags };

  const flagKey = args[1];
  const flagValueRaw = args[2];
  if (!flagKey || flagValueRaw === undefined) {
    return { mode: "error", message: "missing <flagKey> <true|false>, or pass --list" };
  }
  if (flagKey === "configVersion") {
    return { mode: "error", message: "configVersion is not a toggle — edit the config file directly" };
  }
  if (!(flagKey in flags)) {
    return {
      mode: "error",
      message: `"${flagKey}" is not an existing key in featureFlags — add it deliberately in the config file first (this tool only flips known flags, it does not invent new ones)`,
    };
  }
  if (flagValueRaw !== "true" && flagValueRaw !== "false") {
    return { mode: "error", message: `<value> must be "true" or "false", got "${flagValueRaw}"` };
  }
  const flagValue = flagValueRaw === "true";
  const before = flags[flagKey];
  if (before === flagValue) return { mode: "noop", flagKey, value: flagValue };

  const nextFlags = { ...flags, [flagKey]: flagValue };
  return { mode: "set", flagKey, flagValue, before, nextFlags, dryRun, base };
}

async function main() {
  const args = process.argv.slice(2);
  const slug = args[0];
  if (!slug) {
    console.error("[tenant-flag] missing <slug>");
    console.error("Usage: node scripts/tenant-flag.mjs <slug> --list");
    console.error("       node scripts/tenant-flag.mjs <slug> <flagKey> <true|false> [--dry-run] [--base <url>]");
    process.exit(1);
  }

  const configPath = resolve(`scripts/catalogues/${slug}.config.json`);
  let raw;
  try {
    raw = readFileSync(configPath, "utf-8");
  } catch {
    console.error(`[tenant-flag] no config file at ${configPath} — is "${slug}" a known tenant slug?`);
    process.exit(1);
  }
  const cfg = JSON.parse(raw);
  const flags = cfg.featureFlags || {};

  const plan = planFlagChange(args, flags);

  if (plan.mode === "list") {
    console.log(`[tenant-flag] ${slug}.featureFlags:`);
    for (const [k, v] of Object.entries(plan.flags)) console.log(`  ${k} = ${v}`);
    process.exit(0);
  }
  if (plan.mode === "error") {
    console.error(`[tenant-flag] ${plan.message}`);
    process.exit(1);
  }
  if (plan.mode === "noop") {
    console.log(`[tenant-flag] ${slug}.featureFlags.${plan.flagKey} is already ${plan.value} — no change`);
    process.exit(0);
  }

  const { flagKey, flagValue, before, nextFlags, dryRun, base } = plan;
  const { valid, errors } = validateTenantConfig(nextFlags, "featureFlags");
  if (!valid) {
    console.error(`[tenant-flag] refusing to write — validation failed: ${errors.join("; ")}`);
    process.exit(1);
  }

  const nextCfg = { ...cfg, featureFlags: nextFlags };
  writeFileSync(configPath, `${JSON.stringify(nextCfg, null, 2)}\n`);
  console.log(`[tenant-flag] ${slug}.featureFlags.${flagKey}: ${before} -> ${flagValue} (written to ${configPath})`);

  if (dryRun) {
    console.log(
      "[tenant-flag] --dry-run: skipping migration 0001 and live verify. Config file change is NOT reverted."
    );
    process.exit(0);
  }

  console.log("[tenant-flag] running migration 0001 to push to prod...");
  try {
    execFileSync(process.execPath, migrationArgs(args), { stdio: "inherit" });
  } catch (err) {
    console.error("[tenant-flag] migration 0001 failed — config file was written but prod was NOT updated.");
    console.error(String(err.message || err));
    process.exit(1);
  }

  console.log(`[tenant-flag] verifying live via GET ${base}/api/tenants?slug=${slug} ...`);
  // Retry briefly: the tenant endpoint can lag a few seconds behind a write
  // (edge/response caching), so a single immediate read can false-report a
  // mismatch even though the DB write already succeeded (observed in manual
  // verification of this script, 2026-07-29).
  const attempts = 4;
  let live;
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${base}/api/tenants?slug=${encodeURIComponent(slug)}`);
      const body = await res.json();
      live = body?.featureFlags?.[flagKey];
      if (live === flagValue) break;
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 2000));
  }

  if (live === flagValue) {
    console.log(`[tenant-flag] OK — live value confirmed: ${flagKey} = ${live}`);
  } else if (lastErr) {
    console.error(`[tenant-flag] could not verify live value: ${lastErr.message}`);
    process.exit(1);
  } else {
    console.error(
      `[tenant-flag] MISMATCH after ${attempts} attempts — expected ${flagValue}, live tenant endpoint returned ${live}`
    );
    process.exit(1);
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main();
}
