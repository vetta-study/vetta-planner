import { describe, expect, it } from "vitest";
import { SORT_MODES } from "./browse/sort.js";
import {
  activeFilterKeys,
  BROWSE_FILTER_KEYS,
  buildFilterProps,
  buildSearchProps,
  RANKING_MODES,
  SEARCH_DEBOUNCE_MS,
  shouldTrackSearch,
  ZERO_RESULT_QUERY_MAX_CHARS,
} from "./browseSearch.js";

describe("browseSearch constants", () => {
  it("debounces at 500 ms, the value the plan specifies", () => {
    expect(SEARCH_DEBOUNCE_MS).toBe(500);
  });

  it("caps the zero-result query at 100 chars", () => {
    expect(ZERO_RESULT_QUERY_MAX_CHARS).toBe(100);
  });
});

describe("shouldTrackSearch", () => {
  it("tracks a real query", () => {
    expect(shouldTrackSearch("aero")).toBe(true);
  });

  // A cleared box is a reset, not a search. Without this every search would be
  // counted twice: once for the phrase and once for deleting it.
  it("does not track an empty box", () => {
    expect(shouldTrackSearch("")).toBe(false);
  });

  it("does not track a whitespace-only box", () => {
    expect(shouldTrackSearch("   ")).toBe(false);
  });

  it("does not track a non-string", () => {
    expect(shouldTrackSearch(undefined)).toBe(false);
    expect(shouldTrackSearch(null)).toBe(false);
    expect(shouldTrackSearch(42)).toBe(false);
  });
});

describe("buildSearchProps", () => {
  it("reports counts and never the query when there were results", () => {
    const p = buildSearchProps({ query: "aerodynamics", resultCount: 7, filtersActive: ["quarter"] });
    expect(p).toEqual({
      query_length: 12,
      result_count: 7,
      match_count: 7,
      mode: "legacy",
      had_results: true,
      filters_active: ["quarter"],
      // #124 W9. Kept as an exact-shape assertion on purpose: this is the one
      // test that fails when a field is added to the payload without anyone
      // deciding it belongs there.
      ranking_mode: "catalogue",
      sort_mode: "bestMatch",
      result_cap_hit: false,
      rescue_count: 0,
    });
    expect(p).not.toHaveProperty("query");
  });

  // A zero-result row the student was rescued from must not read like one that
  // showed nothing: the count of "Closest courses" rides along, as an integer.
  it("reports how many closest courses a zero-result search offered", () => {
    expect(buildSearchProps({ query: "fligth", resultCount: 0, rescueCount: 5 }).rescue_count).toBe(5);
    expect(buildSearchProps({ query: "zzz", resultCount: 0, rescueCount: 0 }).rescue_count).toBe(0);
    for (const bad of [undefined, null, -1, 2.5, "5", Number.NaN]) {
      expect(buildSearchProps({ query: "x", resultCount: 0, rescueCount: bad }).rescue_count).toBe(0);
    }
  });

  // THE one sanctioned free-text exception in the whole analytics spec.
  it("carries the raw query only when the search found nothing", () => {
    const p = buildSearchProps({ query: "quantum propulsion", resultCount: 0 });
    expect(p.query).toBe("quantum propulsion");
    expect(p.had_results).toBe(false);
    expect(p.result_count).toBe(0);
  });

  it("truncates a zero-result query to exactly 100 chars", () => {
    const long = "x".repeat(500);
    const p = buildSearchProps({ query: long, resultCount: 0 });
    expect(p.query).toHaveLength(100);
    expect(p.query_length).toBe(500);
  });

  // A paste of a whole plan/transcript into the search box must not become a row.
  it("truncates a pasted multi-line blob", () => {
    const blob = "AE4130 my supervisor said I should take\n".repeat(20);
    const p = buildSearchProps({ query: blob, resultCount: 0 });
    expect(p.query.length).toBeLessThanOrEqual(ZERO_RESULT_QUERY_MAX_CHARS);
  });

  it("trims surrounding whitespace out of both the query and its length", () => {
    const p = buildSearchProps({ query: "  aero  ", resultCount: 0 });
    expect(p.query).toBe("aero");
    expect(p.query_length).toBe(4);
  });

  it("defaults a missing result count to zero rather than NaN", () => {
    const p = buildSearchProps({ query: "a" });
    expect(p.result_count).toBe(0);
    expect(p.had_results).toBe(false);
  });

  it("defaults filters_active to an array", () => {
    expect(buildSearchProps({ query: "a", resultCount: 1 }).filters_active).toEqual([]);
  });

  it("carries the panel identity when given", () => {
    expect(buildSearchProps({ query: "a", resultCount: 1, panel: "b" }).panel).toBe("b");
  });

  it("survives being called with nothing at all", () => {
    const p = buildSearchProps();
    expect(p.query_length).toBe(0);
    expect(p.result_count).toBe(0);
  });

  // §9 of docs/course-search-plan.md: once filters can hide matches,
  // result_count === 0 stops meaning "the catalogue has nothing" on its own.
  // match_count (pre-filter hits) disambiguates a filter event from a real gap.
  it("defaults match_count to result_count when the caller has no separate notion of it", () => {
    // The legacy substring path (no ranked search, no separate pre-filter tally).
    const p = buildSearchProps({ query: "aero", resultCount: 5 });
    expect(p.match_count).toBe(5);
  });

  it("keeps match_count distinct from result_count when the caller supplies both", () => {
    // 12 courses matched the query; the student's active filters hid all of them.
    const p = buildSearchProps({ query: "aero", resultCount: 0, matchCount: 12 });
    expect(p.match_count).toBe(12);
    expect(p.result_count).toBe(0);
  });

  it("still drops the query when there were results, match_count notwithstanding", () => {
    const p = buildSearchProps({ query: "aerodynamics", resultCount: 7, matchCount: 7 });
    expect(p).not.toHaveProperty("query");
  });

  // The free-text exception is justified by the count being useless on its own.
  // Once match_count explains the zero, that justification is gone and so is the
  // string — otherwise the new "filters hid your matches" empty state would have
  // widened free-text capture to the common case rather than the rare one.
  it("drops the query when the zero was caused by filters, not by a missing match", () => {
    const long = "x".repeat(500);
    const p = buildSearchProps({ query: long, resultCount: 0, matchCount: 12 });
    expect(p).not.toHaveProperty("query");
    expect(p.match_count).toBe(12);
    // query_length still ships — it is the non-sensitive signal, and it is what
    // makes a filtered-out row comparable with a genuine-gap row.
    expect(p.query_length).toBe(500);
  });

  it("carries and truncates the query on a genuine gap, where match_count is also zero", () => {
    const long = "x".repeat(500);
    const p = buildSearchProps({ query: long, resultCount: 0, matchCount: 0 });
    expect(p.query).toHaveLength(100);
    expect(p.match_count).toBe(0);
  });

  it("defaults mode to legacy", () => {
    expect(buildSearchProps({ query: "aero", resultCount: 1 }).mode).toBe("legacy");
  });

  it("never passes through an invalid mode value", () => {
    expect(buildSearchProps({ query: "aero", resultCount: 1, mode: "fuzzy" }).mode).toBe("legacy");
    expect(buildSearchProps({ query: "aero", resultCount: 1, mode: "not-a-real-mode" }).mode).toBe("legacy");
  });

  it("accepts each documented mode value", () => {
    for (const mode of ["strict", "relaxed", "rescue", "legacy"]) {
      expect(buildSearchProps({ query: "aero", resultCount: 1, mode }).mode).toBe(mode);
    }
  });
});

