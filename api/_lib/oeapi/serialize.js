// Response shapes of the public API, exactly as docs/integrations/openapi.yaml
// defines them (components/schemas): OEAPI v6 object and field names (upstream
// commit pinned in the YAML, founder decision F9). Pure functions over rows
// already scoped to one tenant; api/_lib/oeapi/openapi.test.js validates their
// output against the YAML schemas. Everything Vetta-specific lives under the
// OEAPI `ext` object as `ext.vetta`.
//
// What never leaves (02-data-model.md §6): courses.meta internals, i18n other
// than en/de, plan data, timetable_sessions.note, lecturer e-mail (the
// course_details CHECK refuses "@", and we filter again), and any demand cell
// under MIN_COHORT_K distinct students.

import { fmtMin } from "../../../src/lib/timetable/dates.js";
import { wallToUtc } from "../../../src/lib/timetable/icsParse.js";
import { MIN_COHORT_K } from "../admin/shared.js";
import { normaliseRoomCode } from "../integrations/roomCode.js";
import { ids } from "./ids.js";

const PROBLEM_BASE = "https://www.vetta.study/api/problems/";
const SITE = "https://www.vetta.study";
const TITLES = {
  400: "Bad request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not found",
  405: "Method not allowed",
  429: "Too many requests",
  503: "Service unavailable",
};

/** application/problem+json body. `code` names the problem type. */
export const problem = (status, code, detail) => ({
  type: `${PROBLEM_BASE}${code}`,
  title: TITLES[status] || "Error",
  status,
  ...(detail ? { detail } : {}),
});

/** OEAPI Pagination over a page already cut; `total` = matches across all pages, or null. */
export function pageOf(items, { pageSize, pageNumber }, total = null) {
  const out = {
    pageSize,
    pageNumber,
    hasPreviousPage: pageNumber > 1,
    hasNextPage: total == null ? false : pageNumber * pageSize < total,
    items,
  };
  if (total != null) out.totalPages = Math.ceil(total / pageSize);
  return out;
}

/** Cuts one page out of a full list (small lists: rooms, terms, organisations, offerings). */
export const paginate = (all, paging) =>
  pageOf(all.slice((paging.pageNumber - 1) * paging.pageSize, paging.pageNumber * paging.pageSize), paging, all.length);

const text = (v) => (typeof v === "string" && v.trim() ? v : null);

/** LanguageTypedString[] from an English value and an optional German one. */
export function langs(en, de, enTag = "en-GB") {
  const out = [];
  if (text(en)) out.push({ language: enTag, value: en });
  if (text(de)) out.push({ language: "de-DE", value: de });
  return out;
}

// OEAPI arrays with minItems 1 are null when empty; a required `name` falls back to the code.
const nonEmpty = (list) => (list.length ? list : null);
const nameOr = (list, code) => (list.length ? list : [{ language: "und", value: String(code) }]);

// Upstream enum values we can state. Anything else: null (level) or the most general value.
const LEVELS = new Set(["bachelor", "master", "doctoral"]);
const ORG_TYPES = new Set(["root", "institute", "department", "faculty", "branch", "academy", "school"]);
const ROOM_TYPES = [
  ["lecture_room", /h(ö|oe)rsaal|lecture|\baula\b/i],
  ["computer_room", /computer|rechner|pc[- ]?(pool|raum)/i],
  ["laboratory", /labor|\blab\b|praktikum/i],
  ["study_room", /lernraum|study|bibliothek|library/i],
  ["conference_room", /besprechung|konferenz|conference|meeting/i],
  ["office", /b(ü|ue)ro|office/i],
];

/** OEAPI roomType from campus_rooms.usage (free text); `general_purpose` when it names none. */
function roomTypeOf(usage) {
  const u = text(usage)?.normalize("NFC");
  return (u && ROOM_TYPES.find(([, re]) => re.test(u))?.[0]) || "general_purpose";
}

