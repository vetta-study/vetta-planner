// Pure hit-ranking, empty-state, and match-snippet helpers
// (docs/course-search-plan.md §6.4, §7, §8).
//
// HIT CONTRACT — this is the only place in the codebase that documents it.
// `src/lib/search/engine.js` (written separately, NOT imported here) returns
// an array of hits shaped roughly:
//
//   {
//     code: string,           // the course code this hit resolves to
//     score: number,          // ranking score, highest first
//     match?: {                // OPTIONAL — a hit may carry no match metadata
//       [term: string]: string[]   // field names that this term hit, e.g.
//                                  // "desc" (English) or "desc_de" (German) —
//                                  // see src/lib/search/fields.js for the
//                                  // `<field>_<locale>` naming convention.
//     },
//   }
//
// Every function below tolerates a missing/empty/malformed `match` (a hit
// with no match metadata simply never produces a snippet) and works on plain
// fixture objects — nothing here imports engine.js, minisearch, or any
// mutable tenant-config singleton. That is what lets this module be unit
// tested without building a real index. The one import is the pure shared
// lexicon, so a snippet normalises words exactly the way the index did.

import { tokenize } from "../lexicon.js";

// ---------------------------------------------------------------------------
// §6.4 — rank/filter interaction
// ---------------------------------------------------------------------------

// The existing Browse filter predicate (BrowseElectives.jsx) runs FIRST and
// produces `filteredCourses`. This function intersects the ranked hit list
// with that filtered set, in RANK order — never re-sorting, never falling
// back to catalogue order. A course the filters excluded is dropped; a
// course the query never matched is never in `hits` to begin with. Either
// way, every existing filter keeps its exact meaning (§6.4: "untouched").
export function rankFiltered(hits, filteredCourses) {
  const hitList = Array.isArray(hits) ? hits : [];
  const candidates = Array.isArray(filteredCourses) ? filteredCourses : [];
  if (hitList.length === 0 || candidates.length === 0) return [];

  // Index the filtered set by code once, rather than an O(n) scan per hit —
  // 568 courses times up to 568 hits is small either way, but there is no
  // reason to pay the quadratic cost.
  const byCode = new Map();
  for (const course of candidates) {
    const code = course?.code;
    if (code && !byCode.has(code)) byCode.set(code, course);
  }

  const out = [];
  const emitted = new Set();
  for (const hit of hitList) {
    const code = hit?.code;
    if (!code || emitted.has(code)) continue; // dedupe defensively; a hit list should already be unique
    const course = byCode.get(code);
    if (!course) continue; // filtered out — never resurfaces later in the list
    out.push(course);
    emitted.add(code);
  }
  return out;
}

// ---------------------------------------------------------------------------
// §7 — empty states
// ---------------------------------------------------------------------------

// Enum keys only — never user-facing English. The component is responsible
// for the t() call; this module only decides WHICH of §7's outcomes applies.
export const EMPTY_STATE_VERDICT = Object.freeze({
  // Not actually an empty state — included so a caller can invoke this
  // unconditionally (whenever the rendered list is empty) without a special
  // "do I even need to ask" branch of its own.
  HAS_RESULTS: "has_results",
  // §7 row 1a: a query, nothing in the catalogue, and the relaxed pass found
  // up to 5 closest courses.
  RESCUE_RESULTS: "rescue_results",
  // §7 row "relaxed pass also empty": a query, nothing in the catalogue, and
  // the relaxed pass found nothing either. Renders today's plain message.
  RESCUE_EMPTY: "rescue_empty",
  // §7 row 2 — the valuable one: the query matched real courses, but the
  // active filters excluded every one of them.
  FILTERED_OUT: "filtered_out",
  // §7 row 3: no query at all, filters exclude everything. Renders today's
  // plain message (same rendered copy as RESCUE_EMPTY, but a distinct
  // outcome so the caller can tell "no query typed" from "query found
  // nothing" if it ever wants to).
  NO_QUERY_FILTERED: "no_query_filtered",
});