describe("activeFilterKeys", () => {
  it("returns nothing when no facet is narrowing the list", () => {
    expect(activeFilterKeys({ fQ: 0, fEC: 0, fCat: "", fCol: "", fAssess: "" })).toEqual([]);
  });

  it("names each active facet with a stable enum key", () => {
    expect(activeFilterKeys({ fQ: 2, fCat: "ppd", filterAerospace: true })).toEqual([
      "aerospace",
      "category",
      "quarter",
    ]);
  });

  // Sorted so the same combination always serialises identically and can be
  // grouped in SQL without normalising first.
  it("sorts the keys regardless of insertion order", () => {
    expect(activeFilterKeys({ filterProfile: true, fQ: 1 })).toEqual(["profile", "quarter"]);
  });

  it("emits only keys from the documented enum", () => {
    const all = activeFilterKeys({
      fQ: 1,
      fEC: 5,
      fCat: "ppd",
      fCol: "c1",
      fAssess: "exam",
      filterPPD: true,
      filterME: true,
      filterAerospace: true,
      filterProfile: true,
    });
    expect(all).toHaveLength(BROWSE_FILTER_KEYS.length);
    for (const k of all) expect(BROWSE_FILTER_KEYS).toContain(k);
  });

  it("survives an undefined state", () => {
    expect(activeFilterKeys()).toEqual([]);
  });
});

describe("buildFilterProps", () => {
  it("carries the filter enum, its value and the post-filter count", () => {
    expect(buildFilterProps({ filter: "category", value: "ppd", resultCount: 12 })).toEqual({
      filter: "category",
      value: "ppd",
      result_count: 12,
    });
  });

  it("keeps a numeric value numeric", () => {
    expect(buildFilterProps({ filter: "ec", value: 5, resultCount: 3 }).value).toBe(5);
  });

  it("keeps a boolean value boolean", () => {
    expect(buildFilterProps({ filter: "ppd", value: false, resultCount: 3 }).value).toBe(false);
  });

  it("normalises an absent value to null rather than dropping the key", () => {
    expect(buildFilterProps({ filter: "reset", resultCount: 0 }).value).toBeNull();
  });

  it("defaults a missing result count to zero", () => {
    expect(buildFilterProps({ filter: "ec", value: 5 }).result_count).toBe(0);
  });

  it("carries the panel identity when given", () => {
    expect(buildFilterProps({ filter: "ec", value: 5, resultCount: 1, panel: "b" }).panel).toBe("b");
  });
});

