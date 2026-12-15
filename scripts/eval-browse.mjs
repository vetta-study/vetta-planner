#!/usr/bin/env node
// Offline relevance evaluation for Browse Electives (browse-relevance spec
// §5, P0.4): the "For me" default view per profile, and the golden query sets
// with precision@5 / nDCG@10 / zero-result count. Core in
// scripts/lib/browse-eval.mjs.
//
// NOT A MERGE GATE. It is the yardstick for Phases 1-3: run it before and
// after a ranking change and read the deltas against the committed baseline.
// The exit code is 1 only for an invalid golden file, never for a lower score.
//
// Labels written by the team measure agreement with the team, not with
// students. Every report carries that sentence.
//
// USAGE
//   npm run eval:browse
//   node scripts/eval-browse.mjs --tenant tum
//   node scripts/eval-browse.mjs --write-baseline   re-record eval/golden-browse/baseline.json
//
// Reports go to eval/reports-browse/<timestamp>.json (gitignored).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BROWSE_TENANTS, evaluateBrowse, loadProfiles, validateProfiles } from "./lib/browse-eval.mjs";
import { loadTenant } from "./lib/search-eval.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const REPORT_DIR = `${ROOT}eval/reports-browse`;
const BASELINE_PATH = `${ROOT}eval/golden-browse/baseline.json`;
const CAVEAT = "Labels written by the team measure agreement with the team, not with students.";

function parseArgs(argv) {
  const args = { tenants: [...BROWSE_TENANTS], writeBaseline: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--tenant") args.tenants = [argv[++i]];
    else if (argv[i] === "--write-baseline") args.writeBaseline = true;
  }
  return args;
}

const fmt = (v) => (typeof v === "number" ? v.toFixed(3) : "  -  ");
const delta = (now, base) =>
  typeof now === "number" && typeof base === "number"
    ? ` (${now - base >= 0 ? "+" : ""}${(now - base).toFixed(3)})`
    : "";

function printTenant(result, base) {
  const s = result.summary;
  const b = base || {};
  console.log(`\n== ${result.tenant}: ${result.courses} live courses`);
  console.log(
    `profiles  n=${s.profiles}  P@5 ${fmt(s.profilePrecision5)}${delta(s.profilePrecision5, b.profilePrecision5)}  nDCG@10 ${fmt(s.profileNdcg10)}${delta(s.profileNdcg10, b.profileNdcg10)}`
  );
  console.log(
    `queries   n=${s.queries}  P@5 ${fmt(s.queryPrecision5)}${delta(s.queryPrecision5, b.queryPrecision5)}  nDCG@10 ${fmt(s.queryNdcg10)}${delta(s.queryNdcg10, b.queryNdcg10)}  zero-result ${s.zeroResults}  conversational nDCG@10 ${fmt(s.conversationalNdcg10)}`
  );
  for (const p of result.profiles) {
    console.log(`  ${p.id.padEnd(30)} P@5 ${fmt(p.precision5)}  nDCG@10 ${fmt(p.ndcg10)}  matched ${p.matched}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseline = existsSync(BASELINE_PATH) ? JSON.parse(readFileSync(BASELINE_PATH, "utf8")) : null;
  const report = { generatedAt: new Date().toISOString(), caveat: CAVEAT, tenants: {} };
  const problems = [];
  console.log(CAVEAT);

  for (const slug of args.tenants) {
    const invalid = validateProfiles(loadTenant(slug), loadProfiles(slug));
    if (invalid.length) {
      problems.push(...invalid.map((p) => `${slug}: ${p}`));
      continue;
    }
    const result = await evaluateBrowse(slug);
    printTenant(result, baseline?.tenants?.[slug]);
    report.tenants[slug] = result;
  }

  mkdirSync(REPORT_DIR, { recursive: true });
  const reportPath = `${REPORT_DIR}/${report.generatedAt.replace(/[:.]/g, "-")}.json`;
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nreport: ${reportPath}`);

  if (args.writeBaseline) {
    const next = { recordedAt: report.generatedAt, caveat: CAVEAT, tenants: { ...(baseline?.tenants || {}) } };
    for (const [slug, result] of Object.entries(report.tenants)) next.tenants[slug] = result.summary;
    writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`baseline written: ${BASELINE_PATH}`);
  }

  if (problems.length) {
    console.error(`\nINVALID GOLDEN FILE (${problems.length}):`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
