#!/usr/bin/env node
// Safe, scoped edits to scripts/catalogues/<slug>.json.
//
// The TUM catalogue carries 574 hand-curated German i18n blocks
// (scripts/catalogues/tum.json, per-course `i18n.de.*`). Running
// build-tum-catalogue.js or any extraction script wipes them — that rule
// lives only as prose in AGENTS.md/CLAUDE.md today. This script is the
// mechanical alternative: patch one field on one course, and refuse to
// write if the i18n block count would drop or duplicate/dangling-prereq
// integrity would break — checked via the SAME validators already used
// elsewhere (scripts/validate-tum-catalogue.js's checks, reimplemented
// here read-only; scripts/audit-i18n.js is a different heuristic for JSX
// source, not catalogue JSON, so not reused directly).
//
// Usage:
//   node scripts/catalogue-patch.mjs <slug> --check
//   node scripts/catalogue-patch.mjs <slug> --set <code>.<dotted.field>=<jsonOrStringValue>
//   node scripts/catalogue-patch.mjs <slug> --add <new-courses.json>
//
// --check: read-only integrity report (i18n count, duplicates, dangling
//   prereqs). Also run standalone: node scripts/validate-tum-catalogue.js
// --set: applies the patch to a course's field, re-validates, and only
//   writes the file if the i18n count did not decrease and integrity holds.
// --add: appends whole new course entries (a JSON array) — append-only, refuses
//   any code that already exists, then the same i18n/integrity gate as --set.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function countI18nDe(courses) {
  let n = 0;
  for (const c of courses) {
    const de = c.i18n?.de;
    if (de && typeof de === "object") n += Object.keys(de).length;
  }
  return n;
}

export function integrityReport(courseList) {
  const problems = [];
  const seen = new Map();
  for (const c of courseList) seen.set(c.code, (seen.get(c.code) || 0) + 1);
  for (const [code, count] of seen) {
    if (count > 1) problems.push(`duplicate course code "${code}" appears ${count} times`);
  }
  const codes = new Set(courseList.map((c) => c.code));
  for (const c of courseList) {
    for (const p of c.prereqs || []) {
      if (!codes.has(p)) problems.push(`course "${c.code}" prereq "${p}" does not exist in catalogue`);
    }
  }
  return problems;
}

/** Parses "<code>.<dotted.field>=<value>" into { code, fieldParts, value } or throws a string error. */
export function parseSetArg(setArg) {
  if (!setArg?.includes("=")) throw '--set requires "<code>.<field>=<value>"';
  const eqIdx = setArg.indexOf("=");
  const pathPart = setArg.slice(0, eqIdx);
  const rawValue = setArg.slice(eqIdx + 1);
  const [code, ...fieldParts] = pathPart.split(".");
  if (!code || fieldParts.length === 0) throw 'path must be "<code>.<field...>"';
  let value;
  try {
    value = JSON.parse(rawValue);
  } catch {
    value = rawValue; // plain string fallback
  }
  return { code, fieldParts, value };
}

/**
 * Pure: returns a new catalogue object with the field patched, plus the
 * previous value. Never mutates the input. Throws a string error if the
 * course code doesn't exist.
 */
export function applyPatch(catalogue, code, fieldParts, value) {
  const courses = catalogue.courses || [];
  if (!courses.find((c) => c.code === code)) throw `no course with code "${code}"`;

  const patched = JSON.parse(JSON.stringify(catalogue));
  const patchedCourse = patched.courses.find((c) => c.code === code);
  let node = patchedCourse;
  for (let i = 0; i < fieldParts.length - 1; i++) {
    const key = fieldParts[i];
    if (typeof node[key] !== "object" || node[key] === null) node[key] = {};
    node = node[key];
  }
  const lastKey = fieldParts[fieldParts.length - 1];
  const before = node[lastKey];
  node[lastKey] = value;
  return { patched, before };
}

const REQUIRED_NEW_FIELDS = ["code", "name", "ec", "quarters", "span", "type", "tracks", "prereqs", "category"];

/**
 * Pure: returns a new catalogue with `newCourses` appended. Append-only by
 * design — refuses (throws a string) if a code already exists, repeats inside
 * the batch, or an entry lacks a field every catalogue course carries. Existing
 * entries are never touched, so their i18n blocks cannot be lost.
 */
