// A timetable feed body -> canonical session records (docs/integrations/03-spec.md
// §I2c). Pure: no I/O, so the connector's tests run on fixtures.
//
// Both formats end in the SAME sessions-CSV contract (SESSION_CSV_HEADER,
// src/lib/timetable/csv.js) and go through the SAME parser and planner as the
// hand-run importer (src/lib/timetable/csvImport.js):
//   csv  the body is that CSV;
//   ics  parseIcs -> dated events -> eventsToSlotRows (the fetch script's slot
//        collapsing) -> that CSV.
// Any parse or plan error rejects the whole feed — the importer's rule: nothing
// is written from a feed that is partly wrong. (For ICS, events whose module
// code is not in the catalogue are counted and skipped first: a calendar of a
// faculty always holds events of modules this tenant does not teach.)

import { SESSION_CSV_HEADER, sessionCsvRow } from "../../../../src/lib/timetable/csv.js";
import { parseImportCsv, planImport } from "../../../../src/lib/timetable/csvImport.js";
import { addDays } from "../../../../src/lib/timetable/dates.js";
import { eventsToSlotRows } from "../../../../src/lib/timetable/eventSlots.js";
import { parseIcs } from "../../../../src/lib/timetable/icsParse.js";
import { slotKey } from "../../../../src/lib/timetable/rows.js";
import { weekCount } from "../../../../src/lib/timetable/weeks.js";

// The module-code shapes a feed may be read with. A tenant admin picks one by
// name (config.icsCodePattern) and may add a literal prefix; a free regular
// expression is never accepted, since no heuristic tells a safe one from one
// that backtracks for minutes ((\w*\w*\w*X)). Every quantifier here is bounded
// and no two adjacent ones overlap, so a match is linear in the summary.
//   generic  2-4 capitals + 3-6 digits (the default, MW1420, AE4010)
//   tum      2-4 capitals + 3-7 digits (tum.json: MW1420, BV640007, CIT4230000)
//   tudelft  2-4 capitals + 3-4 digits, optional -NN (tudelft-ide.json: IDE1234-10)
export const CODE_PATTERNS = Object.freeze({
  generic: "[A-Z]{2,4}\\d{3,6}",
  tum: "[A-Z]{2,4}\\d{3,7}",
  tudelft: "[A-Z]{2,4}\\d{3,4}(?:-\\d{2})?",
});
const DEFAULT_CODE_PATTERN = "generic";
export const DEFAULT_KIND_MAP = {
  VO: "lecture",
  Vorlesung: "lecture",
  Lecture: "lecture",
  UE: "tutorial",
  Übung: "tutorial",
  Tutorial: "tutorial",
  PR: "lab",
  Praktikum: "lab",
  Lab: "lab",
};
const WINDOW_MARGIN_DAYS = 7;
// A summary is read on this many chars at most.
const SUMMARY_MAX = 300;
// "Gruppe 1", "Group 2", "Gr. 3", "Gruppe A": parallel groups of one series.
const GROUP = /(?<![\p{L}\p{N}])(?:gruppe|group|gr\.?)\s?(\d{1,3}|\p{L})(?![\p{L}\p{N}])/iu;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The code matcher for a vetted pattern name and an optional literal prefix (compiled once per feed). */
function codeMatcher(pattern = DEFAULT_CODE_PATTERN, prefix = "") {
  if (!Object.hasOwn(CODE_PATTERNS, pattern)) throw new Error(`unknown code pattern ${pattern}`);
  const lead = prefix ? `(?<![\\p{L}\\p{N}])${escapeRegex(prefix)}\\s?` : "\\b";
  return new RegExp(`${lead}(${CODE_PATTERNS[pattern]})\\b`, "u");
}

// One literal, whole-word, case-insensitive matcher per kind-map key (compiled once per feed).
function kindMatchers(kindMap) {
  return Object.entries(kindMap).map(([key, kind]) => ({
    kind,
    length: key.length,
    re: new RegExp(`(?<!\\p{L})${escapeRegex(key)}(?!\\p{L})`, "iu"),
  }));
}

// The kind word that comes first in the summary ("Übung zur Vorlesung" is a
// tutorial); on a tie the longer, more specific key. No kind word: a lecture.
function kindOf(summary, matchers) {
  let best = null;
  for (const m of matchers) {
    const at = m.re.exec(summary)?.index;
    if (at === undefined) continue;
    if (!best || at < best.at || (at === best.at && m.length > best.length)) best = { at, ...m };
  }
  return best?.kind || "lecture";
}

