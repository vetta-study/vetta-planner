// The /api/v1 resources (docs/integrations/03-spec.md §I4.4) and the route
// table. ROUTES lists exactly the paths of docs/integrations/openapi.yaml
// (api/_lib/oeapi/openapi.test.js holds the two sets equal). OEAPI paths use
// the upstream v6 names (founder decision F9); a route with `extension: true`
// is a Vetta extension, not an OEAPI resource, and answers plain JSON. A
// handler gets { db, tenant, key, query, id, csv } — `tenant` is the KEY's
// tenant — and returns { json } | { csv, filename } | { problem: [status, code, detail] }.
//
// Lookup by outbound id: ids are UUIDv5 over the tenant slug and a local key
// (ids.js), so an id is resolved by recomputing the ids of THIS tenant's rows
// and matching. Another tenant's id simply matches nothing: a 404, by
// construction.

import { normaliseRoomCode } from "../integrations/roomCode.js";
import { loadPublishedTimetable, timetableEnabled, timetableSlotsPerYear } from "../timetableData.js";
import { courseIdIndex } from "./courseIds.js";
import { isUuid } from "./ids.js";
import { demand } from "./scheduling.js";
import {
  courseOut,
  offeringOut,
  organisationOut,
  pageOf,
  paginate,
  roomOut,
  termSessionOut,
  yearSessionOut,
} from "./serialize.js";
import { loadCourse, loadCoursePage, loadOrgUnits, loadRoomCodes, loadRooms } from "./store.js";

// Service.specification is a URI: the upstream OEAPI bundle this API is a subset of, pinned.
const SPECIFICATION =
  "https://raw.githubusercontent.com/open-education-api/specification/32baca313e05299d6d15333622679812a80b2d9b/oeapi-6.0-rc.3.yaml";
const SERVICE_DOCS = "https://www.vetta.study";
const CONTACT = "contact@example.com";
// Upstream OEAPI v6 academicSessionType values (all accepted as a filter; this
// API emits only academic_year and the term kinds, so testing_period is an empty page).
const SESSION_TYPES = ["academic_year", "semester", "trimester", "quarter", "testing_period", "period"];

const notFound = (detail = "Unknown id") => ({ problem: [404, "not_found", detail] });
const unavailable = () => ({ problem: [404, "resource_unavailable", "This resource is not available yet"] });
const bad = (detail) => ({ problem: [400, "bad_parameter", detail] });
const BAD_PAGING = "pageSize must be 1..250 and pageNumber ≥ 1";

// ── Query parameters ────────────────────────────────────────────────────────

/** A positive integer query value, the default when absent, or NaN when malformed. */
function intParam(raw, def) {
  if (raw === undefined) return def;
  return typeof raw === "string" && /^\d{1,6}$/.test(raw) ? Number(raw) : Number.NaN;
}

/** pageSize (1..250, default 10) and pageNumber (≥ 1, default 1), or null. */
export function parsePaging(query) {
  const pageSize = intParam(query.pageSize, 10);
  const pageNumber = intParam(query.pageNumber, 1);
  if (!(pageSize >= 1 && pageSize <= 250 && pageNumber >= 1)) return null;
  return { pageSize, pageNumber };
}

const boolParam = (raw) => (raw === undefined ? false : raw === "true" ? true : raw === "false" ? false : null);

const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * An RFC 3339 query value → { date } for a full-date (compared with the term's
 * own lecture dates, so no zone shifts it by a day), { ms } for a date-time,
 * null when absent, or false when malformed.
 */
function momentParam(raw) {
  if (raw === undefined) return null;
  if (typeof raw !== "string") return false;
  if (FULL_DATE.test(raw) && !Number.isNaN(Date.parse(raw))) return { date: raw };
  const ms = DATE_TIME.test(raw) ? Date.parse(raw) : Number.NaN;
  return Number.isNaN(ms) ? false : { ms };
}

// ── Service ─────────────────────────────────────────────────────────────────

function service({ tenant, key }) {
  return {
    json: {
      contactEmail: CONTACT,
      specification: SPECIFICATION,
      documentation: SERVICE_DOCS,
      ext: { vetta: { tenant: tenant.slug, scopes: key.scopes } },
    },
  };
}

// ── Academic sessions (published timetable terms + their academic years) ────

