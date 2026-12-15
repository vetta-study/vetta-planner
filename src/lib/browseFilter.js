export function isCourseVisibleForProfile(course, { filterProfile, track, profile, _isTUM }) {
  // TUM has no student-facing track picker (SPO-2024 has no track choice — see
  // App.jsx's self-healing effect that silently backfills `track` to the first
  // TRACKS key just to keep mkPlan/validation working). Filtering Browse
  // Electives by that invisible, never-chosen value would hide every course
  // tagged with a different pillar (e.g. the whole 50-course STUDSPEZ bucket)
  // from a student who never opted into any pillar restriction.
  if (
    !_isTUM &&
    filterProfile &&
    track &&
    course.tracks &&
    course.tracks.length > 0 &&
    course.tracks.indexOf(track) < 0
  )
    return false;
  // Profile gate applies to ANY course carrying a non-empty profiles[] — not
  // just type "profile" courses. Electives can be tagged for a specific
  // profile too (e.g. a TU Delft elective with profiles:["SE"]); the old
  // `course.type === "profile"` condition let those slip through the "My
  // profile" toggle, showing a Space-Engineering elective to a
  // Multidisciplinary student (real user complaint,
  // docs/ideas_from_feedbacks.txt:3). The track gate above keeps its _isTUM
  // skip; the profile gate has no such exception (TUM's profile axis is real).
  if (filterProfile && profile && course.profiles && course.profiles.length > 0 && course.profiles.indexOf(profile) < 0)
    return false;
  return true;
}

export function isAerospaceCourse(course) {
  return (course.tags || []).includes("aerospace");
}

// Imported-progress reader (docs/archive/imported-progress-reader-scope.md §4): a
// course the student has already passed — either placed in the plan (badge,
// not filtered here) or not (excluded from Browse entirely, and from the AI
// suggestion pools — see api/_lib/assembleContext.js/suggestionVerifier.js).
// `passedCodes` is the caller's union of completedCredits' codes +
// completedInPlanCodes (BrowseElectives.jsx); defaults to an empty Set so
// this never filters anything when the imported-progress reader is off.
export function isCourseAlreadyPassed(course, passedCodes) {
  return passedCodes.has(course.code);
}
