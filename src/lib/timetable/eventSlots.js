// Dated events -> weekly slots (the rows of the sessions CSV contract, ./csv.js).
// Moved out of scripts/tum-timetable-fetch.mjs (eventsToCsv) so the `timetable-feed`
// connector's ICS path and the fetch script collapse events one way: events of
// one (module, kind, group, weekday, start, end) become ONE slot whose `weeks`
// are the lecture-week indexes it occurs in ("all" when it occurs in every
// teaching week), with the most frequent room. Pure.
//
// An event is { code, kind, group, from: "YYYY-MM-DDTHH:MM", to: "YYYY-MM-DDTHH:MM", room }
// in the term's local wall time. A Sunday event, or one outside the lecture
// period lectureStart..lectureEnd (both inclusive), is dropped.
//
// `term` is { lectureStart, lectureEnd, holidays: [{ from, to }] } (ISO dates).

import { addDays, isoWeekday, mondayOf, toDayNumber } from "./dates.js";
import { inHoliday, weekCount } from "./weeks.js";

const WEEK_DAYS = 7;

// Inside the lecture period, both ends inclusive. The one bound for events and
// teaching days alike (a lecture period need not start on a Monday or end on a
// Friday, so the week index alone is not enough).
const inLecturePeriod = (term, day) => day >= term.lectureStart && day <= term.lectureEnd;

function addToSlots(byCode, e, term, firstMonday) {
  const [date, start] = e.from.split("T");
  const end = e.to.split("T")[1];
  const weekday = isoWeekday(date);
  const week = Math.floor((toDayNumber(date) - toDayNumber(firstMonday)) / WEEK_DAYS) + 1;
  // the lecture period also bounds the week: it lies in weeks 1..weekCount(term)
  if (weekday === 7 || !inLecturePeriod(term, date)) return;
  const key = [e.kind, e.group, weekday, start.slice(0, 5), end.slice(0, 5)].join("|");
  if (!byCode.has(e.code)) byCode.set(e.code, new Map());
  const slots = byCode.get(e.code);
  if (!slots.has(key)) slots.set(key, { weeks: new Set(), rooms: {} });
  const slot = slots.get(key);
  slot.weeks.add(week);
  if (e.room) slot.rooms[e.room] = (slot.rooms[e.room] || 0) + 1;
}

// Which weeks the slot would run in if it were taught every teaching week.
function teachingWeeks(term, firstMonday, count, weekday) {
  const out = [];
  for (let w = 1; w <= count; w++) {
    const day = addDays(firstMonday, (w - 1) * WEEK_DAYS + (weekday - 1));
    if (!inHoliday(term, day) && inLecturePeriod(term, day)) out.push(w);
  }
  return out;
}

// Per kind: does any slot of that kind carry a group? (an ungrouped slot beside grouped ones is "Std")
function groupedKinds(slots) {
  const mixed = {};
  for (const k of slots.keys()) {
    const [kind, group] = k.split("|");
    mixed[kind] ||= false;
    if (group) mixed[kind] = true;
  }
  return mixed;
}

function slotRows(code, slots, term, firstMonday, count) {
  const mixed = groupedKinds(slots);
  const rows = [];
  for (const [k, s] of slots) {
    const [kind, rawGroup, weekday, start, end] = k.split("|");
    const group = !rawGroup && mixed[kind] ? "Std" : rawGroup;
    const teaching = teachingWeeks(term, firstMonday, count, Number(weekday));
    const weeks = teaching.every((w) => s.weeks.has(w)) ? "all" : [...s.weeks].sort((a, b) => a - b).join(";");
    const room = Object.entries(s.rooms).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    rows.push({ code, kind, group, weekday: Number(weekday), start, end, weeks, room: room.slice(0, 128) });
  }
  return rows;
}

/** @returns {{ rows: object[], codes: Set<string> }}  rows in sessionCsvRow's field shape, ordered by module code */
export function eventsToSlotRows(events, term) {
  const firstMonday = mondayOf(term.lectureStart);
  const count = weekCount(term);
  const byCode = new Map();
  for (const e of events) addToSlots(byCode, e, term, firstMonday);
  const rows = [...byCode]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .flatMap(([code, slots]) => slotRows(code, slots, term, firstMonday, count));
  return { rows, codes: new Set(byCode.keys()) };
}
