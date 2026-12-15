// Concrete dates of a weekly session inside a term.

import { addDays, toDayNumber } from "./dates.js";
import { inHoliday, lectureWeeks } from "./weeks.js";

// Every weekly slot inside [lectureStart, lectureEnd], BEFORE the weeks filter
// and holidays. ics.js needs these to emit EXDATEs for the removed ones.
export function weeklyCandidates(session, term) {
  const start = toDayNumber(term.lectureStart);
  const end = toDayNumber(term.lectureEnd);
  return lectureWeeks(term)
    .map((w) => ({ week: w.index, date: addDays(w.monday, session.weekday - 1) }))
    .filter((c) => {
      const d = toDayNumber(c.date);
      return d >= start && d <= end;
    });
}

export function sessionDates(session, term) {
  const only = Array.isArray(session.weeks) ? new Set(session.weeks) : null;
  return weeklyCandidates(session, term)
    .filter((c) => (!only || only.has(c.week)) && !inHoliday(term, c.date))
    .map((c) => c.date);
}
