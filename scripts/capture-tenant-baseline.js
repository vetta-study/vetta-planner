#!/usr/bin/env node
// Phase 0 of docs/archive/multitenant-plan.md captured the byte-identical oracle
// fixtures BEFORE any schema migration, off the hardcoded JS constants.
// Phase 2 (server reads from DB) rewires getServerRulesConfig/getRulesForTenant
// to read the tenant row's `rules_config` jsonb column instead, so this
// script now needs real DB access (tum/tudelft rows backfilled in Phase 1)
// and both rules functions are exercised as Promises/tenant-row consumers.
//
// No numeric fixture diff is expected: tum.json's atRiskRules.maxTotalEC was
// already 124 (old hardcoded TENANT_RULES table) and rules_config.maxTotalECHard
// is also 124, so the value is unchanged — only its *source* is unified.
// The pre-Phase-2 bug wasn't the 124 vs 120 numbers themselves (both are
// legitimate: 120 = nominal target, 124 = hard cap) but that two independent
// hardcoded tables could silently drift apart with no single source of
// truth. atRiskFlags.js now prefers rules_config.maxTotalECHard when present,
// falling back to maxTotalEC — see docs/archive/multitenant-plan.md Phase 2.
//
// Usage: node scripts/capture-tenant-baseline.js

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getRulesForTenant } from "../api/_lib/atRiskFlags.js";
import { getServerRulesConfig } from "../api/_lib/rulesConfig.js";
import { getTenant } from "../api/_lib/tenant.js";
import { pillBg, pillLabel, TUM_CATEGORY_LABELS } from "../src/lib/courseHelpers.js";
import { TUM_QN, qN as tudelftQN } from "../src/lib/tenantFlags.js";
import { P } from "../src/lib/theme.js";

const TUM_CATEGORIES = [
  "mastermodule",
  "ergaenzungen",
  "hochschulpraktika",
  "forschungspraxis",
  "schluesselkompetenzen",
  "thesis",
];

function tumCategoryColors() {
  const colors = {};
  for (const cat of TUM_CATEGORIES) {
    colors[cat] = pillBg({ category: cat, type: "elective" }, false, false);
  }
  return colors;
}

async function buildFixtures() {
  // "some-other-tenant" is intentionally not a real row — getTenant/
  // getServerRulesConfig/getRulesForTenant must all fall back to generic
  // defaults for an unknown slug / null tenant.
  const [tudelftTenant, tumTenant, genericTenant] = await Promise.all([
    getTenant("tudelft"),
    getTenant("tum"),
    getTenant("some-other-tenant"),
  ]);

  return {
    tudelft: {
      serverRulesConfig: await getServerRulesConfig({
        tenant: tudelftTenant,
        trackCode: null,
        profileCode: null,
        allCourses: [],
      }),
      atRiskRules: getRulesForTenant(tudelftTenant),
      termLabels: tudelftQN,
      quarterLabel: "Q",
    },
    tum: {
      serverRulesConfig: await getServerRulesConfig({
        tenant: tumTenant,
        trackCode: null,
        profileCode: null,
        allCourses: [],
      }),
      atRiskRules: getRulesForTenant(tumTenant),
      termLabels: TUM_QN,
      quarterLabel: "Sem",
      categoryLabels: TUM_CATEGORY_LABELS,
      categoryColors: tumCategoryColors(),
      categoryPillLabels: Object.fromEntries(
        TUM_CATEGORIES.map((cat) => [cat, pillLabel({ category: cat, type: "elective" }, false, false)])
      ),
    },
    generic: {
      serverRulesConfig: await getServerRulesConfig({
        tenant: genericTenant,
        trackCode: null,
        profileCode: null,
        allCourses: [],
      }),
      atRiskRules: getRulesForTenant(genericTenant),
    },
    palette: { cyan: P.cyan, purple: P.purple, warn: P.warn, ppd: P.ppd, custom: P.custom, me: P.me, green: P.green },
  };
}

const fixtures = await buildFixtures();

const outDir = resolve("tests/fixtures/tenant-baseline");
mkdirSync(outDir, { recursive: true });
for (const [slug, data] of Object.entries(fixtures)) {
  const outPath = resolve(outDir, `${slug}.json`);
  writeFileSync(outPath, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`[baseline] wrote ${outPath}`);
}
