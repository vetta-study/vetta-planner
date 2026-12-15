#!/usr/bin/env node
// CI-warning-style tool, NOT a hard gate: greps the student-facing surface
// files for JSX text-node literals and JSX attribute string literals that
// look like user-facing prose but are NOT wrapped in t(...). Prints a
// "possibly missed strings" list of file:line for manual review.
//
// This is a best-effort heuristic, not a real JSX/AST parser (see
// scripts/extract-i18n-strings.js's header for why this codebase does a
// regex scan instead of adding an AST-parser devDependency for a one-off
// tool). Expect some false positives — e.g. lines with a legitimate
// non-translatable literal that happens to contain letters. It is meant to
// be run manually (`node scripts/audit-i18n.js`) or wired into CI as an
// informational step later; it always exits 0.
//
// Heuristic, per line of source:
//   1. JSX text between `>` and `<` that contains a letter and isn't pure
//      whitespace/punctuation/a JS expression (`{...}`).
//   2. `placeholder="..."` / `aria-label="..."` / `title="..."` attribute
//      values (the same attributes the migration was told to wrap).
//   3. Skips any line that already contains a `t(` call (good-enough proxy
//      for "this line's text is already wrapped" — most call sites are
//      single-line in this codebase's style).
//   4. Skips lines that look like pure code: className=, style={{, data-,
//      console., import/export lines, comments.
//
// Usage: node scripts/audit-i18n.js [--json]

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STUDENT_SURFACE_FILES } from "./extract-i18n-strings.js";

const JSX_TEXT_RE = />([^<>{}\n]*[A-Za-z][^<>{}\n]*)</g;
const ATTR_RE = /\b(placeholder|aria-label|title|alt)=("(?:[^"\\]|\\.)*")/g;

const IGNORE_LINE_RE = /className=|style=\{\{|data-[a-z-]+=|console\.|^\s*(\/\/|\/\*|\*)|^\s*(import|export)\b/;

// Punctuation-only / symbol-only / numeric-only text nodes aren't prose.
function looksLikeProse(text) {
  var trimmed = text.trim();
  if (!trimmed) return false;
  if (!/[A-Za-z]/.test(trimmed)) return false;
  // Single glyph/symbol/short code (<=2 chars) is almost always an icon or
  // unit abbreviation already deliberately left unwrapped (see per-file
  // "deliberately not wrapped" notes from the migration) — skip to cut noise.
  if (trimmed.length <= 2) return false;
  return true;
}

function auditFile(relPath, repoRoot) {
  var absPath = resolve(repoRoot, relPath);
  var source;
  try {
    source = readFileSync(absPath, "utf8");
  } catch (_e) {
    return [];
  }
  var lines = source.split(/\r\n|\r|\n/);
  var findings = [];

  lines.forEach((line, idx) => {
    if (IGNORE_LINE_RE.test(line)) return;
    if (line.includes("t(")) return; // already wrapped on this line — good-enough proxy

    let m;
    JSX_TEXT_RE.lastIndex = 0;
    while ((m = JSX_TEXT_RE.exec(line))) {
      if (looksLikeProse(m[1])) {
        findings.push({ file: relPath, line: idx + 1, snippet: m[1].trim(), kind: "jsx-text" });
      }
    }
    ATTR_RE.lastIndex = 0;
    while ((m = ATTR_RE.exec(line))) {
      const val = m[2].slice(1, -1);
      if (looksLikeProse(val)) {
        findings.push({ file: relPath, line: idx + 1, snippet: val, kind: `attr:${m[1]}` });
      }
    }
  });

  return findings;
}

function main() {
  var asJson = process.argv.includes("--json");
  var repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

  var all = [];
  STUDENT_SURFACE_FILES.forEach((relPath) => {
    all = all.concat(auditFile(relPath, repoRoot));
  });

  if (asJson) {
    console.log(JSON.stringify(all, null, 2));
  } else {
    if (all.length === 0) {
      console.log("audit-i18n: no obviously-unwrapped strings found (heuristic — false negatives possible).");
    } else {
      console.log(`audit-i18n: ${all.length} possibly missed string(s) — review each, false positives expected:\n`);
      all.forEach((f) => {
        console.log(`  ${f.file}:${f.line}  [${f.kind}]  ${JSON.stringify(f.snippet)}`);
      });
    }
  }

  // Informational only — never fail the build/CI step on this script's output.
  process.exit(0);
}

main();
