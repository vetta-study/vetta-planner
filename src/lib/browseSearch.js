// Browse instrumentation helpers (docs/archive/analytics-coverage-plan.md W3).
//
// Pure functions only — the React wiring lives in components/BrowseElectives.jsx,
// but every rule that decides WHAT gets sent lives here so it can be unit-tested
// without mounting the planner.

import { SORT_MODES } from "./browse/sort.js";

// Debounce window for browse_searched. Search is the highest-frequency
// interaction in the app, so this is the single biggest lever on event volume:
// at 500 ms a fluently-typed phrase collapses to ONE event because each
// keystroke resets the timer, and only a genuine typing pause produces a second.
export const SEARCH_DEBOUNCE_MS = 500;

// Hard truncation for the zero-result query string. See buildSearchProps.
export const ZERO_RESULT_QUERY_MAX_CHARS = 100;

// The filter facets BrowseElectives can have active. Enum keys only — these are
// property VALUES that ship to the analytics endpoint, so they must never carry
// catalogue text or anything a student typed.
export const BROWSE_FILTER_KEYS = [
  "quarter",
  "ec",
  "category",
  "column",
  "assessment",
  "ppd",
  "me",
  "aerospace",
  "profile",
];

// A cleared search box is not a search — it is a reset, and firing on it would
// double every search (once for the phrase, once for the deletion) while
// carrying no information. Whitespace-only is the same case.
export function shouldTrackSearch(query) {
  return typeof query === "string" && query.trim().length > 0;
}

// Which facets are currently narrowing the list, as a stable sorted enum array.
// Sorted so the same filter combination always serialises identically and can
// be grouped in SQL without normalising first.
export function activeFilterKeys(state) {
  const s = state || {};
  const out = [];
  if (s.fQ) out.push("quarter");
  if (s.fEC) out.push("ec");
  if (s.fCat) out.push("category");
  if (s.fCol) out.push("column");
  if (s.fAssess) out.push("assessment");
  if (s.filterPPD) out.push("ppd");
  if (s.filterME) out.push("me");
  if (s.filterAerospace) out.push("aerospace");
  if (s.filterProfile) out.push("profile");
  return out.sort();
}

// Payload for browse_searched.
//
// THE ONE FREE-TEXT EXCEPTION IN THE WHOLE PLAN. Every other property in this
// codebase's analytics is a count or an enum, deliberately: docs/analytics-spec.md
// captures behaviour, not content. The raw `query` is carried ONLY when
// result_count === 0, because a search that found nothing is the single case
// where the count alone is useless — "37 students searched and got zero results"
// cannot tell you whether the catalogue is missing a course, the search index is
// weak, or students are typing German names at an English index. The string is
// what makes it actionable, and there is no aggregate that substitutes for it.
//
// Three hard limits enforced here rather than at the call site, so no future
// call site can opt out of them:
//   - the query is dropped entirely unless result_count === 0
//   - AND dropped when match_count > 0, i.e. when the search DID match courses
//     and the student's own filters hid them. The exception above is justified
//     by the count being useless on its own; that stops being true the moment
//     match_count explains the zero, so the string stops being carried. Without
//     this, adding the "filters hid your matches" empty state would have
//     silently widened free-text capture to every filtered-out search — the
//     common case, not the rare one.
//   - it is truncated to ZERO_RESULT_QUERY_MAX_CHARS, so a paste of a whole
//     transcript into the search box cannot become an analytics row
// query_length is always sent and is the non-sensitive signal; the string is
// the exception, not the default.
//
// Reading these rows: result_count === 0 && match_count === 0 is a genuine
// vocabulary/catalogue gap and carries the string. result_count === 0 &&
// match_count > 0 is a filter event and carries only integers. Conflating the
// two would send any future synonym/semantic work after the wrong problem.

// Search modes a row can be attributed to. Enum only, never a passthrough of
// whatever string a caller hands in — see the `mode` guard below. `relaxed` is
// the strict pass after it dropped its most common word to find at least a
// few courses (src/lib/search/engine.js, 07 §5 S1.3): still a ranked match,
// just not of every word typed.
const SEARCH_MODES = ["strict", "relaxed", "rescue", "legacy"];