export function addCourses(catalogue, newCourses) {
  if (!Array.isArray(newCourses) || newCourses.length === 0) throw "--add file must hold a non-empty JSON array";
  const existing = new Set((catalogue.courses || []).map((c) => c.code));
  const batch = new Set();
  for (const c of newCourses) {
    const missing = REQUIRED_NEW_FIELDS.filter((f) => c?.[f] === undefined || c[f] === null);
    if (missing.length) throw `new course "${c?.code}" is missing ${missing.join(", ")}`;
    if (existing.has(c.code)) throw `course "${c.code}" already exists — use --set to change it`;
    if (batch.has(c.code)) throw `course "${c.code}" appears twice in the --add file`;
    batch.add(c.code);
  }
  const patched = JSON.parse(JSON.stringify(catalogue));
  patched.courses = [...(patched.courses || []), ...JSON.parse(JSON.stringify(newCourses))];
  return patched;
}

function usageError(msg) {
  console.error(`[catalogue-patch] ${msg}`);
  console.error("Usage: node scripts/catalogue-patch.mjs <slug> --check");
  console.error("       node scripts/catalogue-patch.mjs <slug> --set <code>.<field>=<value>");
  console.error("       node scripts/catalogue-patch.mjs <slug> --add <new-courses.json>");
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  const slug = args[0];
  if (!slug) usageError("missing <slug>");

  const cataloguePath = resolve(`scripts/catalogues/${slug}.json`);
  let catalogue;
  try {
    catalogue = JSON.parse(readFileSync(cataloguePath, "utf-8"));
  } catch {
    usageError(`could not read/parse ${cataloguePath}`);
    return;
  }
  const courses = catalogue.courses || [];
  const baselineI18n = countI18nDe(courses);

  if (args.includes("--check")) {
    const problems = integrityReport(courses);
    console.log(`[catalogue-patch] ${slug}: ${courses.length} courses, ${baselineI18n} German i18n string(s)`);
    if (problems.length) {
      console.log(`[catalogue-patch] ${problems.length} integrity problem(s):`);
      for (const p of problems) console.log(`  - ${p}`);
      process.exit(1);
    }
    console.log("[catalogue-patch] OK — no duplicate codes, no dangling prereqs.");
    process.exit(0);
  }

  const addIdx = args.indexOf("--add");
  if (addIdx !== -1) {
    let patched;
    try {
      patched = addCourses(catalogue, JSON.parse(readFileSync(resolve(args[addIdx + 1] || ""), "utf-8")));
    } catch (e) {
      usageError(`--add refused: ${e instanceof Error ? e.message : e}`);
      return;
    }
    writeIfSafe(cataloguePath, patched, baselineI18n);
    console.log(`[catalogue-patch] ${slug}: added ${patched.courses.length - courses.length} course(s).`);
    return;
  }

  const setIdx = args.indexOf("--set");
  if (setIdx === -1) usageError("pass --check, --add <file.json> or --set <code>.<field>=<value>");
  let parsed;
  try {
    parsed = parseSetArg(args[setIdx + 1]);
  } catch (e) {
    usageError(String(e));
    return;
  }
  const { code, fieldParts, value } = parsed;

  let result;
  try {
    result = applyPatch(catalogue, code, fieldParts, value);
  } catch (e) {
    usageError(`${e} in ${slug}.json`);
    return;
  }
  const { patched, before } = result;
  writeIfSafe(cataloguePath, patched, baselineI18n);
  console.log(
    `[catalogue-patch] ${slug}: ${code}.${fieldParts.join(".")}: ${JSON.stringify(before)} -> ${JSON.stringify(value)}`
  );
}

// The one write path for --set and --add: refuses when the German i18n count
// would drop or duplicate/dangling-prereq integrity breaks.
function writeIfSafe(cataloguePath, patched, baselineI18n) {
  const newI18nCount = countI18nDe(patched.courses);
  if (newI18nCount < baselineI18n) {
    console.error(
      `[catalogue-patch] REFUSED — German i18n string count would drop from ${baselineI18n} to ${newI18nCount}. ` +
        "This patch is not applied. If this is intentional, edit the JSON file directly and explain why."
    );
    process.exit(1);
  }

  const problems = integrityReport(patched.courses);
  if (problems.length) {
    console.error(`[catalogue-patch] REFUSED — ${problems.length} integrity problem(s) after patch:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  writeFileSync(cataloguePath, `${JSON.stringify(patched, null, 2)}\n`);
  console.log(`[catalogue-patch] i18n count: ${baselineI18n} -> ${newI18nCount}. Written to ${cataloguePath}.`);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) main();