const iso = (d) => (d ? new Date(d).toISOString() : null);
// The Neon driver parses jsonb already; a driver that hands back the text form
// gets it parsed here (objects and arrays only — a jsonb string stays a string).
const parseJson = (v) => (typeof v === "string" && /^[[{]/.test(v) ? JSON.parse(v) : v);
const orgOf = (org) => (org && typeof org === "object" && text(String(org.externalId ?? "")) ? org : null);

const pad = (n) => String(n).padStart(2, "0");

/**
 * RFC 3339 date-time of the wall clock `min` minutes after midnight of `date`
 * in `tz`, with that moment's UTC offset ("2026-10-14T00:00:00+02:00"). An
 * unknown zone falls back to UTC (unreachable in practice: rows.js accepts only
 * its TIMEZONES list when a term is written).
 */
function wallDateTime(date, min, tz, seconds = 0) {
  const [y, m, d] = date.split("-").map(Number);
  const naive = Date.UTC(y, m - 1, d, 0, min);
  let offMin = 0;
  try {
    offMin = Math.round((naive - wallToUtc(date, min, tz || "UTC")) / 60000);
  } catch {
    offMin = 0;
  }
  const a = Math.abs(offMin);
  const offset = offMin ? `${offMin < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}` : "Z";
  return `${new Date(naive).toISOString().slice(0, 16)}:${pad(seconds)}${offset}`;
}

// A session's span: first lecture day 00:00 to last lecture day 23:59:59, in its own zone.
const startOf = (date, tz) => (date ? wallDateTime(date, 0, tz) : null);
const endOf = (date, tz) => (date ? wallDateTime(date, 23 * 60 + 59, tz, 59) : null);

function coordinators(lecturers) {
  return (Array.isArray(lecturers) ? lecturers : [])
    .map((l) => (typeof l?.name === "string" ? l.name.trim() : ""))
    .filter((n) => n && !n.includes("@"))
    .map((displayName) => ({ displayName }));
}

/** A course row's name (en, de) as LanguageTypedString[], never empty. */
const courseName = (r) => nameOr(langs(r.name, parseJson(r.i18n)?.de?.name), r.code);

/** One course row (courses ⟕ course_details, see store.js) → Course. */
export function courseOut(slug, r) {
  const de = parseJson(r.i18n)?.de || {};
  const dde = parseJson(r.details_i18n)?.de || {};
  const org = orgOf(parseJson(r.org_unit));
  const languages = parseJson(r.languages);
  const level = text(r.meta_level)?.toLowerCase();
  return {
    courseId: ids.course(slug, r.id),
    primaryCode: { codeType: "identifier", code: r.code },
    name: courseName(r),
    description: nonEmpty(langs(r.desc, de.desc)),
    admissionRequirements: nonEmpty(langs(r.expected_knowledge, de.expectedKnowledge)),
    assessment: nonEmpty(langs(r.assessment, de.assessment)),
    studyLoad: [{ studyLoadUnit: "ects", value: Number(r.ec) }],
    // course_details.languages holds ISO 639-1 codes, which are already BCP 47 tags.
    teachingLanguages: nonEmpty(
      (Array.isArray(languages) ? languages : []).filter((l) => typeof l === "string" && /^[a-z]{2,3}$/.test(l))
    ),
    level: LEVELS.has(level) ? level : null,
    link: `${SITE}/${slug}/guide/course/${encodeURIComponent(r.code)}`,
    organisationId: org ? ids.org(slug, String(org.externalId)) : null,
    ext: {
      vetta: {
        learningObjectives: langs(r.objectives, dde.objectives),
        coordinators: coordinators(parseJson(r.lecturers)),
        termsOffered: (parseJson(r.quarters) || []).filter(Number.isInteger),
        span: Number(r.span) || 1,
        discontinued: r.discontinued === true,
        replaces: parseJson(r.replaces) || [],
        sourceUrl: text(r.source_url)?.startsWith("https://") ? r.source_url : null,
        updatedAt: iso(r.updated_at),
      },
    },
  };
}

/** Organisation units = the distinct courses.meta.orgUnit objects (founder decision F7). */
export function organisationOut(slug, org) {
  const name = typeof org.name === "string" ? { en: org.name } : org.name || {};
  const code = String(org.code ?? org.externalId);
  const type = typeof org.type === "string" ? org.type.toLowerCase() : null;
  return {
    organisationId: ids.org(slug, String(org.externalId)),
    primaryCode: { codeType: "identifier", code },
    organisationType: ORG_TYPES.has(type) ? type : "department",
    name: nameOr(langs(name.en, name.de), code),
  };
}

// OEAPI academicSessionType of one timetable term; "period" = any other period within a year.
const SESSION_TYPES = { 2: "semester", 3: "trimester", 4: "quarter" };
const sessionType = (slotsPerYear) => SESSION_TYPES[slotsPerYear] ?? "period";

/** A published timetable term (termOut shape) → AcademicSession. */
export function termSessionOut(slug, t, slotsPerYear) {
  const year = ids.academicYear(slug, t.academicYear);
  const code = `${t.academicYear}-${t.catalogueSlot}`;
  return {
    academicSessionId: ids.term(slug, t.academicYear, t.catalogueSlot),
    academicSessionType: sessionType(slotsPerYear),
    primaryCode: { codeType: "identifier", code },
    name: nameOr(langs(t.label, null, "und"), code),
    startDateTime: startOf(t.lectureStart, t.timezone),
    endDateTime: endOf(t.lectureEnd, t.timezone),
    parentId: year,
    yearId: year,
    ext: {
      vetta: {
        academicYear: t.academicYear,
        slot: t.catalogueSlot,
        termIndex: slotsPerYear ? t.academicYear * slotsPerYear + (t.catalogueSlot - 1) : null,
        timezone: t.timezone,
        holidays: (t.holidays || []).map((h) => ({ from: h.from, to: h.to })),
      },
    },
  };
}

/** The synthesised parent year of a (non-empty) group of published terms → AcademicSession. */
export function yearSessionOut(slug, year, terms) {
  const first = terms.reduce((a, b) => (b.lectureStart < a.lectureStart ? b : a));
  const last = terms.reduce((a, b) => (b.lectureEnd > a.lectureEnd ? b : a));
  return {
    academicSessionId: ids.academicYear(slug, year),
    academicSessionType: "academic_year",
    primaryCode: { codeType: "identifier", code: String(year) },
    name: langs(`${year}/${String((year + 1) % 100).padStart(2, "0")}`, null, "und"),
    startDateTime: startOf(first.lectureStart, first.timezone),
    endDateTime: endOf(last.lectureEnd, last.timezone),
    parentId: null,
    yearId: null,
    ext: { vetta: { academicYear: year, slot: null, termIndex: null, timezone: terms[0].timezone } },
  };
}

// timetable_sessions.room is free text (02-data-model §4.3): it names a campus_rooms row by the
// room code it holds ("5606.EG.011@5606", "Hörsaal MW 0001 (5606.EG.011)"), the same
// normaliseRoomCode the NavigaTUM connector and the student timetable use.
function sessionOut(slug, s, roomCodes) {
  const key = normaliseRoomCode(s.room);
  const code = key ? roomCodes.get(key) : undefined;
  return {
    kind: s.kind,
    group: s.groupLabel || null,
    weekday: s.weekday,
    startTime: fmtMin(s.startMin),
    endTime: fmtMin(s.endMin),
    weeks: Array.isArray(s.weeks) && s.weeks.length ? s.weeks : null,
    room: s.room || null,
    roomId: code ? ids.room(slug, code) : null,
  };
}

const examOut = (x) => ({
  date: x.date,
  startTime: fmtMin(x.startMin),
  endTime: fmtMin(x.endMin),
  room: x.room || null,
  label: x.label || null,
});

/** One course row in one published term → CourseOffering. Session notes are never sent. */
export function offeringOut(slug, course, term, { sessions, exams }, roomCodes) {
  return {
    courseOfferingId: ids.offering(slug, course.id, term.academicYear, term.catalogueSlot),
    primaryCode: { codeType: "offering_code", code: `${course.code}-${term.academicYear}-${term.catalogueSlot}` },
    name: courseName(course),
    academicSessionId: ids.term(slug, term.academicYear, term.catalogueSlot),
    courseId: ids.course(slug, course.id),
    startDateTime: startOf(term.lectureStart, term.timezone),
    endDateTime: endOf(term.lectureEnd, term.timezone),
    ext: {
      vetta: {
        sessions: sessions.map((s) => sessionOut(slug, s, roomCodes)),
        exams: exams.map(examOut),
        timetableStatus: "published",
      },
    },
  };
}

const num = (v) => (v == null ? null : Number(v));

/** A campus_rooms row → Room. NavigaTUM-derived rows carry their ODbL licence. */
export function roomOut(slug, r) {
  const hasGeo = r.lat != null && r.lng != null;
  return {
    roomId: ids.room(slug, r.code),
    primaryCode: { codeType: "room_code", code: r.code },
    roomType: roomTypeOf(r.usage),
    name: nameOr(langs(r.name, null, "und"), r.code),
    totalSeats: r.seats ?? null,
    floor: r.floor ?? null,
    geolocation: hasGeo ? { latitude: Number(r.lat), longitude: Number(r.lng) } : null,
    ext: {
      vetta: {
        usage: r.usage ?? null,
        buildingCode: r.building_code ?? null,
        buildingName: r.building_name ?? null,
        address: r.address ?? null,
        mapUrl: text(r.nav_url)?.startsWith("https://") ? r.nav_url : null,
        source: r.source,
        license: r.source === "navigatum" ? "ODbL-1.0" : null,
        attribution: r.attribution ?? null,
        fetchedAt: iso(r.fetched_at),
      },
    },
  };
}

// ── Demand (C5, aggregate only) ─────────────────────────────────────────────

const inGap = (n) => n != null && n >= 1 && n < MIN_COHORT_K;

/**
 * The k-floor again, on top of the SQL in getDemandForecast: a cell under
 * MIN_COHORT_K students is dropped and counted in hiddenModules, and a split
 * with either half in 1..k−1 is withheld (null). Returns a forecast of the same
 * shape (term numbers, `courses` with columns) for both JSON and CSV.
 */
export function enforceFloor(forecast) {
  const terms = (forecast?.terms || []).map((t) => {
    const kept = t.courses.filter((c) => Number(c.students) >= MIN_COHORT_K);
    const courses = kept.map((c) =>
      inGap(c.electiveStudents) || inGap(c.requiredStudents)
        ? { ...c, electiveStudents: null, requiredStudents: null }
        : c
    );
    return { ...t, courses, hiddenModules: (t.hiddenModules || 0) + (t.courses.length - kept.length) };
  });
  return { terms, minStudents: MIN_COHORT_K };
}

/** A floored forecast → Demand. `courseIds` maps a module code to its outbound id. */
export function demandOut(floored, courseIds) {
  return {
    minStudents: MIN_COHORT_K,
    terms: floored.terms.map((t) => ({
      programmeTerm: t.term,
      moduleCount: t.courses.length,
      seatCount: t.courses.reduce((s, c) => s + c.students, 0),
      studentEc: Math.round(t.courses.reduce((s, c) => s + (c.studentEc ?? 0), 0) * 10) / 10,
      hiddenModules: t.hiddenModules,
      courses: t.courses.map((c) => ({
        courseId: courseIds.get(c.code) ?? null,
        code: c.code,
        name: c.name ?? null,
        ec: num(c.ec),
        category: c.category ?? null,
        students: c.students,
        electiveStudents: c.electiveStudents ?? null,
        requiredStudents: c.requiredStudents ?? null,
        studentEc: num(c.studentEc),
      })),
    })),
  };
}
