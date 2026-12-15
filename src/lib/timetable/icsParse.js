// RFC 5545 subset parser, shared by the timetable feed (docs/integrations/03-spec.md
// §I2c) and the personal-calendar import (§I3.3). Reads VEVENTs and turns them
// into dated occurrences in the caller's wall time:
//
//   UID, DTSTART / DTEND or DURATION (floating, UTC "Z", TZID=… as an IANA name, a
//   Windows name such as "W. Europe Standard Time" or an Outlook "(UTC+01:00)
//   Amsterdam, Berlin…" label; VALUE=DATE is all-day), RRULE FREQ=WEEKLY|DAILY|
//   MONTHLY|YEARLY with INTERVAL, BYDAY (MONTHLY/YEARLY: ordinals like 2TU, -1FR),
//   BYMONTHDAY, BYMONTH, BYSETPOS, UNTIL, COUNT; EXDATE;
//   RECURRENCE-ID (a moved or cancelled instance replaces the master's occurrence);
//   SUMMARY, LOCATION, STATUS.
//
// Default mode (the timetable feed) skips what a timetable cannot use — all-day,
// cancelled, no end, multi-day — and counts it under `skipped`. Two things are
// kept but approximated, and counted under `notes` (they are not skips): a TZID
// that names no known zone is read in the caller's `tz` (`tz_fallback`), and a rule
// this parser cannot expand (another FREQ, an unparseable or unsupported BY part)
// yields its first instance, the DTSTART one (`rrule_first_only`). `detail: true` (the personal calendar) keeps all-day, cancelled and
// multi-day events and adds uid / key / status / allDay / start / end, plus the
// DESCRIPTION, URL and CATEGORIES text for the caller to mine and drop.
// Nested components (VALARM), ATTENDEE, ORGANIZER and ATTACH never leave this
// module. Recurrences keep their wall time across a DST change (a "10:00
// Europe/Berlin" lecture stays at 10:00), a UTC-based one keeps its UTC time,
// as RFC 5545 says. Pure; no I/O.
//
// A hostile feed is bounded: at most MAX_EVENTS VEVENTs, a per-rule step cap, a
// feed-wide expansion budget (every generated instance and EXDATE value spends
// one, in or out of the window), `maxEvents` occurrences out, text cut to a
// fixed length, and parameter splitting in one linear pass.

import { addDays, isoWeekday, mondayOf } from "./dates.js";

export const MAX_EVENTS = 5000;
const MAX_OCCURRENCES = 20_000;
const MAX_WEEKS = 600;
const MAX_MONTHS = 144; // ≈ MAX_WEEKS, in months
const MAX_YEARS = 50;
const BUDGET_PER_OCCURRENCE = 10;
const TEXT_MAX = 1000;
const DETAIL_TEXT_MAX = 4000;
const DAY_CODES = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const STATUSES = new Set(["confirmed", "tentative", "cancelled"]);

export class IcsError extends Error {
  /** @param {"not_ical"|"too_many_events"} code */
  constructor(code) {
    super(code);
    this.name = "IcsError";
    this.code = code;
  }
}

// ---- time zones (by name, through Intl) ----------------------------------

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(
      tz,
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    );
  }
  return formatters.get(tz);
}

