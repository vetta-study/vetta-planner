// Sort comparator for Browse Electives results (GitHub issue #124 W3).
// Extracted as a pure module so it is unit-testable with no DOM and can run
// before the pagination ceiling (sorting only the visible page would discard
// the full set's order when the user clicks "Show 40 more").
//
// Pure: no React, no DOM, no tenantFlags.js import — everything the sort
// needs comes in through arguments, same as src/lib/browse/filterPredicate.js
// and src/lib/browse/facetCounts.js.

// Sort modes available in the dropdown.
export const SORT_MODES = {
  BEST_MATCH: "bestMatch",
  CREDITS: "credits",
  SEMESTER: "semester",
  NAME: "name",
};

// Human-readable labels for each sort mode (for the dropdown).
// The caller wraps these in t() for translation.
export const SORT_MODE_LABELS = {
  [SORT_MODES.BEST_MATCH]: "Best match",
  [SORT_MODES.CREDITS]: "Credits",
  [SORT_MODES.SEMESTER]: "Semester",
  [SORT_MODES.NAME]: "A-Z",
};

// When a search query is active, sort is FORCED to bestMatch and the control
// is disabled (acceptance criterion #5). Disabling allows free re-sorting once
// the search box clears. The caller checks this function to decide whether to
// disable the dropdown and ignore the user's selection.
//
// Trimmed on purpose, to match the engine exactly: src/lib/search/engine.js:246
// does `String(query ?? "").trim()` before deciding it has a query at all. A box
// holding only spaces therefore produces NO relevance ranking — so locking on it
// would disable the dropdown and tell the student we are "sorting by relevance"
// while they are actually looking at plain catalogue order.
export function isSortLocked(searchQuery) {
  return Boolean(searchQuery && searchQuery.trim().length > 0);
}

// The label of the BEST_MATCH option (browse-relevance spec §3, P0.3). With
// an empty box and no preference ranking nothing is ranked: the list is the
// order the catalogue arrives in, and calling that "Best match" claims a
// judgement nobody made. The VALUE stays BEST_MATCH either way, so the
// `sort_mode` analytics property does not change. Reads "Best fit" when the
// browseFit flag's order is active (P1.3). The caller wraps the result in t().
export function bestMatchLabel({ search = "", preferenceActive = false, fitActive = false } = {}) {
  if (isSortLocked(search)) return "Best match";
  // browseFit flag on (P1.3): the empty-box default is the Best-fit order.
  if (fitActive === true) return "Best fit";
  return preferenceActive === true ? "Best match" : "Catalogue order";
}

// Sort courses array by the given mode. Returns a NEW sorted array, does not
// mutate the input.
//
// params:
//   courses: array of course objects with { name, ec, quarters, ... }
//   sortMode: one of SORT_MODES (or defaults to BEST_MATCH if not recognized)
//   searchQuery: the current search query string (used only to force bestMatch
//     when present; the actual relevance ranking comes from the parent's BM25
//     result set, and this function does not re-rank)
//
// returns: new sorted array
//
// Sort order details:
//   - bestMatch: no change (input order is already BM25-ranked by the parent)
//   - credits: ascending EC (lowest first) — enables quick low-credit filters
//   - semester: lowest quarter number first (Q1 before Q2); courses in multiple
//     quarters sort by their minimum (Q1/2 before Q1/3)
//   - name: A-Z case-insensitive
//
// Stable sort: when two courses tie on the sort key they keep their input
// order, which for an empty box is catalogue order and after a query is the
// BM25 ranking. That comes from Array.prototype.sort itself, which has been
// required to be stable since ES2019 — there is no tie-breaking code here to
// maintain, and none should be added.
export function sortCourses(courses, sortMode, searchQuery = "") {
  const sorted = [...courses];

  // If search is active, force best-match order. The input is already ranked
  // by BM25, so we do nothing — just return a copy of the input.
  if (isSortLocked(searchQuery)) {
    return sorted;
  }

  // Dispatch to the appropriate sort function.
  switch (sortMode) {
    case SORT_MODES.CREDITS:
      return sorted.sort((a, b) => (a.ec || 0) - (b.ec || 0));

    case SORT_MODES.SEMESTER: {
      // Sort by the minimum quarter in each course's quarters array.
      // If quarters is missing/empty, treat as infinity so those courses
      // sort to the end (after all timetabled courses).
      const minQuarter = (course) => {
        const qs = course.quarters || [];
        return qs.length > 0 ? Math.min(...qs) : Infinity;
      };
      return sorted.sort((a, b) => minQuarter(a) - minQuarter(b));
    }

    case SORT_MODES.NAME:
      return sorted.sort((a, b) => (a.name || "").localeCompare(b.name || ""));

    default:
      // Input order is already BM25-ranked; return as-is.
      return sorted;
  }
}

/**
 * "Best fit" order (browse-relevance spec §6.3, P1.3) for the empty-box
 * default view when the tenant's browseFit flag is on: courses that close an
 * open requirement first — the largest closure first, then the one that moves
 * more requirements, then the one toward the larger gap — and every other course after them in the order it arrived
 * (preference, then catalogue). A warn course is never pushed below a neutral
 * one: it keeps its place, so it stays as reachable as before.
 *
 * Re-orders, never filters: same length, same members. Returns the input
 * array itself when nothing closes a gap, so callers' identity memos hold.
 *
 * @param {Array} list courses in their current order
 * @param {Map<string, {status: string, ecClosed: number, gap: number}>} fits
 */
export function bestFitOrder(list, fits) {
  if (!Array.isArray(list) || !(fits instanceof Map)) return list;
  const lifted = [];
  const rest = [];
  list.forEach((course, at) => {
    const fit = fits.get(course?.code);
    if (fit?.status === "counts" && fit.ecClosed > 0) lifted.push({ course, at, fit });
    else rest.push(course);
  });
  if (!lifted.length) return list;
  lifted.sort(
    (a, b) =>
      b.fit.ecClosed - a.fit.ecClosed ||
      (b.fit.closes || 0) - (a.fit.closes || 0) ||
      (b.fit.gap || 0) - (a.fit.gap || 0) ||
      a.at - b.at
  );
  return [...lifted.map((x) => x.course), ...rest];
}
