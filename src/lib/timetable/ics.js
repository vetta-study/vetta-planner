// RFC 5545 export of a student's timetable. One VEVENT per attended weekly
// session (RRULE WEEKLY; EXDATE for dates removed by holidays or the weeks
// filter), one VEVENT per exam. UIDs come from row ids, which the admin diff
// save keeps stable, and SEQUENCE = revision, so a calendar sees an edit as
// an edit. Apple rejects a whole feed for one bad event: every line is
// escaped and folded, and the golden-file test pins the output.

import { weeklyCandidates } from "./occurrences.js";

// English defaults for the words the export writes. The client passes t()
// values over these (this module stays free of i18n so the server can use it).
const DEFAULT_LABELS = {
  lecture: "Lecture",
  tutorial: "Tutorial",
  lab: "Lab",
  exam: "Exam",
  group: "Group",
  via: "via vetta.study",
};

/** The export's words through `translate` (English in, display text out): t() on the client, de.js on the feed. */
export function icsLabels(translate) {
  const out = {};
  for (const [key, en] of Object.entries(DEFAULT_LABELS)) out[key] = translate(en);
  return out;
}

// Europe/Berlin and Europe/Amsterdam share the EU rule (last Sunday of March
// and of October).
function vtimezone(tzid) {
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${tzid}`,
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0200",
    "TZNAME:CEST",
    "DTSTART:19700329T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0200",
    "TZOFFSETTO:+0100",
    "TZNAME:CET",
    "DTSTART:19701025T030000",
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

function esc(text) {
  return String(text ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

const enc = new TextEncoder();

function fold(line) {
  if (enc.encode(line).length <= 75) return line;
  let out = "";
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) {
      out += `${cur}\r\n `;
      cur = "";
      bytes = 0;
      limit = 74; // continuation lines start with one space
    }
    cur += ch;
    bytes += b;
  }
  return out + cur;
}

const pad = (n) => String(n).padStart(2, "0");
const localStamp = (iso, min) => `${iso.replace(/-/g, "")}T${pad(Math.floor(min / 60))}${pad(min % 60)}00`;

function utcStamp(date) {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function sessionEvent(entry, term, planKey, dtstamp, L) {
  if (!entry.dates.length) return [];
  const tz = term.timezone;
  const first = entry.dates[0];
  const last = entry.dates[entry.dates.length - 1];
  const real = new Set(entry.dates);
  const exdates = weeklyCandidates(entry, term)
    .map((c) => c.date)
    .filter((d) => d > first && d < last && !real.has(d));
  const kind = L[entry.kind] || entry.kind;
  const lines = [
    "BEGIN:VEVENT",
    `UID:s${entry.id}-${planKey}@vetta.study`,
    `SEQUENCE:${entry.revision || 0}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;TZID=${tz}:${localStamp(first, entry.startMin)}`,
    `DTEND;TZID=${tz}:${localStamp(first, entry.endMin)}`,
  ];
  if (entry.dates.length > 1) lines.push(`RRULE:FREQ=WEEKLY;UNTIL=${last.replace(/-/g, "")}T235959Z`);
  if (exdates.length) lines.push(`EXDATE;TZID=${tz}:${exdates.map((d) => localStamp(d, entry.startMin)).join(",")}`);
  lines.push(`SUMMARY:${esc(`${entry.code} ${kind} · ${entry.name}`)}`);
  if (entry.room) lines.push(`LOCATION:${esc(entry.room)}`);
  lines.push(`DESCRIPTION:${esc(entry.groupLabel ? `${L.group} ${entry.groupLabel} · ${L.via}` : L.via)}`);
  lines.push("END:VEVENT");
  return lines;
}

function examEvent(exam, term, planKey, dtstamp, L) {
  const lines = [
    "BEGIN:VEVENT",
    `UID:e${exam.id}-${planKey}@vetta.study`,
    `SEQUENCE:${exam.revision || 0}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;TZID=${term.timezone}:${localStamp(exam.date, exam.startMin)}`,
    `DTEND;TZID=${term.timezone}:${localStamp(exam.date, exam.endMin)}`,
    `SUMMARY:${esc(`${exam.code} ${L.exam}${exam.label ? ` (${exam.label})` : ""} · ${exam.name}`)}`,
  ];
  if (exam.room) lines.push(`LOCATION:${esc(exam.room)}`);
  lines.push(`DESCRIPTION:${esc(L.via)}`, "END:VEVENT");
  return lines;
}

// refreshInterval (whole hours as an ISO 8601 duration, "PT1H") is the subscription
// feed's only addition (timetable-next spec §6.2 step 8): it asks calendar
// apps to poll that often. Left out, the output is byte-identical to the
// one-shot download, which the golden file pins.
const HOURS_DURATION = /^PT[1-9]\d?H$/;

export function buildPlanIcs({ calName, views, planKey, now, labels, refreshInterval }) {
  const dtstamp = utcStamp(now);
  const L = { ...DEFAULT_LABELS, ...labels };
  const zones = [...new Set(views.map((v) => v.term.timezone))];
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//vetta.study//timetable//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(calName)}`,
  ];
  if (refreshInterval && HOURS_DURATION.test(refreshInterval)) {
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${refreshInterval}`, `X-PUBLISHED-TTL:${refreshInterval}`);
  }
  if (zones[0]) lines.push(`X-WR-TIMEZONE:${zones[0]}`);
  for (const tz of zones) lines.push(...vtimezone(tz));
  for (const v of views) {
    for (const e of v.entries) lines.push(...sessionEvent(e, v.term, planKey, dtstamp, L));
    for (const x of v.exams) lines.push(...examEvent(x, v.term, planKey, dtstamp, L));
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

export function icsFileName(label) {
  return `${
    String(label || "timetable")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "timetable"
  }.ics`;
}