function offsetMs(utcMs, tz) {
  if (tz === "UTC") return 0;
  const parts = formatter(tz).formatToParts(new Date(utcMs));
  const n = (type) => Number(parts.find((p) => p.type === type).value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The UTC instant (ms) of a wall date + minutes-after-midnight in `tz`. Throws RangeError for an unknown zone. */
export function wallToUtc(date, min, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, min);
  const first = naive - offsetMs(naive, tz);
  return naive - offsetMs(first, tz);
}

const pad = (n) => String(n).padStart(2, "0");

// ---- time zone names: Windows, Outlook, IANA --------------------------------

// CLDR windowsZones (primary territory) for Europe and the common rest.
const WINDOWS_ZONES = new Map(
  Object.entries({
    "w. europe standard time": "Europe/Berlin",
    "central europe standard time": "Europe/Budapest",
    "central european standard time": "Europe/Warsaw",
    "romance standard time": "Europe/Paris",
    "gmt standard time": "Europe/London",
    "greenwich standard time": "Atlantic/Reykjavik",
    "e. europe standard time": "Europe/Chisinau",
    "fle standard time": "Europe/Kiev",
    "gtb standard time": "Europe/Bucharest",
    "russian standard time": "Europe/Moscow",
    "turkey standard time": "Europe/Istanbul",
    utc: "UTC",
    "coordinated universal time": "UTC",
    "eastern standard time": "America/New_York",
    "central standard time": "America/Chicago",
    "mountain standard time": "America/Denver",
    "pacific standard time": "America/Los_Angeles",
    "tokyo standard time": "Asia/Tokyo",
    "china standard time": "Asia/Shanghai",
    "india standard time": "Asia/Kolkata",
  })
);

// Outlook "(UTC+01:00) Amsterdam, Berlin, …" labels: [offset, city words, zone]. A label
// maps only when its offset AND one of the cities agree; anything else is ambiguous.
const OUTLOOK_ZONES = [
  ["+00:00", ["dublin", "edinburgh", "lisbon", "london"], "Europe/London"],
  ["+00:00", ["monrovia", "reykjavik"], "Atlantic/Reykjavik"],
  ["+00:00", ["coordinated universal time"], "UTC"],
  ["+01:00", ["amsterdam", "berlin", "bern", "rome", "stockholm", "vienna"], "Europe/Berlin"],
  ["+01:00", ["brussels", "copenhagen", "madrid", "paris"], "Europe/Paris"],
  ["+01:00", ["belgrade", "bratislava", "budapest", "ljubljana", "prague"], "Europe/Budapest"],
  ["+01:00", ["sarajevo", "skopje", "warsaw", "zagreb"], "Europe/Warsaw"],
  ["+02:00", ["athens", "bucharest"], "Europe/Bucharest"],
  ["+02:00", ["helsinki", "kyiv", "riga", "sofia", "tallinn", "vilnius"], "Europe/Kiev"],
  ["+02:00", ["chisinau"], "Europe/Chisinau"],
  ["+03:00", ["moscow"], "Europe/Moscow"],
  ["+03:00", ["istanbul"], "Europe/Istanbul"],
  ["-05:00", ["eastern time"], "America/New_York"],
  ["-06:00", ["central time"], "America/Chicago"],
  ["-07:00", ["mountain time"], "America/Denver"],
  ["-08:00", ["pacific time"], "America/Los_Angeles"],
  ["+05:30", ["chennai", "kolkata", "mumbai", "new delhi"], "Asia/Kolkata"],
  ["+08:00", ["beijing", "chongqing", "hong kong", "urumqi"], "Asia/Shanghai"],
  ["+09:00", ["osaka", "sapporo", "tokyo"], "Asia/Tokyo"],
];

const TZID_MAX = 128;
const ZONE_CACHE_MAX = 256;
const zoneCache = new Map();

function isIanaZone(tz) {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

function outlookZone(name) {
  const m = /^\((?:UTC|GMT)([+-]\d{2}:\d{2})\)\s*(.*)$/i.exec(name);
  if (!m) return null;
  const label = m[2].toLowerCase();
  const hit = OUTLOOK_ZONES.find(([offset, cities]) => offset === m[1] && cities.some((c) => label.includes(c)));
  return hit ? hit[2] : null;
}

/** A TZID value → an IANA zone name Intl accepts, or null when it names no zone we know. */
function resolveZone(raw) {
  if (raw.length > TZID_MAX) return null;
  if (zoneCache.has(raw)) return zoneCache.get(raw);
  const name = raw.replace(/["\\]/g, "").replace(/\s+/g, " ").trim();
  const tz = WINDOWS_ZONES.get(name.toLowerCase()) || outlookZone(name) || (isIanaZone(name) ? name : null);
  if (zoneCache.size >= ZONE_CACHE_MAX) zoneCache.clear();
  zoneCache.set(raw, tz);
  return tz;
}

/** "YYYY-MM-DDTHH:MM" wall time of a UTC instant in `tz`. */
export function utcToWall(ms, tz) {
  const d = new Date(ms + offsetMs(ms, tz));
  return `${d.toISOString().slice(0, 10)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// ---- lines and values ----------------------------------------------------

// "NAME;P=1;Q="a;b"" → its `;`-separated parts, quotes respected, in one
// linear pass (a 2 MB line of semicolons must not go quadratic).
function splitParams(head) {
  const parts = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < head.length; i++) {
    if (head[i] === '"') quoted = !quoted;
    else if (head[i] === ";" && !quoted) {
      parts.push(head.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(head.slice(from));
  return parts;
}

function splitContentLine(line) {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length && colon < 0; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) colon = i;
  }
  if (colon < 1) return null;
  const [name, ...rest] = splitParams(line.slice(0, colon));
  const params = {};
  for (const p of rest) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

/** TEXT unescaping, control characters to spaces, whitespace collapsed, cut to `max` characters. */
function cleanText(value, max) {
  // An escape is two units per character and an astral character two more:
  // anything past 4 × max can never reach the output, so it is not scanned.
  const text = String(value ?? "")
    .slice(0, max * 4)
    .replace(/\\([nN,;\\])/g, (_m, c) => (c === "n" || c === "N" ? " " : c))
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= max ? text : Array.from(text).slice(0, max).join("");
}

/** "20261012" | "20261012T094500" | "…Z" → { date, min, utc, allDay } or null. */
function parseDateTime(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [mo, d, h, mi] = [m[2], m[3], m[4] || "0", m[5] || "0"].map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return { date, min: 0, utc: false, allDay: true };
  return { date, min: h * 60 + mi, utc: m[7] === "Z", allDay: false };
}

/** "P1D", "PT1H30M", "-PT5M" → ms (sign kept), or null. */
function parseDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value).trim());
  if (!m?.slice(2).some((x) => x !== undefined)) return null;
  const [w, d, h, mi, s] = m.slice(2).map((x) => Number(x || 0));
  const ms = ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
  return m[1] === "-" ? -ms : ms;
}

function parseRrule(value) {
  const rule = {};
  for (const part of value.split(";")) {
    const [k, v] = part.split("=");
    if (k && v) rule[k.toUpperCase()] = v.toUpperCase();
  }
  return rule;
}

// ---- VEVENT blocks -------------------------------------------------------

// The content lines of every VEVENT, nested components (VALARM …) left out.
function collectBlocks(text) {
  if (!/^BEGIN:VCALENDAR/im.test(text)) throw new IcsError("not_ical");
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const blocks = [];
  let cur = null;
  let depth = 0;
  for (const raw of lines) {
    const upper = raw.length < 64 ? raw.trim().toUpperCase() : "";
    if (upper === "BEGIN:VEVENT") {
      cur = [];
      depth = 0;
    } else if (upper === "END:VEVENT") {
      if (cur) blocks.push(cur);
      if (blocks.length > MAX_EVENTS) throw new IcsError("too_many_events");
      cur = null;
    } else if (cur && upper.startsWith("BEGIN:")) depth++;
    else if (cur && depth > 0 && upper.startsWith("END:")) depth--;
    else if (cur && depth === 0) {
      const line = splitContentLine(raw);
      if (line) cur.push(line);
    }
  }
  return blocks;
}

const first = (block, name) => block.find((l) => l.name === name);

// A time property → { utcMs, date, min, tz, allDay, fallback } (tz: the zone its wall time is
// in; fallback: its TZID named no known zone, so the caller's zone stands in) or { skip }.
function timeOf(line, termTz) {
  const dt = parseDateTime(line.value);
  if (!dt || (line.params.VALUE === "DATE" && !dt.allDay)) return { skip: "bad_date" };
  let tz = dt.utc ? "UTC" : termTz;
  let fallback = false;
  if (!dt.utc && line.params.TZID) {
    const named = resolveZone(line.params.TZID);
    tz = named || termTz;
    fallback = !named && !dt.allDay;
  }
  if (tz.length > 64) return { skip: "bad_tz" };
  try {
    return { utcMs: wallToUtc(dt.date, dt.min, tz), date: dt.date, min: dt.min, tz, allDay: dt.allDay, fallback };
  } catch {
    return { skip: "bad_tz" };
  }
}

function exdatesOf(block, termTz, budget) {
  const out = new Set();
  for (const line of block.filter((l) => l.name === "EXDATE")) {
    for (const v of line.value.split(",")) {
      spend(budget);
      const t = timeOf({ ...line, value: v }, termTz);
      if (t.utcMs !== undefined) out.add(t.utcMs);
    }
  }
  return out;
}

function spend(budget) {
  if (--budget.left < 0) throw new IcsError("too_many_events");
}

// DTEND, else DURATION, else (RFC 5545 §3.6.1) one day for an all-day start and zero otherwise.
function endOf(block, start, termTz, detail) {
  const dtend = first(block, "DTEND");
  if (dtend) return timeOf(dtend, termTz);
  const duration = first(block, "DURATION") && parseDuration(first(block, "DURATION").value);
  if (duration != null) return { utcMs: start.utcMs + duration };
  if (!detail) return { skip: "no_end" };
  return { utcMs: start.allDay ? wallToUtc(addDays(start.date, 1), 0, start.tz) : start.utcMs };
}

function textOf(block, name, max) {
  return cleanText(first(block, name)?.value || "", max);
}

function statusOf(block) {
  const status = (first(block, "STATUS")?.value || "").trim().toLowerCase();
  return STATUSES.has(status) ? status : "confirmed";
}

/** One VEVENT → a normalised event, or { skip }. */
function readEvent(block, termTz, { detail, budget }) {
  const status = statusOf(block);
  const rid = first(block, "RECURRENCE-ID");
  const recurrenceMs = rid ? (timeOf(rid, termTz).utcMs ?? null) : null;
  const summary = textOf(block, "SUMMARY", TEXT_MAX);
  const dtstart = first(block, "DTSTART");
  const uid = textOf(block, "UID", 512) || (detail ? `nouid:${dtstart?.value.slice(0, 64)}|${summary}` : "");
  // A cancelled instance still removes the master's occurrence it replaces.
  if (status === "cancelled" && !detail) return { skip: "cancelled", uid, recurrenceMs };
  if (!dtstart) return { skip: "bad_date", uid, recurrenceMs };
  const start = timeOf(dtstart, termTz);
  if (start.allDay && !detail) return { skip: "all_day", uid, recurrenceMs };
  const end = start.skip ? start : endOf(block, start, termTz, detail);
  if (start.skip || end.skip) return { skip: start.skip || end.skip, uid, recurrenceMs };
  if (end.utcMs < start.utcMs || (end.utcMs === start.utcMs && !detail)) return { skip: "bad_date", uid, recurrenceMs };
  const rrule = first(block, "RRULE");
  return {
    uid,
    status,
    start,
    tzFallback: Boolean(start.fallback || end.fallback),
    durationMs: end.utcMs - start.utcMs,
    summary,
    location: textOf(block, "LOCATION", TEXT_MAX),
    rule: rrule ? parseRrule(rrule.value) : null,
    exdates: exdatesOf(block, termTz, budget),
    recurrenceMs,
    extra: detail
      ? {
          description: textOf(block, "DESCRIPTION", DETAIL_TEXT_MAX),
          url: textOf(block, "URL", DETAIL_TEXT_MAX),
          categories: textOf(block, "CATEGORIES", DETAIL_TEXT_MAX),
        }
      : null,
  };
}

// ---- recurrence ----------------------------------------------------------

function untilMs(rule, tz) {
  if (!rule.UNTIL) return Number.POSITIVE_INFINITY;
  const dt = parseDateTime(rule.UNTIL);
  if (!dt) return Number.POSITIVE_INFINITY;
  if (dt.utc) return wallToUtc(dt.date, dt.min, "UTC");
  return wallToUtc(dt.date, dt.allDay ? 1439 : dt.min, tz);
}

function weekdaysOf(rule) {
  const days = (rule.BYDAY || "")
    .split(",")
    .map((d) => DAY_CODES[d.replace(/^[+-]?\d*/, "")])
    .filter(Boolean);
  return [...new Set(days)].sort((a, b) => a - b);
}

// ---- MONTHLY and YEARLY rules ---------------------------------------------

const LIST_MAX_CHARS = 512;
const LIST_MAX_ITEMS = 64;

// "1,15,-1" → sorted unique ints within ±max (0 excluded), null if any item is malformed, undefined if absent.
function intList(value, max, { min = 1 } = {}) {
  if (value === undefined) return undefined;
  if (value.length > LIST_MAX_CHARS) return null;
  const items = value.split(",");
  if (items.length > LIST_MAX_ITEMS) return null;
  const out = new Set();
  for (const item of items) {
    if (!/^[+-]?\d{1,3}$/.test(item)) return null;
    const n = Number.parseInt(item, 10);
    if (Math.abs(n) < min || Math.abs(n) > max) return null;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

// "2TU,-1FR,MO" → [{ n, day }] (n = 0: every such weekday), null if malformed, undefined if absent.
function ordinalDays(value) {
  if (value === undefined) return undefined;
  if (value.length > LIST_MAX_CHARS) return null;
  const items = value.split(",");
  if (items.length > LIST_MAX_ITEMS) return null;
  const out = [];
  for (const item of items) {
    const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(item);
    const n = m?.[1] ? Number.parseInt(m[1], 10) : 0;
    if (!m || Math.abs(n) > 5) return null;
    out.push({ n, day: DAY_CODES[m[2]] });
  }
  return out;
}

/**
 * The expansion plan of a rule, or null when this parser cannot expand it (the caller then
 * emits the DTSTART instance only). WEEKLY and DAILY keep reading the rule directly.
 */
function planRule(rule) {
  const { FREQ: freq } = rule;
  if (freq === "WEEKLY" || freq === "DAILY") return { freq };
  if (freq !== "MONTHLY" && freq !== "YEARLY") return null;
  if (rule.BYYEARDAY !== undefined || rule.BYWEEKNO !== undefined) return null;
  const monthDays = intList(rule.BYMONTHDAY, 31);
  const months = intList(rule.BYMONTH, 12);
  const setPos = intList(rule.BYSETPOS, 366);
  const weekdays = ordinalDays(rule.BYDAY);
  if ([monthDays, months, setPos, weekdays].includes(null)) return null;
  if (months?.some((n) => n < 0)) return null;
  // YEARLY's Nth weekday / day-of-month is the month's only with BYMONTH; without it the
  // set is the whole year's, which this parser does not expand.
  if (freq === "YEARLY" && !months && (monthDays || weekdays || setPos)) return null;
  return { freq, monthDays, months, setPos, weekdays };
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// The days of a month matching "2TU", "-1FR", "MO" …, ascending.
function weekdayDaysOf(weekdays, y, m, dim) {
  const wd1 = isoWeekday(`${String(y).padStart(4, "0")}-${pad(m)}-01`);
  const out = new Set();
  for (const { n, day } of weekdays) {
    const all = [];
    for (let d = 1 + ((day - wd1 + 7) % 7); d <= dim; d += 7) all.push(d);
    const picked = n === 0 ? all : [n > 0 ? all[n - 1] : all[all.length + n]];
    for (const d of picked) if (d !== undefined) out.add(d);
  }
  return [...out];
}

// The days of one month a MONTHLY/YEARLY rule lands on, ascending. No BYMONTHDAY and no BYDAY
// means DTSTART's day of the month (a month that lacks it has no instance). Both: their intersection.
function monthDays(plan, y, m, startDay) {
  const dim = daysInMonth(y, m);
  const byDate = plan.monthDays?.map((n) => (n > 0 ? n : dim + 1 + n)).filter((d) => d >= 1 && d <= dim);
  const byWeekday = plan.weekdays && weekdayDaysOf(plan.weekdays, y, m, dim);
  let days = [startDay <= dim ? startDay : 0];
  if (byDate && byWeekday) days = byDate.filter((d) => byWeekday.includes(d));
  else if (byDate || byWeekday) days = byDate || byWeekday;
  days = [...new Set(days)].filter(Boolean).sort((a, b) => a - b);
  if (!plan.setPos) return days;
  return [
    ...new Set(plan.setPos.map((n) => days[n > 0 ? n - 1 : days.length + n]).filter((d) => d !== undefined)),
  ].sort((a, b) => a - b);
}

// Candidate dates of a MONTHLY/YEARLY rule from the DTSTART date, ascending; the step span is capped.
function* monthlyDates(plan, startDate, interval) {
  const [y0, m0, d0] = startDate.split("-").map(Number);
  const yearly = plan.freq === "YEARLY";
  for (let k = 0; k < (yearly ? MAX_YEARS : MAX_MONTHS); k += interval) {
    const monthIndex = yearly ? m0 - 1 : m0 - 1 + k;
    const year = y0 + (yearly ? k : Math.floor(monthIndex / 12));
    if (year > 9999) return;
    const inMonths = yearly ? plan.months || [m0] : [(monthIndex % 12) + 1];
    for (const m of inMonths) {
      if (!yearly && plan.months && !plan.months.includes(m)) continue;
      for (const d of monthDays(plan, year, m, d0)) {
        const date = `${String(year).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
        if (date >= startDate) yield date;
      }
    }
  }
}

// Candidate dates of a rule, in order, from the DTSTART date; at most MAX_WEEKS weeks of steps.
function* candidateDates(plan, rule, startDate, interval) {
  if (plan.freq === "MONTHLY" || plan.freq === "YEARLY") {
    yield* monthlyDates(plan, startDate, interval);
    return;
  }
  const byDay = weekdaysOf(rule);
  if (plan.freq === "DAILY") {
    // BYDAY limits a DAILY rule's days (RFC 5545 §3.3.10). The weekdays repeat
    // every 7 steps, so 7 steps without a match means none ever will
    // (INTERVAL=7;BYDAY=<another day>): stop instead of spinning.
    for (let k = 0, miss = 0; miss < 7 && k * interval < 7 * MAX_WEEKS; k++) {
      const date = addDays(startDate, k * interval);
      if (byDay.length && !byDay.includes(isoWeekday(date))) miss++;
      else {
        miss = 0;
        yield date;
      }
    }
    return;
  }
  const days = byDay.length ? byDay : [isoWeekday(startDate)];
  const firstMonday = mondayOf(startDate);
  for (let w = 0; w < MAX_WEEKS; w += interval) {
    const monday = addDays(firstMonday, 7 * w);
    for (const day of days) {
      const date = addDays(monday, day - 1);
      if (date >= startDate) yield date;
    }
  }
}

/** Start instants (ms) of a recurring event, up to the window end, UNTIL and COUNT. */
function ruleStarts(ev, windowEnd, budget) {
  const { rule, start, plan } = ev;
  const interval = Math.max(1, Number.parseInt(rule.INTERVAL || "1", 10) || 1);
  const limit = Number.parseInt(rule.COUNT || "0", 10) || Number.POSITIVE_INFINITY;
  const until = untilMs(rule, start.tz);
  const out = [];
  for (const date of candidateDates(plan, rule, start.date, interval)) {
    if (date > windowEnd || out.length >= limit) break;
    const ms = wallToUtc(date, start.min, start.tz);
    if (ms > until) break;
    spend(budget);
    out.push(ms);
  }
  return out;
}

function occurrencesOf(ev, windowEnd, overridden, budget) {
  if (!ev.rule) return [ev.start.utcMs];
  const skip = new Set([...ev.exdates, ...(overridden.get(ev.uid) || [])]);
  if (ev.firstOnly) spend(budget);
  const starts = ev.firstOnly ? [ev.start.utcMs] : ruleStarts(ev, windowEnd, budget);
  return starts.filter((ms) => !skip.has(ms));
}

// ---- entry point ---------------------------------------------------------

function readEvents(text, tz, opts) {
  const skipped = {};
  const notes = {};
  const bump = (reason) => {
    skipped[reason] = (skipped[reason] || 0) + 1;
  };
  const note = (key) => {
    notes[key] = (notes[key] || 0) + 1;
  };
  const evs = [];
  const overridden = new Map();
  for (const block of collectBlocks(text)) {
    const ev = readEvent(block, tz, opts);
    if (ev.recurrenceMs != null) {
      if (!overridden.has(ev.uid)) overridden.set(ev.uid, new Set());
      overridden.get(ev.uid).add(ev.recurrenceMs);
    }
    if (ev.skip) {
      bump(ev.skip);
      continue;
    }
    if (ev.tzFallback) note("tz_fallback");
    if (ev.rule) {
      ev.plan = planRule(ev.rule);
      ev.firstOnly = !ev.plan;
      if (ev.firstOnly) note("rrule_first_only");
    }
    evs.push(ev);
  }
  return { evs, overridden, skipped, notes, bump };
}

function detailOf(ev, ms) {
  const key = ev.rule ? `${ev.uid}|${ms}` : ev.recurrenceMs != null ? `${ev.uid}|${ev.recurrenceMs}` : ev.uid;
  return {
    uid: ev.uid,
    key,
    status: ev.status,
    allDay: ev.start.allDay,
    start: ms,
    end: ms + ev.durationMs,
    ...ev.extra,
  };
}

/**
 * @param {string} text  the .ics body
 * @param {{ tz: string, window?: { from?: string, to?: string }, maxEvents?: number, detail?: boolean }} opts
 *   tz: the IANA zone of floating times and of from/to; nothing starting after window.to is returned or counted, and
 *   nothing ending before window.from is returned (ISO dates); more than maxEvents occurrences
 *   (default MAX_OCCURRENCES) throws IcsError too_many_events
 * @returns {{ events: { summary: string, location: string, from: string, to: string }[], skipped: Record<string, number>, notes: Record<string, number> }}
 *   skipped: VEVENTs left out, by reason. notes: VEVENTs kept but approximated, by reason
 *   (tz_fallback: unknown TZID read in `tz`; rrule_first_only: rule not expandable, DTSTART
 *   instance only), each counted once per VEVENT. from/to are "YYYY-MM-DDTHH:MM" in `tz`, ordered by start. With detail, each event also has
 *   uid, key (UID, or UID|original start ms for an instance of a series), status, allDay,
 *   start/end (UTC ms), description, url, categories.
 */
export function parseIcs(text, { tz, window = {}, maxEvents = MAX_OCCURRENCES, detail = false }) {
  const budget = { left: maxEvents * BUDGET_PER_OCCURRENCE };
  const { evs, overridden, skipped, notes, bump } = readEvents(text, tz, { detail, budget });
  const windowEnd = window.to || "9999-12-31";
  const events = [];
  for (const ev of evs) {
    for (const ms of occurrencesOf(ev, windowEnd, overridden, budget)) {
      const from = utcToWall(ms, tz);
      const to = utcToWall(ms + ev.durationMs, tz);
      if (window.from && to.slice(0, 10) < window.from) continue;
      // A single event is not bounded by the rule expansion: it is cut here, before it counts.
      if (from.slice(0, 10) > windowEnd) continue;
      if (from.slice(0, 10) !== to.slice(0, 10) && !detail) bump("multi_day");
      else events.push({ summary: ev.summary, location: ev.location, from, to, ms, ...(detail && detailOf(ev, ms)) });
      if (events.length > maxEvents) throw new IcsError("too_many_events");
    }
  }
  events.sort((a, b) => a.ms - b.ms || (detail ? a.key.localeCompare(b.key) : 0));
  return { events: events.map(({ ms: _ms, ...e }) => e), skipped, notes };
}
