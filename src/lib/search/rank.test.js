import { describe, expect, it } from "vitest";
import { EMPTY_STATE_VERDICT, emptyStateVerdict, matchSnippet, rankFiltered } from "./rank.js";

// Fixtures here are synthetic, not sampled from a real catalogue — unlike
// fields.test.js, this file needs precisely controlled string LENGTHS to
// exercise the snippet window's start/middle/end boundaries, which real
// course text can't guarantee. Course codes follow the real "AE####"
// module-code shape so they still read like genuine fixtures.

const ELLIPSIS = "…";

// A single repeated filler word, space-joined, with no accidental overlap
// with any term used in the window tests below ("propulsion", "c++", …).
function words(n, w = "filler") {
  return Array.from({ length: n }, () => w).join(" ");
}

describe("rankFiltered", () => {
  const courseA = { code: "AE1001", name: "Aerodynamics I" };
  const courseB = { code: "AE1002", name: "Propulsion Systems" };
  const courseC = { code: "AE1003", name: "Structures I" };

  it("preserves hit rank order, not filteredCourses' order", () => {
    const hits = [
      { code: "AE1002", score: 9 },
      { code: "AE1001", score: 5 },
      { code: "AE1003", score: 1 },
    ];
    // Deliberately in a different order than the hits, to prove the output
    // order comes from `hits`, not from `filteredCourses`.
    const filtered = [courseA, courseB, courseC];
    expect(rankFiltered(hits, filtered)).toEqual([courseB, courseA, courseC]);
  });

  it("drops a hit the active filters excluded, without it resurfacing later in the list", () => {
    const hits = [
      { code: "AE1002", score: 9 }, // top hit
      { code: "AE1001", score: 5 },
      { code: "AE1003", score: 1 },
    ];
    const filtered = [courseA, courseC]; // courseB (the top hit) was filtered out
    const result = rankFiltered(hits, filtered);
    expect(result).toEqual([courseA, courseC]);
    expect(result.map((c) => c.code)).not.toContain("AE1002");
  });

  it("excludes a filtered course the query never matched at all", () => {
    const hits = [{ code: "AE1001", score: 5 }];
    const filtered = [courseA, courseB]; // courseB has no corresponding hit
    expect(rankFiltered(hits, filtered)).toEqual([courseA]);
  });

  it("returns an empty array when hits or the filtered set is empty", () => {
    expect(rankFiltered([], [courseA])).toEqual([]);
    expect(rankFiltered([{ code: "AE1001", score: 1 }], [])).toEqual([]);
  });

  it("tolerates missing/malformed input without throwing", () => {
    expect(() => rankFiltered(undefined, undefined)).not.toThrow();
    expect(rankFiltered(undefined, undefined)).toEqual([]);
    expect(rankFiltered(null, [courseA])).toEqual([]);
  });
});

