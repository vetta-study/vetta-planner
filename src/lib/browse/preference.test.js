// Unit tests for Level-0 preference ranking (GitHub issue #124 W7).
//
// Three things are proved here, and they are the three that can silently break:
//
//   1. TOKENIZER PARITY. The terms this module produces must be terms the
//      search index actually holds. The index is built with `tokenize` from
//      src/lib/lexicon.js (src/lib/search/engine.js passes it to minisearch's
//      constructor), so every parity assertion below is made against that
//      function directly rather than against a hardcoded string — the two
//      cannot drift apart, because one IS the other.
//   2. THE BLEND MATH. 0.7 * query + 0.3 * preference, on a 0..1 scale.
//   3. THE NO-FILTERING INVARIANT. Every ordering function returns a list of
//      the same length holding the same members. This is the one that matters:
//      a degree plan has to satisfy a regulation, and a course hidden because
//      of a taste signal is a compliance bug, not a UX choice.

import { describe, expect, it } from "vitest";
import { tokenize } from "../lexicon.js";
import { tokenizeInterests } from "../validation.js";
import {
  blendScore,
  MAX_PREFERENCE_TERMS,
  normalizedPreferenceScores,
  orderCoursesByPreference,
  orderHitsByPreference,
  PREFERENCE_BLEND,
  preferenceQuery,
  preferenceTerms,
} from "./preference.js";

// What minisearch stores for one course, derived with the SAME function the
// index is built with. Anything in here is a term the index holds; anything
// not in here scores zero no matter how sensible it looks.
function indexVocabulary(courseText) {
  return new Set(tokenize(courseText));
}

const COURSE_TEXT = "Design and certification of unmanned aerial vehicles for urban logistics operations";

function hit(code, score, extra) {
  return { code, score, match: {}, matchedTerms: [], queryTerms: [], fields: [], pinned: false, ...extra };
}

function codesOf(list) {
  return list.map((entry) => entry.code);
}

describe("preferenceTerms — tokenizer parity with the index vocabulary", () => {
  it("folds a plural to the stem the index actually holds", () => {
    const vocabulary = indexVocabulary(COURSE_TEXT);
    // The index folded "vehicles" on the way in...
    expect(vocabulary.has("vehicl")).toBe(true);
    expect(vocabulary.has("vehicles")).toBe(false);
    // ...so the profile has to fold it the same way on the way out.
    expect(preferenceTerms("unmanned aerial vehicles")).toContain("vehicl");
  });

  it("is the lexicon tokenizer and not a lookalike — tokenizeInterests would score zero", () => {
    const vocabulary = indexVocabulary(COURSE_TEXT);
    // src/lib/validation.js exports a tokenizer whose name fits this job, is
    // already client-bundled, and is the WRONG one: no stopwords, no acronym
    // map, no suffix fold. Its output is not in the index's vocabulary.
    const wrong = tokenizeInterests("unmanned aerial vehicles");
    expect(wrong).toContain("vehicles");
    expect(vocabulary.has("vehicles")).toBe(false);

    const right = preferenceTerms("unmanned aerial vehicles");
    expect(right).not.toContain("vehicles");
    for (const term of right) expect(vocabulary.has(term)).toBe(true);
  });

  it("expands a domain acronym into terms the index holds", () => {
    const terms = preferenceTerms("uav");
    const vocabulary = indexVocabulary(COURSE_TEXT);
    expect(terms).toContain("uav");
    expect(terms).toContain("unmanned");
    expect(terms).toContain("aerial");
    expect(vocabulary.has("unmanned")).toBe(true);
    expect(vocabulary.has("aerial")).toBe(true);
    // Pinning the lexicon's known asymmetry so a future change to it fails
    // here rather than silently: "uav" expands to the SINGULAR "vehicle"
    // (expandSynonyms folds each expansion word, and foldSuffix leaves
    // "vehicle" alone), while a course writing "vehicles" indexes as "vehicl".
    // The two forms therefore do not meet on that one word — they meet on
    // "unmanned" and "aerial". Documented in src/lib/search/engine.js's
    // queryGroups() for the same reason; this is the lexicon's behaviour, not
    // this module's, and matching it is the whole point of parity.
    expect(terms).toContain("vehicle");
    expect(vocabulary.has("vehicle")).toBe(false);
    // tokenizeInterests strips digits and never expands — the control.
    expect(tokenizeInterests("uav")).toEqual([]);
  });

  it("produces exactly the lexicon's terms, deduped and in order", () => {
    const text = "aerodynamic optimisation of composite structures";
    const expected = [];
    for (const term of tokenize(text)) {
      if (!expected.includes(term)) expected.push(term);
    }
    expect(preferenceTerms(text)).toEqual(expected);
  });

  it("canonicalises a UK spelling the way the index does", () => {
    expect(preferenceTerms("optimisation")).toEqual(tokenize("optimization"));
  });

  it("tokenizes each line separately so a phrase cannot form across two fields", () => {
    // One field: the lexicon's phrase window sees "computer vision" and adds
    // the acronym.
    expect(preferenceTerms("computer vision")).toContain("cv");
    // Two fields: a career goal ending in "computer" and a skills box starting
    // with "vision" did not mean "cv".
    expect(preferenceTerms("computer\nvision")).not.toContain("cv");
  });

  it("drops bare numbers but keeps mixed domain tokens", () => {
    const terms = preferenceTerms("DO-178 certification, CO2 emissions, Part 25");
    expect(terms).not.toContain("178");
    expect(terms).not.toContain("25");
    expect(terms).toContain("co2");
  });

  it("caps the term count and keeps the earliest lines", () => {
    const lines = [];
    for (let i = 0; i < 40; i++) lines.push(`topic${i}alpha`);
    const terms = preferenceTerms(lines.join("\n"));
    expect(terms).toHaveLength(MAX_PREFERENCE_TERMS);
    expect(terms[0]).toBe("topic0alpha");
  });

  it("returns nothing for an empty, blank or non-string profile", () => {
    expect(preferenceTerms("")).toEqual([]);
    expect(preferenceTerms("   \n  ")).toEqual([]);
    expect(preferenceTerms(null)).toEqual([]);
    expect(preferenceTerms(undefined)).toEqual([]);
    expect(preferenceTerms(42)).toEqual([]);
  });
});

