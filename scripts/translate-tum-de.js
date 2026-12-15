#!/usr/bin/env node
// One-off: machine-translate German-only TUM catalogue text to English.
//
// The Modulhandbuch PDF only publishes desc/assessment/expectedKnowledge in
// German, even for modules whose title is bilingual. A handful of course
// codes also have no English title anywhere in the source PDF. This script
// translates those fields in place via the same Gemini path the app already
// uses (api/_lib/aiProvider.js), so it needs no new dependency/credential.
//
// Usage: node scripts/translate-tum-de.js [path/to/catalogue.json]
// Writes translated fields back into the same file (git-tracked — review
// with `git diff` before committing/seeding).

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callModel, GEMINI_MODELS } from "../api/_lib/aiProvider.js";
import { logAiCallEvent } from "../api/_lib/aiRequestGuard.js";

// Umlauts/ß are a near-zero-false-positive German signal on their own.
// The suffix patterns (ung/eit/chen/isch/ieren) from the earlier version
// matched with only a trailing \b, so they false-positived on English words
// like "kitchen" and "young" — dropped in favor of common German stopwords
// (also \b-bounded on both sides) which don't collide with English.
// Exported: scripts/recover-tum-de.js reuses this exact detector to confirm
// a git-recovered field is actually German before trusting it as a
// translation source (docs plan "Bilingual EN/DE Toggle — TUM Tenant" Phase 1).
export const GERMAN_RE =
  /[üöäß]|\b(und|der|die|das|mit|für|nicht|sind|wird|werden|sowie|eine|einer|einem|auf|aus|nach|bei|sich)\b/i;
const CONCURRENCY = 5;

function isGerman(text) {
  return typeof text === "string" && text.trim().length > 0 && GERMAN_RE.test(text);
}

function fieldsToTranslate(course, nameFixCodes) {
  const fields = {};
  if (nameFixCodes.has(course.code) && isGerman(course.name)) fields.name = course.name;
  if (isGerman(course.desc)) fields.desc = course.desc;
  if (isGerman(course.assessment)) fields.assessment = course.assessment;
  if (isGerman(course.expectedKnowledge)) fields.expectedKnowledge = course.expectedKnowledge;
  return fields;
}

async function translateCourse(course, fields) {
  const prompt = [
    "Translate the following German university-course fields to natural, academic English.",
    "Preserve technical/engineering terminology precisely. Do not summarize or shorten.",
    "Return ONLY a JSON object with exactly these keys (only the ones given below):",
    JSON.stringify(Object.keys(fields)),
    "",
    "Fields to translate:",
    JSON.stringify(fields, null, 2),
  ].join("\n");

  const result = await callModel({
    model: GEMINI_MODELS.coach,
    messages: [{ role: "user", content: prompt }],
    responseFormat: { type: "json_object" },
    max_tokens: 8192,
  });

  // Fire-and-forget spend logging so the owner AI-spend estimate captures
  // offline script usage too, not just live request paths. Gated on
  // DATABASE_URL so a local/CI run without it configured never crashes —
  // logAiCallEvent() itself also swallows a getDb() throw, but checking here
  // avoids even attempting the (guaranteed-to-fail) call.
  if (process.env.DATABASE_URL) {
    logAiCallEvent({
      tenantId: null,
      user: null,
      status: result.status,
      mode: "script:translate-de",
      model: GEMINI_MODELS.coach,
      usage: result.usage,
    });
  }

  if (!result.ok) {
    return { ok: false, code: course.code, status: result.status };
  }
  const stripped = result.text.replace(/```json|```/g, "").trim();
  let parsed;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return { ok: false, code: course.code, status: "unparseable_json" };
  }
  return { ok: true, code: course.code, translated: parsed };
}

// Exported: scripts/translate-en-to-de.js (the EN→DE inverse of this script)
// reuses the same bounded-concurrency worker pool.
export async function runPool(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  async function runNext() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runNext));
  return results;
}

async function main() {
  const cataloguePath = process.argv[2] || "scripts/catalogues/tum.json";
  const absPath = resolve(cataloguePath);
  const catalogue = JSON.parse(readFileSync(absPath, "utf-8"));

  if (!process.env.GEMINI_API_KEY) {
    console.error("[translate] GEMINI_API_KEY is not set. Aborting.");
    process.exit(1);
  }

  // Codes with no English title anywhere in the source PDF (confirmed this
  // session via direct PDF text search) — translate name for these only.
  const nameFixCodes = new Set([
    "CLA10450",
    "MW2077",
    "ED140029",
    "ED160023",
    "ED160035",
    "ED160060",
    "ED180008",
    "ED180041",
    "LRG9903",
    "LRG9904",
    "LRG9905",
  ]);

  const jobs = [];
  for (const course of catalogue.courses || []) {
    const fields = fieldsToTranslate(course, nameFixCodes);
    if (Object.keys(fields).length > 0) jobs.push({ course, fields });
  }

  console.log(`[translate] ${jobs.length} of ${catalogue.courses.length} courses need translation`);

  let translatedCount = 0;
  let fieldCount = 0;
  const failures = [];

  const results = await runPool(jobs, async ({ course, fields }) => translateCourse(course, fields), CONCURRENCY);

  for (const result of results) {
    if (!result.ok) {
      failures.push(`${result.code} (${result.status})`);
      continue;
    }
    const course = catalogue.courses.find((c) => c.code === result.code);
    for (const [key, value] of Object.entries(result.translated)) {
      if (typeof value === "string" && value.trim()) {
        course[key] = value;
        fieldCount++;
      }
    }
    translatedCount++;
  }

  writeFileSync(absPath, `${JSON.stringify(catalogue, null, 2)}\n`, "utf-8");

  console.log(`[translate] courses translated: ${translatedCount}`);
  console.log(`[translate] fields updated: ${fieldCount}`);
  if (failures.length) {
    console.log(`[translate] failures (${failures.length}), left as-is:`);
    for (const f of failures) console.log(`  - ${f}`);
  }
  console.log("[translate] done. Review with: git diff", cataloguePath);
}

// Only run as a CLI entry point — recover-tum-de.js and translate-en-to-de.js
// import GERMAN_RE/runPool from this file, and importing a module must never
// trigger its own main()/exit/file-write side effects (see the same guard in
// extract-i18n-strings.js). Without this, merely importing either script
// would run this script's own Gemini pass and overwrite tum.json first.
var isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch((err) => {
    console.error("[translate] failed:", err);
    process.exit(1);
  });
}
