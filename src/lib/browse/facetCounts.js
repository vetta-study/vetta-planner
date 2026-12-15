// Per-option match counts for the Browse Electives filter pills (GitHub issue
// #124 W4) — every count below runs through matchesFilters() (the same gate
// ResultList's course list is built from), so a pill's number can never drift
// from what clicking it would actually show.
//
// The rule that makes these numbers useful instead of decorative: EACH
// FACET'S OWN COUNT IS COMPUTED WITH THAT FACET'S OWN FILTER EXCLUDED (via
// matchesFilters' `ignoreFacet`). A pill's count answers "how many courses
// would show if I picked THIS option, given every OTHER active filter" — not
// "how many show right now" (which would make every option read either the
// same total or 0, the exact bug this feature exists to fix).
//
// Pure: no React, no DOM, no tenantFlags.js import — everything comes in as
// an argument, same as filterPredicate.js and src/lib/search/fields.js.

import { moduleColumn } from "../courseHelpers.js";
import { assessmentMatches, courseOffersQuarter, matchesFilters } from "./filterPredicate.js";

const QUARTER_VALUES = [1, 2, 3, 4];
const ASSESSMENT_VALUES = ["exam", "noexam"];

// courses: the same population BrowseElectives.jsx's course list runs over
//   (before the filters below are applied — matchesFilters does that).
// filters/ctx: identical shape to filterPredicate.js's matchesFilters().
// options: { ecOptions: number[], categoryOptions: string[], columns: {key}[] }
//   — the tenant-specific option lists BrowseElectives.jsx already derives
//   (EC exclusions, SPO categories, module columns). This module never
//   re-derives them: it only counts against whichever list it is given,
//   which is what keeps it free of any tenant-shape knowledge.
//
// Returns { quarter, ec, category, column, assessment }, each an object
// keyed by the option's own filter value (quarter/ec use the numeric value,
// 0 for "All"; category/column use the string value, "" for "All";
// assessment uses "", "exam", "noexam"), value = the match count.
//
// Single pass over `courses`: every facet's per-course gate check and bucket
// increment happens inside the same loop iteration, rather than one pass per
// facet — 568 courses × 5 facets is trivial either way, but there is no
// reason to walk the array five times when one will do.
export function computeFacetCounts(courses, filters, ctx, options) {
  const opts = options || {};
  const ecOptions = opts.ecOptions || [];
  const categoryOptions = opts.categoryOptions || [];
  const columns = opts.columns || [];

  const quarter = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
  const ec = { 0: 0 };
  for (const v of ecOptions) if (v !== 0) ec[v] = 0;
  const category = { "": 0 };
  for (const v of categoryOptions) category[v] = 0;
  const column = { "": 0 };
  for (const col of columns) if (col?.key) column[col.key] = 0;
  const assessment = { "": 0, exam: 0, noexam: 0 };

  for (const c of courses || []) {
    if (matchesFilters(c, filters, ctx, "quarter")) {
      quarter[0] += 1;
      for (const q of QUARTER_VALUES) {
        if (courseOffersQuarter(c, q, ctx)) quarter[q] = (quarter[q] || 0) + 1;
      }
    }
    if (matchesFilters(c, filters, ctx, "ec")) {
      ec[0] += 1;
      if (ctx.ecUpTo) {
        // "Up to N EC" (P2.4): option N counts courses of at most N EC,
        // with the predicate's exact test (an EC-less course never counts).
        for (const v of ecOptions) if (v !== 0 && c.ec > 0 && c.ec <= v) ec[v] += 1;
      } else if (Number.isInteger(c.ec) && c.ec > 0) ec[c.ec] = (ec[c.ec] || 0) + 1;
    }
    if (matchesFilters(c, filters, ctx, "category")) {
      category[""] += 1;
      if (c.category) category[c.category] = (category[c.category] || 0) + 1;
    }
    if (matchesFilters(c, filters, ctx, "column")) {
      column[""] += 1;
      const col = moduleColumn(c);
      if (col?.key) column[col.key] = (column[col.key] || 0) + 1;
    }
    if (matchesFilters(c, filters, ctx, "assessment")) {
      assessment[""] += 1;
      for (const v of ASSESSMENT_VALUES) {
        if (assessmentMatches(c, v)) assessment[v] += 1;
      }
    }
  }

  return { quarter, ec, category, column, assessment };
}

// True when every option in a facet's counts map is zero — STEP 4's "hide
// the whole group" rule, expressed generically so it never needs a tenant
// name: a facet with nothing to show for THIS course list (any tenant, any
// reason) simply doesn't render, rather than a wall of disabled pills.
export function facetHasAnyMatches(countsMap) {
  return Object.values(countsMap || {}).some((n) => n > 0);
}
