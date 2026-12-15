// Level-0 preference ranking for Browse Electives (GitHub issue #124 W7).
//
// The student already told us what they want — the career goal, the role's
// skills, the free-text detail and the skills box they filled in on "About
// You". Until now that text was read once by the AI suggestion call and then
// thrown away; Browse never saw it. This module turns it into a second ranking
// signal over the SAME BM25 index the search box already built in the browser.
// No model call, no network, no server.
//
// THREE RULES, none of them negotiable:
//
//   1. IT RE-ORDERS. IT NEVER FILTERS. Every function here that takes a list
//      returns a list of the SAME LENGTH holding the SAME members. A degree
//      plan has to satisfy a regulation, not a taste, and a course hidden
//      because a student once wrote "propulsion" in a text box is a compliance
//      problem wearing a personalisation badge. The length invariant is
//      asserted directly in preference.test.js.
//
//   2. TOKENIZATION GOES THROUGH src/lib/lexicon.js AND NOWHERE ELSE. That is
//      the vocabulary the index is BUILT with (engine.js passes the same
//      `tokenize` to minisearch's constructor), so it is the only tokenizer
//      whose output can match a term the index actually holds. There is a
//      second, plausible-looking function in this codebase —
//      `tokenizeInterests` in src/lib/validation.js — which is already
//      exported for client use and is the WRONG one: no stopword list, no
//      acronym map, no suffix fold, and it deletes digits outright
//      (`replace(/[^a-z\s-]/g, " ")`). Terms built with it score near zero
//      against this index and the whole feature silently does nothing.
//      "vehicles" must come out as "vehicl"; "uav" must expand. Both are
//      asserted in the tests, against `tokenize` itself rather than against a
//      hardcoded expectation, so the two can never drift.
//
//   3. IT IS PURE. No React, no DOM, no minisearch import, no tenant config
//      read. The hook hands the hits in; this module only decides an order.

import { tokenize } from "../lexicon.js";

// The blend the ranked list is sorted by:
//
//     final = 0.7 * queryScore + 0.3 * preferenceScore
//
// Both inputs are normalised to 0..1 by their own maximum before they get
// here (see normalizedPreferenceScores and orderHitsByPreference). That
// normalisation is what makes the two weights mean anything at all: a raw
// BM25 score has no fixed scale — it grows with the number of query terms and
// with field boosts — so weighting two un-normalised scores 0.7/0.3 would in
// practice weight them "whichever query happened to be longer".
//
// With an empty search box the query score is 1 for every course, so
// `final` is monotonic in the preference score alone and the ordering IS the
// preference ordering. That is the case this whole work package exists for.
export const PREFERENCE_BLEND = Object.freeze({ query: 0.7, preference: 0.3 });

// How many terms the profile may contribute. Two reasons for a cap, and the
// UI one is the binding one: the terms are rendered as individually
// switch-off-able chips at a 44px touch target (DESIGN.md), so at 390px a
// dozen already costs three wrapped rows. Sixty would not be a control, it
// would be wallpaper. The query-cost reason is secondary — the preference pass
// is one OR query over this many terms, run once per profile change rather
// than once per render.
//
// The ORDER the caller assembles the profile in therefore decides what
// survives the cap. src/App.jsx puts what the student typed (career goal,
// detail, skills box) ahead of what we derived for them (the role's skill
// list), so truncation drops the derived tail first.
export const MAX_PREFERENCE_TERMS = 12;

// A bare number carries no topic. "178" out of "DO-178" and "25" out of
// "Part 25" would otherwise be OR-ed into the preference query and pull in
// whatever prose happens to mention that figure. Mixed tokens ("co2", "3d",
// "a320") are NOT dropped — those are real domain vocabulary.
const NUMERIC_ONLY = /^\d+$/;

const EMPTY_TERMS = Object.freeze([]);
const EMPTY_SCORES = new Map();

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The student's preference profile text -> the terms to rank by.
 *
 * @param {string} text the profile as ONE newline-separated string. The
 *   newlines are load-bearing: each line is tokenized SEPARATELY, because
 *   lexicon.tokenize()'s phrase->acronym step reads a window of ADJACENT
 *   tokens ("computer vision" -> "cv"), and a phrase must not be allowed to
 *   form across two unrelated fields — a career goal ending in "computer" and
 *   a skills box starting with "vision" did not mean "cv".
 * @returns {string[]} deduped, in source order, capped at MAX_PREFERENCE_TERMS.
 *   These are lexicon terms, not words: already lowercased, stopword-filtered,
 *   suffix-folded, spelling-canonicalised and acronym-expanded — i.e. exactly
 *   the strings the index holds.
 */
export function preferenceTerms(text) {
  if (typeof text !== "string" || !text.trim()) return EMPTY_TERMS;
  const out = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n+/)) {
    if (!line.trim()) continue;
    for (const term of tokenize(line)) {
      if (!term || NUMERIC_ONLY.test(term) || seen.has(term)) continue;
      seen.add(term);
      out.push(term);
      if (out.length >= MAX_PREFERENCE_TERMS) return out;
    }
  }
  return out;
}

