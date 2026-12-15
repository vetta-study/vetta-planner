#!/usr/bin/env node
// EN→DE inverse of scripts/translate-tum-de.js (docs plan "Bilingual EN/DE
// Toggle — TUM Tenant" Phase 1) — fills the German `i18n.de` gaps that
// scripts/recover-tum-de.js couldn't cover (course codes added after the
// pre-translation commit, fields that were English even before translate-
// tum-de.js ran) via the same Gemini path the app already uses
// (api/_lib/aiProvider.js). Also drafts `i18n.de` for track/profile display
// names and the tenant config's label bundles (categoryLabels,
// termScheme.labels, thesisName, moduleColumns[].label,
// categoryMinimums[].label) — everything the plan's Phase 1 frontend
// resolution step (src/lib/tenantFlags.js's hydrateTenantConfig) expects to
// find at displayConfig.i18n.de / rulesConfig.i18n.de.
//
// Run scripts/recover-tum-de.js FIRST — it's free (no API calls) and more
// faithful (real German source text, not MT) wherever the pre-translation
// git history actually has the field. This script only fills what's left.
//
// Usage:
//   node scripts/translate-en-to-de.js [--dry-run] [catalogue.json] [config.json]
//     catalogue.json defaults to scripts/catalogues/tum.json
//     config.json    defaults to scripts/catalogues/tum.config.json
//   --dry-run: lists what would be translated (job counts + a short sample)
//     WITHOUT calling the Gemini API and without writing any file. Useful to
//     sanity-check scope before spending API budget; does not need
//     GEMINI_API_KEY set.
//
// Writes translated fields back into the same two files (git-tracked —
// review with `git diff` before committing/seeding/flipping the
// bilingualDe feature flag — see plan Phase 3 rollout note).

import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { callModel, GEMINI_MODELS } from "../api/_lib/aiProvider.js";
import { logAiCallEvent } from "../api/_lib/aiRequestGuard.js";
import { GERMAN_RE, runPool } from "./translate-tum-de.js";

const CONCURRENCY = 5;
const COURSE_FIELDS = ["name", "desc", "assessment", "expectedKnowledge"];

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isAlreadyGerman(value) {
  return isNonEmptyString(value) && GERMAN_RE.test(value);
}

// tum.json track names are already bilingual, "German (English)" — e.g.
// "Gesamtsystem (Aerospace Systems Design)". For those, the German half is
// already sitting right there; extracting it is more faithful than
// round-tripping the whole string through MT. Returns null when the name
// doesn't match that pattern (falls through to normal MT).
function extractEmbeddedGermanName(name) {
  if (!isNonEmptyString(name)) return null;
  const m = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(name.trim());
  if (!m) return null;
  const [, before, inside] = m;
  if (GERMAN_RE.test(before) && !GERMAN_RE.test(inside)) return before.trim();
  return null;
}

// ── Job builders ─────────────────────────────────────────────────────────────
// Every job is { kind, fields, apply(translated) } — `fields` is what gets
// sent to Gemini (or, for "direct" jobs, applied immediately with no API
// call), `apply` writes the translated/copied values back into the loaded
// catalogue/config objects in place.

function buildCourseJobs(catalogue, directApplies) {
  const jobs = [];
  for (const course of catalogue.courses || []) {
    const fields = {};
    for (const field of COURSE_FIELDS) {
      const value = course[field];
      if (!isNonEmptyString(value)) continue;
      if (course.i18n?.de?.[field] !== undefined) continue; // already covered (recovery or a prior run)
      if (isAlreadyGerman(value)) {
        // Source field already reads German (recover-tum-de.js missed it —
        // e.g. a course code added after the pre-translation commit) — copy
        // directly, no MT call needed.
        directApplies.push(() => setI18nDe(course, field, value));
        continue;
      }
      fields[field] = value;
    }
    if (Object.keys(fields).length === 0) continue;
    jobs.push({
      kind: "course",
      label: course.code,
      fields,
      apply(translated) {
        for (const [field, value] of Object.entries(translated)) {
          if (isNonEmptyString(value)) setI18nDe(course, field, value);
        }
      },
    });
  }
  return jobs;
}