const groupOf = (summary) => {
  const m = GROUP.exec(summary);
  return m ? `G${m[1].toUpperCase()}` : "";
};

// ICS body -> sessions CSV text + counts of what was left out.
export function icsToCsv(text, term, { codePattern, codePrefix, kindMap, knownCodes }) {
  const codeRe = codeMatcher(codePattern, codePrefix);
  const kinds = kindMatchers(kindMap);
  const { events, skipped } = parseIcs(text, {
    tz: term.timezone,
    window: { from: term.lectureStart, to: addDays(term.lectureEnd, WINDOW_MARGIN_DAYS) },
  });
  const dated = [];
  const bump = (reason) => {
    skipped[reason] = (skipped[reason] || 0) + 1;
  };
  for (const e of events) {
    const summary = e.summary.slice(0, SUMMARY_MAX);
    const code = codeRe.exec(summary)?.[1] || null;
    if (!code) bump("no_code");
    else if (!knownCodes.has(code)) bump("unknown_course");
    else
      dated.push({
        code,
        kind: kindOf(summary, kinds),
        group: groupOf(summary),
        from: e.from,
        to: e.to,
        room: e.location,
      });
  }
  const { rows } = eventsToSlotRows(dated, term);
  return { csv: slotsCsv(rows), skipped };
}

// "<code>|<group>|<kind>|<n>": n is the slot's ordinal inside its (code, group, kind) series.
// Identical rows collapse to one, as in the hand-run importer's planCourse
// (scripts/timetable-import.mjs): they would be indistinguishable sessions.
function recordsOf(code, sessions, term) {
  const seen = new Map();
  const slots = new Set();
  const out = [];
  for (const s of sessions) {
    const key = slotKey(s);
    if (slots.has(key)) continue;
    slots.add(key);
    const family = `${code}|${s.groupLabel || ""}|${s.kind}`;
    const n = (seen.get(family) || 0) + 1;
    seen.set(family, n);
    out.push({
      externalId: `${family}|${n}`,
      term: { year: term.academicYear, slot: term.catalogueSlot },
      courseCode: code,
      kind: s.kind,
      groupLabel: s.groupLabel,
      weekday: s.weekday,
      startMin: s.startMin,
      endMin: s.endMin,
      weeks: s.weeks,
      room: s.room,
    });
  }
  return out;
}

/** A sessions CSV → canonical records, through the importer's parser and planner. Any problem → no records. */
export function recordsFromCsv(csv, { term, knownCodes }) {
  const parsed = parseImportCsv(csv);
  const plan = planImport(parsed.rows, parsed.errors, knownCodes, weekCount(term));
  if (plan.errors.length) return { records: [], errors: plan.errors };
  const records = [...plan.byCode]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .flatMap(([code, sessions]) => recordsOf(code, sessions, term));
  return { records, errors: [] };
}

const slotsCsv = (rows) => `${[SESSION_CSV_HEADER, ...rows.map(sessionCsvRow)].join("\n")}\n`;

/**
 * Dated events of ONE term ({ code, kind, group, from, to, room } in the term's wall time) →
 * canonical records. Modules outside the catalogue are skipped and counted (a source system
 * lists far more modules than one tenant teaches); anything else wrong rejects the lot.
 * @returns {{ records: object[], errors: string[], skipped: Record<string, number> }}
 */
export function eventsToRecords(events, { term, knownCodes }) {
  const kept = events.filter((e) => knownCodes.has(e.code));
  const skipped = events.length > kept.length ? { unknown_course: events.length - kept.length } : {};
  const { rows } = eventsToSlotRows(kept, term);
  return { ...recordsFromCsv(slotsCsv(rows), { term, knownCodes }), skipped };
}

/**
 * @param {string} text  the feed body
 * @param {{ format: "csv"|"ics", term: object, knownCodes: Set<string>, codePattern?: keyof CODE_PATTERNS,
 *   codePrefix?: string, kindMap?: object }} opts
 *   term: a timetable_terms row (TIMETABLE_TERM_COLUMNS shape); codePrefix: literal text before the code
 * @returns {{ records: object[], errors: string[], skipped: Record<string, number> }}
 *   a feed with any error yields no records; an unreadable ICS body throws IcsError
 */
export function feedToRecords(text, { format, term, knownCodes, codePattern, codePrefix, kindMap }) {
  const converted =
    format === "ics"
      ? icsToCsv(text, term, { codePattern, codePrefix, kindMap: kindMap || DEFAULT_KIND_MAP, knownCodes })
      : { csv: text, skipped: {} };
  return { ...recordsFromCsv(converted.csv, { term, knownCodes }), skipped: converted.skipped };
}