/**
 * The terms the student left switched on -> the query string handed to the
 * engine's OR pass.
 *
 * A plain space join is safe and round-trips: lexicon.tokenize() splits on
 * `[^a-z0-9]+`, and every term it EMITS is `[a-z0-9]+` by construction, so a
 * space can never sit inside a term and re-tokenizing this string yields at
 * least these same terms back. `preference.test.js` asserts that round trip
 * rather than trusting it.
 *
 * KNOWN, BOUNDED IMPRECISION — do not "fix" it by hand-rolling a tokenizer.
 * These terms are already acronym-expanded, and the engine tokenizes the query
 * string again on the way in, so a term in an acronym relationship gets its
 * expansion appended a second time ("ml" is already accompanied by "machine"
 * and "learning" here, and the engine re-derives both). The effect is that
 * acronym-bearing vocabulary carries roughly double weight INSIDE the
 * preference signal, which is itself 0.3 of the blend and is a heuristic to
 * begin with. It cannot change which courses are shown — only their order.
 * Suppressing it would mean either editing src/lib/search/engine.js to accept
 * a pre-tokenized query spec, or building a second tokenizer here, which is
 * the exact mistake rule 2 above exists to prevent.
 *
 * @param {string[]} terms
 * @returns {string} "" when there is nothing to rank by, which is the caller's
 *   signal that the whole preference pass is off.
 */
export function preferenceQuery(terms) {
  if (!Array.isArray(terms) || terms.length === 0) return "";
  return terms.filter((term) => typeof term === "string" && term).join(" ");
}

/**
 * Engine hits from the preference pass -> Map<code, 0..1>.
 *
 * Normalised by the maximum score across the WHOLE catalogue rather than
 * across the rendered page, so a course's preference score does not change
 * when a filter is clicked. Filters and preference stay independent, which is
 * what lets the no-filtering invariant be checked by counting.
 *
 * @param {Array<{code: string, score: number}>} hits
 * @returns {Map<string, number>} empty when there is no usable signal — the
 *   caller reads `size === 0` as "leave the order alone".
 */
export function normalizedPreferenceScores(hits) {
  const out = new Map();
  const list = Array.isArray(hits) ? hits : [];
  let max = 0;
  for (const hit of list) {
    const score = finite(hit?.score);
    if (score > max) max = score;
  }
  if (!(max > 0)) return out;
  for (const hit of list) {
    const code = hit?.code;
    if (typeof code !== "string" || !code || out.has(code)) continue;
    out.set(code, finite(hit.score) / max);
  }
  return out;
}

/**
 * The blend itself. Both arguments are expected on a 0..1 scale.
 * @param {number} queryScore 1 when the search box is empty (spec).
 * @param {number} preferenceScore 0 for a course the profile never matched.
 */
export function blendScore(queryScore, preferenceScore) {
  return PREFERENCE_BLEND.query * finite(queryScore) + PREFERENCE_BLEND.preference * finite(preferenceScore);
}

// [{score}] -> the largest finite score, or 0.
function maxScore(list) {
  let max = 0;
  for (const item of list) {
    const score = finite(item?.score);
    if (score > max) max = score;
  }
  return max;
}

/**
 * Re-order a ranked hit list by the blend. Used when the student HAS typed a
 * query: the hit list decides membership (it already did), preference decides
 * the order within it.
 *
 * Returns a list of the same length holding the same hits. Returns the input
 * ARRAY ITSELF when there is nothing to do, so the caller's identity-based
 * memos keep hitting.
 *
 * PINNED HITS KEEP THE FRONT. engine.js §6.1 pins the course whose code the
 * student typed verbatim, regardless of score. A module code is an identity,
 * not a taste, and no preference profile may push it down the list.
 *
 * @param {Array} hits engine hits, already in score order.
 * @param {Map<string, number>} preferenceScores from normalizedPreferenceScores.
 */
export function orderHitsByPreference(hits, preferenceScores) {
  const list = Array.isArray(hits) ? hits : EMPTY_TERMS;
  const scores = preferenceScores instanceof Map ? preferenceScores : EMPTY_SCORES;
  if (list.length < 2 || scores.size === 0) return list;

  const pinned = [];
  const rest = [];
  for (const hit of list) {
    if (hit?.pinned === true) pinned.push(hit);
    else rest.push(hit);
  }

  // Normalised against the hits of THIS query only — the query score is a
  // "how well does this rank among what you asked for" number, not an
  // absolute one.
  const max = maxScore(rest);
  const decorated = rest.map((hit, at) => ({
    hit,
    at,
    blended: blendScore(max > 0 ? finite(hit?.score) / max : 0, scores.get(hit?.code) ?? 0),
  }));
  // Explicit tie-break on the original position rather than relying on sort
  // stability alone: two courses with identical blends must come out in the
  // engine's order, every time, on every engine.
  decorated.sort((a, b) => b.blended - a.blended || a.at - b.at);

  return [...pinned, ...decorated.map((entry) => entry.hit)];
}

/**
 * Re-order a plain course list by preference. Used when the search box is
 * EMPTY, where there are no hits to re-order and the list is whatever the
 * filters produced, in catalogue order.
 *
 * Per the spec the query score is 1 for every course here, so the blend is
 * monotonic in the preference score and this is a stable sort by that score:
 * courses the profile matched rise, in profile-relevance order; every course
 * the profile never matched keeps its exact catalogue position relative to the
 * other non-matches.
 *
 * Returns the input ARRAY ITSELF when there is no preference signal. That
 * identity pass-through is the "turning For me off restores byte-identical
 * catalogue order" guarantee, and it is why this is a separate function rather
 * than an unconditional sort.
 *
 * @param {Array} courses the post-filter candidate list, in catalogue order.
 * @param {Map<string, number>} preferenceScores from normalizedPreferenceScores.
 */
export function orderCoursesByPreference(courses, preferenceScores) {
  const list = Array.isArray(courses) ? courses : EMPTY_TERMS;
  const scores = preferenceScores instanceof Map ? preferenceScores : EMPTY_SCORES;
  if (list.length < 2 || scores.size === 0) return list;

  const decorated = list.map((course, at) => ({
    course,
    at,
    blended: blendScore(1, scores.get(course?.code) ?? 0),
  }));
  decorated.sort((a, b) => b.blended - a.blended || a.at - b.at);
  return decorated.map((entry) => entry.course);
}
