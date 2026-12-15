// The one React seam of the course-search feature
// (docs/course-search-plan.md §6.4, §7, §9, §13, §14).
//
// It owns three promises the rest of the feature cannot keep on its own:
//
//   1. IT RETURNS SYNCHRONOUSLY, ALWAYS (§9). BrowseElectives writes
//      `latestRef` on every render and the 500 ms browse_searched debounce
//      reads it at FIRE time. If a query resolved asynchronously, that timer
//      could record the substring-fallback count as though it were the ranked
//      one, and `src/lib/browseSearch.js` would then log the raw query string
//      against a count that never described it. Index CONSTRUCTION is async;
//      a query never is. `getIndex()` hands back a live handle before the
//      index exists and its search methods return null while building — that
//      null is the fallback signal, not an error.
//
//   2. THE RANKED QUERY RUNS ONCE PER QUERY, NOT ONCE PER RENDER (§13).
//      `filt` in BrowseElectives is recomputed unmemoised on every render and
//      every `markFilter` bumps `filterTick`; re-running a ranked query on
//      each filter click, plan mutation and progress fetch would be wasted
//      work, and none of those change the query. The expensive step lives in
//      a useMemo whose deps carry no filter state. The cheap step — the rank
//      ∩ filter intersection of §6.4 — deliberately runs on every render,
//      because that IS what a filter change has to recompute.
//
//   3. THE SEARCH BOX IS NEVER DEAD (§13, §14). While the index is building,
//      and for a tenant whose `rulesConfig.search.enabled` is not true, this
//      returns the EXISTING substring result — the same name/code/tags scan
//      BrowseElectives.jsx:146-152 does today. One implementation serves both
//      paths, so the "off" branch and the "not ready yet" branch cannot drift.
//
// Since issue #124 W7 it also owns a THIRD pass — preference ranking — which
// re-orders the list by what the student already told "About You" they want.
// It is a re-ordering and never a filter: `results.length` is identical with a
// preference profile and without one. See the block comment at that pass and
// src/lib/browse/preference.js.
//
// No minisearch import (that lives in engine.js), no tenant branch, and no
// read of `_hydratedRulesConfig` — the caller hands the config block in, per
// §4's "config resolution is pure".

import { useEffect, useMemo, useState } from "react";
import {
  normalizedPreferenceScores,
  orderCoursesByPreference,
  orderHitsByPreference,
} from "../lib/browse/preference.js";
import { getIndex } from "../lib/search/engine.js";
import { resolveSearchConfig } from "../lib/search/fields.js";
import {
  indexHitsByCode,
  matchedCourses,
  NO_HITS_BY_CODE,
  searchOutcome,
  visibleResults,
} from "../lib/search/pipeline.js";
import { matchSnippet } from "../lib/search/rank.js";

// Shared immutable, so a render that produces nothing produces the SAME
// nothing — a fresh [] every render would make every consumer's memo miss.
const EMPTY_LIST = Object.freeze([]);

// The "no preference profile, or ranked search is off" result of the third
// pass below. One shared object so the memo that returns it never invalidates
// the ordering memos downstream.
const NO_PREFERENCE = Object.freeze({ scores: new Map(), hitByCode: NO_HITS_BY_CODE });

// The query itself — the legacy substring fallback, the ranked strict pass,
// the §7 rescue pass, and the rank ∩ filter intersection with its rescue cap —
// lives in src/lib/search/pipeline.js, hook-free, so scripts/eval-search.mjs
// measures the same functions this hook renders (07 §5 S2).

/**
 * Ranked course search over the array the component is already rendering.
 *
 * @param {Array} courses the full, localized catalogue array the component
 *   holds. The index is memoised on this array's IDENTITY (engine.js §5), so
 *   pass the same reference every render and a new one only when the
 *   catalogue is genuinely reassigned. Never pass a filtered array here.
 * @param {string} query the raw search box value.
 * @param {object} [config] the tenant's `rulesConfig.search` block —
 *   `{ enabled, weights }` (§6.1, §14) — plus two render-time keys:
 *   `filtered`, the component's post-filter candidate array (§6.4). Filters
 *   run FIRST and keep their exact meaning; the ranked code list is
 *   intersected with them in rank order. Omit `filtered` and every count is
 *   reported against the whole catalogue, which is what makes this hook
 *   testable without a filter bar.
 *   `preferenceQuery`, the space-joined lexicon terms of the student's
 *   preference profile (issue #124 W7 — see src/lib/browse/preference.js). A
 *   STRING, deliberately: it is a memo dependency, and a fresh array every
 *   render would re-run the preference pass on every keystroke. Empty or
 *   absent switches the whole preference pass off, and so does
 *   `enabled !== true` — with ranked search off there is no index to rank
 *   against.
 * @returns {{
 *   results: Array, matchCount: number, verdict: string,
 *   rescueResults: Array, ready: boolean, mode: string,
 *   preferenceActive: boolean, matchedCourses: Array|null,
 *   snippetFor: (course: object) => ({field: string, text: string|null, ranges: number[][]}|null),
 * }}
 *   `matchedCourses` is the pre-filter list the query matched (null with an
 *   empty box or no match), for query-aware facet counts (07 §5 S1.8); a
 *   stable reference until the query outcome changes.
 *   `results` is what to render, in rank order. `matchCount` is the
 *   PRE-FILTER hit count and is what `buildSearchProps` must be handed as
 *   `matchCount` (§9) — a zero `result_count` with a non-zero `match_count`
 *   is a filter event, not a vocabulary gap, and the analytics helper drops
 *   the raw query string on the strength of exactly that. `mode` is the enum
 *   `buildSearchProps` takes. `verdict` is one of rank.js's
 *   EMPTY_STATE_VERDICT values.
 */
