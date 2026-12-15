// The academic year the planner and the study guide show (moved out of
// App.jsx, docs/studyguide/06-spec.md §4.6). One clock rule: the year turns in
// September. The guide cannot import App.jsx, so the rule lives here.

/** First calendar year of the academic year `now` falls in. */
function academicYearStart(now = new Date()) {
  return now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
}

/** "2026-2027" (long, the planner's header and PDF) or "2026-27" (short, the guide). */
export function academicYearLabel(now = new Date(), { short = false } = {}) {
  const start = academicYearStart(now);
  const end = start + 1;
  return `${start}-${short ? String(end).slice(-2) : end}`;
}
