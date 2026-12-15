// Server-side lexical retrieval for AI suggestion prompts (improvement plan
// items 2.2/2.3 — see docs/../.claude/plans). Replaces "dump the whole
// catalogue into the prompt" with a BM25-lite weighted term-overlap ranking,
// so assembleContext.js can narrow the "Available electives" listing (and
// api/_lib/agentTools.js's search_courses tool) to the courses most likely to
// matter for this specific student, instead of every elective the tenant offers.
//
// Course shape assumed (subset used): { code, name, tags, desc } — the
// catalogue row shape; a legacy `description` is read when `desc` is absent.
// Everything here is pure/in-memory — no DB, no async.
//
// The tokenizer itself no longer lives here: stopwords, acronym expansion,
// UK/US spelling normalization and suffix folding moved verbatim to
// src/lib/lexicon.js (docs/course-search-plan.md §3), so the client-side course
// search and this server-side retrieval share one vocabulary — the same word
// has to mean the same thing on both surfaces. What stayed is the *scorer*:
// field weights, the length normalizer, the accept-rate boost, the
// dismissed-course penalty and the cold-start fallback, all of which are tuned
// for ranking courses against interest keywords specifically.

import { tokenize } from "../../src/lib/lexicon.js";

// Re-exported because callers (and api/_lib/courseRetrieval.test.js) have
// always imported tokenize from this module: the implementation moved, the
// path they import it from did not have to.
export { tokenize };

// Accept-rate boost bounds (hard constraint from the improvement plan: the
// community signal must nudge ranking, never dominate over lexical relevance).
const BOOST_MIN = 0.85;
const BOOST_MAX = 1.15;
const BOOST_RANGE = BOOST_MAX - BOOST_MIN;
const MIN_SAMPLE_SIZE = 5;

// H5 (per-student reject signal) — a course this specific student explicitly
// dismissed is deprioritised, not deleted from the pool outright: a hard
// exclude here would let a handful of dismissals silently shrink an
// already-narrow catalogue's candidate pool for every future request. See
// excludeDismissedIfNarrow below for the (separate, opt-in) hard-exclude step
// callers apply just before their own top-K cut.
const DISMISSED_PENALTY = 0.5;

// Hard-exclude dismissed codes from the final top-K cut only when they're a
// small slice of the candidate pool — otherwise leave them in (already
// penalized via DISMISSED_PENALTY above), so a student who has dismissed a
// large fraction of a small catalogue still gets a full set of suggestions.
const DISMISSED_HARD_EXCLUDE_MAX_RATIO = 0.2;

function toCodeSet(codes) {
  if (codes instanceof Set) return codes;
  return new Set(Array.isArray(codes) ? codes : []);
}

// H1 (cold-start retrieval fallback) — when every candidate's raw lexical
// score is 0 (no ambitions/skills/request text, or none of it overlaps
// anything in the pool), the multiplicative boost below (`score *= boost`)
// can never lift a course out of the tie: 0 * boost is still 0 for every
// boost value. That silently discards the one signal that WOULD help a
// brand-new student — community accept-rate — exactly when it's the only
// thing available, and the result is arbitrary catalogue order. Ranks
// courses with a reliable accept-rate sample first (by rate, descending),
// then everything else in the caller's original order — implemented as an
// explicit branch (see coldStartRank below) rather than folding it into the
// multiplicative formula, which is clearer and can't accidentally leak into
// the normal (some-signal) ranking path.
function coldStartRank(scored, aiCourseStats) {
  const withSample = [];
  const withoutSample = [];
  for (const item of scored) {
    const stats = aiCourseStats?.[item.course.code];
    if (stats && stats.sampleSize >= MIN_SAMPLE_SIZE && Number.isFinite(stats.acceptanceRate)) {
      withSample.push(item);
    } else {
      withoutSample.push(item);
    }
  }
  // Array#sort is stable (ES2019+): ties (equal acceptanceRate) keep the
  // caller's original relative order within this sub-group.
  withSample.sort((a, b) => aiCourseStats[b.course.code].acceptanceRate - aiCourseStats[a.course.code].acceptanceRate);
  // withoutSample was built by iterating `scored` in order, so it already
  // preserves the caller's original order.
  return [...withSample, ...withoutSample];
}

