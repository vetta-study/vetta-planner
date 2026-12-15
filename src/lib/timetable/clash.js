// Time clashes between DIFFERENT courses. Two placed sessions clash when
// they share a weekday, their times overlap (touching ends do not count),
// and they meet on at least one common date. Dates already reflect the
// weeks filter and holidays, so week-A/week-B alternation never
// false-positives.

// The one "no clashes" map (courseCode -> clash[]): the context default and
// useTimetable's fallback share it, so memo'd consumers see a stable value.
export const EMPTY_CLASHES = new Map();

function overlaps(a, b) {
  return a.startMin < b.endMin && b.startMin < a.endMin;
}

// ignorePair(x, y) -> true leaves a pair out of the check (the personal layer
// uses it so an event of a course that is already planned never clashes with it).
export function findSessionClashes(entries, { ignorePair } = {}) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const x = entries[i];
      const y = entries[j];
      if (x.code === y.code || x.weekday !== y.weekday || !overlaps(x, y)) continue;
      if (ignorePair?.(x, y)) continue;
      const yDates = new Set(y.dates);
      if (!x.dates.some((d) => yDates.has(d))) continue;
      const [a, b] = x.code < y.code ? [x.code, y.code] : [y.code, x.code];
      const startMin = Math.max(x.startMin, y.startMin);
      const key = `${a}|${b}|${x.weekday}|${startMin}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: "session", a, b, weekday: x.weekday, startMin, endMin: Math.min(x.endMin, y.endMin) });
    }
  }
  return out;
}

export function findExamClashes(exams) {
  const out = [];
  for (let i = 0; i < exams.length; i++) {
    for (let j = i + 1; j < exams.length; j++) {
      const x = exams[i];
      const y = exams[j];
      if (x.code === y.code || x.date !== y.date || !overlaps(x, y)) continue;
      const [a, b] = x.code < y.code ? [x.code, y.code] : [y.code, x.code];
      out.push({
        kind: "exam",
        a,
        b,
        date: x.date,
        startMin: Math.max(x.startMin, y.startMin),
        endMin: Math.min(x.endMin, y.endMin),
      });
    }
  }
  return out;
}

const sameClash = (x, y) =>
  x.kind === y.kind &&
  x.a === y.a &&
  x.b === y.b &&
  x.weekday === y.weekday &&
  x.date === y.date &&
  x.startMin === y.startMin &&
  x.endMin === y.endMin;

// Two clash lists with the same clashes in the same order (termLabel
// included, for the plan-wide list), so a caller can keep the previous one.
export function sameClashList(a, b) {
  if (a === b) return true;
  return a.length === b.length && a.every((x, i) => sameClash(x, b[i]) && x.termLabel === b[i].termLabel);
}

// Two courseCode -> clash[] maps with the same contents, so a caller can keep
// the previous Map and spare every context consumer a re-render.
export function sameClashes(a, b) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [code, list] of a) {
    const other = b.get(code);
    if (!other || !sameClashList(list, other)) return false;
  }
  return true;
}
