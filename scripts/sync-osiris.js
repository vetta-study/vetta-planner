#!/usr/bin/env node
// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// sync-osiris.js — Sync TU Delft course catalogue from an Osiris CSV export.
//
// Usage:
//   node scripts/sync-osiris.js <tenant-slug> <osiris-export.csv> [--dry-run]
//
// Examples:
//   node scripts/sync-osiris.js tudelft osiris-ae-2025.csv
//   node scripts/sync-osiris.js tudelft osiris-ae-2025.csv --dry-run
//
// What it does:
//   1. Parses the Osiris CSV (tab-separated, UTF-8)
//   2. Normalises courses to the AE Planner schema
//   3. Diffs against the current DB — adds new, updates changed, warns on removed
//   4. Applies the diff (unless --dry-run)
//
// Getting an Osiris export:
//   A TU Delft staff member can export the course catalogue from Osiris as CSV.
//   Ask for a tab-separated UTF-8 export with at minimum these columns:
//     Code, Name, Credits (EC), Period (quarter), Study Guide URL
//   Additional columns (type, track, profile) are handled if present.
//
// Osiris CSV column mapping (configurable via COLUMN_MAP below):
//   The script auto-detects headers case-insensitively. Override COLUMN_MAP
//   if your export uses different column names.

import { readFile } from "node:fs/promises";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { COURSE_ROW_COLUMNS, TENANT_COLUMNS } from "../db/columns.js";

config({ path: ".env.local" });
config({ path: ".env" });

// ── Config ───────────────────────────────────────────────────────────────────

// Maps our internal field names to possible Osiris CSV column headers.
// Lists are checked in order; first match wins (case-insensitive).
const COLUMN_MAP = {
  code: ["Code", "CourseCode", "Course Code", "Vakcode"],
  name: ["Name", "CourseName", "Course Name", "Vaknaam", "Title"],
  ec: ["Credits", "EC", "ECTS", "Studiepunten"],
  quarter: ["Period", "Quarter", "Q", "Periode", "Block"],
  type: ["Type", "CourseType", "Vaktype"],
  track: ["Track", "Programme", "Opleiding"],
  profile: ["Profile", "Specialisation", "Specialization"],
  studyGuide: ["StudyGuide", "Study Guide", "URL", "Link", "StudyGuideURL"],
  desc: ["Description", "Omschrijving", "Desc"],
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function normaliseQuarter(raw) {
  // Osiris uses "Q1", "1", "1,2", "1-2", "Period 1" etc.
  const s = String(raw || "")
    .replace(/[Qq]?\s*/g, "")
    .trim();
  const nums = s.match(/\d+/g);
  if (!nums) return [1];
  return [...new Set(nums.map(Number).filter((n) => n >= 1 && n <= 4))].sort();
}

function normaliseType(raw) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("core") || s.includes("verplicht") || s.includes("mandatory")) return "core";
  if (s.includes("profile") || s.includes("specialisatie")) return "profile";
  return "elective";
}

function normaliseEc(raw) {
  const n = parseFloat(String(raw || "0").replace(",", "."));
  return Number.isNaN(n) ? 0 : n;
}

function buildColumnIndex(headers) {
  const idx = {};
  for (const [field, candidates] of Object.entries(COLUMN_MAP)) {
    for (const candidate of candidates) {
      const i = headers.findIndex((h) => h.trim().toLowerCase() === candidate.toLowerCase());
      if (i !== -1) {
        idx[field] = i;
        break;
      }
    }
  }
  return idx;
}

// RFC 4180-style CSV row parser: handles quoted fields, escaped quotes ("")
// and the chosen delimiter appearing inside quoted values. Tab/semicolon/comma
// all supported via the `sep` argument.
function parseCsvRow(row, sep) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (row[i + 1] === '"') {
          cur += '"';
          i++;
        } // escaped quote
        else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"' && cur === "") {
        inQuotes = true;
      } else if (ch === sep) {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
  }
  out.push(cur);
  return out;
}

function parseRow(row, idx, sep) {
  const cols = parseCsvRow(row, sep);
  const get = (field) => (idx[field] !== undefined ? (cols[idx[field]] || "").trim() : "");
  const quarters = normaliseQuarter(get("quarter"));
  return {
    code: get("code"),
    name: get("name"),
    ec: normaliseEc(get("ec")),
    quarters,
    span: Math.max(1, quarters.length),
    type: normaliseType(get("type")),
    tracksCodes: get("track") ? [get("track").toUpperCase()] : [],
    profileCodes: get("profile") ? [get("profile").toUpperCase()] : [],
    tags: [],
    prereqs: [],
    desc: get("desc") || null,
    meta: get("studyGuide") ? { studyGuideUrl: get("studyGuide") } : {},
  };
}

async function parseCsv(filePath) {
  const content = await readFile(filePath, "utf-8");
  // Detect separator: try tab first, then semicolon, then comma
  const firstLine = content.split("\n")[0];
  const sep = firstLine.includes("\t") ? "\t" : firstLine.includes(";") ? ";" : ",";
  const lines = content.split("\n").filter((l) => l.trim());
  const headers = parseCsvRow(lines[0], sep);
  const idx = buildColumnIndex(headers);

  // Use `=== undefined` not `!idx.code` — column index 0 is valid (and the
  // `code` column is almost always the first column in Osiris exports).
  if (idx.code === undefined || idx.name === undefined) {
    throw new Error(
      `Could not find required columns (code, name) in CSV.\n` +
        `Found headers: ${headers.join(", ")}\n` +
        `Expected one of: ${COLUMN_MAP.code.join(", ")} for code, ` +
        `${COLUMN_MAP.name.join(", ")} for name.`
    );
  }

  const courses = [];
  for (let i = 1; i < lines.length; i++) {
    const row = parseRow(lines[i], idx, sep);
    if (!row.code || !row.name) continue; // skip empty rows
    courses.push(row);
  }
  return courses;
}

