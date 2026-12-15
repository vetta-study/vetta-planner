// Server-side access to published timetable data (spec §5, §6). Tenant
// config is resolved HERE and passed to src/lib/timetable/* as arguments;
// nothing reads module state.

import { and, eq, inArray } from "drizzle-orm";
import { schema } from "../../db/client.js";
import { TIMETABLE_EXAM_COLUMNS, TIMETABLE_SESSION_COLUMNS, TIMETABLE_TERM_COLUMNS } from "../../db/columns.js";
import { cacheDel, cacheGet, cacheSet } from "./cache.js";
import { normaliseRoomCode } from "./integrations/roomCode.js";

const TTL = 300;
const key = (tenantId) => `timetable:tenant:${tenantId}`;

export function timetableSlotsPerYear(tenant) {
  const v = tenant?.rulesConfig?.timetable?.slotsPerYear;
  return Number.isInteger(v) && v >= 1 && v <= 12 ? v : null;
}

// Student surfaces need BOTH the flag and slotsPerYear; the admin editor needs neither.
export function timetableEnabled(tenant) {
  return tenant?.featureFlags?.timetable === true && timetableSlotsPerYear(tenant) !== null;
}

export const termOut = (t) => ({
  id: t.id,
  label: t.label,
  academicYear: t.academicYear,
  catalogueSlot: t.catalogueSlot,
  lectureStart: t.lectureStart,
  lectureEnd: t.lectureEnd,
  holidays: t.holidays || [],
  timezone: t.timezone,
  status: t.status,
});

// Room facts (campus_rooms, filled by the NavigaTUM connector) are shown only
// to tenants that run integrations; everyone else never pays for the query.
export const roomInfoEnabled = (tenant) => tenant?.featureFlags?.integrations === true;

// What a student sees of a looked-up room (docs/integrations/03-spec.md §I2b):
// a map link and the building, with the licence attribution that must travel
// with NavigaTUM-derived fields (ODbL). Absent keys are omitted, not null.
export function roomInfoOut(r) {
  const out = { code: r.code };
  for (const k of ["name", "buildingName", "navUrl", "attribution"]) if (r[k]) out[k] = r[k];
  return out;
}

// A once-per-process note: a failing lookup is not worth a log line per request.
let roomLookupWarned = false;

// Exactly what roomInfoOut reads: the student surfaces never need coordinates, seats or ids.
const ROOM_INFO_SELECT = (CR) => ({
  code: CR.code,
  name: CR.name,
  buildingName: CR.buildingName,
  navUrl: CR.navUrl,
  attribution: CR.attribution,
});
// A row holding only a code and the licence string records a room NavigaTUM does
// not know (the connector's negative cache): there is nothing to show for it.
const hasRoomFacts = (r) => Boolean(r.name || r.buildingName || r.navUrl);

/**
 * campus_rooms rows (this tenant only) for the rooms the given rows name, keyed by room code.
 * Room facts are an enhancement: any failure (table not pushed yet, a pooler hiccup) yields
 * an empty Map so the timetable itself is never taken down by it.
 */
async function loadRoomInfo(db, tenantId, rows) {
  const codes = [...new Set(rows.map((r) => normaliseRoomCode(r.room)).filter(Boolean))];
  if (!codes.length) return new Map();
  const CR = schema.campusRooms;
  try {
    const found = await db
      .select(ROOM_INFO_SELECT(CR))
      .from(CR)
      .where(and(eq(CR.tenantId, tenantId), inArray(CR.code, codes)));
    return new Map(found.filter(hasRoomFacts).map((r) => [r.code, roomInfoOut(r)]));
  } catch (err) {
    if (!roomLookupWarned) {
      roomLookupWarned = true;
      console.warn("[timetable] room lookup failed; serving without room info:", err?.cause?.code || err?.message);
    }
    return new Map();
  }
}

// `rooms` (code → roomInfoOut) is optional: `roomInfo` appears only on a
// session whose room has a campus_rooms row, so the response is unchanged
// for a tenant without any. (`.map(sessionOut)` passes an index as 2nd arg,
// hence the Map check.)
const roomInfoOf = (s, rooms) => (rooms instanceof Map ? rooms.get(normaliseRoomCode(s.room)) : undefined);

export const sessionOut = (s, rooms) => ({
  id: s.id,
  termId: s.termId,
  courseCode: s.courseCode,
  kind: s.kind,
  groupLabel: s.groupLabel,
  weekday: s.weekday,
  startMin: s.startMin,
  endMin: s.endMin,
  weeks: s.weeks,
  room: s.room,
  ...(roomInfoOf(s, rooms) ? { roomInfo: roomInfoOf(s, rooms) } : {}),
  note: s.note,
  revision: s.revision,
});

export const examOut = (x, rooms) => ({
  id: x.id,
  termId: x.termId,
  courseCode: x.courseCode,
  date: x.date,
  startMin: x.startMin,
  endMin: x.endMin,
  room: x.room,
  ...(roomInfoOf(x, rooms) ? { roomInfo: roomInfoOf(x, rooms) } : {}),
  label: x.label,
  revision: x.revision,
});

// Accepted race: a read that starts just before an admin write commits can
// still cache the pre-write snapshot for up to TTL (300s) — the write's own
// bustTimetableCache() call can lose to an in-flight read's cacheSet().
async function loadBaseTimetable(db, tenantId) {
  const T = schema.timetableTerms;
  const terms = await db
    .select(TIMETABLE_TERM_COLUMNS)
    .from(T)
    .where(and(eq(T.tenantId, tenantId), eq(T.status, "published")));
  const ids = terms.map((t) => t.id);
  let sessions = [];
  let exams = [];
  if (ids.length) {
    const S = schema.timetableSessions;
    const E = schema.timetableExams;
    sessions = await db
      .select(TIMETABLE_SESSION_COLUMNS)
      .from(S)
      .where(and(eq(S.tenantId, tenantId), inArray(S.termId, ids)));
    exams = await db
      .select(TIMETABLE_EXAM_COLUMNS)
      .from(E)
      .where(and(eq(E.tenantId, tenantId), inArray(E.termId, ids)));
  }
  return {
    terms: terms.map(termOut),
    sessions: sessions.map((s) => sessionOut(s)),
    exams: exams.map((x) => examOut(x)),
  };
}

// Returns a copy: the cached object is never mutated.
async function attachRoomInfo(db, tenantId, data) {
  const rooms = await loadRoomInfo(db, tenantId, [...data.sessions, ...data.exams]);
  if (!rooms.size) return data;
  const attach = (row) => {
    const info = roomInfoOf(row, rooms);
    return info ? { ...row, roomInfo: info } : row;
  };
  return { ...data, sessions: data.sessions.map(attach), exams: data.exams.map(attach) };
}

// Only the base timetable is cached (key is per tenant); `roomInfo` (default off) is looked up
// after the cache read, so callers with and without it share the entry and an integrations-flag
// flip takes effect immediately. See roomInfoEnabled.
export async function loadPublishedTimetable(db, tenantId, { roomInfo = false } = {}) {
  let data = await cacheGet(key(tenantId));
  if (!data) {
    data = await loadBaseTimetable(db, tenantId);
    await cacheSet(key(tenantId), data, TTL);
  }
  return roomInfo ? attachRoomInfo(db, tenantId, data) : data;
}

export function bustTimetableCache(tenantId) {
  return cacheDel(key(tenantId));
}
