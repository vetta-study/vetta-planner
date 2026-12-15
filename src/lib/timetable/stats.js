// Summary figures for one term. Averages divide by the term's lecture-week
// count, so a course that meets every other week counts half.

const round1 = (v) => Math.round(v * 10) / 10;

export function termStats({ entries, weekCount, clashCount, ec }) {
  const weeks = Math.max(1, weekCount);
  let minutes = 0;
  let occurrences = 0;
  const days = new Map();
  for (const e of entries) {
    if (!e.dates.length) continue;
    minutes += (e.endMin - e.startMin) * e.dates.length;
    occurrences += e.dates.length;
    const d = days.get(e.weekday) || { start: 1440, end: 0 };
    days.set(e.weekday, { start: Math.min(d.start, e.startMin), end: Math.max(d.end, e.endMin) });
  }
  let longestDay = null;
  for (const [weekday, d] of days) {
    const span = d.end - d.start;
    if (!longestDay || span > longestDay.minutes) longestDay = { weekday, minutes: span };
  }
  const spans = [...days.values()];
  return {
    hoursPerWeek: round1(minutes / 60 / weeks),
    sessionsPerWeek: round1(occurrences / weeks),
    freeWeekdays: [1, 2, 3, 4, 5].filter((d) => !days.has(d)),
    longestDay,
    earliestStart: spans.length ? Math.min(...spans.map((d) => d.start)) : null,
    latestEnd: spans.length ? Math.max(...spans.map((d) => d.end)) : null,
    clashCount,
    ec: round1(ec),
  };
}
