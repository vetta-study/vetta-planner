// Which slots of an academic year a course's season pattern covers
// (docs/plans/2026-10-04-course-archive-spec.md §3 "Pattern", §5.3 backfill
// step 4). `quarters` = courses.quarters, the plan positions a course can sit
// in: TUM positions 1-4 over a two-semester year (S = 2), TU Delft / IDE
// quarters Q1-Q4 (S = 4). Slot of entry q = ((q - 1) mod S) + 1 — for S = 2
// that folds positions 3/4 onto WiSe/SoSe, for S = 4 it is q itself.
//
// Kept out of calendarTerms.js on purpose: that module arrives with course
// demand D1a (a separate branch); fold this in once both have landed.

/**
 * @param {unknown} quarters courses.quarters (int[])
 * @param {number} S slots per academic year (rulesConfig.timetable.slotsPerYear)
 * @returns {number[]} sorted, unique slots in 1..S; [] for an unusable S or pattern
 */
export function slotsOfPattern(quarters, S) {
  if (!Number.isInteger(S) || S < 1 || S > 12 || !Array.isArray(quarters)) return [];
  const slots = new Set();
  for (const q of quarters) {
    if (Number.isInteger(q) && q >= 1) slots.add(((q - 1) % S) + 1);
  }
  return [...slots].sort((a, b) => a - b);
}
