// The hook-free half of useCourseSearch (docs/studyguide/07 §5 S2): query ->
// ranked outcome -> what the student sees. src/hooks/useCourseSearch.js and
// scripts/eval-search.mjs both call these functions, so the golden-set eval
// measures the exact code path Browse renders rather than a re-implementation
// of it.
//
// Two invariants from the hook's header carry over unchanged:
//   - SYNCHRONOUS. Nothing here awaits. A handle whose index is still building
//     returns null from its search methods, and null is the legacy-fallback
//     signal (the substring scan below), never an error.
//   - match_count IS PRE-FILTER. `matchCount` counts the query's hits resolved
//     against the whole catalogue, before any Browse filter; a zero
//     `result_count` with a non-zero `match_count` is a filter event, and
//     src/lib/browseSearch.js drops the raw query string on exactly that.
//
// No React, no minisearch import (engine.js owns that), no tenant branch.

import { getIndex } from "./engine.js";
import { resolveSearchConfig } from "./fields.js";
import { emptyStateVerdict, rankFiltered } from "./rank.js";

// §7 row 1: "No exact match. Closest courses:" shows at most this many.
// Deliberately not exported — a component that could read it would sooner or
// later start re-slicing the list itself.
const RESCUE_LIMIT = 5;

// Shared immutables, so a render that produces nothing produces the SAME
// nothing — a fresh [] every render would make every consumer's memo miss.
const EMPTY_LIST = Object.freeze([]);
const EMPTY_HITS = Object.freeze([]);
export const NO_HITS_BY_CODE = new Map();

// The pre-extraction BrowseElectives.jsx:146-152 substring test, verbatim in
// behaviour: case-insensitive over name, code and tags, nothing else. The
// `|| ""` guards only stop a malformed fixture from throwing during render.
//
// Emitted as HIT-SHAPED objects so the legacy path and the ranked path share
// one intersection step. They carry no `match` metadata, which is right: the
// "why this matched" line needs the index's per-field term data.
function legacyHits(courses, query) {
  const needle = String(query ?? "").toLowerCase();
  const out = [];
  for (const course of courses) {
    if (!course) continue;
    const name = typeof course.name === "string" ? course.name : "";
    const code = typeof course.code === "string" ? course.code : "";
    const tags = Array.isArray(course.tags) ? course.tags : [];
    if (
      name.toLowerCase().indexOf(needle) >= 0 ||
      code.toLowerCase().indexOf(needle) >= 0 ||
      tags.some((tag) => String(tag).toLowerCase().indexOf(needle) >= 0)
    ) {
      out.push({ code: course.code });
    }
  }
  return out;
}

export function indexHitsByCode(hits, into) {
  for (const hit of hits) {
    if (hit?.code && !into.has(hit.code)) into.set(hit.code, hit);
  }
  return into;
}

/**
 * The expensive step: one ranked query (plus the §7 rescue pass when the
 * ranked query matched nothing). Returns the pre-filter outcome.
 *
 * @param {object|null} index a getIndex() handle, or null when the tenant has
 *   ranked search off
 * @param {Array} list the whole catalogue array
 * @param {string} query the raw search box value
 * @param {object} searchConfig resolveSearchConfig() output
 * @returns {{mode: string, hasQuery: boolean, hits: Array, rescueHits: Array,
 *   hitByCode: Map, matchCount: number}}
 */