async function allSessions(db, tenant) {
  const { terms } = await loadPublishedTimetable(db, tenant.id);
  const spy = timetableSlotsPerYear(tenant);
  const byYear = new Map();
  for (const t of terms) byYear.set(t.academicYear, [...(byYear.get(t.academicYear) || []), t]);
  const sorted = [...terms].sort((a, b) => a.academicYear - b.academicYear || a.catalogueSlot - b.catalogueSlot);
  const years = [...byYear.keys()].sort((a, b) => a - b).map((y) => yearSessionOut(tenant.slug, y, byYear.get(y)));
  return [...years, ...sorted.map((t) => termSessionOut(tenant.slug, t, spy))];
}

async function listSessions({ db, tenant, query }) {
  const paging = parsePaging(query);
  if (!paging) return bad(BAD_PAGING);
  const type = query.academicSessionType;
  if (type !== undefined && !SESSION_TYPES.includes(type))
    return bad(`academicSessionType: ${SESSION_TYPES.join(", ")}`);
  const all = await allSessions(db, tenant);
  return { json: paginate(type ? all.filter((s) => s.academicSessionType === type) : all, paging) };
}

async function getSession({ db, tenant, id }) {
  const hit = isUuid(id) && (await allSessions(db, tenant)).find((s) => s.academicSessionId === id);
  return hit ? { json: hit } : notFound();
}

// ── Courses ─────────────────────────────────────────────────────────────────

function courseFilters(query) {
  const includeDiscontinued = boolParam(query.includeDiscontinued);
  if (includeDiscontinued === null) return { error: "includeDiscontinued must be true or false" };
  const { primaryCode, q } = query;
  if (primaryCode !== undefined && (typeof primaryCode !== "string" || !primaryCode || primaryCode.length > 64))
    return { error: "primaryCode must be 1..64 characters" };
  if (q !== undefined && (typeof q !== "string" || q.length < 2 || q.length > 64))
    return { error: "q must be 2..64 characters" };
  return { includeDiscontinued, primaryCode, q };
}

async function listCourses({ db, tenant, query }) {
  const paging = parsePaging(query);
  if (!paging) return bad(BAD_PAGING);
  const filters = courseFilters(query);
  if (filters.error) return bad(filters.error);
  const { rows, total } = await loadCoursePage(db, tenant.id, { ...filters, ...paging });
  return {
    json: pageOf(
      rows.map((r) => courseOut(tenant.slug, r)),
      paging,
      total
    ),
  };
}

/** The tenant's course { id, code } behind an outbound course id, or null (table cached: courseIds.js). */
async function resolveCourse(db, tenant, id) {
  if (!isUuid(id)) return null;
  return (await courseIdIndex(db, tenant)).byUuid.get(id) ?? null;
}

async function getCourse({ db, tenant, id }) {
  const hit = await resolveCourse(db, tenant, id);
  const row = hit && (await loadCourse(db, tenant.id, hit.id));
  return row ? { json: courseOut(tenant.slug, row) } : notFound();
}

/** Room code (normaliseRoomCode) → campus_rooms.code, for the rooms this tenant knows (codes only). */
async function roomCodes(db, tenantId) {
  const keyed = (await loadRoomCodes(db, tenantId)).map((code) => [normaliseRoomCode(code), code]);
  return new Map(keyed.filter(([key]) => key));
}

/** since / until (OEAPI course-offerings filters) → { since, until }, or { error }. */
function offeringWindow(query) {
  const since = momentParam(query.since);
  const until = momentParam(query.until);
  if (since === false || until === false) return { error: "since and until must be RFC 3339 dates" };
  return { since, until };
}

// A full-date bound compares lecture dates; a date-time bound compares the offering's instants.
const startsBefore = (offering, term, since) =>
  since.date ? term.lectureStart < since.date : Date.parse(offering.startDateTime) < since.ms;
const endsAfter = (offering, term, until) =>
  until.date ? term.lectureEnd > until.date : Date.parse(offering.endDateTime) > until.ms;

async function listOfferings({ db, tenant, id, query }) {
  const paging = parsePaging(query);
  if (!paging) return bad(BAD_PAGING);
  const { since, until, error } = offeringWindow(query);
  if (error) return bad(error);
  const hit = await resolveCourse(db, tenant, id);
  if (!hit) return notFound();
  const [course, data, rooms] = await Promise.all([
    loadCourse(db, tenant.id, hit.id),
    loadPublishedTimetable(db, tenant.id),
    roomCodes(db, tenant.id),
  ]);
  if (!course) return notFound();
  const terms = [...data.terms].sort((a, b) => a.academicYear - b.academicYear || a.catalogueSlot - b.catalogueSlot);
  const items = [];
  for (const term of terms) {
    const mine = (x) => x.termId === term.id && x.courseCode === course.code;
    const parts = { sessions: data.sessions.filter(mine), exams: data.exams.filter(mine) };
    if (!parts.sessions.length && !parts.exams.length) continue;
    const offering = offeringOut(tenant.slug, course, term, parts, rooms);
    if (since && startsBefore(offering, term, since)) continue;
    if (until && endsAfter(offering, term, until)) continue;
    items.push(offering);
  }
  return { json: paginate(items, paging) };
}

