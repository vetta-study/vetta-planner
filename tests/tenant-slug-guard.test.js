// Phase 5 of docs/archive/multitenant-plan.md: fails if a new hardcoded "tum"/
// "tudelft" slug comparison sneaks into src/ or api/ application code.
// New tenants should only ever need a seed JSON + a `tenants` DB row — any
// `slug === "tum"` (or similar) branch outside the allowlist below is a sign
// something got missed and should read tenant behavior from
// rules_config/feature_flags/display_config instead.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import allowlist from "./tenant-slug-allowlist.json" with { type: "json" };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["src", "api"];
const SLUG_LITERAL = /["'](tum|tudelft)["']/;
const ALLOWED_PATHS = new Set(allowlist.files.map((p) => p.replace(/\//g, "/")));

function isTestFile(name) {
  return /\.(test|spec)\.[jt]sx?$/.test(name);
}

// Strip comments before scanning: this repo's commit history is full of doc
// comments narrating the OLD `slug === "tum"` branches that earlier phases
// removed (e.g. "docs/archive/multitenant-plan.md Phase 2: ... instead of branching
// on tenantSlug === 'tum'"). Those are history, not a live hardcode — only
// literals reachable at runtime should fail the guard.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full, out);
    } else if (/\.[jt]sx?$/.test(entry) && !isTestFile(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe("tenant-slug guard (docs/archive/multitenant-plan.md Phase 5)", () => {
  it("finds no new hardcoded tum/tudelft slug literals outside the allowlist", () => {
    const offenders = [];
    for (const dir of SCAN_DIRS) {
      const files = walk(join(ROOT, dir), []);
      for (const file of files) {
        const relPath = relative(ROOT, file).replace(/\\/g, "/");
        if (ALLOWED_PATHS.has(relPath)) continue;
        const content = stripComments(readFileSync(file, "utf-8"));
        if (SLUG_LITERAL.test(content)) offenders.push(relPath);
      }
    }
    expect(offenders, `Hardcoded tenant slug found outside tests/tenant-slug-allowlist.json: ${offenders.join(", ")}`).toEqual([]);
  });

  it("every allowlisted path still exists (no stale entries)", () => {
    for (const p of allowlist.files) {
      expect(() => statSync(join(ROOT, p)), `stale allowlist entry: ${p}`).not.toThrow();
    }
  });
});