describe("preferenceQuery — round-trips through the same tokenizer", () => {
  it("re-tokenizes to a superset of the terms it was built from", () => {
    const terms = preferenceTerms("machine learning for unmanned aerial vehicles\ncomposite structures");
    const roundTripped = new Set(tokenize(preferenceQuery(terms)));
    for (const term of terms) expect(roundTripped.has(term)).toBe(true);
  });

  it("is empty when there is nothing switched on — the caller's off-signal", () => {
    expect(preferenceQuery([])).toBe("");
    expect(preferenceQuery(null)).toBe("");
    expect(preferenceQuery(["", null])).toBe("");
  });
});

describe("blendScore — 0.7 query, 0.3 preference", () => {
  it("exposes the weights as the spec states them", () => {
    expect(PREFERENCE_BLEND.query).toBe(0.7);
    expect(PREFERENCE_BLEND.preference).toBe(0.3);
    expect(PREFERENCE_BLEND.query + PREFERENCE_BLEND.preference).toBeCloseTo(1, 10);
  });

  it("scores the corners", () => {
    expect(blendScore(1, 1)).toBeCloseTo(1, 10);
    expect(blendScore(1, 0)).toBeCloseTo(0.7, 10);
    expect(blendScore(0, 1)).toBeCloseTo(0.3, 10);
    expect(blendScore(0, 0)).toBe(0);
  });

  it("weights a query match above a preference match", () => {
    expect(blendScore(1, 0)).toBeGreaterThan(blendScore(0, 1));
  });

  it("treats a missing or non-numeric score as zero rather than NaN", () => {
    expect(blendScore(undefined, undefined)).toBe(0);
    expect(blendScore("x", null)).toBe(0);
    expect(blendScore(Number.NaN, 1)).toBeCloseTo(0.3, 10);
    expect(blendScore(1, Number.POSITIVE_INFINITY)).toBeCloseTo(0.7, 10);
  });
});

describe("normalizedPreferenceScores", () => {
  it("puts the best hit at 1 and scales the rest against it", () => {
    const scores = normalizedPreferenceScores([hit("A", 8), hit("B", 4), hit("C", 2)]);
    expect(scores.get("A")).toBe(1);
    expect(scores.get("B")).toBe(0.5);
    expect(scores.get("C")).toBe(0.25);
  });

  it("returns an empty map when there is no usable signal", () => {
    expect(normalizedPreferenceScores([]).size).toBe(0);
    expect(normalizedPreferenceScores(null).size).toBe(0);
    expect(normalizedPreferenceScores([hit("A", 0), hit("B", 0)]).size).toBe(0);
    expect(normalizedPreferenceScores([{ code: "A", score: "nope" }]).size).toBe(0);
  });

  it("keeps the first entry for a duplicated code", () => {
    const scores = normalizedPreferenceScores([hit("A", 10), hit("A", 1)]);
    expect(scores.size).toBe(1);
    expect(scores.get("A")).toBe(1);
  });
});