/**
 * Score every course's relevance to `queryText`. Weighted term overlap
 * (tag hit > name hit > description-only hit) with a log length-normalizer
 * (BM25-lite — penalizes long, padded course text winning purely on bulk
 * rather than genuine overlap), then an optional small accept-rate boost.
 *
 * Cold-start fallback (H1): when `queryText` has no usable terms, OR every
 * candidate's raw lexical score is 0 (no overlap anywhere in the pool), the
 * boost above can't do anything — see coldStartRank's doc comment. In that
 * case the whole pool is instead ranked by accept-rate (courses with a
 * reliable sample first, by rate descending), falling back to the caller's
 * original order for the rest.
 *
 * @param {Array<object>} courses
 * @param {string} queryText  free text (ambitions/skills/interests/refine request)
 * @param {object} [opts]
 * @param {Record<string, {acceptanceRate:number, sampleSize:number}>} [opts.aiCourseStats]
 *   per-code community acceptance stats (see api/_lib/affinity.js's
 *   getCourseAcceptanceRates). Only applied when sampleSize >= 5.
 * @param {string[]|Set<string>} [opts.dismissedCodes]  H5 — codes this
 *   student explicitly dismissed (server-side ai_dismissed_courses, merged
 *   with any client-supplied excludeCodes by the caller). Each match's score
 *   is multiplied by DISMISSED_PENALTY; see excludeDismissedIfNarrow for the
 *   separate hard-exclude step.
 * @returns {Array<{course: object, score: number}>} sorted by score, descending
 *   (or by accept-rate, in the cold-start case)
 */
export function scoreCoursesForContext(courses, queryText, opts = {}) {
  const { aiCourseStats = {} } = opts;
  const dismissedSet = toCodeSet(opts.dismissedCodes);
  const queryTerms = new Set(tokenize(queryText));

  let hasAnyPositiveRaw = false;
  const scored = (courses || []).map((course) => {
    const tagTokens = tokenize((course.tags || []).join(" "));
    const nameTokens = tokenize(course.name);
    // Catalogue rows carry `desc` (api/_lib/tenantCatalogueCache.js, and the
    // client's catalogue). This read `course.description`, which no catalogue
    // has, so description terms never scored (studyguide 07 §2.4, S1.7).
    // `description` is still honoured for any caller that passes it.
    const descTokens = tokenize(course.desc ?? course.description);
    const tagSet = new Set(tagTokens);
    const nameSet = new Set(nameTokens);
    const descSet = new Set(descTokens);

    let raw = 0;
    for (const term of queryTerms) {
      if (tagSet.has(term)) raw += 3;
      else if (nameSet.has(term)) raw += 2;
      else if (descSet.has(term)) raw += 1;
    }
    if (raw > 0) hasAnyPositiveRaw = true;

    const docLen = tagTokens.length + nameTokens.length + descTokens.length;
    let score = raw / (1 + Math.log(1 + docLen));

    const stats = aiCourseStats?.[course.code];
    if (stats && stats.sampleSize >= MIN_SAMPLE_SIZE && Number.isFinite(stats.acceptanceRate)) {
      const clamped = Math.max(0, Math.min(100, stats.acceptanceRate));
      const boost = BOOST_MIN + (clamped / 100) * BOOST_RANGE;
      score *= boost;
    }

    if (dismissedSet.has(course.code)) score *= DISMISSED_PENALTY;

    return { course, score };
  });

  if (scored.length > 0 && (queryTerms.size === 0 || !hasAnyPositiveRaw)) {
    return coldStartRank(scored, aiCourseStats);
  }

  // Array#sort is stable (ES2019+): ties keep the caller's original order,
  // so a zero-signal query (no overlap anywhere) degrades to "first N in
  // catalogue order" rather than an arbitrary shuffle.
  return scored.sort((a, b) => b.score - a.score);
}

/**
 * H5 — hard-exclude step applied by callers just before their own top-K
 * slice (api/_lib/assembleContext.js's buildSuggestionPrompt,
 * api/_lib/agentTools.js's search_courses), never inside
 * scoreCoursesForContext itself: the penalty above already deprioritises a
 * dismissed course, and only removing it outright once it's a *small* slice
 * of the candidate pool avoids self-starving an already-narrow catalogue
 * when a student has dismissed a large fraction of it.
 *
 * @param {Array<{course: object, score: number}>} scored  scoreCoursesForContext's output
 * @param {string[]|Set<string>} dismissedCodes
 * @param {number} poolSize  size of the candidate pool being ranked (before
 *   any top-K cut) — the denominator for the "<20% of the pool" ratio check.
 * @returns {Array<{course: object, score: number}>}
 */
export function excludeDismissedIfNarrow(scored, dismissedCodes, poolSize) {
  const dismissedSet = toCodeSet(dismissedCodes);
  if (dismissedSet.size === 0) return scored;
  if (poolSize > 0 && dismissedSet.size / poolSize >= DISMISSED_HARD_EXCLUDE_MAX_RATIO) return scored;
  return scored.filter((r) => !dismissedSet.has(r.course.code));
}