// { hasQuery, matchCount, filteredCount, rescueCount } -> verdict.
//
// matchCount = pre-filter hit count (how many courses the query matched in
// the whole catalogue, before the active filters ran).
// filteredCount = the count actually rendered, after filters + rank
// intersection (rankFiltered's output length).
// rescueCount = how many results the §7 relaxed/rescue pass found, only
// meaningful when matchCount is 0.
//
// Order matters: a non-empty rendered list always wins first (defensive),
// then "was there even a query" (rows 2/3 only differ once a query exists),
// then "did the query match anything at all" (row 2 vs the rescue rows).
export function emptyStateVerdict(input) {
  const i = input || {};
  const hasQuery = i.hasQuery === true;
  const matchCount = Number.isFinite(i.matchCount) ? i.matchCount : 0;
  const filteredCount = Number.isFinite(i.filteredCount) ? i.filteredCount : 0;
  const rescueCount = Number.isFinite(i.rescueCount) ? i.rescueCount : 0;

  if (filteredCount > 0) {
    return { verdict: EMPTY_STATE_VERDICT.HAS_RESULTS };
  }
  if (!hasQuery) {
    return { verdict: EMPTY_STATE_VERDICT.NO_QUERY_FILTERED };
  }
  if (matchCount > 0) {
    // The one worth building: today this is indistinguishable from "this
    // course does not exist". The UI needs the count to say "N courses
    // match" and point at Reset.
    return { verdict: EMPTY_STATE_VERDICT.FILTERED_OUT, matchCount };
  }
  if (rescueCount > 0) {
    return { verdict: EMPTY_STATE_VERDICT.RESCUE_RESULTS, rescueCount };
  }
  return { verdict: EMPTY_STATE_VERDICT.RESCUE_EMPTY };
}

// ---------------------------------------------------------------------------
// §8 — match explanation (feature J)
// ---------------------------------------------------------------------------

// Priority order for the snippet's source field. `name` (title) and `code`
// are deliberately absent: a title or code match is self-evident and would
// be noise on most results, so omitting them here is what makes
// matchSnippet return null for a title-only/code-only match — no separate
// "is this the title" branch is needed.
const SNIPPET_FIELD_PRIORITY = ["desc", "assessment", "expectedKnowledge", "tags"];

// The ~90-character window's half-width on each side of the match.
const SNIPPET_WINDOW_CHARS = 90;

const ELLIPSIS = "…"; // the actual ellipsis character, not three dots

const WHITESPACE = /\s/;

// "<field>_<locale>" -> "<field>". Fields never contain an underscore of
// their own (see FIELD_MANIFEST in fields.js), so the first underscore is
// always the locale separator.
function baseFieldOf(fieldName) {
  const at = fieldName.indexOf("_");
  return at === -1 ? fieldName : fieldName.slice(0, at);
}

// hit.match ({term: [fieldNames]}) -> Map<baseField, Set<term>>, merging
// every language variant of a field into its base entry. A term that hit
// "desc" AND "desc_de" is recorded once under "desc" either way — this
// module never cares which language the index matched, only whether the
// DISPLAYED text also contains the term (checked later).
function termsByBaseField(match) {
  const map = new Map();
  if (!match || typeof match !== "object") return map;
  for (const [term, fields] of Object.entries(match)) {
    if (typeof term !== "string" || !term || !Array.isArray(fields)) continue;
    for (const fieldName of fields) {
      if (typeof fieldName !== "string" || !fieldName) continue;
      const base = baseFieldOf(fieldName);
      if (!map.has(base)) map.set(base, new Set());
      map.get(base).add(term);
    }
  }
  return map;
}