describe("emptyStateVerdict", () => {
  it("HAS_RESULTS when something is actually rendered (defensive default)", () => {
    expect(emptyStateVerdict({ hasQuery: true, matchCount: 5, filteredCount: 3, rescueCount: 0 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.HAS_RESULTS,
    });
  });

  it("FILTERED_OUT: the query matched courses, but active filters excluded all of them", () => {
    expect(emptyStateVerdict({ hasQuery: true, matchCount: 12, filteredCount: 0, rescueCount: 0 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.FILTERED_OUT,
      matchCount: 12,
    });
  });

  it("RESCUE_RESULTS: the query matched nothing, and the relaxed pass found closest courses", () => {
    expect(emptyStateVerdict({ hasQuery: true, matchCount: 0, filteredCount: 0, rescueCount: 5 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.RESCUE_RESULTS,
      rescueCount: 5,
    });
  });

  it("RESCUE_EMPTY: the query matched nothing, and the relaxed pass also found nothing", () => {
    expect(emptyStateVerdict({ hasQuery: true, matchCount: 0, filteredCount: 0, rescueCount: 0 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.RESCUE_EMPTY,
    });
  });

  it("NO_QUERY_FILTERED: no query was typed, and filters exclude everything", () => {
    expect(emptyStateVerdict({ hasQuery: false, matchCount: 0, filteredCount: 0, rescueCount: 0 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.NO_QUERY_FILTERED,
    });
  });

  it("an absent query wins over match/rescue counts, since those are meaningless without one", () => {
    expect(emptyStateVerdict({ hasQuery: false, matchCount: 40, filteredCount: 0, rescueCount: 40 })).toEqual({
      verdict: EMPTY_STATE_VERDICT.NO_QUERY_FILTERED,
    });
  });

  it("tolerates missing input without throwing", () => {
    expect(() => emptyStateVerdict(undefined)).not.toThrow();
    expect(emptyStateVerdict(undefined)).toEqual({ verdict: EMPTY_STATE_VERDICT.NO_QUERY_FILTERED });
  });
});

describe("matchSnippet — field selection", () => {
  it("returns null when the match came from the title", () => {
    const course = { code: "AE2001", name: "Propulsion Systems", desc: "Unrelated description text about wings." };
    const hit = { code: "AE2001", score: 5, match: { propulsion: ["name"] } };
    expect(matchSnippet(course, hit)).toBeNull();
  });

  it("returns null when only the module code matched", () => {
    const course = { code: "AE2004PROP", name: "Something Else", desc: "Unrelated description text." };
    const hit = { code: "AE2004PROP", score: 5, match: { prop: ["code"] } };
    expect(matchSnippet(course, hit)).toBeNull();
  });

  it("returns null when there is no match metadata at all (missing/empty)", () => {
    const course = { code: "AE2005", name: "Something", desc: "Some description text." };
    expect(matchSnippet(course, {})).toBeNull();
    expect(matchSnippet(course, { code: "AE2005", score: 1 })).toBeNull();
    expect(matchSnippet(course, { code: "AE2005", score: 1, match: {} })).toBeNull();
    expect(matchSnippet(course, null)).toBeNull();
    expect(matchSnippet(course, undefined)).toBeNull();
  });

  it("prefers desc over assessment and tags when several fields matched", () => {
    const course = {
      code: "AE2002",
      name: "Flight Dynamics",
      desc: "Covers propulsion basics and engine cycles for aerospace vehicles.",
      assessment: "Oral exam covering propulsion fundamentals.",
      tags: ["propulsion", "dynamics"],
    };
    const hit = { code: "AE2002", score: 3, match: { propulsion: ["desc", "assessment", "tags"] } };
    expect(matchSnippet(course, hit).field).toBe("desc");
  });

  it("falls back to assessment over tags when desc did not match", () => {
    const course = {
      code: "AE2003",
      name: "Flight Dynamics II",
      desc: "General overview text with no marker word in it.",
      assessment: "Oral exam covering propulsion fundamentals in depth.",
      tags: ["propulsion"],
    };
    const hit = { code: "AE2003", score: 3, match: { propulsion: ["assessment", "tags"] } };
    expect(matchSnippet(course, hit).field).toBe("assessment");
  });

  it("falls back to tags when only tags matched", () => {
    const course = {
      code: "AE2006",
      name: "Control Systems",
      desc: "General overview text with no marker word in it.",
      tags: ["propulsion", "controls"],
    };
    const hit = { code: "AE2006", score: 3, match: { propulsion: ["tags"] } };
    expect(matchSnippet(course, hit).field).toBe("tags");
  });
});

describe("matchSnippet — other-language match", () => {
  it("returns the field label with no text/ranges when the term only matched the other language", () => {
    const course = {
      code: "AE4001",
      name: "Systems Engineering",
      desc: "Overview of systems engineering principles for aerospace projects.",
    };
    // "antrieb" only ever hit the German index field — it is not present in
    // the English text this student is reading.
    const hit = { code: "AE4001", score: 2, match: { antrieb: ["desc_de"] } };
    expect(matchSnippet(course, hit)).toEqual({ field: "desc", text: null, ranges: [] });
  });
});

describe("matchSnippet — regex-special terms", () => {
  it("does not throw on a term containing regex-special characters, and still finds a literal match", () => {
    const course = {
      code: "AE4002",
      name: "Control Theory",
      desc: "Introductory c++ simulation exercises for control loops in this module.",
    };
    const hit = { code: "AE4002", score: 2, match: { "c++": ["desc"] } };
    expect(() => matchSnippet(course, hit)).not.toThrow();
    const result = matchSnippet(course, hit);
    expect(result.field).toBe("desc");
    expect(result.text).not.toBeNull();
    for (const [start, end] of result.ranges) {
      expect(result.text.slice(start, end).toLowerCase()).toBe("c++");
    }
  });

  it("does not throw on a regex-special term absent from the displayed text", () => {
    const course = { code: "AE4003", name: "Control Theory II", desc: "General control theory overview text." };
    const hit = { code: "AE4003", score: 2, match: { "(cfd)": ["desc"] } };
    expect(() => matchSnippet(course, hit)).not.toThrow();
    expect(matchSnippet(course, hit)).toEqual({ field: "desc", text: null, ranges: [] });
  });
});

describe("matchSnippet — whole-word matching", () => {
  it('does not match a term that only occurs mid-word ("engineer" inside "engineering")', () => {
    const course = {
      code: "AE4004",
      name: "Systems Overview",
      desc: "Aerospace engineering combines many disciplines into one programme.",
    };
    const hit = { code: "AE4004", score: 2, match: { engineer: ["desc"] } };
    // The only occurrence of "engineer" in the text is the prefix of
    // "engineering" — not a whole word — so this must degrade exactly like
    // a term that is entirely absent, never highlight the substring.
    expect(matchSnippet(course, hit)).toEqual({ field: "desc", text: null, ranges: [] });
  });

  it("matches the term when it occurs as its own word, even alongside a mid-word decoy", () => {
    const course = {
      code: "AE4005",
      name: "Systems Overview II",
      desc: "Aerospace engineering trains every working engineer for industry roles.",
    };
    const hit = { code: "AE4005", score: 2, match: { engineer: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.field).toBe("desc");
    expect(result.text).not.toBeNull();
    // Every reported range must be the whole word "engineer", never a
    // substring clipped out of "engineering".
    for (const [start, end] of result.ranges) {
      expect(result.text.slice(start, end).toLowerCase()).toBe("engineer");
    }
    expect(result.ranges.length).toBeGreaterThan(0);
  });

  it("is case-insensitive while still respecting word boundaries", () => {
    const course = { code: "AE4006", name: "X", desc: "The ENGINEER reviewed the reengineered airframe." };
    const hit = { code: "AE4006", score: 1, match: { engineer: ["desc"] } };
    const result = matchSnippet(course, hit);
    // Only the standalone "ENGINEER" should be reported — "reengineered"
    // contains "engineer" mid-word and must be skipped.
    expect(result.ranges.length).toBe(1);
    const [start, end] = result.ranges[0];
    expect(result.text.slice(start, end)).toBe("ENGINEER");
  });
});

describe("matchSnippet — window extraction", () => {
  it("does not lead with an ellipsis when the match is at the very start of the text", () => {
    const desc = `propulsion ${words(40)}`;
    const course = { code: "AE3001", name: "X", desc };
    const hit = { code: "AE3001", score: 1, match: { propulsion: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.text.startsWith(ELLIPSIS)).toBe(false);
    expect(result.text.endsWith(ELLIPSIS)).toBe(true);
  });

  it("does not trail with an ellipsis when the match is at the very end of the text", () => {
    const desc = `${words(40)} propulsion`;
    const course = { code: "AE3002", name: "X", desc };
    const hit = { code: "AE3002", score: 1, match: { propulsion: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.text.startsWith(ELLIPSIS)).toBe(true);
    expect(result.text.endsWith(ELLIPSIS)).toBe(false);
  });

  it("has an ellipsis on both sides when the match is in the middle", () => {
    const desc = `${words(40)} propulsion ${words(40)}`;
    const course = { code: "AE3003", name: "X", desc };
    const hit = { code: "AE3003", score: 1, match: { propulsion: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.text.startsWith(ELLIPSIS)).toBe(true);
    expect(result.text.endsWith(ELLIPSIS)).toBe(true);
  });

  it("never cuts a word in half at either edge of the window", () => {
    const desc = `${words(40)} propulsion ${words(40)}`;
    const course = { code: "AE3004", name: "X", desc };
    const hit = { code: "AE3004", score: 1, match: { propulsion: ["desc"] } };
    const result = matchSnippet(course, hit);
    const inner = result.text.replace(/^…/, "").replace(/…$/, "");
    const tokens = inner.split(/\s+/).filter(Boolean);
    expect(["filler", "propulsion"]).toContain(tokens[0]);
    expect(["filler", "propulsion"]).toContain(tokens[tokens.length - 1]);
  });

  it("returns null text/text-free when the field genuinely has no text (never throws)", () => {
    const course = { code: "AE3006", name: "X" }; // no desc at all
    const hit = { code: "AE3006", score: 1, match: { propulsion: ["desc"] } };
    expect(() => matchSnippet(course, hit)).not.toThrow();
    expect(matchSnippet(course, hit)).toEqual({ field: "desc", text: null, ranges: [] });
  });

  it("ranges are offsets INTO the returned text — slicing them back recovers the matched term", () => {
    const desc = `${words(40)} propulsion ${words(40)}`;
    const course = { code: "AE3005", name: "X", desc };
    const hit = { code: "AE3005", score: 1, match: { propulsion: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.ranges.length).toBeGreaterThan(0);
    for (const [start, end] of result.ranges) {
      expect(result.text.slice(start, end).toLowerCase()).toBe("propulsion");
    }
  });

  it("highlights every matched term for a multi-term query, all indexing correctly into the text", () => {
    const desc = `${words(20)} propulsion ${words(10)} thrust ${words(20)}`;
    const course = { code: "AE3007", name: "X", desc };
    const hit = { code: "AE3007", score: 1, match: { propulsion: ["desc"], thrust: ["desc"] } };
    const result = matchSnippet(course, hit);
    expect(result.ranges.length).toBeGreaterThanOrEqual(1);
    for (const [start, end] of result.ranges) {
      const slice = result.text.slice(start, end).toLowerCase();
      expect(["propulsion", "thrust"]).toContain(slice);
    }
  });
});

// 07 §5 S1.6: the index matches NORMALISED terms, and ~10% of top-10 hits
// used to render a bare field label because the literal term was not in the
// text ("dynamic" vs "dynamics"). The snippet now normalises the displayed
// words with the same lexicon and highlights the word itself.
describe("matchSnippet — normalised terms", () => {
  const quoted = (course, match) => {
    const result = matchSnippet(course, { code: course.code, score: 1, match });
    return result.ranges.map(([start, end]) => result.text.slice(start, end));
  };

  it("quotes the written word for a suffix-folded term", () => {
    const course = { code: "N1", name: "X", desc: "Covers flight dynamics and modal analysis of wings." };
    expect(quoted(course, { dynamic: ["desc"] })).toEqual(["dynamics"]);
    expect(quoted(course, { analysi: ["desc"] })).toEqual(["analysis"]);
  });

  it("quotes a German word for its diacritic- and digraph-folded term", () => {
    const course = { code: "N2", name: "X", desc: "Grundlagen der Strömung und der Aerodynamik." };
    expect(quoted(course, { stromung: ["desc_de"] })).toEqual(["Strömung"]);
    expect(quoted(course, { arodynamik: ["desc_de"] })).toEqual(["Aerodynamik"]);
  });

  it("quotes the acronym a matched expansion came from", () => {
    const course = { code: "N3", name: "X", desc: "Hands-on CFD with open-source solvers." };
    expect(quoted(course, { computational: ["desc"] })).toEqual(["CFD"]);
  });

  it("still reports no quote when the term only exists in the other language", () => {
    const course = { code: "N4", name: "X", desc: "Flow around bodies." };
    expect(matchSnippet(course, { code: "N4", score: 1, match: { stromung: ["desc_de"] } })).toEqual({
      field: "desc",
      text: null,
      ranges: [],
    });
  });
});
