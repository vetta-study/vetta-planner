// A RATCHET on how much of the app still branches on "which tenant is this".
//
// Why this exists alongside tests/tenant-slug-guard.test.js: that guard matches
// the string literals "tum"/"tudelft". The real coupling in this codebase is
// not literals — it is the two booleans `_isTUM` / `_isTUDelft`, exported from
// src/lib/tenantFlags.js, which is on that guard's allowlist. So 158 branch
// sites across 14 files were invisible to CI while docs/new-tenant-runbook.md:6
// promised a new tenant "should not require any code changes to src/ or api/".
//
// That promise is true for a TU Delft-shaped tenant (4 quarters/year,
// tracks -> profiles) and false for a semester-based one — i.e. most German and
// Italian universities, including the next customer after TUM. This file does
// not fix that. It makes it MEASURABLE, so the number cannot quietly grow while
// nobody is counting.
//
// The rules:
//   - a per-file count may FALL, never rise (lower the baseline in the same
//     commit; the failure message gives you the new number)
//   - a file not in the baseline must stay at zero
//   - api/ must stay at exactly zero, no exceptions
//
// Deliberately NOT a lint rule: these branches are legitimate today. Roughly
// six of them in App.jsx are genuinely one institution's regulation text and
// should stay forever. The rest are config shape wearing a tenant's name, and
// the point of a ratchet is that it rewards chipping away without demanding a
// rewrite nobody has time for before the October pilot.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import baseline from "./tenant-coupling-baseline.json" with { type: "json" };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["src", "api"];

// Where the two booleans are derived from tenant config. Counting their own
// definition site would make the baseline move every time that file is edited
// for an unrelated reason.
const DERIVATION_MODULE = "src/lib/tenantFlags.js";

const TENANT_BOOLEAN = /\b_(isTUM|isTUDelft)\b/g;

const isTestFile = (name) => /\.(test|spec)\.[jt]sx?$/.test(name);

// Same reasoning as the sibling guard: this repo's comments narrate the old
// branches that earlier phases removed. Those are history, not live coupling.
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.[jt]sx?$/.test(entry) && !isTestFile(entry)) out.push(full);
  }
  return out;
}

function census() {
  const counts = {};
  for (const dir of SCAN_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (rel === DERIVATION_MODULE) continue;
      const hits = stripComments(readFileSync(file, "utf-8")).match(TENANT_BOOLEAN);
      if (hits) counts[rel] = hits.length;
    }
  }
  return counts;
}

describe("tenant-coupling ratchet", () => {
  const counts = census();

  it("adds no tenant branch to any file that had none", () => {
    const newFiles = Object.keys(counts)
      .filter((f) => baseline.perFile[f] === undefined)
      .map((f) => `${f} (${counts[f]})`);
    expect(
      newFiles,
      `These files newly branch on _isTUM/_isTUDelft. Read tenant behaviour from rules_config / feature_flags / display_config instead — see docs/new-tenant-runbook.md. If the branch is genuinely one institution's regulation text, add the file to tests/tenant-coupling-baseline.json with its count and say why in the commit.`
    ).toEqual([]);
  });

  it("never increases the count in a file that already had some", () => {
    const grown = [];
    for (const [file, allowed] of Object.entries(baseline.perFile)) {
      const actual = counts[file] || 0;
      if (actual > allowed) grown.push(`${file}: ${allowed} -> ${actual}`);
    }
    expect(
      grown,
      `Tenant coupling grew. Every one of these branches is a line someone must edit to onboard a semester-based university.`
    ).toEqual([]);
  });

  // The ratchet only ratchets if the baseline follows the code down.
  it("has no stale baseline entry left above the real count", () => {
    const stale = [];
    for (const [file, allowed] of Object.entries(baseline.perFile)) {
      const actual = counts[file] || 0;
      if (actual < allowed) stale.push(`${file}: baseline ${allowed}, actual ${actual} — lower it to ${actual}`);
    }
    expect(
      stale,
      `Coupling went DOWN, which is the point — now lower the baseline in tests/tenant-coupling-baseline.json so it cannot silently grow back.`
    ).toEqual([]);
  });

  // The single most valuable structural property in this repo: every route
  // resolves its tenant through getTenant, and validation.js does 2500 lines of
  // EC math without knowing which university it is running for. That is what
  // makes customer #4 a database row rather than a deploy.
  it("keeps api/ at exactly zero tenant branches", () => {
    const apiOffenders = Object.keys(counts).filter((f) => f.startsWith("api/"));
    expect(
      apiOffenders,
      `A tenant branch reached the backend. Resolve behaviour from the tenant row (api/_lib/tenant.js getTenant) instead — do not let "fix multi-tenancy" mean editing api/.`
    ).toEqual([]);
  });
});
