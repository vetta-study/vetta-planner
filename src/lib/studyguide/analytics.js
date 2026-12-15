// Study-guide events (06-spec §8). Closed schemas are enforced server-side
// (api/analytics.js STUDYGUIDE_PAYLOAD_SCHEMA); this module only shapes them.
// Every guide event fires inside SignInGuard, from a signed-in student.

import { trackEvent } from "../track.js";
import { STUDYGUIDE_QUERY_MAX_CHARS } from "./constants.js";

/** Lowercased, trimmed, whitespace collapsed, truncated (client AND server cap). */
function normQuery(q) {
  return (q || "").toLowerCase().trim().replace(/\s+/g, " ").slice(0, STUDYGUIDE_QUERY_MAX_CHARS);
}

export function trackGuideView(pageKind, courseCode) {
  trackEvent(
    "studyguide_viewed",
    courseCode ? { page_kind: pageKind, course_code: courseCode } : { page_kind: pageKind }
  );
}

export function trackGuideSearch({ q, resultCount, matchCount, usedFuzzy, hasFilters }) {
  trackEvent("studyguide_search", {
    q_len: Math.min((q || "").length, 200),
    result_count: resultCount,
    match_count: matchCount,
    used_fuzzy: !!usedFuzzy,
    has_filters: !!hasFilters,
  });
}

export function trackGuideZeroResults({ q, verdict, hasFilters }) {
  const qNorm = normQuery(q);
  const payload = { verdict, has_filters: !!hasFilters };
  if (qNorm) payload.q_norm = qNorm;
  trackEvent("studyguide_zero_results", payload);
}

export function trackGuideFilter(facet, action) {
  trackEvent("studyguide_filter_changed", { facet, action });
}

export function trackGuideAction(kind, courseCode) {
  trackEvent("studyguide_action", courseCode ? { kind, course_code: courseCode } : { kind });
}

export function trackGuideLink(from, target) {
  trackEvent("studyguide_link_clicked", { from, target });
}
