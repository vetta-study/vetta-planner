// A student's personal TUMonline calendar feed → the minimised event rows the
// personal calendar stores (integrations spec §I3.3 "Parsing"). The RFC 5545
// reading is the shared parser's (src/lib/timetable/icsParse.js, detail mode);
// this module only decides what of an event is kept.
//
// Data minimisation: DESCRIPTION and URL are read only for course references
// (module codes, TUMonline LV numbers), never kept as text; ATTENDEE,
// ORGANIZER, VALARM and ATTACH never leave the parser. Titles are cut to 200
// and locations to 128 characters, control characters already turned into
// spaces by the parser.
//
// Every instance carries `key`: the UID for a single event, UID|original start
// for a recurring one (the same key its RECURRENCE-ID override has), so the
// service can hash it into a stable uid_hash.

import { parseIcs } from "../../../src/lib/timetable/icsParse.js";

const TZ = "Europe/Berlin"; // floating times, and the wall time of the window
const MAX_REFS = 10;

/** The first `max` characters of an already cleaned text. */
const cut = (text, max) => (text.length <= max ? text : Array.from(text).slice(0, max).join(""));

const word = (alternatives) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${alternatives})(?=$|[^\\p{L}\\p{N}])`, "iu");
const KIND_RULES = [
  ["exam", word("Prüfung|Pruefung|Klausur|Exam|Examen|Midterm")],
  ["lab", word("PR|Praktikum|Lab|Labor|Laboratory")],
  ["tutorial", word("UE|Übung|Uebung|Tutorial|Tutorium|Zentralübung|ZU|Exercise")],
  ["lecture", word("VO|VI|Vorlesung|Lecture")],
  ["other", word("SE|Seminar|Projekt|Project|Kolloquium")],
];

/** lecture | tutorial | lab | exam | other | null, from SUMMARY and CATEGORIES. */
export function kindOf(summary, categories) {
  const text = `${summary || ""} ${categories || ""}`;
  for (const [kind, re] of KIND_RULES) if (re.test(text)) return kind;
  return null;
}

// An LV number is 6-12 digits not glued to other digits, dots or a "+".
const LV_DIGITS = String.raw`(?<![\d.+])\d{6,12}(?![\d.])`;
// Labelled: "LV 950712345", "LV-Nr.: 950712345", "Nr. 950712345", "LvNr=950712345",
// "/courses/950712345" in a URL.
const LV_LABELLED = new RegExp(
  String.raw`(?:\bLV[\s-]*(?:Nr\.?|Nummer)?|\bNr\.?|lvnr|lv_?id|courses?/|lv/)\s*[:=#/]?\s*(${LV_DIGITS})`,
  "gi"
);
const LV_GENERIC = new RegExp(LV_DIGITS, "g");

/** YYYYMMDD with a real month and day: a date stamp, not an LV number. */
const isDateStamp = (digits) =>
  digits.length === 8 && /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(digits);

const PHONE_LABEL = /(?:tel|phone|fon|fax|mobil|handy)[a-z.]*[\s.:]*[+\d\s()/-]*$/i;
// A country or area code right before the run: "+49 89 ", "089 ", "(089) ".
const PHONE_PREFIX = /(?:^|[\s(])\(?(?:\+\d{1,3}|0\d{1,5})\)?[\s/-]+(?:\d{1,5}[\s/-]+)?$/;

/** A run after "+", a "00" prefix, a phone label or an area code is a telephone number. */
const isPhoneLike = (text, index, digits) => {
  const before = text.slice(Math.max(0, index - 40), index);
  return text[index - 1] === "+" || digits.startsWith("00") || PHONE_LABEL.test(before) || PHONE_PREFIX.test(before);
};

/** Course references for the matcher: module codes and LV numbers (never the text itself). */
export function refsOf(...texts) {
  const codes = new Set();
  const lvIds = new Set();
  const addLv = (digits) => {
    if (lvIds.size < MAX_REFS && !isDateStamp(digits)) lvIds.add(digits);
  };
  const strings = texts.map((t) => String(t || ""));
  for (const s of strings) {
    // Module-code shaped tokens (MW1420, IN2346, CIT4130001, AE4ASM010); the
    // matcher only accepts one that is a code of this tenant's catalogue.
    for (const m of s.matchAll(/\b[A-Z]{2,5}\d[A-Z0-9]{2,8}\b/g)) if (codes.size < MAX_REFS) codes.add(m[0]);
  }
  // Labelled numbers first (the matcher takes the first LV that maps to a course),
  // then any other digit run that is not a date stamp or a phone number.
  for (const s of strings) for (const m of s.matchAll(LV_LABELLED)) addLv(m[1]);
  for (const s of strings) for (const m of s.matchAll(LV_GENERIC)) if (!isPhoneLike(s, m.index, m[0])) addLv(m[0]);
  return { codes: [...codes], lvIds: [...lvIds] };
}

const isoDate = (date) => new Date(date).toISOString().slice(0, 10);

/**
 * Parse a feed. Options: maxEvents (instances inside the window; more →
 * IcsError too_many_events), windowStart / windowEnd (Date).
 * Returns instances sorted by start: { key, startsAt, endsAt, allDay, title,
 * location, status, kind, refs: { codes, lvIds } }.
 */
export function feedEvents(text, { maxEvents = 3000, windowStart, windowEnd } = {}) {
  const window = {};
  if (windowStart) window.from = isoDate(windowStart);
  if (windowEnd) window.to = isoDate(windowEnd);
  // The shared parser returns (and counts against maxEvents) nothing that starts
  // after window.to, single events included, so the cap is about the window.
  const { events } = parseIcs(text, { tz: TZ, window, maxEvents, detail: true });
  return events.map((e) => ({
    key: e.key,
    startsAt: new Date(e.start),
    endsAt: new Date(e.end),
    allDay: e.allDay,
    title: cut(e.summary, 200) || "—",
    location: cut(e.location, 128) || null,
    status: e.status,
    kind: kindOf(cut(e.summary, 400), cut(e.categories, 200)),
    refs: refsOf(e.summary, e.description, e.url),
  }));
}