export function useCourseSearch(courses, query, config) {
  const list = Array.isArray(courses) ? courses : EMPTY_LIST;
  // Pure and cheap (a six-key merge), so it is re-derived every render rather
  // than memoised — a memo here would only add a dependency to get wrong.
  const searchConfig = resolveSearchConfig(config);
  const enabled = searchConfig.enabled === true;
  const filtered = Array.isArray(config?.filtered) ? config.filtered : null;
  // Gated on `enabled` here rather than at the call site: with ranked search
  // off there is no index, so there is nothing to rank a profile against and
  // the whole feature has to be invisible — not degraded, absent.
  const preferenceQuery = enabled && typeof config?.preferenceQuery === "string" ? config.preferenceQuery : "";

  // Synchronous by contract: the handle exists immediately, the index behind
  // it does not. engine.js schedules the build itself on requestIdleCallback
  // (setTimeout where that does not exist), so there is no lifecycle code to
  // write here and nothing to wire into useCatalogue — see engine.js §5.
  // Not called at all when the tenant has search off, so a disabled tenant
  // never downloads the minisearch chunk.
  const index = enabled ? getIndex(list) : null;

  // The idle build finishing is invisible to React. This is the one piece of
  // state in the hook and its only job is to schedule the re-render that lets
  // the memo below run again against a now-ready index.
  //
  // Seeded from the handle rather than from null, which is what keeps the
  // "one ranked query per query" promise across a MOUNT. Browse is opened and
  // closed repeatedly and the index outlives it (engine.js memoises on the
  // courses array, not on the component), so mounting against an already-built
  // index is the common case — and a null seed would run the query once on the
  // first render and again when this effect wrote the same handle back.
  const [builtIndex, setBuiltIndex] = useState(() => (index?.isReady() ? index : null));
  useEffect(() => {
    if (!index) return undefined;
    let alive = true;
    index.whenReady().then((handle) => {
      if (alive) setBuiltIndex(handle);
    });
    return () => {
      alive = false;
    };
  }, [index]);

  // Readiness is read off the handle, not off the state, so a remount that
  // reuses an already-built index is ready on its first render. `buildError`
  // is a failed dynamic import (offline, blocked chunk): permanently
  // not-ready, which keeps the substring fallback in play instead of showing
  // an empty result list.
  const ready = Boolean(index?.isReady() && !index.buildError);

  // ── The expensive step, once per query ────────────────────────────────
  // An empty box is not a search: catalogue order, byte-identical to today
  // (§6.4), with `list` passed through by identity. The §7 rescue pass only
  // ever runs on a query the strict pass already failed, so it costs nothing
  // on the normal path.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the dependency list is the feature. `filtered` is excluded on purpose (§13) — it is a fresh array on every render, and re-running a ranked query on every filter click, plan mutation and progress fetch is the exact cost this memo exists to avoid; the filter intersection happens below, outside the memo, where it belongs. `index` and `searchConfig` are excluded because both are settled before first paint (the index is memoised on `courses`, which IS a dependency; the tenant config is hydrated once pre-render — see src/lib/i18n.js on that architecture) and `builtIndex` already re-runs this when the idle build lands. A stale `index` is harmless by construction: its search methods return null while building, and null is the legacy-fallback signal.
  const outcome = useMemo(() => searchOutcome(index, list, query, searchConfig), [list, query, builtIndex]);

  // ── The THIRD pass: preference (issue #124 W7) ────────────────────────
  // A second, OR-combined query over the SAME index, built from the student's
  // stated career goal / role skills / free-text detail rather than from
  // anything they typed into the box.
  //
  // WHY IT SITS HERE, BESIDE THE QUERY MEMO AND NOT INSIDE IT. The two have
  // different lifetimes: the query changes on every keystroke, the profile
  // changes when the student edits "About You" or switches a chip off. Folding
  // the preference pass into the memo above would re-run a whole-catalogue OR
  // query on every character typed, for a result that cannot have changed.
  // Its own memo, keyed on the preference query alone, runs it once.
  //
  // WHY searchRescue AND NOT searchStrict. The strict pass ANDs one group per
  // word (engine.js `queryGroups`), and no course in either catalogue mentions
  // every term of a profile at once — strict would return nothing, always. The
  // rescue pass is the engine's only OR-combined entry point, and OR over the
  // profile's terms is exactly the shape this needs. It carries fuzzy 0.3 with
  // it, which is looser than this pass strictly wants; it costs nothing in
  // correctness, because a fuzzy preference match can only move a course up or
  // down the list, never into or out of it.
  //
  // WHAT IT MUST NOT TOUCH: the §7 rescue results. Those are already a
  // last-resort list of five, produced by this same engine method, and
  // re-ranking them by taste would make "closest courses to what you typed"
  // mean something else. They are ordered by the rescue pass and read from
  // `outcome.rescueHits` below, untouched. The preference hits are kept in
  // their OWN map for exactly the same reason — merging them into `hitByCode`
  // would let a preference hit answer a question about a query match.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mirrors the memo above — `index` and `searchConfig` are settled before first paint, and `builtIndex` is what re-runs this once the idle build lands. `list` is carried because the index is memoised on it.
  const preference = useMemo(() => {
    if (!index || !preferenceQuery) return NO_PREFERENCE;
    const pass = index.searchRescue(preferenceQuery, { config: searchConfig });
    if (!pass || pass.hits.length === 0) return NO_PREFERENCE;
    return {
      scores: normalizedPreferenceScores(pass.hits),
      hitByCode: indexHitsByCode(pass.hits, new Map()),
    };
  }, [list, preferenceQuery, builtIndex]);

  const preferenceActive = preference.scores.size > 0;

  // ── The cheap step, every render ──────────────────────────────────────
  // §6.4: the existing filter predicate runs first and is untouched; the
  // ranked code list is intersected with what it produced, in RANK order.
  // matchCount is measured against the whole catalogue and is therefore
  // independent of the filters — that independence is the entire point of
  // §9's match_count.
  const candidates = filtered ?? list;

  // The blend, applied to whichever ordering exists.
  //
  // Both branches are LENGTH-PRESERVING by construction (preference.js) — the
  // preference pass can only permute, and `results.length` is therefore
  // identical with the profile on and off. That is not a nicety: it is what
  // keeps a filter bubble out of a document that has to satisfy a study
  // regulation.
  //
  // Memoised on the candidate list's identity, which is stable: the caller's
  // `filt` is itself a useMemo. So an empty box re-sorts when the filters or
  // the profile change and not otherwise.
  const orderedHits = useMemo(
    () => (preferenceActive ? orderHitsByPreference(outcome.hits, preference.scores) : outcome.hits),
    [outcome.hits, preference.scores, preferenceActive]
  );
  const orderedCandidates = useMemo(
    () => (preferenceActive ? orderCoursesByPreference(candidates, preference.scores) : candidates),
    [candidates, preference.scores, preferenceActive]
  );

  // Rescue results are intersected too, and capped AFTER the intersection
  // (pipeline.js) — a course the active filters exclude has no business
  // appearing under "Closest courses:".
  const { results, rescueResults, verdict } = visibleResults(outcome, orderedHits, candidates, orderedCandidates);
  const matchCount = outcome.matchCount;
  // Memoised on the outcome, so the facet-count memo downstream only re-runs
  // when the query result actually changed.
  const matched = useMemo(() => matchedCourses(outcome, list), [outcome, list]);

  const hitByCode = outcome.hitByCode;
  // Not memoised on purpose: it closes over `hitByCode`, which changes only
  // when the memo above re-runs, and it is called once per rendered card
  // during that same render — a useCallback would buy nothing and add a
  // dependency to keep correct.
  //
  // The preference map is a FALLBACK, consulted only when the query produced
  // no hit for this course. With a query active every rendered course came out
  // of `hits`, so it always has a query hit and the fallback never fires —
  // "why this matched" keeps meaning "why it matched what you typed". With an
  // empty box nothing has a query hit, so the line explains the preference
  // ranking instead, through the same MatchWhy component and the same
  // `matchSnippet` contract. That is also why the two maps stay separate: one
  // merged map would let a preference hit answer a query's question.
  const snippetFor = (course) => {
    const code = course?.code;
    if (!code) return null;
    const hit = hitByCode.get(code) ?? preference.hitByCode.get(code);
    return hit ? matchSnippet(course, hit) : null;
  };

  return {
    results,
    matchCount,
    verdict,
    rescueResults,
    ready,
    mode: outcome.mode,
    preferenceActive,
    matchedCourses: matched,
    snippetFor,
  };
}
