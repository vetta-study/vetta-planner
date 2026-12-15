#!/usr/bin/env node
// One-time recovery: the TUM catalogue was *originally German* and got
// machine-translated to English in place by scripts/translate-tum-de.js
// (commit 1ae5f59). This script recovers the pre-translation German text
// from git history and writes it into the current catalogue's new `i18n.de`
// field, so Phase 1's DB backfill (scripts/migrations/0005-tum-de-backfill.js)
// has real (not re-machine-translated) German source text for every field
// that survived unedited since that commit.
//
// docs plan "Bilingual EN/DE Toggle — TUM Tenant" Phase 1, risk #5
// ("Git-recovered German staleness"): a field edited in English after
// 1ae5f59 has diverged from the recovered German and would produce a
// mismatched translation if trusted blindly. This script's only defense
// against that is the same GERMAN_RE heuristic translate-tum-de.js used to
// decide a field needed translation in the first place — if the recovered
// text doesn't read as German, it's skipped, not force-written. It is NOT a
// full diff/staleness check (course code could have been added after
// 1ae5f59, field text could have been hand-edited afterward and coincidence
// keep reading as German) — TUM staff review of the resulting `git diff` is
// the actual backstop, per the plan.
//
// Usage: node scripts/recover-tum-de.js
// Writes into scripts/catalogues/tum.json in place (git-tracked — review
// with `git diff scripts/catalogues/tum.json` before running the backfill
// migration or seeding). Run scripts/translate-en-to-de.js afterward to fill
// any remaining gaps this script couldn't recover (Gemini MT).
//
// Needs git history access (git show <pre-translation-commit>^:<path>) — not
// executed as part of this authoring pass; run it manually / in a follow-up
// step once ready to source the actual German text.

import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GERMAN_RE } from "./translate-tum-de.js";

// The commit whose *parent* (1ae5f59^) has the catalogue in its original,
// pre-machine-translation German state — see docs plan "Bilingual EN/DE
// Toggle — TUM Tenant" Phase 0 context / Key asset note.
const PRE_TRANSLATION_REV = "1ae5f59^";
const CATALOGUE_PATH = "scripts/catalogues/tum.json";
// Course-content fields eligible for recovery. Matches db/schema.js's
// courses.i18n shape and scripts/catalogues/SCHEMA.md's course field list.
const RECOVERABLE_FIELDS = ["name", "desc", "assessment", "expectedKnowledge"];

function isGerman(text) {
  return typeof text === "string" && text.trim().length > 0 && GERMAN_RE.test(text);
}

function loadRecoveredCatalogue(repoRoot) {
  const raw = execSync(`git show ${PRE_TRANSLATION_REV}:${CATALOGUE_PATH}`, {
    cwd: repoRoot,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function main() {
  const repoRoot = resolve(".");
  const currentPath = resolve(CATALOGUE_PATH);
  const currentCatalogue = JSON.parse(readFileSync(currentPath, "utf-8"));

  let recovered;
  try {
    recovered = loadRecoveredCatalogue(repoRoot);
  } catch (err) {
    console.error(
      `[recover-tum-de] failed to read ${PRE_TRANSLATION_REV}:${CATALOGUE_PATH} from git history:`,
      err.message
    );
    console.error(
      "[recover-tum-de] run this from the repo root, with full git history available (not a shallow clone)."
    );
    process.exit(1);
  }

  const recoveredByCode = new Map();
  for (const course of recovered.courses || []) {
    if (course.code) recoveredByCode.set(course.code, course);
  }

  let coursesMatched = 0;
  let coursesRecovered = 0;
  let fieldsRecovered = 0;
  let fieldsSkippedNotGerman = 0;
  let fieldsSkippedAlreadySet = 0;
  const unmatched = [];

  for (const course of currentCatalogue.courses || []) {
    const recoveredCourse = recoveredByCode.get(course.code);
    if (!recoveredCourse) {
      unmatched.push(course.code);
      continue;
    }
    coursesMatched++;

    let courseTouched = false;
    for (const field of RECOVERABLE_FIELDS) {
      const recoveredValue = recoveredCourse[field];
      if (!isGerman(recoveredValue)) {
        if (recoveredValue) fieldsSkippedNotGerman++;
        continue;
      }
      const existingDe = course.i18n?.de?.[field];
      if (existingDe !== undefined) {
        fieldsSkippedAlreadySet++;
        continue;
      }
      course.i18n = course.i18n || {};
      course.i18n.de = course.i18n.de || {};
      course.i18n.de[field] = recoveredValue;
      fieldsRecovered++;
      courseTouched = true;
    }
    if (courseTouched) coursesRecovered++;
  }

  writeFileSync(currentPath, `${JSON.stringify(currentCatalogue, null, 2)}\n`, "utf-8");

  console.log(
    `[recover-tum-de] courses matched by code: ${coursesMatched} of ${currentCatalogue.courses?.length ?? 0}`
  );
  console.log(`[recover-tum-de] courses with >=1 field recovered: ${coursesRecovered}`);
  console.log(`[recover-tum-de] fields recovered: ${fieldsRecovered}`);
  console.log(
    `[recover-tum-de] fields skipped (recovered text not German — likely already English at ${PRE_TRANSLATION_REV}): ${fieldsSkippedNotGerman}`
  );
  console.log(
    `[recover-tum-de] fields skipped (i18n.de already set — re-run is idempotent): ${fieldsSkippedAlreadySet}`
  );
  if (unmatched.length) {
    console.log(
      `[recover-tum-de] course codes with no match in the recovered catalogue (added after ${PRE_TRANSLATION_REV}, left untouched): ${unmatched.length}`
    );
    for (const code of unmatched) console.log(`  - ${code}`);
  }
  console.log(`[recover-tum-de] done. Review with: git diff ${CATALOGUE_PATH}`);
  console.log("[recover-tum-de] run scripts/translate-en-to-de.js next to fill remaining gaps via Gemini MT.");
}

main();
