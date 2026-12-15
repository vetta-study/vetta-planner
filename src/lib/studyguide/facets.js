// Study-guide facets (06-spec §5.3). Pure. OR within a facet, AND across
// facets. Each facet's counts ignore its OWN selection — the rule and reason
// documented at src/lib/browse/facetCounts.js:6-11 (a count that includes its
// own filter can only ever say "1 of the thing you already picked").
//
// Not browse/filterPredicate's matchesFilters: that one is single-select and
// planner-coupled (plan codes, passed codes, profile).

import { ASSESSMENT_KINDS, derivedAssessmentKinds } from "../assessmentKinds.js";

export const FACETS = ["period", "ec", "lang", "track", "assess"];

export const EMPTY_FILTERS = Object.freeze({ period: [], ec: [], lang: [], track: [], assess: [] });

/** Assessment kinds of a row: stored types, else derived from its text. */
export function assessmentKindsOf(row) {
  if (Array.isArray(row?.assessmentTypes) && row.assessmentTypes.length) return row.assessmentTypes;
  return derivedAssessmentKinds(row?.assessment || "");
}

function valuesOf(row, facet) {
  switch (facet) {
    case "period":
      return row.runsIn || [];
    case "ec":
      return Number.isFinite(row.ec) ? [row.ec] : [];
    case "lang":
      return row.languages || [];
    case "track":
      return row.tracks || [];
    case "assess":
      return assessmentKindsOf(row);
    default:
      return [];
  }
}

export function matchesGuideFilters(row, filters, ignoreFacet) {
  for (const facet of FACETS) {
    if (facet === ignoreFacet) continue;
    const selected = filters?.[facet];
    if (!selected || selected.length === 0) continue;
    const have = valuesOf(row, facet);
    if (!selected.some((v) => have.includes(v))) return false;
  }
  return true;
}

/** { period: {1: n, …}, ec: {…}, lang: {…}, track: {…}, assess: {…} } in one pass. */
export function computeGuideFacetCounts(rows, filters) {
  const counts = { period: {}, ec: {}, lang: {}, track: {}, assess: {} };
  for (const row of rows || []) {
    for (const facet of FACETS) {
      if (!matchesGuideFilters(row, filters, facet)) continue;
      for (const v of new Set(valuesOf(row, facet))) counts[facet][v] = (counts[facet][v] || 0) + 1;
    }
  }
  return counts;
}

const LANG_ORDER = ["en", "de", "nl"];

/**
 * The options a facet shows, in display order, from the whole tenant
 * catalogue (so a value that the current query zeroes still shows, greyed).
 * A facet with fewer than 2 distinct values is hidden (returns []).
 */
export function facetOptions(allRows, facet, { trackOrder = [], slotCount } = {}) {
  const seen = new Set();
  for (const row of allRows || []) for (const v of valuesOf(row, facet)) seen.add(v);
  let values = [...seen];
  if (facet === "period") {
    values = values.filter((v) => !slotCount || v <= slotCount).sort((a, b) => a - b);
  } else if (facet === "ec") {
    values.sort((a, b) => a - b);
  } else if (facet === "lang") {
    values.sort((a, b) => {
      const ia = LANG_ORDER.indexOf(a);
      const ib = LANG_ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return String(a).localeCompare(String(b));
    });
  } else if (facet === "track") {
    values.sort((a, b) => {
      const ia = trackOrder.indexOf(a);
      const ib = trackOrder.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib) || String(a).localeCompare(String(b));
    });
  } else if (facet === "assess") {
    values = ASSESSMENT_KINDS.filter((k) => seen.has(k));
  }
  return values.length >= 2 ? values : [];
}

export function activeFilterCount(filters) {
  return FACETS.reduce((n, f) => n + (filters?.[f]?.length || 0), 0);
}

/**
 * Zero-result helper (§5.4): for each active filter value, how many rows the
 * query would show with just that value removed. Only removals with n > 0,
 * largest first, at most `limit`.
 */
export function filterRemovals(rows, filters, limit = 3) {
  const out = [];
  for (const facet of FACETS) {
    for (const value of filters?.[facet] || []) {
      const without = { ...filters, [facet]: filters[facet].filter((v) => v !== value) };
      const n = (rows || []).filter((r) => matchesGuideFilters(r, without)).length;
      if (n > 0) out.push({ facet, value, count: n });
    }
  }
  return out.sort((a, b) => b.count - a.count).slice(0, limit);
}