// ── Rooms (only those the tenant's published timetable uses) ────────────────

async function timetableRooms(db, tenant) {
  const [data, rooms] = await Promise.all([loadPublishedTimetable(db, tenant.id), loadRooms(db, tenant.id)]);
  const used = new Set([...data.sessions, ...data.exams].map((x) => normaliseRoomCode(x.room)).filter(Boolean));
  return rooms.filter((r) => used.has(normaliseRoomCode(r.code))).map((r) => roomOut(tenant.slug, r));
}

async function listRooms({ db, tenant, query }) {
  const paging = parsePaging(query);
  if (!paging) return bad(BAD_PAGING);
  return { json: paginate(await timetableRooms(db, tenant), paging) };
}

async function getRoom({ db, tenant, id }) {
  const hit = isUuid(id) && (await timetableRooms(db, tenant)).find((r) => r.roomId === id);
  return hit ? { json: hit } : notFound();
}

// ── Organisations ───────────────────────────────────────────────────────────

async function listOrganisations({ db, tenant, query }) {
  const paging = parsePaging(query);
  if (!paging) return bad(BAD_PAGING);
  const orgs = (await loadOrgUnits(db, tenant.id)).map((o) => organisationOut(tenant.slug, o));
  return { json: paginate(orgs, paging) };
}

// ── Route table ─────────────────────────────────────────────────────────────

// Sessions, offerings and rooms are the published timetable: a tenant that has
// not switched featureFlags.timetable on (with its slotsPerYear) has none.
const needsTimetable = (run) => (args) => (timetableEnabled(args.tenant) ? run(args) : unavailable());

const CAT = "catalogue:read";
export const ROUTES = [
  { path: "/", scope: null, run: service },
  { path: "/academic-sessions", scope: CAT, run: needsTimetable(listSessions) },
  { path: "/academic-sessions/{academicSessionId}", scope: CAT, run: needsTimetable(getSession) },
  // Programmes need the archive A1 declaration (programmes is undeclared on main).
  { path: "/programmes", scope: CAT, run: unavailable },
  { path: "/programmes/{programmeId}", scope: CAT, run: unavailable },
  { path: "/programmes/{programmeId}/courses", scope: CAT, run: unavailable },
  { path: "/courses", scope: CAT, run: listCourses },
  { path: "/courses/{courseId}", scope: CAT, run: getCourse },
  { path: "/courses/{courseId}/course-offerings", scope: "timetable:read", run: needsTimetable(listOfferings) },
  { path: "/rooms", scope: "rooms:read", run: needsTimetable(listRooms) },
  { path: "/rooms/{roomId}", scope: "rooms:read", run: needsTimetable(getRoom) },
  { path: "/organisations", scope: CAT, run: listOrganisations },
  // Vetta extensions (not OEAPI resources): the aggregate scheduling export.
  { path: "/scheduling/demand", scope: "scheduling:read", run: demand, csv: true, extension: true },
  // Clash export waits for timetable-next T7 and featureFlags.demandClashes.
  { path: "/scheduling/clashes", scope: "scheduling:read", run: unavailable, csv: true, extension: true },
];

const segmentsOf = (path) => path.split("/").filter(Boolean);

/**
 * Rewrite parameters (resource, id, sub) → { route, id } or null. Every
 * vercel.json rewrite sets all three (empty when unused), so a client that adds
 * ?id=… or ?sub=… to a shorter path produces a second value — an array — and
 * that is refused here: the URL path alone decides the route.
 */
export function resolveRoute({ resource, id, sub }) {
  // "service" is the rewrite's name for the bare /api/v1 only: /api/v1/service/courses is no alias of /courses.
  if (resource === "service" && (id || sub)) return null;
  const want = [resource === "service" ? null : resource, id, sub].filter((s) => s != null && s !== "");
  if (want.some((s) => typeof s !== "string")) return null;
  for (const route of ROUTES) {
    const segs = segmentsOf(route.path);
    if (segs.length !== want.length) continue;
    const ok = segs.every((s, i) => s.startsWith("{") || s === want[i]);
    if (ok) return { route, id: segs[1]?.startsWith("{") ? want[1] : null };
  }
  return null;
}
