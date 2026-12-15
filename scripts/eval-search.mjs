#!/usr/bin/env node
// Offline evaluation of Browse course search against per-tenant golden query
// sets (docs/studyguide/07-planner-search-sota.md §5 S2, §6).
//
// For every query in eval/golden-search/<tenant>/queries.json this runs the
// REAL search path — src/lib/search/pipeline.js searchPipeline(), the same
// function useCourseSearch renders — over a checked-in catalogue snapshot and
// scores the list a student would see against hand-graded judgements.
//
// Deterministic: no network, no database, no API key. Reports go to
// eval/reports-search/<timestamp>.json (gitignored, like eval/reports/), never
// to eval/reports/.
//
// USAGE
//   npm run eval:search                      report + compare with the baseline
//   node scripts/eval-search.mjs --tenant tum
//   node scripts/eval-search.mjs --write-baseline   re-record baseline.json
//
// Exit code: 0 = no regression beyond tolerance vs eval/golden-search/baseline.json
// (and a valid golden set); 1 = a regression or an invalid golden set.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  baselineEntry,
  evaluateTenant,
  loadBaseline,
  loadGolden,
  loadTenant,
  regressionsAgainst,
  TENANTS,
  TOLERANCE,
  validateGolden,
} from "./lib/search-eval.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPORT_DIR = `${ROOT}eval/reports-search`;
const BASELINE_PATH = `${ROOT}eval/golden-search/baseline.json`;

// 07 §5 S2 starting targets. Informational: the gate is "no regression vs the
// committed baseline", not these absolute numbers.
const TARGETS = {
  successAt1: { min: 1.0, buckets: ["exact", "title"] },
  mrr10: { min: 0.9, buckets: ["exact", "title", "typo"] },
  ndcg10: { min: 0.7, buckets: ["topic", "compound", "crosslingual", "nl"] },
  recall20: { min: 0.85, buckets: ["topic", "crosslingual"] },
};

function parseArgs(argv) {
  const args = { tenants: Object.keys(TENANTS), writeBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--tenant") args.tenants = [argv[++i]];
    else if (argv[i] === "--write-baseline") args.writeBaseline = true;
  }
  return args;
}

const fmt = (v) => (typeof v === "number" ? v.toFixed(3) : "  -  ");

function printTenant(result, baseTenant) {
  console.log(
    `\n== ${result.tenant}: ${result.courses} courses, ${result.records.length} queries, index build ${result.indexBuildMs} ms, p95 ${result.all.latencyP95Ms} ms/query`
  );
  console.log("bucket         n  S@1    MRR@10 nDCG@10 R@20   zero   wrongCode  (baseline nDCG)");
  const rows = { ...result.buckets, all: result.all };
  for (const [bucket, s] of Object.entries(rows)) {
    const base = baseTenant?.[bucket];
    console.log(
      `${bucket.padEnd(13)} ${String(s.queries).padStart(2)}  ${fmt(s.successAt1)}  ${fmt(s.mrr10)}  ${fmt(s.ndcg10)}   ${fmt(s.recall20)}  ${fmt(s.zeroResultRate)}  ${String(s.wrongTop1Code ?? "-").padStart(4)}       ${base ? fmt(base.ndcg10) : ""}`
    );
  }
  for (const [metric, { min, buckets }] of Object.entries(TARGETS)) {
    for (const bucket of buckets) {
      const v = result.buckets[bucket]?.[metric];
      if (typeof v === "number" && v < min) console.log(`  below 07 target: ${bucket}.${metric} ${fmt(v)} < ${min}`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseline = existsSync(BASELINE_PATH) ? loadBaseline() : null;
  const report = { generatedAt: new Date().toISOString(), tolerance: TOLERANCE, tenants: {} };
  const problems = [];

  for (const slug of args.tenants) {
    const invalid = validateGolden(loadTenant(slug), loadGolden(slug));
    if (invalid.length) {
      problems.push(...invalid.map((p) => `${slug}: ${p}`));
      continue;
    }
    const result = await evaluateTenant(slug);
    const baseTenant = baseline?.tenants?.[slug];
    printTenant(result, baseTenant);
    if (baseTenant && !args.writeBaseline) problems.push(...regressionsAgainst(baseTenant, result));
    report.tenants[slug] = result;
  }

  mkdirSync(REPORT_DIR, { recursive: true });
  const reportPath = `${REPORT_DIR}/${report.generatedAt.replace(/[:.]/g, "-")}.json`;
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nreport: ${reportPath}`);

  if (args.writeBaseline) {
    const next = { recordedAt: report.generatedAt, tolerance: TOLERANCE, tenants: { ...(baseline?.tenants || {}) } };
    for (const [slug, result] of Object.entries(report.tenants)) next.tenants[slug] = baselineEntry(result);
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`baseline written: ${BASELINE_PATH}`);
  }

  if (problems.length) {
    console.error(`\nFAIL (${problems.length}):`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(baseline && !args.writeBaseline ? "\nPASS: no regression beyond tolerance" : "\nOK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