// What actually decided the ORDER of the list the student was looking at, as
// opposed to `mode` (which says how the query was matched) and `sort_mode`
// (which says what the student asked the dropdown for). Issue #124 W9.
//
// Without this, every ranking-quality number computed after W7 is
// uninterpretable: preference ranking re-orders the same result set that BM25
// produced, so "did the student click result #1" means three different things
// depending on which ordering was live, and the row does not say which.
//
// Derived, never passed in as a label — a caller that could hand in the string
// would eventually hand in the wrong one.
export const RANKING_MODES = {
  RELEVANCE: "relevance",
  PREFERENCE: "preference",
  CATALOGUE: "catalogue",
};

// Priority order is the order the transforms are applied in, last one wins:
// useCourseSearch.js:311-320 takes the query's hits and, when the "For me"
// ranking has scores, permutes them through orderHitsByPreference. So a row
// with the toggle live is a preference-ordered row even though a query also
// ran — the blend is what the student saw, and `mode` still records that a
// query was behind it.
//
// `relevance` requires the RANKED path (strict/rescue). The `legacy` fallback
// is a substring filter that returns catalogue order, so calling it relevance
// would credit BM25 for ordering it never did.
function rankingModeFor(preferenceActive, mode, hasQuery) {
  if (preferenceActive === true) return RANKING_MODES.PREFERENCE;
  if (hasQuery && (mode === "strict" || mode === "relaxed" || mode === "rescue")) return RANKING_MODES.RELEVANCE;
  return RANKING_MODES.CATALOGUE;
}

// The dropdown's own values, read from the sort module rather than re-listed,
// so a mode added there cannot silently become "bestMatch" in the analytics.
const SORT_MODE_VALUES = Object.values(SORT_MODES);

export function buildSearchProps(input) {
  const i = input || {};
  const query = typeof i.query === "string" ? i.query : "";
  const trimmed = query.trim();
  const resultCount = Number.isFinite(i.resultCount) ? i.resultCount : 0;
  // Pre-filter hit count. The legacy substring path has no separate notion of
  // "matched before filters", so it defaults to result_count — keeping old
  // rows and new rows equally readable as "no filter hid anything".
  const matchCount = Number.isFinite(i.matchCount) ? i.matchCount : resultCount;
  const mode = SEARCH_MODES.includes(i.mode) ? i.mode : "legacy";
  const props = {
    query_length: trimmed.length,
    result_count: resultCount,
    match_count: matchCount,
    mode,
    had_results: resultCount > 0,
    filters_active: Array.isArray(i.filtersActive) ? i.filtersActive : [],
    ranking_mode: rankingModeFor(i.preferenceActive, mode, trimmed.length > 0),
    // What the student had SELECTED in the sort dropdown, which is not always
    // what ordered the list: isSortLocked() forces bestMatch for the whole time
    // a query is in the box, and browse_searched only ever fires with a query.
    // So on these rows sort_mode is the student's standing preference and
    // ranking_mode is what actually ran — the pair is only readable together,
    // and reporting the locked value here would make the field constant and
    // therefore worthless.
    sort_mode: SORT_MODE_VALUES.includes(i.sortMode) ? i.sortMode : SORT_MODES.BEST_MATCH,
    // The 40-result ceiling hid at least one matching course at fire time.
    // Strict boolean: an absent value is "we did not truncate", never `undefined`
    // leaking into a column that a dashboard will read as a third state.
    result_cap_hit: i.resultCapHit === true,
    // How many "Closest courses" the zero-result state offered. result_count
    // counts only the main list, so without this a search the student was
    // rescued from reads exactly like one that showed nothing at all (74 of
    // the TUM pilot's first 174 zero-result rows). A count, never the codes.
    rescue_count: Number.isInteger(i.rescueCount) && i.rescueCount > 0 ? i.rescueCount : 0,
  };
  if (i.panel) props.panel = i.panel;
  if (resultCount === 0 && matchCount === 0) props.query = trimmed.slice(0, ZERO_RESULT_QUERY_MAX_CHARS);
  return props;
}

// Payload for browse_filtered. `value` is always catalogue-derived or a
// boolean/number — a category key, a module-column key, an EC number, a quarter
// number, an assessment bucket — never anything typed.
export function buildFilterProps(input) {
  const i = input || {};
  const props = {
    filter: i.filter,
    value: i.value === undefined ? null : i.value,
    result_count: Number.isFinite(i.resultCount) ? i.resultCount : 0,
  };
  if (i.panel) props.panel = i.panel;
  return props;
}