function courseChanged(existing, incoming) {
  return (
    existing.name !== incoming.name ||
    existing.ec !== incoming.ec ||
    JSON.stringify(existing.quarters) !== JSON.stringify(incoming.quarters) ||
    JSON.stringify(existing.tracksCodes) !== JSON.stringify(incoming.tracksCodes) ||
    JSON.stringify(existing.profileCodes) !== JSON.stringify(incoming.profileCodes) ||
    existing.type !== incoming.type ||
    existing.desc !== incoming.desc ||
    JSON.stringify(existing.meta) !== JSON.stringify(incoming.meta)
  );
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const [, , slug, csvPath, flag] = process.argv;
  const dryRun = flag === "--dry-run";

  if (!slug || !csvPath) {
    console.error("Usage: node scripts/sync-osiris.js <tenant-slug> <osiris.csv> [--dry-run]");
    process.exit(1);
  }

  console.log(`\n🔄 Osiris sync — tenant: ${slug} | file: ${csvPath}${dryRun ? " | DRY RUN" : ""}\n`);

  // 1. Parse CSV
  let incoming;
  try {
    incoming = await parseCsv(csvPath);
  } catch (err) {
    console.error("❌ CSV parse error:", err.message);
    process.exit(1);
  }
  console.log(`📄 Parsed ${incoming.length} courses from CSV`);

  // 2. Connect to DB
  const db = getDb();

  // 3. Resolve tenant
  const [tenant] = await db.select(TENANT_COLUMNS).from(schema.tenants).where(eq(schema.tenants.slug, slug)).limit(1);
  if (!tenant) {
    console.error(`❌ Tenant "${slug}" not found. Run seed-tenant.js first.`);
    process.exit(1);
  }
  console.log(`🏛️  Tenant: ${tenant.name} (id=${tenant.id})`);

  // 4. Load existing courses from DB
  const existing = await db
    .select(COURSE_ROW_COLUMNS)
    .from(schema.courses)
    .where(eq(schema.courses.tenantId, tenant.id));
  const existingMap = Object.fromEntries(existing.map((c) => [c.code, c]));
  console.log(`📦 Existing DB courses: ${existing.length}`);

  // 5. Diff
  const toAdd = [];
  const toUpdate = [];
  const incomingCodes = new Set();

  for (const course of incoming) {
    incomingCodes.add(course.code);
    const ex = existingMap[course.code];
    if (!ex) {
      toAdd.push(course);
    } else if (courseChanged(ex, course)) {
      toUpdate.push({ id: ex.id, ...course });
    }
  }

  const toWarn = existing.filter((c) => !incomingCodes.has(c.code)).map((c) => c.code);

  // 6. Report diff
  console.log(`\n📊 Diff summary:`);
  console.log(`   ➕ New courses:     ${toAdd.length}`);
  console.log(`   ✏️  Updated courses: ${toUpdate.length}`);
  console.log(`   ⚠️  Missing from CSV: ${toWarn.length}${toWarn.length > 0 ? " (not deleted — verify manually)" : ""}`);

  if (toAdd.length > 0) {
    console.log(
      `\n   New: ${toAdd
        .slice(0, 5)
        .map((c) => c.code)
        .join(", ")}${toAdd.length > 5 ? "…" : ""}`
    );
  }
  if (toUpdate.length > 0) {
    console.log(
      `   Updated: ${toUpdate
        .slice(0, 5)
        .map((c) => c.code)
        .join(", ")}${toUpdate.length > 5 ? "…" : ""}`
    );
  }
  if (toWarn.length > 0) {
    console.log(`   ⚠️  In DB but not in CSV: ${toWarn.slice(0, 10).join(", ")}${toWarn.length > 10 ? "…" : ""}`);
    console.log(`      These are NOT automatically deleted. Review and remove manually if needed.`);
  }

  if (dryRun) {
    console.log(`\n🔍 Dry run — no changes written to DB.\n`);
    process.exit(0);
  }

  if (toAdd.length === 0 && toUpdate.length === 0) {
    console.log(`\n✅ DB is already up to date. Nothing to do.\n`);
    process.exit(0);
  }

  // 7. Apply
  console.log(`\n💾 Applying changes…`);

  let added = 0,
    updated = 0,
    errors = 0;

  // Inserts (batch in groups of 50)
  for (let i = 0; i < toAdd.length; i += 50) {
    const batch = toAdd.slice(i, i + 50).map((c) => ({ tenantId: tenant.id, ...c }));
    try {
      await db.insert(schema.courses).values(batch).onConflictDoNothing();
      added += batch.length;
      process.stdout.write(`\r   Inserting… ${added}/${toAdd.length}`);
    } catch (err) {
      console.error(`\n   ❌ Insert batch error:`, err.message);
      errors++;
    }
  }
  if (toAdd.length > 0) console.log(); // newline after progress

  // Updates (one-by-one — rare in practice)
  for (const course of toUpdate) {
    const { id, ...fields } = course;
    try {
      await db.update(schema.courses).set(fields).where(eq(schema.courses.id, id));
      updated++;
    } catch (err) {
      console.error(`   ❌ Update ${course.code}:`, err.message);
      errors++;
    }
  }

  console.log(`\n✅ Sync complete:`);
  console.log(`   Added:   ${added}`);
  console.log(`   Updated: ${updated}`);
  if (errors) console.log(`   Errors:  ${errors} (check output above)`);
  if (toWarn.length) console.log(`   ⚠️  ${toWarn.length} DB courses not in CSV — review manually`);
  console.log();
  process.exit(errors > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});

export { parseCsvRow };