function setI18nDe(obj, field, value) {
  obj.i18n = obj.i18n || {};
  obj.i18n.de = obj.i18n.de || {};
  obj.i18n.de[field] = value;
}

function buildTrackAndProfileJobs(catalogue, directApplies) {
  const jobs = [];
  for (const [trackCode, track] of Object.entries(catalogue.tracks || {})) {
    if (track.i18n?.de?.name === undefined && isNonEmptyString(track.name)) {
      const embedded = extractEmbeddedGermanName(track.name);
      if (embedded) {
        directApplies.push(() => setI18nDe(track, "name", embedded));
      } else if (!isAlreadyGerman(track.name)) {
        jobs.push({
          kind: "track",
          label: trackCode,
          fields: { name: track.name },
          apply(translated) {
            if (isNonEmptyString(translated.name)) setI18nDe(track, "name", translated.name);
          },
        });
      } else {
        directApplies.push(() => setI18nDe(track, "name", track.name));
      }
    }
    // TUM's current catalogue has no per-track `profiles` map (see
    // tum.json's header note — module-column pillars, not
    // sub-specializations), but the SCHEMA.md `tracks[code].profiles[code]`
    // shape is generic across tenants, so handle it if present.
    for (const [profCode, profName] of Object.entries(track.profiles || {})) {
      if (typeof profName !== "string") continue; // SCHEMA.md: profiles[code] is a plain display-name string
      if (track.profilesI18n?.de?.[profCode] !== undefined) continue;
      if (!isNonEmptyString(profName)) continue;
      if (isAlreadyGerman(profName)) {
        directApplies.push(() => setProfileI18nDe(track, profCode, profName));
        continue;
      }
      jobs.push({
        kind: "profile",
        label: `${trackCode}.${profCode}`,
        fields: { name: profName },
        apply(translated) {
          if (isNonEmptyString(translated.name)) setProfileI18nDe(track, profCode, translated.name);
        },
      });
    }
  }
  return jobs;
}

// Profiles are a flat `{code: "Display name"}` map (SCHEMA.md), not objects
// of their own — so their translations live alongside the track, under a
// `profilesI18n.de.{code}` map (mirrored into the DB's per-profile row by
// scripts/migrations/0005-tum-de-backfill.js when this catalogue shape is
// used with per-track `profiles`).
function setProfileI18nDe(track, profCode, value) {
  track.profilesI18n = track.profilesI18n || {};
  track.profilesI18n.de = track.profilesI18n.de || {};
  track.profilesI18n.de[profCode] = value;
}

// displayConfig / rulesConfig label bundles — one job per config block,
// bundling every label field into a single translation call (mirrors
// translateCourse's multi-field-per-call shape in translate-tum-de.js).
function buildConfigJobs(cfg, _directApplies) {
  const jobs = [];
  const dc = cfg.displayConfig || {};
  const rc = cfg.rulesConfig || {};

  const dcFields = {};
  if (dc.i18n?.de === undefined) {
    if (dc.categoryLabels && typeof dc.categoryLabels === "object") {
      for (const [key, label] of Object.entries(dc.categoryLabels)) {
        if (isNonEmptyString(label) && !isAlreadyGerman(label)) dcFields[`categoryLabels.${key}`] = label;
      }
    }
    if (Array.isArray(dc.termScheme?.labels)) {
      dc.termScheme.labels.forEach((label, i) => {
        if (isNonEmptyString(label) && !isAlreadyGerman(label)) dcFields[`termScheme.labels.${i}`] = label;
      });
    }
    if (isNonEmptyString(dc.thesisName) && !isAlreadyGerman(dc.thesisName)) dcFields.thesisName = dc.thesisName;
  }
  if (Object.keys(dcFields).length > 0) {
    jobs.push({
      kind: "displayConfig",
      label: "displayConfig labels",
      fields: dcFields,
      apply(translated) {
        applyDottedFields(dc, "i18n.de", translated);
      },
    });
  }

  const rcFields = {};
  if (rc.i18n?.de === undefined) {
    for (const cm of rc.categoryMinimums || []) {
      if (cm.category && isNonEmptyString(cm.label) && !isAlreadyGerman(cm.label)) {
        rcFields[`categoryMinimums.${cm.category}`] = cm.label;
      }
    }
    for (const mc of rc.moduleColumns || []) {
      if (mc.key && isNonEmptyString(mc.label) && !isAlreadyGerman(mc.label)) {
        rcFields[`moduleColumns.${mc.key}`] = mc.label;
      }
    }
  }
  if (Object.keys(rcFields).length > 0) {
    jobs.push({
      kind: "rulesConfig",
      label: "rulesConfig labels",
      fields: rcFields,
      apply(translated) {
        applyRulesConfigTranslation(rc, translated);
      },
    });
  }

  return jobs;
}

