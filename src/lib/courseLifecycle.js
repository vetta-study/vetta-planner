// Curriculum-year lifecycle of a catalogue course: has the university retired
// it, and what replaced what. Migration 0039 added the two columns these read
// (`discontinued`, `replaces`); api/courses.js ships them only when set.
//
// Its own module, with NO imports, on purpose. The two callers that decide
// whether a course may be offered live on opposite sides of the wire —
// src/lib/coursePool.js is imported by api/_lib/agentTools.js and runs in the
// serverless function, src/lib/browse/filterPredicate.js runs in the browser
// and documents that it imports no mutable hydrated singleton. Hanging these
// helpers off courseHelpers.js (which pulls in tenantFlags.js and theme.js)
// would drag the client's theme into the API bundle to answer a boolean.
//
// A retired course is NEVER removed from the catalogue and never filtered out
// of a saved plan. enrichPlanCourses.js degrades a missing row to a bare code
// worth 0 EC, which would silently drop a student below minTotalEC on a change
// they did not make. Retired means "not offered to you as new" — nothing more.

// True when the university no longer offers this course. Defaults to false for
// every tenant and every row the migration did not name, and for the offline
// fixture catalogue, so every caller is a no-op until the data says otherwise.
export function isDiscontinued(course) {
  return course?.discontinued === true;
}

// The codes `course` was built out of, e.g. AE4ASM010 -> the three 2025-2026
// ASM cores TU Delft merged into it. Always an array.
export function replacedCodes(course) {
  return Array.isArray(course?.replaces) ? course.replaces : [];
}

// The inverse lookup: which course in `catalogue` says it replaces `code`.
// Stored one-way only — a successor names its predecessors — so this walks the
// catalogue rather than reading a second column that could disagree with the
// first. Returns null when the university dropped the course outright, which
// is the case for half of TU Delft's 2026-2027 retirements.
export function successorOf(code, catalogue) {
  if (!code || !Array.isArray(catalogue)) return null;
  return catalogue.find((c) => replacedCodes(c).includes(code)) || null;
}

// The parts a MERGED course is taught in, resolved to the real catalogue rows
// they came from — so a 15 EC block can show what is actually inside it
// instead of being one opaque slab on the student's Q1.
//
// Two or more predecessors, never one. A single-predecessor `replaces` is a
// rename or a re-scope (AE4W13 -> AE4W32, AE4261 -> AE4261-26, 3 EC -> 4 EC),
// and showing the old course's description as "what is inside the new one"
// would be a plain lie about a course that was simply reissued. Only a genuine
// merge has parts.
//
// Deliberately returns the predecessor rows themselves and NOT any per-part EC.
// AE4ASM010 is 15 EC where its three predecessors were 3+3+3=9, so there is no
// honest split to show, and TU Delft assesses the whole thing as one unit: a
// group symposium, four exams averaged into ONE grade, and one pass/fail
// portfolio. A student cannot enrol in, sit, pass or move a part on its own.
// Any caller that renders these must not imply otherwise.
export function mergedParts(course, catalogue) {
  const codes = replacedCodes(course);
  if (codes.length < 2 || !Array.isArray(catalogue)) return [];
  const parts = codes.map((code) => catalogue.find((c) => c.code === code)).filter(Boolean);
  // All or nothing: a partial list would present two of three sprints as the
  // whole course. Better to fall back to the plain "replaces A, B, C" note.
  return parts.length === codes.length ? parts : [];
}
