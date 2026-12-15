// Two-tenant fixture for the public API tests: tenant 1 "tum-sandbox" (API on)
// and tenant 2 "tum" (API on), plus tenant 3 "tudelft" (API off). Each tenant
// has its own courses, timetable, rooms and demand rows, so a leak shows up as
// the other tenant's code in a response.

import { fakeKey, makeFakeDb } from "./oeapiFakeDb.js";

const ALL = ["catalogue:read", "timetable:read", "rooms:read", "scheduling:read"];

export const PREFIX = {
  a: "vk_live_aaaaaaaaaa",
  b: "vk_live_bbbbbbbbbb",
  off: "vk_live_cccccccccc",
  revoked: "vk_live_dddddddddd",
  expired: "vk_live_eeeeeeeeee",
  catalogueOnly: "vk_live_ffffffffff",
  slow: "vk_live_gggggggggg",
  noTimetable: "vk_live_hhhhhhhhhh",
};

const course = (tenantId, id, code, over = {}) => ({
  tenantId,
  id,
  code,
  name: `Course ${code}`,
  ec: 5,
  quarters: [1],
  span: 1,
  discontinued: false,
  replaces: [],
  desc: "About it.",
  assessment: "Written exam",
  expected_knowledge: null,
  i18n: { de: { name: `Kurs ${code}` }, fr: { name: "jamais" } },
  meta_level: "master",
  org_unit: { externalId: "51897", code: "TUS1000", name: { en: "School of Engineering", de: "Fakultät" } },
  updated_at: "2026-10-01T10:00:00.000Z",
  objectives: "Learn things.",
  languages: ["en", "de"],
  lecturers: [{ name: "Prof. A", role: "responsible" }, { name: "x@y.z" }],
  source_url: "https://campus.tum.de/x",
  details_i18n: null,
  ...over,
});

const term = (id, tenantId, academicYear, slot) => ({
  id,
  tenantId,
  label: slot === 1 ? `WiSe ${academicYear}/${academicYear + 1 - 2000}` : `SoSe ${academicYear + 1}`,
  academicYear,
  catalogueSlot: slot,
  lectureStart: slot === 1 ? `${academicYear}-10-14` : `${academicYear + 1}-04-20`,
  lectureEnd: slot === 1 ? `${academicYear + 1}-02-07` : `${academicYear + 1}-07-24`,
  holidays: [{ from: `${academicYear}-12-23`, to: `${academicYear + 1}-01-06` }],
  timezone: "Europe/Berlin",
  status: "published",
});

export const TIMETABLE = {
  1: {
    terms: [term(11, 1, 2026, 1)],
    sessions: [
      {
        id: 1,
        termId: 11,
        courseCode: "MW1",
        kind: "lecture",
        groupLabel: null,
        weekday: 1,
        startMin: 600,
        endMin: 690,
        weeks: null,
        room: "Hörsaal MW 0001 (5606.EG.011)",
        note: "ADMIN NOTE",
      },
      {
        id: 2,
        termId: 11,
        courseCode: "MW1",
        kind: "tutorial",
        groupLabel: "G1",
        weekday: 3,
        startMin: 840,
        endMin: 930,
        weeks: null,
        room: "5606.EG.011@5606",
        note: null,
      },
    ],
    exams: [{ id: 1, termId: 11, courseCode: "MW1", date: "2027-02-20", startMin: 540, endMin: 660, room: null, label: "Exam" }],
  },
  2: { terms: [term(21, 2, 2026, 1)], sessions: [], exams: [] },
  4: { terms: [term(41, 4, 2026, 1)], sessions: [], exams: [] },
};

const flags = (publicApi, timetable = true) => ({ publicApi, integrations: true, timetable });
const rules = { timetable: { slotsPerYear: 2 } };