// Reads one field's text off the DISPLAYED course object — plain property
// reads only, so this module imports nothing and stays fixture-testable.
//
// api/courses.js returns assessment and expectedKnowledge on the row for every
// tenant, so on the live path this is complete. It was NOT complete on the old
// TU Delft offline fallback, which left C as the src/data/courses.js import
// whose objects carry neither field (both lived in the ASSESSMENTS/EK side
// maps). That fallback is gone (#125) and the side maps are retired
// (06-spec S-08): fields.js indexes these two fields straight off the row.
//
// The graceful degradation stays anyway, because a second path still reaches
// it: a cross-language match, where the index matched desc_de and the student
// is reading English. There the snippet degrades to a field label with no
// quote, which is correct. The alternative — importing courseHelpers — would
// drag theme.js and the mutable tenantFlags hydration singletons into a pure
// ranking module to fix label text. Still not worth it.
// Do not "fix" this by adding the import.
function readDisplayField(course, field) {
  if (!course) return "";
  if (field === "tags") {
    return Array.isArray(course.tags) ? course.tags.join(" ") : "";
  }
  const value = course[field];
  return typeof value === "string" ? value : "";
}

// A "word" character for boundary purposes: any Unicode letter or digit, or
// underscore. Used to tell a whole-word hit ("engineer" in "aerospace
// engineer roles") from a mid-word one ("engineer" inside "engineering") —
// a hit flanked by another word character on either side is mid-word and
// must not be reported. \p{L}/\p{N} (not a plain [a-z0-9] class) so this
// also does the right thing on German course text (e.g. "Größe").
const WORD_CHAR = /[\p{L}\p{N}_]/u;
function isWordChar(ch) {
  return typeof ch === "string" && ch !== "" && WORD_CHAR.test(ch);
}

// All case-insensitive, WHOLE-WORD occurrences of `term` in `text`, as
// [start, end) offsets into `text`. Plain toLowerCase + indexOf — never a
// RegExp built from user input, so a term containing regex-special
// characters (".", "*", "(", "+") is just a literal string to search for
// and cannot throw or mis-match. The only addition over a plain substring
// scan is the boundary check on each side of a candidate: a match flanked
// by a letter/digit/underscore is skipped rather than reported.
function findOccurrences(text, term) {
  const ranges = [];
  if (!text || !term) return ranges;
  const hay = text.toLowerCase();
  const needle = term.toLowerCase();
  let from = 0;
  while (from <= hay.length) {
    const at = hay.indexOf(needle, from);
    if (at === -1) break;
    const end = at + term.length;
    from = end;
    if (!isWordChar(hay[at - 1]) && !isWordChar(hay[end])) {
      ranges.push([at, end]);
    }
  }
  return ranges;
}

// ── Normalised-token matching (07 §5 S1.6) ─────────────────────────────────
// The index matches NORMALISED terms — "dynamic" for "dynamics", "analysi"
// for "analysis", "stromung" for "Strömung", "computational" for a text that
// only says "CFD" — and a literal search for those in the displayed text finds
// nothing, so about one hit in ten showed a bare field label where its quote
// should have been. So every word of the displayed text is also run through
// the same lexicon the index used (plain and German reading, expansions
// included) and a word whose normalised forms contain a matched term is
// reported as an occurrence, by its own character range.
const DISPLAY_WORD = /[\p{L}\p{N}]+/gu;
const GERMAN = Object.freeze({ lang: "de" });

// Display texts are stable per course and locale and a result list renders
// the same ~40 of them on every keystroke, so each text's form -> ranges map
// is memoised — in a small bounded cache, oldest first out, so it cannot grow
// with a session (a page of results fits; a 5,000-character description maps
// to a few hundred forms).
const WORD_FORMS_CACHE = new Map();
const WORD_FORMS_CACHE_SIZE = 64;

