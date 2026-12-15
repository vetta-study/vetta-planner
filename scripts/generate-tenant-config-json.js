#!/usr/bin/env node
// One-time generator (docs/archive/multitenant-plan.md Phase 1) — serializes EXISTING
// hardcoded per-tenant constants into checked-in JSON files. Run once; the
// output (scripts/catalogues/{tum,tudelft}.config.json) becomes the canonical
// source read by scripts/migrations/0001-tenant-config-columns.js. Re-run
// only if the source constants below change AND you intend to regenerate the
// checked-in JSON (the backfill script never re-derives from these constants
// directly — it reads the JSON files).
//
// Usage: node scripts/generate-tenant-config-json.js

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateTenantConfig } from "../api/_lib/tenantConfigSchema.js";
import { TUM_CATEGORY_COLOR_TOKENS, TUM_CATEGORY_LABELS } from "../src/lib/courseHelpers.js";
import { TUM_CATEGORY_MINIMUMS, TUM_QN } from "../src/lib/tenantFlags.js";

const tumConfig = {
  rulesConfig: {
    configVersion: 1,
    minTotalEC: 120,
    maxTotalEC: 120,
    // atRiskFlags.js's TENANT_RULES.tum.maxTotalEC is 124, not 120 (an
    // intentional-but-diverged copy — see api/_lib/atRiskFlags.js top
    // comment). That value equals maxTotalECHard here. Phase 1 does not
    // touch atRiskFlags.js; Phase 2 unifies it to read this field instead of
    // its own hardcoded copy, preserving today's 124 threshold via this
    // field rather than a second duplicated block.
    maxTotalECHard: 124,
    y1Only: false,
    quarterLabel: "Sem",
    categoryMinimums: TUM_CATEGORY_MINIMUMS,
    quarterOverloadEC: 35,
    quarterUnderloadEC: 25,
  },
  featureFlags: {
    configVersion: 1,
    hideReviewDecisions: true,
    hideCoachAI: true,
    hideChat: true,
    hideInbox: true,
    corporateTheme: true,
    demo: false,
  },
  displayConfig: {
    configVersion: 1,
    termScheme: { count: 4, label: "Sem", labels: TUM_QN, y1y2Split: true },
    categoryLabels: TUM_CATEGORY_LABELS,
    categoryColors: TUM_CATEGORY_COLOR_TOKENS,
    thesisName: "Masterarbeit",
    aiPromptVocab: { termWord: "semester", trackWord: "pillar" },
  },
};

const tudelftConfig = {
  rulesConfig: {
    configVersion: 1,
    minTotalEC: 60,
    maxTotalEC: 65,
    ppdMin: 4,
    ppdMax: 12,
    quarterLabel: "Q",
  },
  featureFlags: {
    configVersion: 1,
    hideReviewDecisions: false,
    hideCoachAI: false,
    hideChat: false,
    hideInbox: false,
    corporateTheme: true,
    demo: false,
  },
  displayConfig: {
    configVersion: 1,
    termScheme: { count: 4, label: "Q", labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"], y1y2Split: false },
    aiPromptVocab: { termWord: "quarter", trackWord: "specialisation" },
  },
};

function validateAndWrite(slug, cfg) {
  for (const blockName of ["rulesConfig", "featureFlags", "displayConfig"]) {
    const { valid, errors } = validateTenantConfig(cfg[blockName], blockName);
    if (!valid) {
      console.error(`[generate-tenant-config] ${slug}.${blockName} invalid:`, errors);
      process.exit(1);
    }
  }
  const outPath = resolve(`scripts/catalogues/${slug}.config.json`);
  writeFileSync(outPath, `${JSON.stringify(cfg, null, 2)}\n`);
  console.log(`[generate-tenant-config] wrote ${outPath}`);
}

validateAndWrite("tum", tumConfig);
validateAndWrite("tudelft", tudelftConfig);
