import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { de } from "../../i18n/de.js";

// The guide names on-screen controls as <UI>{t("Label")}</UI>. f3b3271 deleted
// the "AI Recommendations" accordion and both guides kept citing its
// "Suggest courses for me" button for three days — nothing tied the copy to
// the components. This does: every label the guide cites must still exist as a
// t() literal in some other source file. Rename a button without updating the
// guide and this fails.
//
// RulesModal is excluded as a source of truth: it is itself help copy (the
// landing-page fallback for tenants without a guide), so a label surviving
// only there proves nothing about the planner. de.js is excluded because a
// translation key outlives its component.

const ROOT = join(import.meta.dirname, "..", "..");
const GUIDE_FILES = ["components/StudentGuide.jsx", "components/guide/tudelftSections.jsx"];
const NOT_EVIDENCE = new Set([...GUIDE_FILES, "components/RulesModal.jsx"]);

function sourceFiles(dir, out = []) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name !== "i18n") sourceFiles(rel, out);
    } else if (/\.jsx?$/.test(e.name) && !/\.test\.jsx?$/.test(e.name) && !NOT_EVIDENCE.has(rel)) {
      out.push(rel);
    }
  }
  return out;
}

// <UI ...>{t("Label")}</UI> — the one idiom the guide uses to name a control.
const UI_LABEL = /<UI[^>]*>\{t\(("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\)\}<\/UI>/g;

function citedLabels() {
  const labels = new Set();
  for (const f of GUIDE_FILES) {
    for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(UI_LABEL)) {
      labels.add(m[1].slice(1, -1).replace(/\\(.)/g, "$1"));
    }
  }
  return [...labels];
}

describe("guide copy names only controls that exist", () => {
  const corpus = sourceFiles("")
    .map((f) => readFileSync(join(ROOT, f), "utf8"))
    .join("\n");
  const labels = citedLabels();

  it("finds the guide's cited labels at all (guards the regex, not the copy)", () => {
    expect(labels.length).toBeGreaterThan(10);
    expect(labels).toContain("Suggest for me");
  });

  it.each(labels)("%s is still a t() literal in a component", (label) => {
    const quoted = [JSON.stringify(label), `'${label}'`];
    expect(quoted.some((q) => corpus.includes(q))).toBe(true);
  });
});

// TUM ships bilingualDe, and t() silently falls back to English for a missing
// key, so an untranslated guide line just shows English to a German student.
// The t("literal") calls are also covered by scripts/extract-i18n-strings.js;
// the rail labels and legend blurbs go through t(variable), which only this
// sees. tudelftSections.jsx is out: TU Delft has no German locale.
const TUM_GUIDE_FILES = ["components/StudentGuide.jsx", "components/guide/guidePrimitives.jsx"];
const T_LITERAL = /\bt\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
// `label: "...", render` rows in TUM_SECTIONS.
const SECTION_LABEL = /label: "((?:[^"\\]|\\.)*)", render/g;
// The values of the `const COLUMN_BLURB = { KEY: "...", }` style maps.
const BLURB_MAP = /const [A-Z_]+_BLURB = \{([^}]*)\}/g;
const BLURB_VALUE = /^\s+\w+: "((?:[^"\\]|\\.)*)",?$/gm;

function tumGuideKeys() {
  const keys = new Set();
  for (const f of TUM_GUIDE_FILES) {
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const m of src.matchAll(T_LITERAL)) keys.add(m[1].slice(1, -1).replace(/\\(.)/g, "$1"));
    for (const m of src.matchAll(SECTION_LABEL)) keys.add(m[1]);
    for (const map of src.matchAll(BLURB_MAP)) {
      for (const m of map[1].matchAll(BLURB_VALUE)) keys.add(m[1]);
    }
  }
  return [...keys];
}

// Button names the German guide quotes inline („…“) that are not themselves a
// de.js value: the "?" glyph on GuideButton, and iOS's own Calendar button.
const NOT_APP_LABELS = new Set(["?", "Alle hinzufügen"]);

describe("TUM guide is fully German", () => {
  const keys = tumGuideKeys();
  const germanValues = new Set(Object.values(de));

  it("finds the section labels and blurbs (guards the regex)", () => {
    expect(keys).toContain("Getting started");
    expect(keys).toContain("Soft-skill courses.");
    expect(keys).toContain("What this tool does");
  });

  it.each(keys)("%s has a German translation", (key) => {
    expect(de[key]).toBeTypeOf("string");
  });

  it("quotes only button names the German app actually shows", () => {
    const quoted = keys.flatMap((k) => [...(de[k] || "").matchAll(/„([^“]+)“/g)].map((m) => m[1]));
    expect(quoted.length).toBeGreaterThan(2);
    const unknown = quoted.filter((q) => !germanValues.has(q) && !NOT_APP_LABELS.has(q));
    expect(unknown).toEqual([]);
  });
});
