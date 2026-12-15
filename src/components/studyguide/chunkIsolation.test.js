// Chunk isolation (06-spec §4.1, §10.2; AC-21). Walks the relative import
// graph from source:
//   1. from src/pages/Studyguide.jsx (static AND dynamic imports — anything
//      the guide can ever load) it must not reach the planner: App.jsx,
//      validation.js, planSolver.js, the static seed data, or the planner's
//      Browse/PlanCard components;
//   2. from src/main.jsx, STATIC imports only (what the entry chunk bundles)
//      must not reach the guide: its page, components or hooks.
// A static walk, not a bundle check: `node scripts/preship-guard.mjs` is
// still the build-level solver check.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const STATIC_RE = [/\b(?:import|export)\s[^'"]*?\bfrom\s*["']([^"']+)["']/g, /\bimport\s*["']([^"']+)["']/g];
const DYNAMIC_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

function resolveSpec(fromFile, spec) {
  if (!spec.startsWith(".")) return null; // packages are not our planner code
  const base = normalize(join(dirname(fromFile), spec));
  for (const candidate of [base, `${base}.js`, `${base}.jsx`, join(base, "index.js"), join(base, "index.jsx")]) {
    if (existsSync(candidate) && /\.(js|jsx|mjs)$/.test(candidate)) return candidate;
  }
  return null;
}

function reachable(entry, { dynamic }) {
  const seen = new Set();
  const stack = [join(ROOT, entry)];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = readFileSync(file, "utf8");
    const patterns = dynamic ? [...STATIC_RE, DYNAMIC_RE] : STATIC_RE;
    for (const re of patterns) {
      for (const m of src.matchAll(re)) {
        const next = resolveSpec(file, m[1]);
        if (next && !seen.has(next)) stack.push(next);
      }
    }
  }
  return [...seen].map((f) => relative(ROOT, f).split("\\").join("/"));
}

const PLANNER_ONLY = [
  "src/App.jsx",
  "src/lib/validation.js",
  "src/lib/planSolver.js",
  "src/data/courses.js",
  "src/components/BrowseElectives.jsx",
  "src/components/cards/PlanCard.jsx",
  "src/components/cards/BrowseCard.jsx",
  "src/components/browse/ResultList.jsx",
  "src/components/browse/FilterBar.jsx",
];

describe("study guide chunk isolation", () => {
  const guideGraph = reachable("src/pages/Studyguide.jsx", { dynamic: true });

  it("the walk actually covers the guide", () => {
    expect(guideGraph).toContain("src/components/studyguide/GuideCoursePage.jsx");
    expect(guideGraph).toContain("src/hooks/useCourseSearch.js");
  });

  it("the guide never reaches the planner, the solver or the seed data", () => {
    const leaks = guideGraph.filter((f) => PLANNER_ONLY.includes(f) || f.startsWith("src/data/"));
    expect(leaks).toEqual([]);
  });

  it("the entry chunk never statically pulls in the guide", () => {
    const entryGraph = reachable("src/main.jsx", { dynamic: false });
    const pulled = entryGraph.filter(
      (f) =>
        f === "src/pages/Studyguide.jsx" ||
        f.startsWith("src/components/studyguide/") ||
        f.startsWith("src/hooks/studyguide/")
    );
    expect(pulled).toEqual([]);
  });
});
