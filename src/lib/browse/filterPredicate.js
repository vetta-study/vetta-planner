// Pure predicate for whether a course passes the Browse Electives filter set
// (GitHub issue #124 W4). Extracted from BrowseElectives.jsx's inline `filt`
// so the facet-pill counts in facetCounts.js run through the EXACT same gate
// the results list uses — a second, hand-copied filter is how a count and
// the list it describes silently drift apart.
//
// Pure: no React, no DOM, no import of tenantFlags.js or any other mutable
// hydrated singleton. Everything the predicate needs comes in through
// `filters`/`ctx`, so it is unit-testable with plain object fixtures — the
// same house pattern as src/lib/search/fields.js.

import { isAerospaceCourse, isCourseAlreadyPassed, isCourseVisibleForProfile } from "../browseFilter.js";
import { moduleColumn } from "../courseHelpers.js";
import { isDiscontinued } from "../courseLifecycle.js";
import { allowedPeriods } from "../planStructure.js";
import { assessmentKind } from "./assessmentKind.js";

// Whether `course` falls in assessment pill `value` ("exam" = "Has an exam",
// "noexam" = "No exam"). One classifier (./assessmentKind.js), which always
// reads the English text so both locales see the same pills. Shared by the
// gate in matchesFilters() below AND by facetCounts.js's bucketing, so a
// count and the list it describes cannot drift apart. A course of kind
// "unknown" matches neither pill. Any other value is not a filter.
export function assessmentMatches(course, value) {
  if (value !== "exam" && value !== "noexam") return true;
  return assessmentKind(course) === value;
}

// Whether `course` is offered in the STUDENT'S column `q` (1-based). Mirrors
// the original inline branch byte-for-byte: offset 0 reads the calendar
// `quarters` array directly (so autumn students see exactly what they always
// did); a non-zero offset re-derives it through allowedPeriods, since a
// spring student's own columns don't coincide with calendar slots. Shared by
// the gate below and facetCounts.js's per-option bucketing.
export function courseOffersQuarter(course, q, ctx) {
  return ctx.offset
    ? allowedPeriods(course, ctx.periodCount, undefined, ctx.offset).indexOf(q) >= 0
    : (course.quarters || []).indexOf(q) >= 0;
}

// filters: { fQ, fEC, fCat, fCol, fAssess, filterPPD, filterME, filterAerospace, filterProfile }
// ctx:     { planCodes:Set, passedCodes:Set, track, profile, _isTUM, periodCount, offset, ecUpTo? }
// ignoreFacet: optional — "quarter" | "ec" | "category" | "column" | "assessment".
// Skips ONLY that one facet's own gate, which is what lets facetCounts.js ask
// "how many courses would this option show, with every OTHER active filter
// still applied" through this SAME function instead of a second copy of it —
// a facet's own count must never be gated by its own current filter value,
// or every option reads either "all" or "0" (STEP 2's rule).
export function matchesFilters(course, filters, ctx, ignoreFacet) {
  const c = course;
  if (ctx.planCodes.has(c.code)) return false;
  // Retired by the university (migration 0039). Above every facet gate and not
  // behind an `ignoreFacet`, so it is not a filter the student can switch off
  // and the facet-pill counts never advertise a course the list cannot show.
  // The mirror of this gate for the AI/solver pools is src/lib/coursePool.js.
  if (isDiscontinued(c)) return false;
  if (isCourseAlreadyPassed(c, ctx.passedCodes)) return false;
  if (filters.filterPPD && c.category !== "ppd") return false;
  if (filters.filterME && c.category !== "me") return false;
  if (filters.filterAerospace && !isAerospaceCourse(c)) return false;
  if (
    !isCourseVisibleForProfile(c, {
      filterProfile: filters.filterProfile,
      track: ctx.track,
      profile: ctx.profile,
      _isTUM: ctx._isTUM,
    })
  )
    return false;
  // Guarded on `offset` so offset 0 is byte-identical: allowedPeriods would
  // additionally honour span and n > 4, changing what autumn students see.
  if (ignoreFacet !== "quarter" && filters.fQ > 0) {
    if (!courseOffersQuarter(c, filters.fQ, ctx)) return false;
  }
  // ctx.ecUpTo (browse-relevance P2.4, browseEcUpTo flag): the pill means
  // "up to N EC" instead of exactly N; a course with no positive EC (null
  // would compare as 0) never matches a pill. Off: byte-identical exact match.
  if (
    ignoreFacet !== "ec" &&
    filters.fEC > 0 &&
    (ctx.ecUpTo ? !(c.ec > 0 && c.ec <= filters.fEC) : c.ec !== filters.fEC)
  )
    return false;
  if (ignoreFacet !== "category" && filters.fCat && c.category !== filters.fCat) return false;
  if (ignoreFacet !== "column" && filters.fCol) {
    const col = moduleColumn(c);
    if (!col || col.key !== filters.fCol) return false;
  }
  if (ignoreFacet !== "assessment" && filters.fAssess && !assessmentMatches(c, filters.fAssess)) return false;
  // The search test used to live here. It now runs in useCourseSearch (the
  // caller) and its result is intersected with the array this function
  // filters, so `matchesFilters` is the filters-only candidate gate
  // (docs/course-search-plan.md §6.4) — it must NOT be narrowed by the query.
  return true;
}