// Rebuilds the nested `i18n.de` shape tenantFlags.js's hydrateTenantConfig
// overlay expects (`{categoryLabels: {...}, termScheme: {labels: [...]}, thesisName}`)
// from the dotted-key translated bundle above.
function applyDottedFields(dc, _path, translated) {
  const de = { categoryLabels: {}, termScheme: { labels: dc.termScheme?.labels ? [...dc.termScheme.labels] : [] } };
  let sawThesis = false;
  for (const [dottedKey, value] of Object.entries(translated)) {
    if (!isNonEmptyString(value)) continue;
    if (dottedKey === "thesisName") {
      de.thesisName = value;
      sawThesis = true;
    } else if (dottedKey.startsWith("categoryLabels.")) {
      de.categoryLabels[dottedKey.slice("categoryLabels.".length)] = value;
    } else if (dottedKey.startsWith("termScheme.labels.")) {
      const idx = Number(dottedKey.slice("termScheme.labels.".length));
      if (!Number.isNaN(idx)) de.termScheme.labels[idx] = value;
    }
  }
  if (Object.keys(de.categoryLabels).length === 0) delete de.categoryLabels;
  if (!de.termScheme.labels.length) delete de.termScheme;
  if (!sawThesis) delete de.thesisName;
  dc.i18n = dc.i18n || {};
  dc.i18n.de = { ...(dc.i18n.de || {}), ...de };
}

// Rebuilds rulesConfig.i18n.de = {categoryMinimums: [{category,label}],
// moduleColumns: [{key,label}]} — the shape tenantFlags.js's overlay
// re-matches by category/key (not array index, since a translated subset
// may not cover every entry).
function applyRulesConfigTranslation(rc, translated) {
  const categoryMinimums = [];
  const moduleColumns = [];
  for (const [dottedKey, value] of Object.entries(translated)) {
    if (!isNonEmptyString(value)) continue;
    if (dottedKey.startsWith("categoryMinimums.")) {
      categoryMinimums.push({ category: dottedKey.slice("categoryMinimums.".length), label: value });
    } else if (dottedKey.startsWith("moduleColumns.")) {
      moduleColumns.push({ key: dottedKey.slice("moduleColumns.".length), label: value });
    }
  }
  rc.i18n = rc.i18n || {};
  const existing = rc.i18n.de || {};
  rc.i18n.de = {
    ...existing,
    ...(categoryMinimums.length
      ? { categoryMinimums: mergeByKey(existing.categoryMinimums, categoryMinimums, "category") }
      : {}),
    ...(moduleColumns.length ? { moduleColumns: mergeByKey(existing.moduleColumns, moduleColumns, "key") } : {}),
  };
}

function mergeByKey(existingArr, newArr, key) {
  const byKey = new Map((existingArr || []).map((e) => [e[key], e]));
  for (const item of newArr) byKey.set(item[key], item);
  return [...byKey.values()];
}

// ── Gemini call (same shape as translate-tum-de.js's translateCourse) ───────