describe("orderHitsByPreference — re-orders, never filters", () => {
  const hits = [hit("A", 10), hit("B", 9), hit("C", 8)];

  it("keeps every hit — the count cannot change", () => {
    const scores = new Map([["C", 1]]);
    const out = orderHitsByPreference(hits, scores);
    expect(out).toHaveLength(hits.length);
    expect(codesOf(out).slice().sort()).toEqual(["A", "B", "C"]);
  });

  it("lifts a preferred course above a slightly better query match", () => {
    // A: 0.7*1.0 + 0.3*0 = 0.70 · C: 0.7*0.8 + 0.3*1 = 0.86
    const out = orderHitsByPreference(hits, new Map([["C", 1]]));
    expect(codesOf(out)).toEqual(["C", "A", "B"]);
  });

  it("does not lift a weak preference match over a much better query match", () => {
    // C: 0.7*0.8 + 0.3*0.1 = 0.59, still below A's 0.70.
    const out = orderHitsByPreference(hits, new Map([["C", 0.1]]));
    expect(codesOf(out)).toEqual(["A", "B", "C"]);
  });

  it("returns the input array itself when there is no preference signal", () => {
    expect(orderHitsByPreference(hits, new Map())).toBe(hits);
    expect(orderHitsByPreference(hits, null)).toBe(hits);
  });

  it("keeps an exact-code pin at the top whatever the profile says", () => {
    const pinned = [hit("Z", 0, { pinned: true }), ...hits];
    const out = orderHitsByPreference(pinned, new Map([["C", 1]]));
    expect(out[0].code).toBe("Z");
    expect(out).toHaveLength(4);
  });

  it("breaks a tie on the engine's original order", () => {
    const tied = [hit("A", 5), hit("B", 5), hit("C", 5)];
    const out = orderHitsByPreference(tied, new Map([["nobody", 1]]));
    expect(codesOf(out)).toEqual(["A", "B", "C"]);
  });

  it("survives a hit list where every score is zero", () => {
    const zeroed = [hit("A", 0), hit("B", 0)];
    const out = orderHitsByPreference(zeroed, new Map([["B", 1]]));
    expect(out).toHaveLength(2);
    expect(codesOf(out)).toEqual(["B", "A"]);
  });
});

describe("orderCoursesByPreference — re-orders, never filters", () => {
  const courses = [{ code: "A" }, { code: "B" }, { code: "C" }, { code: "D" }];

  it("keeps every course, including the ones the profile never matched", () => {
    const out = orderCoursesByPreference(courses, new Map([["C", 1]]));
    expect(out).toHaveLength(courses.length);
    expect(codesOf(out).slice().sort()).toEqual(["A", "B", "C", "D"]);
  });

  it("lifts matches in relevance order and leaves the rest in catalogue order", () => {
    const out = orderCoursesByPreference(
      courses,
      new Map([
        ["D", 0.4],
        ["B", 1],
      ])
    );
    expect(codesOf(out)).toEqual(["B", "D", "A", "C"]);
  });

  it("returns the input array itself when there is no preference signal — byte-identical catalogue order", () => {
    expect(orderCoursesByPreference(courses, new Map())).toBe(courses);
    expect(orderCoursesByPreference(courses, undefined)).toBe(courses);
  });

  it("tolerates a malformed row without dropping it", () => {
    const ragged = [{ code: "A" }, {}, null, { code: "B" }];
    const out = orderCoursesByPreference(ragged, new Map([["B", 1]]));
    expect(out).toHaveLength(4);
    expect(out[0]).toEqual({ code: "B" });
  });

  it("never loses a course for any subset of scored codes", () => {
    const catalogue = [];
    for (let i = 0; i < 50; i++) catalogue.push({ code: `C${i}` });
    for (const step of [1, 2, 3, 7, 11]) {
      const scores = new Map();
      for (let i = 0; i < catalogue.length; i += step) scores.set(`C${i}`, (i % 9) / 9 || 0.05);
      const out = orderCoursesByPreference(catalogue, scores);
      expect(out).toHaveLength(catalogue.length);
      expect(new Set(codesOf(out)).size).toBe(catalogue.length);
    }
  });
});