// ── Ranking attribution (GitHub issue #124 W9) ───────────────────────────────
// W7 shipped preference ranking, which re-orders the SAME result set BM25
// produced. Without these three fields a browse_searched row cannot say which
// ordering the student was actually looking at, and every downstream
// ranking-quality number silently averages three different experiments.
describe("buildSearchProps — ranking_mode", () => {
  it("reports preference when the For me ranking actually re-ordered the list", () => {
    const props = buildSearchProps({ query: "aero", resultCount: 5, mode: "strict", preferenceActive: true });
    expect(props.ranking_mode).toBe(RANKING_MODES.PREFERENCE);
  });

  it("prefers preference over relevance when a query ran too — the blend is what the student saw", () => {
    // useCourseSearch.js takes the query's hits and permutes them through
    // orderHitsByPreference, so preference is the LAST transform applied.
    // `mode` still records that a ranked query was behind it.
    const props = buildSearchProps({ query: "aero", resultCount: 5, mode: "rescue", preferenceActive: true });
    expect(props.ranking_mode).toBe(RANKING_MODES.PREFERENCE);
    expect(props.mode).toBe("rescue");
  });

  it("reports relevance when a query drove the ranked (BM25) path and nothing re-ordered it", () => {
    expect(buildSearchProps({ query: "aero", resultCount: 5, mode: "strict" }).ranking_mode).toBe(
      RANKING_MODES.RELEVANCE
    );
    expect(buildSearchProps({ query: "aero", resultCount: 5, mode: "rescue" }).ranking_mode).toBe(
      RANKING_MODES.RELEVANCE
    );
    // The soft-AND pass (07 §5 S1.3) is still BM25 order.
    expect(buildSearchProps({ query: "aero", resultCount: 5, mode: "relaxed" }).ranking_mode).toBe(
      RANKING_MODES.RELEVANCE
    );
  });

  it("reports catalogue for the legacy substring path, which BM25 never ordered", () => {
    // The fallback filters by substring and returns catalogue order. Calling
    // it relevance would credit a ranker that did not run.
    expect(buildSearchProps({ query: "aero", resultCount: 5, mode: "legacy" }).ranking_mode).toBe(
      RANKING_MODES.CATALOGUE
    );
  });

  it("reports catalogue when there is no query and no preference ranking", () => {
    expect(buildSearchProps({ query: "   ", resultCount: 9, mode: "strict" }).ranking_mode).toBe(
      RANKING_MODES.CATALOGUE
    );
  });

  it("treats a non-boolean preferenceActive as not-active rather than truthy", () => {
    // Guards against a caller passing the terms array or a count instead of
    // the hook's boolean, which would label every row "preference".
    expect(buildSearchProps({ query: "aero", mode: "strict", preferenceActive: "yes" }).ranking_mode).toBe(
      RANKING_MODES.RELEVANCE
    );
  });

  it("is always one of the three enum values", () => {
    const values = Object.values(RANKING_MODES);
    for (const mode of ["strict", "rescue", "legacy", "nonsense", undefined]) {
      expect(values).toContain(buildSearchProps({ query: "x", mode }).ranking_mode);
    }
  });
});

describe("buildSearchProps — sort_mode and result_cap_hit", () => {
  it("carries the sort mode the student had selected", () => {
    expect(buildSearchProps({ query: "aero", sortMode: SORT_MODES.NAME }).sort_mode).toBe(SORT_MODES.NAME);
    expect(buildSearchProps({ query: "aero", sortMode: SORT_MODES.CREDITS }).sort_mode).toBe(SORT_MODES.CREDITS);
  });

  it("defaults to bestMatch, which is ResultList's own initial state", () => {
    expect(buildSearchProps({ query: "aero" }).sort_mode).toBe(SORT_MODES.BEST_MATCH);
  });

  it("refuses a sort value that is not in the dropdown", () => {
    expect(buildSearchProps({ query: "aero", sortMode: "popularity" }).sort_mode).toBe(SORT_MODES.BEST_MATCH);
    expect(buildSearchProps({ query: "aero", sortMode: { evil: true } }).sort_mode).toBe(SORT_MODES.BEST_MATCH);
  });

  it("reports the 40-result ceiling hiding matches", () => {
    expect(buildSearchProps({ query: "aero", resultCapHit: true }).result_cap_hit).toBe(true);
  });

  it("is a strict boolean — an absent or fuzzy value is false, never undefined", () => {
    expect(buildSearchProps({ query: "aero" }).result_cap_hit).toBe(false);
    expect(buildSearchProps({ query: "aero", resultCapHit: 1 }).result_cap_hit).toBe(false);
    expect(buildSearchProps({ query: "aero", resultCapHit: null }).result_cap_hit).toBe(false);
  });

  it("adds the three fields without disturbing the existing payload contract", () => {
    const props = buildSearchProps({ query: "zzzz", resultCount: 0, matchCount: 0, mode: "strict", panel: "b" });
    expect(props.query).toBe("zzzz");
    expect(props.had_results).toBe(false);
    expect(props.panel).toBe("b");
    expect(props.ranking_mode).toBe(RANKING_MODES.RELEVANCE);
    expect(props.sort_mode).toBe(SORT_MODES.BEST_MATCH);
    expect(props.result_cap_hit).toBe(false);
  });
});
