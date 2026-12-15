// The build gate docs/plans/2026-09-18-ai-in-browse.md §1 asked for, as a test.
//
// AiSuggestionsContext carries ~30 values from App.jsx to three components that
// destructure it. Nothing type-checks that: a consumer reading a key the
// provider never puts in the object gets `undefined` and fails at runtime, in a
// branch (a removal row, the quota badge, an error) that a happy-path DOM test
// may never reach.
//
// This mattered most for plan §3, which deleted AiSuggestionsPanel.jsx
// (2026-09-22) and left the provider still carrying every key that panel used
// to read. Without this gate, trimming one key too many is silent.
//
// Source-level on purpose — the alternative is mounting App and all three
// consumers with every branch forced open, which is a far more expensive way to
// learn the same fact.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const read = (p) => readFileSync(resolve(root, p), "utf8");

// The keys of the object literal returned inside App.jsx's `aiCtx` useMemo.
// Both shorthand (`aiSug,`) and renamed (`feedbackUrl: _effectiveFeedbackUrl`)
// entries count.
function providedKeys() {
  const src = read("src/App.jsx");
  const start = src.indexOf("var aiCtx=useMemo(");
  expect(start).toBeGreaterThan(-1);
  const open = src.indexOf("return {", start);
  const close = src.indexOf("\n    };", open);
  expect(close).toBeGreaterThan(open);
  const body = src.slice(open + "return {".length, close);
  return new Set(body.match(/[A-Za-z_$][\w$]*(?=\s*[,:])/g) || []);
}

// Every identifier a consumer reads off the context, whether it destructures
// (`const { aiSug, ... } = ai;`) or reaches through (`ai.aiSug`).
function consumedKeys(file) {
  const src = read(file);
  const keys = new Set();
  for (const m of src.matchAll(/\bai\.([A-Za-z_$][\w$]*)/g)) keys.add(m[1]);
  const destructure = src.match(/=\s*ai;/) ? src.slice(src.indexOf("var {"), src.indexOf("} = ai;")) : "";
  for (const m of destructure.matchAll(/^\s{4}([A-Za-z_$][\w$]*),$/gm)) keys.add(m[1]);
  return keys;
}

const CONSUMERS = ["src/components/browse/AiSuggestionsBlock.jsx", "src/components/browse/AiSuggestButton.jsx"];

describe("AiSuggestionsContext — the provider covers every consumer", () => {
  const provided = providedKeys();

  it("finds a non-trivial provider object (the parse itself is load-bearing)", () => {
    expect(provided.size).toBeGreaterThan(20);
    expect(provided.has("askAI")).toBe(true);
    expect(provided.has("acceptSuggestion")).toBe(true);
  });

  for (const file of CONSUMERS) {
    it(`${file} reads nothing the provider does not supply`, () => {
      const consumed = consumedKeys(file);
      // Each consumer must actually read something, or this assertion is
      // vacuous and the gate is silently dead.
      expect(consumed.size).toBeGreaterThan(0);
      expect([...consumed].filter((k) => !provided.has(k))).toEqual([]);
    });
  }
});

// A deletion nothing asserts is a deletion a later merge quietly undoes. This
// is source-level for the same reason as the gate above: a DOM test can only
// prove the accordion does not RENDER, which a flag flip would also satisfy —
// only the filesystem proves the component is gone.
describe("the old AI Recommendations accordion stays deleted", () => {
  it("has no AiSuggestionsPanel.jsx on disk", () => {
    expect(existsSync(resolve(root, "src/components/ai/AiSuggestionsPanel.jsx"))).toBe(false);
  });

  it("leaves no import or render site behind in App.jsx", () => {
    const app = read("src/App.jsx");
    expect(app).not.toMatch(/import\s*\{[^}]*AiSuggestionsPanel/);
    expect(app).not.toMatch(/<AiSuggestionsPanel/);
  });

  it("still ships the in-Browse block that replaced it", () => {
    expect(existsSync(resolve(root, "src/components/browse/AiSuggestionsBlock.jsx"))).toBe(true);
    expect(read("src/components/BrowseElectives.jsx")).toMatch(/AiSuggestionsBlock/);
  });
});