async function translateFields(job) {
  const prompt = [
    "Translate the following English university-planner UI/course fields to natural, academic German.",
    "Preserve technical/engineering terminology precisely. Do not summarize or shorten.",
    "Return ONLY a JSON object with exactly these keys (only the ones given below):",
    JSON.stringify(Object.keys(job.fields)),
    "",
    "Fields to translate:",
    JSON.stringify(job.fields, null, 2),
  ].join("\n");

  const result = await callModel({
    model: GEMINI_MODELS.coach,
    messages: [{ role: "user", content: prompt }],
    responseFormat: { type: "json_object" },
    max_tokens: 8192,
  });

  // Fire-and-forget spend logging — see scripts/translate-tum-de.js's
  // translateCourse() for the DATABASE_URL-gating rationale.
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

  if (!result.ok) return { ok: false, job, status: result.status };
  const stripped = result.text.replace(/```json|```/g, "").trim();
  let parsed;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return { ok: false, job, status: "unparseable_json" };
  }
  return { ok: true, job, translated: parsed };
}

// ── CLI entry ────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const positional = args.filter((a) => a !== "--dry-run");
  const cataloguePath = resolve(positional[0] || "scripts/catalogues/tum.json");
  const configPath = resolve(positional[1] || "scripts/catalogues/tum.config.json");

  const catalogue = JSON.parse(readFileSync(cataloguePath, "utf-8"));
  const cfg = JSON.parse(readFileSync(configPath, "utf-8"));

  const directApplies = [];
  const jobs = [
    ...buildCourseJobs(catalogue, directApplies),
    ...buildTrackAndProfileJobs(catalogue, directApplies),
    ...buildConfigJobs(cfg, directApplies),
  ];

  console.log(`[translate-en-to-de] direct copies (already-German source, no MT needed): ${directApplies.length}`);
  console.log(
    `[translate-en-to-de] MT jobs: ${jobs.length} (${jobs.filter((j) => j.kind === "course").length} courses, ` +
      `${jobs.filter((j) => j.kind === "track").length} tracks, ${jobs.filter((j) => j.kind === "profile").length} profiles, ` +
      `${jobs.filter((j) => j.kind === "displayConfig" || j.kind === "rulesConfig").length} config bundles)`
  );

  if (dryRun) {
    console.log("[translate-en-to-de] --dry-run: no API calls made, no files written. Sample jobs:");
    for (const job of jobs.slice(0, 10)) {
      console.log(`  - [${job.kind}] ${job.label}: ${Object.keys(job.fields).join(", ")}`);
    }
    if (jobs.length > 10) console.log(`  ...and ${jobs.length - 10} more`);
    return;
  }

  if (!process.env.GEMINI_API_KEY) {
    console.error("[translate-en-to-de] GEMINI_API_KEY is not set. Aborting (use --dry-run to preview without a key).");
    process.exit(1);
  }

  for (const apply of directApplies) apply();

  let translatedCount = 0;
  let fieldCount = 0;
  const failures = [];

  const results = await runPool(jobs, translateFields, CONCURRENCY);
  for (const result of results) {
    if (!result.ok) {
      failures.push(`${result.job.kind}:${result.job.label} (${result.status})`);
      continue;
    }
    result.job.apply(result.translated);
    translatedCount++;
    fieldCount += Object.keys(result.translated).length;
  }

  writeFileSync(cataloguePath, `${JSON.stringify(catalogue, null, 2)}\n`, "utf-8");
  writeFileSync(configPath, `${JSON.stringify(cfg, null, 2)}\n`, "utf-8");

  console.log(`[translate-en-to-de] jobs translated: ${translatedCount}`);
  console.log(`[translate-en-to-de] fields updated (MT + direct copies): ${fieldCount + directApplies.length}`);
  if (failures.length) {
    console.log(`[translate-en-to-de] failures (${failures.length}), left as-is:`);
    for (const f of failures) console.log(`  - ${f}`);
  }
  console.log(`[translate-en-to-de] done. Review with: git diff ${cataloguePath} ${configPath}`);
}

main().catch((err) => {
  console.error("[translate-en-to-de] failed:", err);
  process.exit(1);
});