function rangesByForm(text) {
  const cached = WORD_FORMS_CACHE.get(text);
  if (cached) return cached;
  const byForm = new Map();
  for (const m of text.matchAll(DISPLAY_WORD)) {
    const range = [m.index, m.index + m[0].length];
    for (const form of new Set([...tokenize(m[0]), ...tokenize(m[0], GERMAN)])) {
      const ranges = byForm.get(form);
      if (ranges) ranges.push(range);
      else byForm.set(form, [range]);
    }
  }
  if (WORD_FORMS_CACHE.size >= WORD_FORMS_CACHE_SIZE) {
    WORD_FORMS_CACHE.delete(WORD_FORMS_CACHE.keys().next().value);
  }
  WORD_FORMS_CACHE.set(text, byForm);
  return byForm;
}

// Every occurrence of any term in `text`, as sorted, non-overlapping
// [start, end) offsets: the literal whole-word hits findOccurrences() has
// always reported, plus every word whose normalised forms contain a term.
function allOccurrences(text, terms) {
  const ranges = [];
  const byForm = rangesByForm(text);
  for (const term of terms) {
    ranges.push(...findOccurrences(text, term));
    for (const range of byForm.get(term.toLowerCase()) || []) ranges.push(range);
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const range of ranges) {
    if (out.length && range[0] < out[out.length - 1][1]) continue;
    out.push(range);
  }
  return out;
}

// Grows [start, end) outward to whole-word boundaries so the snippet never
// cuts a word in half. This can only make the window a little larger than
// SNIPPET_WINDOW_CHARS, never smaller — "~90 characters" is a target, not a
// hard cap, and a slightly longer snippet reads far better than a severed
// word.
function snapToWordBoundaries(text, start, end) {
  let s = start;
  while (s > 0 && !WHITESPACE.test(text[s - 1])) s--;
  let e = end;
  while (e < text.length && !WHITESPACE.test(text[e])) e++;
  return [s, e];
}

// Given the DISPLAYED (already localized) course object and its hit
// metadata, return { field, text, ranges } or null.
//
// `field` is the base field KEY ("desc" / "assessment" / "expectedKnowledge"
// / "tags") — not English copy. The component owns the label via t(),
// matching the enum convention above.
export function matchSnippet(course, hit, options) {
  const opts = options || {};
  const windowChars = Number.isFinite(opts.windowSize) ? opts.windowSize : SNIPPET_WINDOW_CHARS;
  const half = Math.max(0, Math.floor(windowChars / 2));

  const fieldTerms = termsByBaseField(hit?.match);

  let field = null;
  let terms = null;
  for (const candidate of SNIPPET_FIELD_PRIORITY) {
    const set = fieldTerms.get(candidate);
    if (set && set.size > 0) {
      field = candidate;
      terms = set;
      break;
    }
  }
  if (!field) return null; // only name/code matched (or no match metadata at all)

  const displayText = readDisplayField(course, field);
  const occurrences = displayText ? allOccurrences(displayText, terms) : [];
  if (!occurrences.length) {
    // The index matched this field in a language the DISPLAYED text does not
    // carry (e.g. the query hit "desc_de" but the student is reading
    // English). Never show the other language — name the field, no quote.
    return { field, text: null, ranges: [] };
  }

  const [matchStart, matchEnd] = occurrences[0];
  const rawStart = Math.max(0, matchStart - half);
  const rawEnd = Math.min(displayText.length, matchEnd + half);
  const [start, end] = snapToWordBoundaries(displayText, rawStart, rawEnd);

  const slice = displayText.slice(start, end);
  const leadingEllipsis = start > 0 ? ELLIPSIS : "";
  const trailingEllipsis = end < displayText.length ? ELLIPSIS : "";
  const text = `${leadingEllipsis}${slice}${trailingEllipsis}`;
  const offset = leadingEllipsis.length - start; // ranges index into `text`: shifted by the window start and the leading ellipsis

  const ranges = [];
  for (const [at, atEnd] of occurrences) {
    if (at >= start && atEnd <= end) ranges.push([at + offset, atEnd + offset]);
  }

  return { field, text, ranges };
}
