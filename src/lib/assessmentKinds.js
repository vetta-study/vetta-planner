// Assessment kinds (06-spec §3.5): the enum the study guide filters on, and
// the two text regexes Browse used until 2026-10-01. Moved out of
// src/lib/browse/filterPredicate.js verbatim — moving them is not permission
// to reword them. Browse's "Has an exam" / "No exam" pills now use
// src/lib/browse/assessmentKind.js (browse-relevance P0.1); the study guide
// facet still reads these.

export const ASSESSMENT_KINDS = ["written_exam", "oral", "project", "assignment", "mixed"];

const EXAM_RE = /\b(exam|examination|quiz|quizzes|test)\b/;
const PROJECT_RE = /\b(assignment|project|report|homework|practical|presentation|deliverable|lab|take-home)\b/;

/**
 * Kinds derived from free assessment text when a course has no stored
 * `assessmentTypes`. Derived values are never stored.
 * @returns {string[]} subset of ["written_exam", "project"], in enum order
 */
export function derivedAssessmentKinds(text) {
  const a = (text || "").toLowerCase();
  if (!a) return [];
  const out = [];
  if (EXAM_RE.test(a)) out.push("written_exam");
  if (PROJECT_RE.test(a)) out.push("project");
  return out;
}