export function fixtureDb() {
  return makeFakeDb({
    tenants: [
      { id: 1, slug: "tum-sandbox", name: "TUM Sandbox", featureFlags: flags(true), rulesConfig: rules },
      { id: 2, slug: "tum", name: "TUM", featureFlags: flags(true), rulesConfig: rules },
      { id: 3, slug: "tudelft", name: "TU Delft", featureFlags: flags(false) },
      { id: 4, slug: "tum-notimetable", name: "No Timetable", featureFlags: flags(true, false), rulesConfig: rules },
    ],
    keys: [
      { id: 1, tenantId: 1, keyPrefix: PREFIX.a, scopes: ALL },
      { id: 2, tenantId: 2, keyPrefix: PREFIX.b, scopes: ALL },
      { id: 3, tenantId: 3, keyPrefix: PREFIX.off, scopes: ALL },
      { id: 4, tenantId: 1, keyPrefix: PREFIX.revoked, scopes: ALL, revokedAt: "2026-10-01T00:00:00Z" },
      { id: 5, tenantId: 1, keyPrefix: PREFIX.expired, scopes: ALL, expiresAt: "2026-01-01T00:00:00Z" },
      { id: 6, tenantId: 1, keyPrefix: PREFIX.catalogueOnly, scopes: ["catalogue:read"] },
      { id: 7, tenantId: 1, keyPrefix: PREFIX.slow, scopes: ALL, ratePerMin: 2, dailyCap: 3 },
      { id: 8, tenantId: 4, keyPrefix: PREFIX.noTimetable, scopes: ALL },
    ],
    courses: [
      course(1, 101, "MW1"),
      course(1, 102, "=CMD", { name: "+SUM(A1)", org_unit: null }),
      course(1, 103, "OLD1", { discontinued: true }),
      course(2, 201, "TUMONLY"),
      course(4, 401, "NT1"),
    ],
    rooms: [
      {
        tenantId: 1,
        code: "5606.EG.011",
        name: "Hörsaal",
        building_code: "5501",
        building_name: "MW",
        address: "Boltzmannstr. 15",
        floor: "0",
        lat: "48.265000",
        lng: "11.670000",
        seats: 120,
        usage: "Hörsaal",
        nav_url: "https://nav.tum.de/room/5501.EG.001",
        source: "navigatum",
        attribution: "© NavigaTUM contributors, ODbL 1.0",
        fetched_at: "2026-10-01T00:00:00Z",
      },
      { tenantId: 1, code: "0102.01.100", source: "manual", lat: null, lng: null },
      { tenantId: 1, code: "NOT A CODE", source: "manual", lat: null, lng: null },
      { tenantId: 2, code: "0101.01.100", source: "manual", lat: null, lng: null },
    ],
    orgs: { 1: [{ externalId: "51897", code: "TUS1000", name: { en: "School of Engineering", de: "Fakultät" } }] },
    demandRows: {
      1: [
        demandRow({ code: "MW1", students: 12, elective_students: 12, required_students: 0, hidden_in_term: 2 }),
        // Simulates a SQL regression: a 4-student cell must still never leave.
        demandRow({ code: "SMALL", students: 4, elective_students: 4, required_students: 0, hidden_in_term: 2 }),
        demandRow({ code: "=CMD", name: "+SUM(A1)", students: 7, elective_students: 3, required_students: 4 }),
        demandRow({ term: 2, code: "MW1", students: 6, elective_students: 6, required_students: 0 }),
      ],
      2: [demandRow({ code: "TUMONLY", students: 50, elective_students: 50, required_students: 0 })],
    },
  });
}

function demandRow(over) {
  return { term: 1, name: "Course", ec: 5, category: "elective", columns: [], hidden_in_term: 0, ...over };
}

function makeRes() {
  const res = { statusCode: 0, headers: {}, body: undefined };
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.status = (s) => {
    res.statusCode = s;
    return res;
  };
  res.end = (b) => {
    res.body = b;
    return res;
  };
  res.json = (b) => res.end(JSON.stringify(b));
  return res;
}

/**
 * call(path, opts) for a handler: turns "/api/v1/a/b/c?x=1" into the query the
 * vercel.json rewrite produces, adds a Bearer header for a fixture prefix (or a
 * literal key, or none with key: null) and returns { res, status, body }.
 */
export function makeCall(handler) {
  return async (path, { key = PREFIX.a, headers = {}, method = "GET", ip = "1.2.3.4" } = {}) => {
    const url = new URL(`https://x${path}`);
    const [resource, id, sub] = url.pathname.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean);
    const query = { resource: resource || "service", ...(id && { id }), ...(sub && { sub }) };
    for (const [k, v] of url.searchParams) query[k] = v;
    const bearer = key && (Object.values(PREFIX).includes(key) ? fakeKey(key) : key);
    const auth = bearer ? { authorization: `Bearer ${bearer}` } : {};
    const res = makeRes();
    await handler({ method, query, headers: { "x-forwarded-for": ip, ...auth, ...headers } }, res);
    const isJson = /json/.test(res.headers["content-type"] || "");
    return { res, status: res.statusCode, body: isJson && res.body ? JSON.parse(res.body) : res.body };
  };
}
