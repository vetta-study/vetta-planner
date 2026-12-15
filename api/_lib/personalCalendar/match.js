// Event → course matching for the personal calendar (integrations spec §I3.3
// "Matching", data model §4.10). Three rules, in order, and never fuzzy:
//   1. code     a module-code reference (SUMMARY/DESCRIPTION/URL) that IS a
//               code of this tenant's catalogue;
//   2. offering a TUMonline LV number that external_ids(namespace 'tumonline',
//               entity 'offering') maps to a course of this tenant (I2a);
//   3. title    the exact normalised title (lower case, accents/umlauts folded,
//               a trailing type suffix and group suffix stripped) equals one —
//               and only one — course name (EN or DE) of this tenant.
// A title match is shown as "matched by name" and never preselected.
// Pure: the caller loads only THIS tenant's rows (store.js).

// Shared with the client's clash exemption (src/lib/timetable/personal.js).
import { normaliseTitle } from "../../../src/lib/timetable/titleKey.js";

// Title → code, dropping any title two different courses share (ambiguous).
function titleIndex(courses) {
  const index = new Map();
  const ambiguous = new Set();
  for (const c of courses) {
    for (const name of [c.name, c.deName]) {
      const key = normaliseTitle(name);
      if (!key || key.length < 3) continue;
      if (index.has(key) && index.get(key) !== c.code) ambiguous.add(key);
      else index.set(key, c.code);
    }
  }
  for (const key of ambiguous) index.delete(key);
  return index;
}

/**
 * courses: [{ code, name, deName }] of THIS tenant; offerings: Map(lvId → code)
 * of THIS tenant. Returns event → { courseCode, matchKind } or null.
 */
export function buildMatcher({ courses, offerings = new Map() }) {
  const codes = new Set(courses.map((c) => c.code));
  const titles = titleIndex(courses);
  return function match(event) {
    for (const code of event.refs?.codes || []) if (codes.has(code)) return { courseCode: code, matchKind: "code" };
    for (const lv of event.refs?.lvIds || []) {
      const code = offerings.get(lv);
      if (code && codes.has(code)) return { courseCode: code, matchKind: "offering" };
    }
    const byTitle = titles.get(normaliseTitle(event.title));
    return byTitle ? { courseCode: byTitle, matchKind: "title" } : null;
  };
}

const STRENGTH = { code: 3, offering: 2, title: 1 };

/** The local "YYYY-MM-DD" of an instant in `tz`. */
export function localDate(date, tz = "Europe/Berlin") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    date
  );
}

// The published term a date belongs to: inside its lecture period, else the
// nearest one within 45 days (exams after the lecture period).
export function termForDate(date, terms) {
  const MARGIN_DAYS = 45;
  const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const d = day(date);
  let best = null;
  for (const t of terms) {
    const gap = Math.max(day(t.lectureStart) - d, d - day(t.lectureEnd), 0);
    if (gap <= MARGIN_DAYS && (!best || gap < best.gap)) best = { gap, term: t };
  }
  return best ? { academicYear: best.term.academicYear, slot: best.term.catalogueSlot } : null;
}

function addCourseEvent(byCode, e, tz) {
  const date = localDate(new Date(e.startsAt), tz);
  const cur = byCode.get(e.courseCode) || {
    kinds: new Set(),
    dates: new Set(),
    firstDate: date,
    matchKind: e.matchKind,
  };
  if (e.kind) cur.kinds.add(e.kind);
  if (e.kind !== "exam") cur.dates.add(date);
  if (date < cur.firstDate) cur.firstDate = date;
  if (STRENGTH[e.matchKind] > STRENGTH[cur.matchKind]) cur.matchKind = e.matchKind;
  byCode.set(e.courseCode, cur);
}

function termsOf(dates, terms) {
  const out = new Map();
  for (const date of dates) {
    const t = termForDate(date, terms);
    if (t) out.set(`${t.academicYear}|${t.slot}`, t);
  }
  return [...out.values()].sort((a, b) => a.academicYear - b.academicYear || a.slot - b.slot);
}

/**
 * The "Courses you are registered for" view. events: rows with courseCode,
 * matchKind, kind, startsAt, title, status; catalogue: Map(code → { name, ec })
 * of this tenant; terms: published timetable terms.
 */
export function summariseCourses(events, catalogue, terms, { tz = "Europe/Berlin", maxUnmatched = 50 } = {}) {
  const byCode = new Map();
  const unmatched = new Map();
  for (const e of events) {
    if (e.status === "cancelled") continue;
    if (e.courseCode && catalogue.has(e.courseCode)) addCourseEvent(byCode, e, tz);
    else unmatched.set(e.title, (unmatched.get(e.title) || 0) + 1);
  }
  const courses = [...byCode].map(([code, c]) => ({
    code,
    name: catalogue.get(code).name,
    ec: catalogue.get(code).ec,
    kinds: [...c.kinds].sort(),
    firstDate: c.firstDate,
    terms: termsOf(c.dates.size ? c.dates : [c.firstDate], terms),
    matchKind: c.matchKind,
  }));
  courses.sort((a, b) => a.firstDate.localeCompare(b.firstDate) || a.code.localeCompare(b.code));
  const rest = [...unmatched].map(([title, count]) => ({ title, count }));
  rest.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  return { courses, unmatched: rest.slice(0, maxUnmatched) };
}
