// Track-scoped rules (IDE pilot spec S4.1, docs/plans/2026-09-23-ide-tenant.md).
//
// Keeps the categoryMinimums entries without `tracks`, or whose `tracks`
// include this student's track, and stamps `trackCode` so track-aware checks
// (validation.js `not_open_to_track`) can read it. Returns the input unchanged
// when no entry names tracks — every tenant but tudelft-ide — so their rules
// object keeps its identity and shape.
//
// Shared by the client (App.jsx getRulesConfig, BrowseElectives' gaps) and the
// server (api/_lib/rulesConfig.js, api/_lib/admin/institution.js).
export function scopeRulesToTrack(rules, trackCode) {
  const list = rules?.categoryMinimums;
  if (!Array.isArray(list) || !list.some(isTrackScoped)) return rules;
  return {
    ...rules,
    trackCode,
    categoryMinimums: list.filter((r) => appliesToTrack(r, trackCode)),
  };
}

function isTrackScoped(rule) {
  return Array.isArray(rule?.tracks) && rule.tracks.length > 0;
}

// True when a categoryMinimums entry applies to a student on `trackCode`.
export function appliesToTrack(rule, trackCode) {
  return !isTrackScoped(rule) || rule.tracks.includes(trackCode);
}

// A course "open to" a track: it names no tracks, or names this one.
function openToTrack(course, trackCode) {
  return !Array.isArray(course?.tracks) || course.tracks.length === 0 || course.tracks.includes(trackCode);
}

// Codes of courses that belong to other tracks but still count for
// `trackCode`, because they succeed or are succeeded by (`replaces`) a course
// open to it — e.g. SPD24's retired IDEM3102 and SPD's IDEM3102-26 (IDE spec
// S8.5). Stamped onto track-scoped rules as `trackEquivalentCodes`, so the
// `not_open_to_track` check in validation.js never needs the catalogue.
export function trackEquivalentCodes(courses, trackCode) {
  const list = Array.isArray(courses) ? courses : [];
  const openCodes = new Set(list.filter((c) => openToTrack(c, trackCode)).map((c) => c.code));
  const succeededByOpen = new Set();
  for (const c of list) {
    if (!openCodes.has(c.code)) continue;
    for (const code of Array.isArray(c.replaces) ? c.replaces : []) succeededByOpen.add(code);
  }
  return list
    .filter((c) => !openToTrack(c, trackCode))
    .filter(
      (c) =>
        succeededByOpen.has(c.code) || (Array.isArray(c.replaces) && c.replaces.some((code) => openCodes.has(code)))
    )
    .map((c) => c.code);
}