export function searchOutcome(index, list, query, searchConfig) {
  // An empty box is not a search: catalogue order, byte-identical to the
  // pre-search Browse (§6.4).
  if (!query) {
    return {
      mode: "legacy",
      hasQuery: false,
      hits: EMPTY_HITS,
      rescueHits: EMPTY_HITS,
      hitByCode: NO_HITS_BY_CODE,
      matchCount: list.length,
    };
  }

  const strict = index ? index.searchStrict(query, { config: searchConfig }) : null;
  if (!strict) {
    // Not ready, or the tenant has ranked search off. Same code, both paths.
    const hits = legacyHits(list, query);
    return {
      mode: "legacy",
      hasQuery: true,
      hits,
      rescueHits: EMPTY_HITS,
      hitByCode: NO_HITS_BY_CODE,
      matchCount: hits.length,
    };
  }

  const hitByCode = indexHitsByCode(strict.hits, new Map());
  if (strict.hits.length > 0) {
    return {
      // "strict", or "relaxed" when the engine had to drop a word group to
      // find enough courses (engine.js relax(), 07 §5 S1.3).
      mode: strict.mode,
      hasQuery: true,
      hits: strict.hits,
      rescueHits: EMPTY_HITS,
      hitByCode,
      // Pre-filter, and resolved against the catalogue rather than taken
      // from hits.length: a hit whose code is not in `list` is not a course
      // the student could have been shown, so it must not inflate the count
      // §9 reads as "the search DID match something".
      matchCount: rankFiltered(strict.hits, list).length,
    };
  }

  // §7 row 1: nothing in the catalogue matched, so relax to OR + fuzzy 0.3
  // and offer the closest courses instead of an empty list.
  const rescue = index.searchRescue(query, { config: searchConfig });
  const rescueHits = rescue ? rescue.hits : EMPTY_HITS;
  indexHitsByCode(rescueHits, hitByCode);
  return {
    mode: rescueHits.length > 0 ? "rescue" : "strict",
    hasQuery: true,
    hits: EMPTY_HITS,
    rescueHits,
    hitByCode,
    matchCount: 0,
  };
}

/**
 * The cheap step, every render: the filter predicate already ran and produced
 * `candidates`; the ranked list is intersected with it in RANK order (§6.4).
 *
 * @param {object} outcome searchOutcome() output
 * @param {Array} orderedHits outcome.hits, possibly permuted by the
 *   preference pass (length-preserving)
 * @param {Array} candidates the post-filter course array
 * @param {Array} orderedCandidates candidates in the order to show for an
 *   empty box
 */
export function visibleResults(outcome, orderedHits, candidates, orderedCandidates) {
  const results = outcome.hasQuery ? rankFiltered(orderedHits, candidates) : orderedCandidates;
  // Capped AFTER the intersection, so the student is offered five courses
  // they can actually see rather than five of which the filters hide three.
  const rescueResults =
    outcome.rescueHits.length > 0 ? rankFiltered(outcome.rescueHits, candidates).slice(0, RESCUE_LIMIT) : EMPTY_LIST;
  const { verdict } = emptyStateVerdict({
    hasQuery: outcome.hasQuery,
    matchCount: outcome.matchCount,
    filteredCount: results.length,
    rescueCount: rescueResults.length,
  });
  return { results, rescueResults, verdict };
}

/**
 * The courses the query matched, BEFORE any filter, in rank order — what the
 * facet pills count over while a query is in the box (07 §5 S1.8), so "Q1 (4)"
 * means four of the courses this search found, not four in the catalogue.
 *
 * Null when there is nothing query-specific to count: an empty box, or a
 * query that matched nothing (the §7 rescue list is a capped last resort, and
 * counting pills over it would hide most facet groups) — the caller then keeps
 * its catalogue-wide counts. Same pre-filter population as `matchCount`.
 */
export function matchedCourses(outcome, list) {
  if (!outcome.hasQuery || outcome.hits.length === 0) return null;
  return rankFiltered(outcome.hits, list);
}

/**
 * The whole Browse search for one query, hook-free: config resolution, the
 * ranked query, the filter intersection and the rescue cap. No preference
 * pass (that is a separate, profile-keyed re-ordering the hook owns).
 *
 * The index is memoised on the `courses` array identity (engine.js), so the
 * caller must await `getIndex(courses).whenReady()` once before the first
 * call if it wants ranked rather than legacy results.
 *
 * @param {Array} courses the whole catalogue array
 * @param {string} query the raw search box value
 * @param {object} [config] the tenant's `rulesConfig.search` block, plus an
 *   optional `filtered` post-filter candidate array
 */
export function searchPipeline(courses, query, config) {
  const list = Array.isArray(courses) ? courses : EMPTY_LIST;
  const searchConfig = resolveSearchConfig(config);
  const index = searchConfig.enabled ? getIndex(list) : null;
  const outcome = searchOutcome(index, list, query, searchConfig);
  const candidates = Array.isArray(config?.filtered) ? config.filtered : list;
  const { results, rescueResults, verdict } = visibleResults(outcome, outcome.hits, candidates, candidates);
  return {
    mode: outcome.mode,
    results,
    rescueResults,
    matchCount: outcome.matchCount,
    verdict,
    hitByCode: outcome.hitByCode,
  };
}
