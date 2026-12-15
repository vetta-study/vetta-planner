// Reason shelves for the empty-box Browse view (browse-relevance spec §7,
// P2.1): a few short rows that each say WHY these courses, above the full
// list. A different presentation of filters Browse already has, not a new
// source of truth:
//
//   gap      "Closes your gap: {label}"  — from gaps.js (validation's numbers),
//                                          See all applies the gap's filter
//   goals    "Matches your goals"        — the For-me order, only when it is on
//   room     "Fits {semester} with room" — the lightest period below the
//                                          overload line (planConstraints), See
//                                          all applies that semester filter
//   popular  "Popular in your track"     — peer counts already past the k>=3
//                                          floor (App.jsx / peer-stats)
//
// INVARIANT: every course on a shelf comes from `list`, the list the student
// would see anyway. A shelf re-presents, it never surfaces something the
// filters hide (spec §7). The caller shows shelves only with an empty box and
// no active filter.
//
// Pure: no React, no tenant state; `matches(course, filterState)` is the
// caller's matchesFilters, so a shelf and its See all can never disagree.

import { courseOffersQuarter } from "./filterPredicate.js";

export const MAX_SHELVES = 4;
export const MAX_PER_SHELF = 6;
// At most this many gap shelves, so the other reasons still get a row.
const MAX_GAP_SHELVES = 2;

const NEUTRAL_FILTERS = {
  fQ: 0,
  fEC: 0,
  fCat: "",
  fCol: "",
  fAssess: "",
  filterPPD: false,
  filterME: false,
  filterAerospace: false,
};

/**
 * @param {object} args
 * @param {Array} args.list            candidate courses in the current order
 *                                     (For-me order when it is on)
 * @param {Array} [args.gaps]          buildGapOptions() rows
 * @param {(course, filterState) => boolean} args.matches  matchesFilters bound to ctx
 * @param {object} args.ctx            { periodCount, offset } for semester offers
 * @param {boolean} [args.preferenceActive]
 * @param {Array<{quarter: number, ec: number, headroomTo19: number}>} [args.quarterHeadroom]
 *                                     computePlanConstraints' per-period rows
 * @param {Map<string, number>} [args.peerCounts]
 * @returns {{id: string, title: "gap"|"goals"|"room"|"popular", label?: string, period?: number,
 *            filterState: object|null, courses: object[]}[]}
 */
export function buildShelves({
  list,
  gaps = [],
  matches,
  ctx,
  preferenceActive = false,
  quarterHeadroom = [],
  peerCounts,
}) {
  const pool = Array.isArray(list) ? list : [];
  const shelves = [];
  const push = (shelf) => {
    if (shelf.courses.length > 0 && shelves.length < MAX_SHELVES) shelves.push(shelf);
  };

  for (const gap of gaps.filter((g) => g.kind !== "total").slice(0, MAX_GAP_SHELVES)) {
    push({
      id: `gap:${gap.id}`,
      title: "gap",
      label: gap.label,
      filterState: gap.filterState,
      courses: pool.filter((c) => matches(c, gap.filterState)).slice(0, MAX_PER_SHELF),
    });
  }

  if (preferenceActive) {
    push({ id: "goals", title: "goals", filterState: null, courses: pool.slice(0, MAX_PER_SHELF) });
  }

  const roomy = quarterHeadroom
    // headroomTo19 is planConstraints' room below the overload line (the
    // name is historical); a period sitting exactly on the line has none.
    .filter((q) => q.headroomTo19 > 0)
    .sort((a, b) => a.ec - b.ec || a.quarter - b.quarter)[0];
  if (roomy) {
    push({
      id: `room:${roomy.quarter}`,
      title: "room",
      period: roomy.quarter,
      filterState: { ...NEUTRAL_FILTERS, fQ: roomy.quarter },
      courses: pool.filter((c) => courseOffersQuarter(c, roomy.quarter, ctx)).slice(0, MAX_PER_SHELF),
    });
  }

  if (peerCounts instanceof Map && peerCounts.size > 0) {
    const ranked = pool
      .filter((c) => (peerCounts.get(c.code) || 0) > 0)
      .map((c, at) => ({ c, at, n: peerCounts.get(c.code) }))
      .sort((a, b) => b.n - a.n || a.at - b.at)
      .map((x) => x.c);
    push({ id: "popular", title: "popular", filterState: null, courses: ranked.slice(0, MAX_PER_SHELF) });
  }

  return shelves;
}
