// The student's own TUMonline calendar inside the Vetta timetable
// (docs/integrations/03-spec.md §I3.4). Pure:
//   - personalEntries: dated events → weekly blocks of one term, in the
//     term's own time zone, shaped like view.js entries so WeekGrid/DayList
//     draw them and findSessionClashes checks them;
//   - withPersonalOverlay: the timetable model with those blocks added and
//     every clash (and the plan-wide clash list) recomputed;
//   - plannedAdds / addCalendarCourses: "Add to my plan" through the planner's
//     own addManyToPlan — never a direct plan write, so placement and
//     validation are exactly a Browse add's, applied as one plan change.

import { periodForTerm } from "./anchor.js";
import { findSessionClashes } from "./clash.js";
import { normaliseTitle } from "./titleKey.js";
import { collectClashes } from "./view.js";

const EMPTY = Object.freeze([]);
const formatters = new Map();

function formatterFor(tz) {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short",
      })
    );
  }
  return formatters.get(tz);
}

const WEEKDAY = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** An instant → { date: "YYYY-MM-DD", weekday 1–7, min } in `tz`. */
export function localParts(iso, tz) {
  const p = {};
  for (const x of formatterFor(tz).formatToParts(new Date(iso))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAY[p.weekday], min: (+p.hour % 24) * 60 + +p.minute };
}

function blockKey(e, start, endMin) {
  return [e.title, e.courseCode || "", start.weekday, start.min, endMin, e.status === "cancelled" ? "x" : ""].join("|");
}

/**
 * Timed events inside the term's lecture period → one block per (title,
 * weekday, start, end, cancelled), with its concrete dates. Sundays and
 * all-day events are left out (the grid has no row for them).
 */
export function personalEntries(events, term) {
  const tz = term.timezone || "Europe/Berlin";
  const blocks = new Map();
  for (const e of events || EMPTY) {
    if (e.allDay) continue;
    const start = localParts(e.startsAt, tz);
    if (start.date < term.lectureStart || start.date > term.lectureEnd || start.weekday === 7) continue;
    const end = localParts(e.endsAt, tz);
    const endMin = end.date === start.date ? Math.max(end.min, start.min + 1) : 24 * 60;
    const key = blockKey(e, start, endMin);
    if (!blocks.has(key)) {
      blocks.set(key, {
        id: `pc${e.id}`,
        code: e.courseCode || e.title,
        name: e.title,
        title: e.title,
        kind: e.kind && e.kind !== "other" ? e.kind : "lecture",
        groupLabel: null,
        weekday: start.weekday,
        startMin: start.min,
        endMin,
        room: e.location || null,
        dates: [],
        personal: true,
        cancelled: e.status === "cancelled",
      });
    }
    blocks.get(key).dates.push(start.date);
  }
  return [...blocks.values()].map((b) => ({ ...b, dates: [...new Set(b.dates)].sort() }));
}

const MIN_CONTAINED = 8;

/** Same name, or one is the other plus whole words ("Fluid Mechanics" / "Fluid Mechanics Lab Course"), the shorter one long enough to mean it. */
function sameCourseName(a, b) {
  const x = normaliseTitle(a);
  const y = normaliseTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= MIN_CONTAINED && ` ${long} `.includes(` ${short} `);
}

// A calendar event the server could not match to a catalogue course still IS
// the planned course when its title reads like that course's name; the two
// then meet at the same time by definition. Only that pair is exempt: a real
// clash with a differently named course in the same slot stays.
//
// Two TUMonline events never clash with each other here: neither is a planned
// course, and these clashes feed the plan's own clash count and list.
const notAPlanClash = (x, y) => {
  if (x.personal && y.personal) return true;
  if (!x.personal && !y.personal) return false;
  const [mine, planned] = x.personal ? [x, y] : [y, x];
  return sameCourseName(mine.title, planned.name);
};

function overlayView(view, events) {
  const personal = personalEntries(events, view.term);
  if (!personal.length) return view;
  const live = personal.filter((b) => !b.cancelled);
  const clashes = findSessionClashes([...view.entries, ...live], { ignorePair: notAPlanClash });
  const clashCount = clashes.length + view.examClashes.length;
  return { ...view, personal, clashes, stats: { ...view.stats, clashCount } };
}

/** The model with the personal layer laid over each term; the same object when there is nothing to lay. */
export function withPersonalOverlay(model, events) {
  if (!model || !events?.length) return model;
  const views = model.views.map((v) => overlayView(v, events));
  if (views.every((v, i) => v === model.views[i])) return model;
  return { ...model, views, ...collectClashes(views) };
}

/**
 * The plan column each matched course would land in: its first term through
 * the timetable anchor, or null (then addToPlan's own default placement).
 */
export function plannedAdds(courses, { anchor, slotsPerYear, periodCount }) {
  return courses.map((c) => {
    const term = c.terms?.[0];
    if (!term || !anchor || !slotsPerYear) return { code: c.code, period: null };
    const period = periodForTerm({ academicYear: term.academicYear, catalogueSlot: term.slot }, anchor, slotsPerYear);
    return { code: c.code, period: period >= 1 && period <= periodCount ? period : null };
  });
}

/**
 * "Add {n} courses to my plan": the codes go to the planner's addManyToPlan
 * as ONE change — the Browse path's placement rules (a column the course is
 * not offered in is ignored) and one live validation/reconcile over the plan
 * with all of them. Codes not in the catalogue, already in the plan, or
 * repeated are skipped. → the codes the planner added.
 */
export function addCalendarCourses(items, { catalogue, planCodes, addManyToPlan }) {
  const byCode = new Map((catalogue || EMPTY).map((c) => [c.code, c]));
  const picked = new Map();
  for (const { code, period } of items) {
    const course = byCode.get(code);
    if (!course || planCodes.has(code) || picked.has(code)) continue;
    picked.set(code, { course, targetQ: period ?? undefined });
  }
  if (!picked.size) return [];
  return addManyToPlan([...picked.values()], "tumonline_calendar");
}
