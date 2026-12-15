#!/usr/bin/env node
// One-off validation pass over scripts/catalogues/tum.json before go-live.
// Checks: duplicate course codes, dangling prereq references, and whether
// each TUM_CATEGORY_MINIMUMS bucket has enough EC available to actually
// reach its minimum. Exits non-zero on any failure.
//
// Usage: node scripts/validate-tum-catalogue.js

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TUM_CATEGORY_MINIMUMS } from "../src/lib/tenantFlags.js";

const cataloguePath = resolve("scripts/catalogues/tum.json");
const catalogue = JSON.parse(readFileSync(cataloguePath, "utf-8"));
const courses = catalogue.courses || [];

let errors = 0;
function fail(msg) {
  console.error(`[FAIL] ${msg}`);
  errors++;
}

// 1. Duplicate course codes
const seen = new Map();
for (const c of courses) {
  seen.set(c.code, (seen.get(c.code) || 0) + 1);
}
for (const [code, count] of seen) {
  if (count > 1) fail(`duplicate course code "${code}" appears ${count} times`);
}

// 2. Dangling prereqs
const codes = new Set(courses.map((c) => c.code));
for (const c of courses) {
  for (const p of c.prereqs || []) {
    if (!codes.has(p)) fail(`course "${c.code}" prereq "${p}" does not exist in catalogue`);
  }
}

// 3. Per-category EC sums vs TUM_CATEGORY_MINIMUMS
const ecByCategory = new Map();
for (const c of courses) {
  if (!c.category) continue;
  ecByCategory.set(c.category, (ecByCategory.get(c.category) || 0) + (Number(c.ec) || 0));
}
for (const { category, label, min } of TUM_CATEGORY_MINIMUMS) {
  const available = ecByCategory.get(category) || 0;
  if (available < min) {
    fail(
      `category "${category}" (${label}): only ${available} EC available across all courses, needs >= ${min} EC minimum`
    );
  }
}

console.log(`[validate-tum-catalogue] ${courses.length} courses checked, ${errors} error(s)`);
if (errors > 0) process.exit(1);
