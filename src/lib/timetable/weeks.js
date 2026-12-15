// Lecture weeks of a term: week k is the k-th Monday-to-Sunday week counted
// from the week that contains lecture_start (k = 1..N). The `weeks` filter on
// a session stores these indexes, never ISO week numbers: ISO numbers wrap
// at New Year (42..53, 1..6 in WiSe 2026/27) and cannot be compared with <.

import { addDays, mondayOf, toDayNumber } from "./dates.js";

export function lectureWeeks(term) {
  const last = toDayNumber(mondayOf(term.lectureEnd));
  const out = [];
  let monday = mondayOf(term.lectureStart);
  for (let k = 1; toDayNumber(monday) <= last; k++) {
    out.push({ index: k, monday });
    monday = addDays(monday, 7);
  }
  return out;
}

export function weekCount(term) {
  return lectureWeeks(term).length;
}

export function inHoliday(term, iso) {
  const d = toDayNumber(iso);
  return (term.holidays || []).some((h) => d >= toDayNumber(h.from) && d <= toDayNumber(h.to));
}
