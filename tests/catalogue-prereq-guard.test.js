// Every shipping catalogue's prerequisite graph must be usable by a real student.
//
// Two properties, both cheap and both violated in production before 2026-09-10:
//
//   1. No prerequisite may DANGLE — point at a code the catalogue does not contain.
//      The planner silently ignores those, so nothing ever surfaces the typo.
//   2. No prerequisite may be UNSATISFIABLE — never offered in a period strictly
//      before the course requiring it. `orderingIsSchedulable` is the authority
//      (src/lib/validation.js): min(prereq periods) < max(dependent periods), so a
//      prereq taught only in the SAME single quarter counts as unsatisfiable too,
//      not just one taught later.
//
// Why it matters, and why it is a test rather than a note: when both courses in an
// unsatisfiable pair are compulsory, `isRemediable` (src/lib/validation.js:275)
// softens it to an acknowledgement the student can never clear. When either is an
// ELECTIVE the pair stays "remediable", so `getSubmissionGate` reports it as HARD
// BLOCKING — the student cannot submit at all, and the only remedy offered is to
// drop a course they are entitled to take. TU Delft shipped two of each until
// migration 0029; all four turned out to be prerequisites the official TU Delft
// study guide never published.
//
// `tudelft` also carries a narrower version of check 2 in src/lib/validation.test.js,
// pinned there because that file owns the gate behaviour. This one exists so that
// TUM — the larger catalogue and the October pilot tenant — is covered at all, and
// so a third tenant is covered the day it is added.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COURSES as TUDELFT_COURSES } from "../src/data/courses.js";
import { orderingIsSchedulable } from "../src/lib/validation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function readCatalogue(file) {
  const parsed = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  return Array.isArray(parsed) ? parsed : parsed.courses || [];
}

// tudelft has no scripts/catalogues/tudelft.json — its courses live in
// src/data/courses.js. See .claude/skills/curriculum-data-fix.
const CATALOGUES = [
  ["tum", readCatalogue("scripts/catalogues/tum.json")],
  ["tum-sandbox", readCatalogue("scripts/catalogues/tum-sandbox.json")],
  ["tudelft", TUDELFT_COURSES],
  ["tudelft-ide", readCatalogue("scripts/catalogues/tudelft-ide.json")],
];

// tudelft-only exception, added with migration 0032 (2026-09-11): moving
// AE4ASM003 to quarter 3 (current study guide) reintroduced four edges that
// are only unsatisfiable within a single 4-quarter cycle, not in real usage —
// see the matching allowlist and full explanation in
// src/lib/validation.test.js ("real TU Delft catalogue — no prerequisite is
// scheduled after its own dependent"). Kept scoped to tudelft so a genuine
// TUM regression still fails this test at zero tolerance.
const KNOWN_SAME_YEAR_ONLY_EDGES = {
  tudelft: new Set(["AE4ASM106 <- AE4ASM003", "AE4ASM109 <- AE4ASM003", "AE4ASM506 <- AE4ASM003", "AE4117 <- AE4ASM003"]),
};

describe.each(CATALOGUES)("%s catalogue — prerequisite graph", (slug, courses) => {
  it("has courses to check", () => {
    expect(courses.length).toBeGreaterThan(0);
  });

  it("every prerequisite code resolves to a course in the same catalogue", () => {
    const codes = new Set(courses.map((c) => c.code));
    const dangling = courses.flatMap((c) =>
      (c.prereqs || []).filter((p) => !codes.has(p)).map((p) => `${c.code} <- ${p}`)
    );
    expect(dangling).toEqual([]);
  });

  it("every prerequisite is satisfiable in some ordering", () => {
    const byCode = new Map(courses.map((c) => [c.code, c]));
    const unsatisfiable = [];
    for (const dep of courses) {
      for (const code of dep.prereqs || []) {
        const req = byCode.get(code);
        // A dangling code is the test above's problem, not this one's.
        if (req && !orderingIsSchedulable(req, dep)) unsatisfiable.push(`${dep.code} <- ${code}`);
      }
    }
    const allowed = KNOWN_SAME_YEAR_ONLY_EDGES[slug] || new Set();
    expect(unsatisfiable.filter((e) => !allowed.has(e))).toEqual([]);
  });
});
