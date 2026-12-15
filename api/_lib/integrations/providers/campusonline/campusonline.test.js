// campusonline connector (docs/integrations/03-spec.md §I2a): config, the OAuth
// client, the field mapping, and runs end to end against the in-memory db with a
// fake http client — no network, ever. Fixtures are SYNTHETIC (see their headers);
// nothing here is called "recorded" and `recorded()` below proves none could be.

import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../../../../../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../../../../../db/client.js", async () => ({
  schema: await vi.importActual("../../../../../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
vi.mock("../../../cache.js", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(), cacheDel: vi.fn() }));
vi.mock("../../../ipRateLimit.js", () => ({ enforceIpRateLimit: async () => false }));

let http;
vi.mock("../../safeHttp.js", async () => ({
  ...(await vi.importActual("../../safeHttp.js")),
  createSafeHttp: () => http,
}));

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../../../db/schema.js";
import * as tumPublic from "../../../../../scripts/lib/tumPublic.mjs";
import { makeMemoryDb } from "../../../../../tests/helpers/memoryDb.js";
import { connectionOut, handleIntegrationsStart } from "../../../admin/integrations.js";
import { connectionAad, seal } from "../../../secretBox.js";
import { tick } from "../../cron.js";
import { getConnector, isServerSafe, needsSecret, validateConnectorConfig } from "../../registry.js";
import { runSlice } from "../../runner.js";
import { SafeHttpError } from "../../safeHttp.js";
import { createRun } from "../../store.js";
import { ALLOWED_HOSTS, NAT, PAUSE_MS, sweepEe, TUMONLINE } from "./ee.js";
import campusonline, { SourceError } from "./index.js";
import { apiGet, listPage, MAX_RECORDS, OAuthError, PAGE_SIZE } from "./oauth.js";
import {
  appointmentToEvent,
  listOf,
  MODULE_PARAM,
  normaliseCourse,
  normaliseOrganisation,
  normaliseRoom,
  wallTime,
} from "./oauthFields.js";

// ---- fixtures ------------------------------------------------------------

const FIXTURES = new URL("./__fixtures__/", import.meta.url);
const fixture = (dir, name) => JSON.parse(readFileSync(new URL(`${dir}/${name}.json`, FIXTURES), "utf8"));
/** A RECORDED response. Refuses a synthetic fixture, so no test can pass one off as recorded. */
const recorded = (dir, name) => {
  const data = fixture(dir, name);
  if (data._synthetic) throw new Error(`${dir}/${name} is synthetic, not recorded`);
  return data;
};
const TOKEN = fixture("oauth", "grant-response");
const COURSES = fixture("oauth", "courses");
const APPOINTMENTS = fixture("oauth", "appointments");
const ROOMS = fixture("oauth", "rooms");
const ORGS = fixture("oauth", "organisations");

// ---- setup ---------------------------------------------------------------

const T1 = { id: 1, slug: "tum", featureFlags: { integrations: true }, rulesConfig: {} };
const T2 = { id: 2, slug: "other", featureFlags: { integrations: true }, rulesConfig: {} };
const TERM = { termId: 207, academicYear: 2026, slot: 1 };
const OAUTH = {
  transport: "co-oauth",
  baseUrl: "https://campus.tum.de/tumonline",
  authUrl: "https://campus.tum.de/auth/token",
  clientId: "vetta",
  scopes: ["co.read"],
  terms: [TERM],
  timetableTermMap: { 207: 10 },
};
const PUBLIC = {
  transport: "ee-public",
  curricula: [5344],
  terms: [TERM],
  timetableTermMap: { 207: 10 },
  minIntervalMs: 1500,
};
const SECRET = "client-secret-9f3a";
const PATHS = {
  "/tumonline/co/public/api/courses": COURSES.items,
  "/tumonline/co/public/api/appointments": APPOINTMENTS.items,
  "/tumonline/co/connectum/api/rooms": ROOMS.items,
  "/tumonline/co/public/api/organisations": ORGS.items,
};

let clock;
let db;
let net; // what the fake http saw

// The module an appointment belongs to on the fake server: its own code, else its course's.
const MODULE_OF_COURSE = new Map(COURSES.items.map((c) => [c.id, c.moduleCode]));
const moduleOf = (a) => (a.moduleCode || MODULE_OF_COURSE.get(a.courseId) || "").toUpperCase();

// `total`: answer with the list's total (as the course fixture does); `maxPage`: the server's own
// page cap, below the client's PAGE_SIZE; `onGet`: called before each answer (a clock that runs);
// `moduleFilter`: the server honours the appointments' module parameter (false: ignores it).
function fakeHttp({
  lists = PATHS,
  tokenFails = false,
  unauthorized = 0,
  total = true,
  maxPage = Infinity,
  moduleFilter = true,
  onGet,
} = {}) {
  net = { posts: [], gets: [] };
  let denied = unauthorized;
  return {
    stats: { requests: 0, bytes: 0 },
    async postForm(url, fields) {
      net.posts.push({ url, fields });
      if (tokenFails) throw new SafeHttpError("http_status", { status: 401, host: "campus.tum.de" });
      return structuredClone(TOKEN);
    },
    async getJson(url, headers = {}) {
      net.gets.push({ url, headers });
      const u = new URL(url);
      if (denied > 0 && headers.authorization) {
        denied -= 1;
        throw new SafeHttpError("http_status", { status: 401, host: u.hostname });
      }
      onGet?.(u);
      let list = lists[u.pathname];
      if (!list) throw new SafeHttpError("http_status", { status: 404, host: u.hostname });
      const module = u.searchParams.get(MODULE_PARAM);
      if (module && moduleFilter && u.pathname.endsWith("/appointments"))
        list = list.filter((a) => moduleOf(a) === module.toUpperCase());
      const offset = Number(u.searchParams.get("offset") || 0);
      const limit = Math.min(Number(u.searchParams.get("limit") || PAGE_SIZE), maxPage);
      const body = { items: structuredClone(list.slice(offset, offset + limit)) };
      if (total) body.total = list.length;
      return body;
    },
  };
}

function seed() {
  db.seed("tenants", [
    { ...T1, name: "TUM", branding: {}, displayConfig: {} },
    { ...T2, name: "Other", branding: {}, displayConfig: {} },
  ]);
  const term = {
    id: 10,
    tenantId: 1,
    label: "WiSe 2026/27",
    academicYear: 2026,
    catalogueSlot: 1,
    lectureStart: "2026-10-12",
    lectureEnd: "2027-02-05",
    holidays: [{ from: "2026-12-24", to: "2027-01-06" }],
    timezone: "Europe/Berlin",
    status: "draft",
  };
  db.seed("timetable_terms", [term, { ...term, id: 20, tenantId: 2 }]);
  for (const tenantId of [1, 2])
    db.seed(
      "courses",
      ["MW1420", "MW9999"].map((code) => ({ tenantId, code, name: code, ec: 5, discontinued: false, i18n: {} }))
    );
}

function connection(tenantId, config = OAUTH, over = {}) {
  db.seed("integration_connections", [
    {
      tenantId,
      provider: "campusonline",
      slug: "tum-co",
      label: "TUMonline",
      status: "dry_run",
      config,
      secretCiphertext: seal(SECRET, { purpose: "INTEGRATIONS_SECRET", aad: connectionAad(tenantId, "tum-co") }),
      secretKeyVersion: 1,
      schedule: "daily",
      nextRunAt: null,
      leaseUntil: null,
      consecutiveFailures: 0,
      ...over,
    },
  ]);
  return db.tables.integration_connections.at(-1);
}

async function runToEnd(tenant, conn, { dryRun = true, entities } = {}) {
  const run = await createRun(db, {
    tenantId: tenant.id,
    connectionId: conn.id,
    trigger: "admin",
    actor: "u1",
    dryRun,
    entities: entities || campusonline.entities,
  });
  for (let i = 0; i < 80; i++) {
    const r = await runSlice(db, { tenant, runId: run.id, budgetMs: 50_000, now: () => clock });
    if (!["queued", "running", "paused"].includes(r.run.status)) return r.run;
  }
  throw new Error("run did not finish");
}

// The admin "Start" action for the one connection, as an admin of tenant 1 would press it.
async function startViaAdmin() {
  const out = { code: null, body: null };
  const res = {
    status(code) {
      out.code = code;
      return res;
    },
    json(body) {
      out.body = body;
      return res;
    },
  };
  const req = { method: "POST", body: { connection: "tum-co", dryRun: true }, query: {}, headers: {} };
  await handleIntegrationsStart(req, res, { tenant: T1, db, user: { id: "u1" }, slug: "tum" });
  return out;
}

const sessions = (tenantId) => db.tables.timetable_sessions.filter((s) => s.tenantId === tenantId);
const rooms = (tenantId) => db.tables.campus_rooms.filter((r) => r.tenantId === tenantId);

beforeEach(() => {
  clock = Date.parse("2026-10-19T10:00:00Z");
  process.env.INTEGRATIONS_SECRET_KEY_V1 = randomBytes(32).toString("base64");
  process.env.INTEGRATIONS_SECRET_KEY_CURRENT = "1";
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: () => clock });
  http = fakeHttp();
  seed();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.INTEGRATIONS_SECRET_KEY_V1;
  delete process.env.INTEGRATIONS_SECRET_KEY_CURRENT;
});

// ---- the fixtures are what they say they are --------------------------------

describe("fixtures", () => {
  it("every fixture is flagged synthetic (none has been recorded yet) and says where its field names came from", () => {
    for (const dir of ["ee", "oauth"]) {
      for (const file of readdirSync(new URL(`${dir}/`, FIXTURES))) {
        const data = JSON.parse(readFileSync(new URL(`${dir}/${file}`, FIXTURES), "utf8"));
        expect(data._synthetic, `${dir}/${file}`).toBe(true);
        expect(JSON.stringify(data._sources ?? data._note).length, `${dir}/${file}`).toBeGreaterThan(60);
      }
    }
  });

  it("a test cannot present a synthetic fixture as recorded", () => {
    expect(() => recorded("oauth", "courses")).toThrow(/synthetic, not recorded/);
    expect(() => recorded("ee", "courses-page")).toThrow(/synthetic, not recorded/);
  });
});

// ---- definition and config -------------------------------------------------

describe("connector definition", () => {
  it("is registered; server-safe only on co-oauth; needs its secret; shares the tumonline id space", () => {
    expect(getConnector("campusonline")).toBe(campusonline);
    expect(campusonline).toMatchObject({ provider: "campusonline", namespace: "tumonline" });
    expect(campusonline.entities).toEqual(["course", "session", "room", "org_unit"]);
    expect(isServerSafe(campusonline, OAUTH)).toBe(true);
    expect(isServerSafe(campusonline, PUBLIC)).toBe(false);
    expect(isServerSafe(campusonline, {})).toBe(false);
  });

  it("needs a secret on co-oauth only: the public transport has no credential", () => {
    expect(needsSecret(campusonline, OAUTH)).toBe(true);
    expect(needsSecret(campusonline, PUBLIC)).toBe(false);
    expect(needsSecret(campusonline, {})).toBe(true);
  });

  it("declares the mapped timetable terms of its configured terms as the session retirement scope", () => {
    const config = { ...OAUTH, terms: [TERM, { ...TERM, termId: 208 }], timetableTermMap: { 207: 10, 208: 30 } };
    expect(campusonline.retireScope(config, "session")).toEqual({ termIds: [10, 30] });
    expect(campusonline.retireScope({ ...OAUTH, timetableTermMap: {} }, "session")).toEqual({ termIds: [] });
    expect(campusonline.retireScope(OAUTH, "room")).toBeUndefined();
  });

  it("allowlists only the hosts it talks to", () => {
    expect(campusonline.hosts(OAUTH)).toEqual(["campus.tum.de"]);
    expect(campusonline.hosts({ ...OAUTH, authUrl: "https://sso.tum.de/token" }).sort()).toEqual([
      "campus.tum.de",
      "sso.tum.de",
    ]);
    // the connector reads TUMonline only: NAT is the fetch script's, never the connector's
    expect(campusonline.hosts(PUBLIC)).toEqual(["campus.tum.de"]);
  });

  it("the public transport adopts the fetch script's host list, pacing and endpoints (one definition)", () => {
    expect(tumPublic.ALLOWED_HOSTS).toBe(ALLOWED_HOSTS);
    expect(PAUSE_MS).toBe(tumPublic.PAUSE_MS);
    expect(TUMONLINE).toBe(tumPublic.TUMONLINE);
    expect(NAT).toBe(tumPublic.NAT);
  });

  it("validates its config", () => {
    const check = (c) => validateConnectorConfig(campusonline, c);
    expect(check(OAUTH)).toBeNull();
    expect(check({ ...OAUTH, paths: { rooms: "/co/connectum/api/rooms" }, minIntervalMs: 2000 })).toBeNull();
    expect(check({ ...OAUTH, targetYear: 2026 })).toMatch(/unknown config key targetYear/);
    expect(check({ ...OAUTH, filters: { appointments: { orgId: 15, curriculumVersionId: "5344" } } })).toBeNull();
    expect(check({ ...OAUTH, filters: { admin: { x: 1 } } })).toMatch(/unknown filter/);
    expect(check({ ...OAUTH, filters: { appointments: { offset: 5 } } })).toMatch(/reserved/);
    expect(check({ ...OAUTH, filters: { appointments: { termId: 5 } } })).toMatch(/reserved/);
    expect(check({ ...OAUTH, filters: { courses: { orgId: { $ne: 1 } } } })).toMatch(/filters\.courses/);
    expect(check({ ...PUBLIC, filters: { courses: { orgId: 1 } } })).toMatch(/belongs to the co-oauth/);
    expect(check(PUBLIC)).toBeNull();
    expect(check({ ...OAUTH, transport: "soap" })).toMatch(/transport/);
    expect(check({ ...OAUTH, terms: [] })).toMatch(/terms/);
    expect(check({ ...OAUTH, terms: [{ termId: 1, academicYear: 1999, slot: 1 }] })).toMatch(/academicYear/);
    expect(check({ ...OAUTH, timetableTermMap: { x: 1 } })).toMatch(/timetableTermMap/);
    expect(check({ ...OAUTH, authUrl: "http://campus.tum.de/token" })).toMatch(/https/);
    expect(check({ ...OAUTH, authUrl: "https://campus.tum.de/token?x=1" })).toMatch(/plain https/);
    expect(check({ ...OAUTH, baseUrl: undefined })).toMatch(/baseUrl and authUrl/);
    expect(check({ ...OAUTH, clientId: "" })).toMatch(/clientId/);
    expect(check({ ...OAUTH, paths: { rooms: "../x" } })).toMatch(/paths/);
    expect(check({ ...OAUTH, paths: { admin: "/x" } })).toMatch(/unknown path/);
    expect(check({ ...OAUTH, minIntervalMs: 5 })).toMatch(/minIntervalMs/);
    expect(check({ ...OAUTH, curricula: [1] })).toMatch(/belongs to the ee-public/);
    expect(check({ ...PUBLIC, minIntervalMs: 1000 })).toMatch(/minIntervalMs >= 1500/);
    expect(check({ ...PUBLIC, minIntervalMs: undefined })).toMatch(/minIntervalMs >= 1500/);
    expect(check({ ...PUBLIC, curricula: [] })).toMatch(/curricula/);
    expect(check({ ...PUBLIC, terms: [TERM, { ...TERM, termId: 208 }] })).toMatch(/terms/);
    expect(check({ ...PUBLIC, clientId: "x" })).toMatch(/belongs to the co-oauth/);
  });

  it("the client secret has no place in config", () => {
    expect(validateConnectorConfig(campusonline, { ...OAUTH, clientSecret: SECRET })).toMatch(/may not hold secrets/);
    expect(validateConnectorConfig(campusonline, { ...OAUTH, tokenUrl: "https://campus.tum.de/t" })).toMatch(
      /may not hold secrets/
    );
  });
});

// ---- field mapping ---------------------------------------------------------

describe("oauthFields", () => {
  it("lists come as an array or under a wrapper key", () => {
    expect(listOf([1])).toEqual([1]);
    expect(listOf({ items: [1] })).toEqual([1]);
    expect(listOf({ content: [2] })).toEqual([2]);
    expect(listOf({ nope: 1 })).toEqual([]);
    expect(listOf(null)).toEqual([]);
  });

  it("maps a course, tolerating i18n objects, plain strings and numeric strings", () => {
    expect(normaliseCourse(COURSES.items[1]).record).toEqual({
      externalId: "12",
      code: "MW9999",
      name: "Flow Laboratory",
      nameDe: "Strömungspraktikum",
      ec: 6,
    });
    expect(normaliseCourse({ id: 1, code: "AB1234", title: "Plain" }).record).toMatchObject({ name: "Plain" });
    expect(normaliseCourse({ id: 1 })).toEqual({ ok: false, reason: "missing_code" });
  });

  it("maps a room by its room code, ignoring the architect name", () => {
    expect(normaliseRoom(ROOMS.items[0]).record).toEqual({
      externalId: "5606.EG.011",
      code: "5606.EG.011",
      name: "MW 0001",
      address: "Boltzmannstr. 15, 85748 Garching",
      floor: "EG",
      usage: "Hörsaal",
      seats: 340,
    });
    expect(normaliseRoom({ arch_name: "0001@5606" })).toEqual({ ok: false, reason: "missing_code" });
    expect(normaliseRoom({ room_code: "X", seats_sitting: -3 }).record).not.toHaveProperty("seats");
  });

  it("maps an organisation unit", () => {
    expect(normaliseOrganisation(ORGS.items[0]).record).toEqual({
      externalId: "1",
      code: "TUM",
      name: "Technical University of Munich",
      nameDe: "Technische Universität München",
    });
    expect(normaliseOrganisation({})).toEqual({ ok: false, reason: "missing_id" });
  });

  it("wall time: an instant is converted to the term's zone (DST included), a floating time is taken as is", () => {
    expect(wallTime("2026-10-12T09:45:00+02:00", "Europe/Berlin")).toBe("2026-10-12T09:45");
    expect(wallTime("2026-11-02T08:45:00Z", "Europe/Berlin")).toBe("2026-11-02T09:45");
    expect(wallTime("2026-07-01T08:45:00Z", "Europe/Berlin")).toBe("2026-07-01T10:45");
    expect(wallTime("2026-10-12T09:45:00", "Europe/Berlin")).toBe("2026-10-12T09:45");
    expect(wallTime("soon", "Europe/Berlin")).toBeNull();
    expect(wallTime(null, "Europe/Berlin")).toBeNull();
  });

  it("an appointment becomes an event only when it is a confirmed class date with a module code", () => {
    const tz = "Europe/Berlin";
    const [lecture] = APPOINTMENTS.items;
    expect(appointmentToEvent(lecture, { tz }).event).toEqual({
      code: "MW1420",
      kind: "lecture",
      group: "",
      from: "2026-10-12T09:45",
      to: "2026-10-12T11:15",
      room: "5606.EG.011",
    });
    const lab = APPOINTMENTS.items.find((a) => a.courseId === 12);
    expect(appointmentToEvent(lab, { tz }).skip).toBe("no_module_code");
    // a code-less appointment of a module's own listing is that module's
    expect(appointmentToEvent(lab, { tz, fallbackCode: "MW9999" }).event).toMatchObject({
      code: "MW9999",
      kind: "lab",
      group: "G1",
    });
    expect(appointmentToEvent({ ...lecture, status: "CANCELLED" }, { tz }).skip).toBe("not_confirmed");
    expect(appointmentToEvent({ ...lecture, type: "B" }, { tz }).skip).toBe("not_a_class_date");
    expect(appointmentToEvent({ ...lecture, end: lecture.start }, { tz }).skip).toBe("bad_time");
    expect(appointmentToEvent({ ...lecture, end: "2026-10-13T09:00:00+02:00" }, { tz }).skip).toBe("bad_time");
  });
});

// ---- the OAuth client ------------------------------------------------------

describe("oauth client", () => {
  const ctx = (over = {}) => ({
    config: OAUTH,
    secret: async () => SECRET,
    http,
    now: () => clock,
    ...over,
  });

  it("requests a client-credentials token with the secret in the body only, and reuses it within the slice", async () => {
    const c = ctx();
    await apiGet(c, "https://campus.tum.de/tumonline/co/public/api/courses");
    await apiGet(c, "https://campus.tum.de/tumonline/co/public/api/courses");
    expect(net.posts).toHaveLength(1);
    expect(net.posts[0].fields).toEqual({
      grant_type: "client_credentials",
      client_id: "vetta",
      client_secret: SECRET,
      scope: "co.read",
    });
    expect(net.gets.every((g) => g.headers.authorization === "Bearer synthetic-access-token")).toBe(true);
    expect(net.gets.every((g) => !g.url.includes(SECRET) && !g.url.includes("synthetic-access-token"))).toBe(true);
  });

  it("asks for a new token once the old one has run out", async () => {
    const c = ctx();
    await apiGet(c, "https://campus.tum.de/tumonline/co/public/api/courses");
    clock += 400_000; // expires_in 300 s
    await apiGet(c, "https://campus.tum.de/tumonline/co/public/api/courses");
    expect(net.posts).toHaveLength(2);
  });

  it("refreshes the token once on a 401, then gives up with auth_refused", async () => {
    http = fakeHttp({ unauthorized: 1 });
    await apiGet(ctx(), "https://campus.tum.de/tumonline/co/public/api/courses");
    expect(net.posts).toHaveLength(2);
    http = fakeHttp({ unauthorized: 5 });
    const err = await apiGet(ctx(), "https://campus.tum.de/tumonline/co/public/api/courses").catch((e) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect(err).toMatchObject({ code: "auth_refused", fatal: true });
    expect(net.posts).toHaveLength(2);
  });

  it("a server that ignores offset cannot make a list page forever: the last allowed page fails the run", async () => {
    const same = Array.from({ length: PAGE_SIZE }, (_, i) => ({ room_code: `0000.00.${i}` }));
    http = { ...fakeHttp(), getJson: async () => ({ items: same }) }; // ignores offset
    const c = ctx();
    const ok = await listPage(c, "/rooms", { offset: MAX_RECORDS - 2 * PAGE_SIZE });
    expect(ok.next).toEqual({ offset: MAX_RECORDS - PAGE_SIZE });
    const err = await listPage(c, "/rooms", { offset: MAX_RECORDS - PAGE_SIZE }).catch((e) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect(err).toMatchObject({ code: "list_too_long", fatal: true });
  });

  it("without a secret it fails before any request; a refused grant says so without echoing credentials", async () => {
    const none = await apiGet(ctx({ secret: async () => null }), "https://campus.tum.de/x").catch((e) => e);
    expect(none).toMatchObject({ code: "secret_missing", fatal: true });
    expect(net.posts).toHaveLength(0);
    expect(net.gets).toHaveLength(0);

    http = fakeHttp({ tokenFails: true });
    const refused = await apiGet(ctx(), "https://campus.tum.de/x").catch((e) => e);
    expect(refused).toMatchObject({ code: "auth_refused" });
    expect(refused.message).not.toContain(SECRET);
    expect(JSON.stringify(refused)).not.toContain(SECRET);
  });
});

// ---- runs (co-oauth) -------------------------------------------------------

describe("runs (co-oauth)", () => {
  it("a dry run reads every entity: courses and rooms preview as proposals/creates, sessions as creates, organisations are counted unsupported", async () => {
    const run = await runToEnd(T1, connection(1));
    expect(run.status).toBe("succeeded");
    expect(sessions(1)).toHaveLength(0);
    expect(rooms(1)).toHaveLength(0);
    expect(run.counts.course).toMatchObject({ fetched: 2, normalised: 2 }); // XX0001 is not in the catalogue
    expect(run.counts.course.skipped).toMatchObject({ not_in_catalogue: 1 });
    expect(run.counts.room).toMatchObject({ fetched: 7, normalised: 6, created: 6 });
    expect(run.counts.room.skipped).toMatchObject({ missing_code: 1 });
    expect(run.counts.org_unit.skipped).toMatchObject({ unsupported_target: 2 });
    expect(run.counts.session.created).toBe(3); // MW1420 lecture, MW9999 lab G1 + G2
    // XX0001 is never asked for: the session pass reads catalogue modules only
    expect(run.counts.session.skipped).toEqual({ not_confirmed: 1, not_a_class_date: 1 });
    expect(db.tables.integration_runs[0].errors).toEqual([]);
  });

  it("course fields stay propose-only: an applying run changes no course row", async () => {
    const before = JSON.stringify(db.tables.courses);
    await runToEnd(T1, connection(1), { dryRun: false });
    expect(JSON.stringify(db.tables.courses)).toBe(before);
  });

  it("an applying run writes sessions to the mapped draft term and rooms, for this tenant only", async () => {
    const other = JSON.stringify({ s: sessions(2), r: rooms(2) });
    const run = await runToEnd(T1, connection(1), { dryRun: false });
    expect(run.status).toBe("succeeded");
    const key = (s) => `${s.courseCode}|${s.kind}|${s.groupLabel ?? ""}|${s.weekday}|${s.startMin}|${s.endMin}`;
    expect(sessions(1).map(key).sort()).toEqual([
      "MW1420|lecture||1|585|675",
      "MW9999|lab|G1|2|840|1020",
      "MW9999|lab|G2|2|840|1020",
    ]);
    const lecture = sessions(1).find((s) => s.kind === "lecture");
    expect(lecture.termId).toBe(10);
    expect(lecture.weeks).toBeNull(); // every teaching week: the Monday offsets flip CEST -> CET and still collapse
    expect(rooms(1).find((r) => r.code === "5606.EG.011")).toMatchObject({
      source: "campusonline",
      seats: 340,
      floor: "EG",
    });
    expect(JSON.stringify({ s: sessions(2), r: rooms(2) })).toBe(other);
    expect(db.tables.external_ids.every((l) => l.tenantId === 1 && l.namespace === "tumonline")).toBe(true);

    const again = await runToEnd(T1, db.tables.integration_connections[0], { dryRun: false });
    expect(again.counts.session).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    expect(again.counts.room).toMatchObject({ created: 0, updated: 0 });
  });

  it("asks for the term's appointments one catalogue module at a time, and never reads the course list", async () => {
    const run = await runToEnd(T1, connection(1), { entities: ["session"] });
    expect(run.counts.session.created).toBe(3); // MW9999's labs name only their course: they are MW9999's
    expect(net.gets.filter((g) => g.url.includes("/api/courses"))).toHaveLength(0);
    const asked = net.gets.filter((g) => g.url.includes("/appointments")).map((g) => new URL(g.url).searchParams);
    expect(asked.map((p) => p.get(MODULE_PARAM))).toEqual(["MW1420", "MW9999"]);
    expect(asked.every((p) => p.get("termId") === "207")).toBe(true);
  });

  it("a server that ignores the module parameter fails the run instead of filing one module's dates under another", async () => {
    http = fakeHttp({ moduleFilter: false });
    const run = await runToEnd(T1, connection(1), { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("failed");
    expect(run.errors.find((e) => e.code === "filter_ignored")?.message).toMatch(/moduleCode/);
    expect(sessions(1)).toHaveLength(0);
  });

  it("pages through a long list by offset, a page at a time", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({
      room_code: `0${String(i).padStart(3, "0")}.01.100`,
      seats_sitting: 10,
    }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/connectum/api/rooms": many } });
    const run = await runToEnd(T1, connection(1), { entities: ["room"] });
    expect(run.counts.room).toMatchObject({ fetched: 250, created: 250 });
    const offsets = net.gets
      .filter((g) => g.url.includes("/rooms"))
      .map((g) => new URL(g.url).searchParams.get("offset"));
    expect(offsets).toEqual(["0", "100", "200"]);
  });

  it("an empty list is a misconfigured path, not an empty source: the run fails instead of retiring everything", async () => {
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/connectum/api/rooms": [] } });
    const run = await runToEnd(T1, connection(1), { entities: ["room"] });
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === "empty_pass")).toBe(true);
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/appointments": [] } });
    const sess = await runToEnd(T1, connection(1, OAUTH, { slug: "tum-co-2" }), { entities: ["session"] });
    expect(sess.status).toBe("failed");
  });

  it("fails on a TUMonline term with no mapped timetable term, or one that is another term", async () => {
    const unmapped = await runToEnd(T1, connection(1, { ...OAUTH, timetableTermMap: {} }), { entities: ["session"] });
    expect(unmapped.errors.some((e) => e.code === "term_missing")).toBe(true);
    const wrong = await runToEnd(T1, connection(1, { ...OAUTH, terms: [{ ...TERM, slot: 2 }] }, { slug: "tum-co-2" }), {
      entities: ["session"],
    });
    expect(wrong.errors.some((e) => e.code === "term_mismatch")).toBe(true);
    expect(sessions(1)).toHaveLength(0);
  });

  it("pages sessions term by term: a resumed slice downloads only the term it is on", async () => {
    db.seed("timetable_terms", [{ ...db.tables.timetable_terms[0], id: 30 }]);
    const config = { ...OAUTH, terms: [TERM, { ...TERM, termId: 208 }], timetableTermMap: { 207: 10, 208: 30 } };
    const slice = () => ({
      db: { select: (...a) => db.select(...a) },
      tenant: T1,
      config,
      secret: async () => SECRET,
      http,
      now: () => clock,
      deadline: clock + 50_000,
      log: () => {},
    });
    const terms = () =>
      net.gets.filter((g) => g.url.includes("/appointments")).map((g) => new URL(g.url).searchParams.get("termId"));
    let cursor = null;
    const records = [];
    do {
      const page = await campusonline.fetchPage(slice(), "session", cursor);
      records.push(...page.records);
      cursor = page.next;
    } while (cursor && cursor.term === 0);
    expect(cursor).toEqual({ term: 1, termId: 208 });
    expect(records.length).toBeGreaterThan(0);
    expect(new Set(terms())).toEqual(new Set(["207"]));
    net.gets.length = 0;
    while (cursor) cursor = (await campusonline.fetchPage(slice(), "session", cursor)).next;
    expect(new Set(terms())).toEqual(new Set(["208"]));
  });

  it("starts no list page past the slice deadline: the runner pauses instead", async () => {
    const ctx = {
      db: { select: (...a) => db.select(...a) },
      tenant: T1,
      config: OAUTH,
      secret: async () => SECRET,
      http,
      now: () => clock,
      deadline: clock + 1_000,
      log: () => {},
    };
    const err = await campusonline.fetchPage(ctx, "session", null).catch((e) => e);
    expect(err).toBeInstanceOf(SafeHttpError);
    expect(err.code).toBe("deadline");
    expect(net.gets).toHaveLength(0);
    expect(net.posts).toHaveLength(0);
  });

  it("no credential or token ever reaches a run record", async () => {
    const run = await runToEnd(T1, connection(1), { dryRun: false });
    const text = JSON.stringify([run, db.tables.integration_runs, db.tables.external_ids]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("synthetic-access-token");
  });
});

// ---- I2a review fixes ---------------------------------------------------------

describe("co-oauth paging and scope", () => {
  const sliceCtx = (config = OAUTH) => ({
    db: { select: (...a) => db.select(...a) },
    tenant: T1,
    config,
    secret: async () => SECRET,
    http,
    now: () => clock,
    deadline: clock + 50_000,
    log: () => {},
  });
  const offsetsOf = (part) =>
    net.gets.filter((g) => g.url.includes(part)).map((g) => Number(new URL(g.url).searchParams.get("offset")));

  it("appointment paging resumes from the cursor: a term too long for one slice finishes, no page fetched twice", async () => {
    // every request takes 20 s of a 50 s slice: a term's appointments never fit in one slice
    http = fakeHttp({ maxPage: 5, onGet: () => (clock += 20_000) });
    const run = await runToEnd(T1, connection(1), { entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(run.counts.session.created).toBe(3);
    const asked = net.gets.filter((g) => g.url.includes("/appointments")).map((g) => new URL(g.url).searchParams);
    // MW1420 has 17 appointments: its list spans two slices and resumes at its own offset
    expect(asked.map((p) => `${p.get(MODULE_PARAM)}@${p.get("offset")}`)).toEqual([
      "MW1420@0",
      "MW1420@5",
      "MW1420@10",
      "MW1420@15",
      "MW9999@0",
      "MW9999@5",
    ]);
  });

  it("passes the configured filters to the list endpoints (org / curriculum), never overriding paging or term", async () => {
    const config = { ...OAUTH, filters: { appointments: { orgId: 15 }, courses: { curriculumVersionId: 5344 } } };
    await runToEnd(T1, connection(1, config), { entities: ["session", "course"] });
    const appts = net.gets.filter((g) => g.url.includes("/appointments")).map((g) => new URL(g.url).searchParams);
    expect(appts.length).toBeGreaterThan(0);
    expect(appts.every((p) => p.get("orgId") === "15" && p.get("termId") === "207")).toBe(true);
    const courses = net.gets.filter((g) => g.url.includes("/api/courses")).map((g) => new URL(g.url).searchParams);
    expect(courses.every((p) => p.get("curriculumVersionId") === "5344")).toBe(true);
  });

  it("without a total, a short page is not the last one: paging continues until an empty page", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ room_code: `0${String(i).padStart(3, "0")}.01.100` }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/connectum/api/rooms": many }, total: false, maxPage: 40 });
    const run = await runToEnd(T1, connection(1), { entities: ["room"] });
    expect(run.counts.room).toMatchObject({ fetched: 250, created: 250 });
    expect(offsetsOf("/rooms")).toEqual([0, 40, 80, 120, 160, 200, 240, 250]);
  });

  it("with a total, paging stops at it even when the server caps the page below PAGE_SIZE", async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ room_code: `0${String(i).padStart(3, "0")}.01.100` }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/connectum/api/rooms": many }, maxPage: 40 });
    const run = await runToEnd(T1, connection(1), { entities: ["room"] });
    expect(run.counts.room).toMatchObject({ fetched: 250 });
    expect(offsetsOf("/rooms")).toEqual([0, 40, 80, 120, 160, 200, 240]);
  });

  it("a session pass whose dates all fall outside the catalogue retires nothing: the run fails empty_pass", async () => {
    await runToEnd(T1, connection(1), { dryRun: false, entities: ["session"] });
    expect(sessions(1)).toHaveLength(3);
    const foreign = APPOINTMENTS.items.filter((a) => a.moduleCode === "XX0001");
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/appointments": foreign } });
    const run = await runToEnd(T1, db.tables.integration_connections[0], { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("failed");
    expect(run.errors.find((e) => e.code === "empty_pass")?.message).toMatch(/catalogue/);
    expect(sessions(1)).toHaveLength(3);
  });

  it("a session pass whose catalogue dates all fall outside the lecture weeks retires nothing either", async () => {
    await runToEnd(T1, connection(1), { dryRun: false, entities: ["session"] });
    const summer = APPOINTMENTS.items
      .filter((a) => a.moduleCode === "MW1420" && a.status === "CONFIRMED" && a.type === "A")
      .map((a) => ({
        ...a,
        start: a.start.replace(/^2026-1[0-2]|^2027-0[12]/, "2027-07"),
        end: a.end.replace(/^2026-1[0-2]|^2027-0[12]/, "2027-07"),
      }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/appointments": summer } });
    const run = await runToEnd(T1, db.tables.integration_connections[0], { dryRun: false, entities: ["session"] });
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === "empty_pass")).toBe(true);
    expect(sessions(1)).toHaveLength(3);
  });

  it("the course pass reads only catalogue modules and merges a module's several LVs into one record", async () => {
    const lvs = [
      ...COURSES.items,
      { id: 21, moduleCode: "MW1420", title: { en: "Fluid Mechanics (Exercise)" } },
      { id: 22, moduleCode: "mw9999", title: { en: "Flow Laboratory (Tutorial)" }, ects: 2 },
    ];
    // one LV per server page: the module's LVs arrive on different pages
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/courses": lvs }, maxPage: 1 });
    const run = await runToEnd(T1, connection(1), { entities: ["course"] });
    expect(run.status).toBe("succeeded");
    expect(run.counts.course).toMatchObject({ fetched: 2, normalised: 2 });
    expect(run.counts.course.skipped).toMatchObject({ not_in_catalogue: 1, merged_lv: 2 });
    const items = run.preview.items.filter((p) => p.entity === "course");
    expect(items.map((p) => p.externalId).sort()).toEqual(["MW1420", "MW9999"]);
    // the first LV that carries a field wins it: the module's own name and EC, not the exercise's
    expect(JSON.stringify(run.preview)).not.toContain("Exercise");
  });

  it("the course cursor stays bounded: staged entries hold only merged fields, capped, and emitted ones leave it", async () => {
    const codes = Array.from({ length: 250 }, (_, i) => `ZZ${String(i).padStart(4, "0")}`);
    db.seed(
      "courses",
      codes.map((code) => ({ tenantId: 1, code, name: code, ec: 5, discontinued: false, i18n: {} }))
    );
    const lvs = codes.map((code, i) => ({ id: 1000 + i, moduleCode: code, title: { en: "N".repeat(5000) }, ects: 5 }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/courses": lvs } });
    const cursors = [];
    const emitted = [];
    let cursor = null;
    for (let i = 0; i < 50; i++) {
      const page = await campusonline.fetchPage(sliceCtx(), "course", cursor);
      emitted.push(...page.records);
      cursor = page.next;
      if (!cursor) break;
      cursors.push(cursor);
    }
    expect(emitted.map((r) => r.code).sort()).toEqual(codes);
    expect(emitted[0]).toMatchObject({ externalId: emitted[0].code, code: emitted[0].code, ec: 5 });
    const staged = cursors.map((c) => Object.keys(c.staged || {}).length);
    const full = Math.max(...staged);
    expect(full).toBe(250);
    for (const c of cursors)
      for (const entry of Object.values(c.staged || {})) {
        expect(Object.keys(entry).every((k) => ["name", "nameDe", "ec"].includes(k))).toBe(true);
        expect((entry.name || "").length).toBeLessThanOrEqual(500);
      }
    // emit pages carry only what is still to come
    const emits = cursors.filter((c) => c.step === "emit" && c.after);
    expect(emits.length).toBeGreaterThan(0);
    for (const c of emits) expect(Object.keys(c.staged).every((code) => code > c.after)).toBe(true);
  });

  it("a cursor whose term no longer exists (config edited mid-run) fails config_changed instead of restarting term 0", async () => {
    const err = await campusonline.fetchPage(sliceCtx(), "session", { term: 3, termId: 999 }).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err).toMatchObject({ code: "config_changed", fatal: true });
    const moved = await campusonline.fetchPage(sliceCtx(), "session", { term: 0, termId: 208 }).catch((e) => e);
    expect(moved).toMatchObject({ code: "config_changed" });
    expect(net.gets).toHaveLength(0);
  });
});

// ---- the session cursor stays small, however long the term ------------------------

describe("co-oauth session cursor", () => {
  // 60 more catalogue modules, each with ten weekly lectures (floating wall times: no DST in the way)
  const CODES = Array.from({ length: 60 }, (_, i) => `MX${1000 + i}`);
  const day = (w) => new Date(Date.UTC(2026, 9, 12 + 7 * w)).toISOString().slice(0, 10);
  const MANY = CODES.flatMap((code, i) =>
    Array.from({ length: 10 }, (_, w) => ({
      start: `${day(w)}T${String(8 + (i % 8)).padStart(2, "0")}:00:00`,
      end: `${day(w)}T${String(9 + (i % 8)).padStart(2, "0")}:30:00`,
      status: "CONFIRMED",
      type: "A",
      courseType: "VO",
      moduleCode: code,
    }))
  );
  const LISTS = { ...PATHS, "/tumonline/co/public/api/appointments": MANY };
  const ctxAt = (deadline = clock + 50_000) => ({
    db: { select: (...a) => db.select(...a) },
    tenant: T1,
    config: OAUTH,
    secret: async () => SECRET,
    http,
    now: () => clock,
    deadline,
    log: () => {},
  });
  const asked = () =>
    net.gets
      .filter((g) => g.url.includes("/appointments"))
      .map((g) => `${new URL(g.url).searchParams.get(MODULE_PARAM)}@${new URL(g.url).searchParams.get("offset")}`);

  beforeEach(() => {
    db.seed(
      "courses",
      CODES.map((code) => ({ tenantId: 1, code, name: code, ec: 5, discontinued: false, i18n: {} }))
    );
  });

  it("each page yields complete modules and the cursor holds none of their dates", async () => {
    http = fakeHttp({ lists: LISTS });
    const records = [];
    const sizes = [];
    let cursor = null;
    do {
      const page = await campusonline.fetchPage(ctxAt(), "session", cursor);
      records.push(...page.records);
      cursor = page.next;
      sizes.push(JSON.stringify(cursor).length);
    } while (cursor);
    expect(sizes).toHaveLength(3); // 62 catalogue modules, 25 a page
    expect(Math.max(...sizes)).toBeLessThan(100); // { term, termId, after, kept }: 600 dates never in it
    expect(records).toHaveLength(60); // one weekly lecture series per module
    expect(new Set(records.map((r) => r.courseCode))).toEqual(new Set(CODES));
    expect(new Set(asked()).size).toBe(asked().length); // no module asked twice
  });

  it("the cursor the runner persists stays bounded across many slices", async () => {
    http = fakeHttp({ lists: LISTS, onGet: () => (clock += 10_000) }); // a few requests per 50 s slice
    const conn = connection(1);
    const run = await createRun(db, {
      tenantId: 1,
      connectionId: conn.id,
      trigger: "admin",
      actor: "u1",
      dryRun: true,
      entities: ["session"],
    });
    const sizes = [];
    let status;
    for (let i = 0; i < 80 && status !== "succeeded" && status !== "failed"; i++) {
      status = (await runSlice(db, { tenant: T1, runId: run.id, budgetMs: 50_000, now: () => clock })).run.status;
      sizes.push(JSON.stringify(db.tables.integration_runs.find((r) => r.id === run.id).cursor).length);
    }
    expect(status).toBe("succeeded");
    expect(sizes.length).toBeGreaterThan(10);
    expect(Math.max(...sizes)).toBeLessThan(1024);
    expect(db.tables.integration_runs.find((r) => r.id === run.id).counts.session.created).toBe(60);
  });

  it("a resumed slice continues mid-term and mid-module: nothing done is asked again", async () => {
    // every request takes 20 s; the server answers 5 dates a page, so a module needs two pages
    http = fakeHttp({ lists: LISTS, maxPage: 5, onGet: () => (clock += 20_000) });
    const first = await campusonline.fetchPage(ctxAt(), "session", null);
    // MW1420 and MW9999 have no dates here; MX1000 was cut off after its first page
    expect(first.records).toEqual([]);
    expect(first.next).toMatchObject({ term: 0, termId: 207, after: "MW9999", kept: 0 });
    expect(first.next.partial).toMatchObject({ code: "MX1000", offset: 5 });
    expect(first.next.partial.events).toHaveLength(5);
    expect(asked()).toEqual(["MW1420@0", "MW9999@0", "MX1000@0"]);

    const records = [];
    let cursor = first.next;
    while (cursor) {
      const page = await campusonline.fetchPage(ctxAt(clock + 50_000), "session", cursor); // a new slice each time
      records.push(...page.records);
      cursor = page.next;
      if (cursor) expect(JSON.stringify(cursor).length).toBeLessThan(600); // at most one module's dates
    }
    expect(records).toHaveLength(60);
    expect(records.find((r) => r.courseCode === "MX1000")).toMatchObject({ weeks: expect.anything() });
    expect(asked().filter((a) => a.startsWith("MX1000@"))).toEqual(["MX1000@0", "MX1000@5"]);
    expect(new Set(asked()).size).toBe(asked().length);
  });

  it("a term whose modules all have no dates fails empty_pass at its end, after paging through every module", async () => {
    const foreign = MANY.map((a) => ({ ...a, moduleCode: "XX0001" }));
    http = fakeHttp({ lists: { ...PATHS, "/tumonline/co/public/api/appointments": foreign } });
    let cursor = null;
    let pages = 0;
    const err = await (async () => {
      for (;;) {
        const page = await campusonline.fetchPage(ctxAt(), "session", cursor);
        expect(page.records).toEqual([]);
        cursor = page.next;
        pages += 1;
      }
    })().catch((e) => e);
    expect(err).toMatchObject({ code: "empty_pass", fatal: true });
    expect(pages).toBe(2); // the third page holds the term's last modules and ends it
    expect(new Set(asked().map((a) => a.split("@")[0])).size).toBe(62);
  });
});

// ---- inert without credentials; CLI-only public path ---------------------------

describe("inert without credentials", () => {
  it("shows 'waiting for credentials' (requiresSecret, no secret) and the admin refuses to start it", async () => {
    const conn = connection(1, OAUTH, { secretCiphertext: null, secretKeyVersion: null });
    expect(connectionOut(conn)).toMatchObject({ serverSafe: true, requiresSecret: true, hasSecret: false });
    const out = await startViaAdmin();
    expect(out).toEqual({ code: 409, body: { error: "secret_missing" } });
    expect(net.posts).toHaveLength(0);
    expect(net.gets).toHaveLength(0);
  });

  it("the cron makes no run for a co-oauth connection without a secret, and runs one that has it", async () => {
    connection(1, OAUTH, { secretCiphertext: null, secretKeyVersion: null, nextRunAt: new Date(clock - 1000) });
    await tick(db, { now: () => clock });
    expect(db.tables.integration_runs).toHaveLength(0);
    expect(net.posts).toHaveLength(0);

    db.tables.integration_connections.length = 0;
    connection(1, OAUTH, { nextRunAt: new Date(clock - 1000) });
    await tick(db, { now: () => clock });
    expect(db.tables.integration_runs).toHaveLength(1);
  });

  it("a run that does reach the connector without a secret fails at once and touches no network", async () => {
    const conn = connection(1, OAUTH, { secretCiphertext: null, secretKeyVersion: null });
    const run = await runToEnd(T1, conn, { entities: ["room"] });
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === "secret_missing")).toBe(true);
    expect(net.posts).toHaveLength(0);
    expect(net.gets).toHaveLength(0);
  });
});

describe("the public TUMonline path stays on the command line", () => {
  it("is cli_only for the admin page, never scheduled or resumed by the cron, never listed as server-safe", async () => {
    const conn = connection(1, PUBLIC, { nextRunAt: new Date(clock - 1000) });
    expect(connectionOut(conn)).toMatchObject({ serverSafe: false, requiresSecret: false });
    const out = await startViaAdmin();
    expect(out).toEqual({ code: 409, body: { error: "cli_only" } });

    await tick(db, { now: () => clock });
    expect(db.tables.integration_runs).toHaveLength(0);
    // a stale CLI run is not picked up by the server either
    db.seed("integration_runs", [
      {
        tenantId: 1,
        connectionId: conn.id,
        trigger: "cli",
        actor: "cli:x",
        dryRun: true,
        status: "running",
        entities: ["session"],
        heartbeatAt: new Date(clock - 3_600_000),
      },
    ]);
    await tick(db, { now: () => clock });
    expect(db.tables.integration_runs[0].ticks ?? 0).toBe(0);
    expect(net.gets).toHaveLength(0);
    expect(net.posts).toHaveLength(0);
  });

  it("CLI-only ee-public runs are filtered in SQL, so they never take the co-oauth run's cron slot", async () => {
    const run = (connectionId, over = {}) => ({
      tenantId: 1,
      connectionId,
      trigger: "cli",
      actor: "cli:x",
      dryRun: true,
      status: "queued",
      entities: ["room"],
      startedAt: new Date(clock - 3_600_000),
      ...over,
    });
    const cliOnly = ["a", "b", "c"].map((s) => connection(1, PUBLIC, { slug: `pub-${s}` }));
    const oauth = connection(1, OAUTH, { slug: "tum-co" });
    db.seed("integration_runs", [
      ...cliOnly.map((c) => run(c.id)),
      run(oauth.id, { trigger: "admin", startedAt: new Date(clock) }),
    ]);
    const ticked = await tick(db, { now: () => clock });
    expect(ticked.map((t) => t.connection)).toEqual(["tum-co"]);
    expect(db.tables.integration_runs.slice(0, 3).map((r) => r.status)).toEqual(["queued", "queued", "queued"]);
  });

  it("ee-public provides sessions only, and fails the other entities instead of retiring them", async () => {
    const err = await campusonline.fetchPage({ config: PUBLIC }, "room", null).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err).toMatchObject({ code: "entity_unsupported", fatal: true });
  });
});

// ---- ee-public sessions (CLI only) -----------------------------------------

describe("ee-public sessions", () => {
  const ee = (name) => fixture("ee", name);
  const URLS = {
    list: /\/slc\.tm\.cp\/student\/courses\?/,
    positions: /allCurriculumPositions/,
    first: /firstGroups\/(\d+)/,
  };

  function eeHttp({ failList = false, notFound = false } = {}) {
    net = { posts: [], gets: [] };
    return {
      stats: { requests: 0, bytes: 0 },
      async getJson(url) {
        net.gets.push({ url });
        if (notFound) throw new SafeHttpError("http_status", { status: 404, host: "campus.tum.de" });
        if (failList && URLS.list.test(url))
          throw new SafeHttpError("http_status", { status: 503, host: "campus.tum.de" });
        if (URLS.list.test(url)) return ee("courses-page");
        if (URLS.positions.test(url)) return ee("positions-950002");
        const id = URLS.first.exec(url)?.[1];
        if (id) return ee(`groups-${id}`);
        throw new SafeHttpError("http_status", { status: 404, host: "campus.tum.de" });
      },
    };
  }

  it("turns the public course REST into the same session records the fetch script's CSV holds", async () => {
    http = eeHttp();
    const run = await runToEnd(T1, connection(1, PUBLIC, { schedule: "manual" }), { entities: ["session"] });
    expect(run.status).toBe("succeeded");
    expect(net.posts).toHaveLength(0);
    expect(net.gets.every((g) => g.url.startsWith("https://campus.tum.de/tumonline/ee/rest/"))).toBe(true);
    // 1 list page + positions of the title-less course + groups of both courses
    expect(net.gets).toHaveLength(4);
    expect(run.counts.session).toMatchObject({ created: 3 });
    expect(run.preview.items.map((p) => p.externalId).sort()).toEqual([
      "MW1420||lecture|1",
      "MW9999|G1|lab|1",
      "MW9999|G2|lab|1",
    ]);
  });

  it("a curriculum or term TUMonline does not know (404 on the course list) fails the run with a clear reason", async () => {
    const err = await sweepEe(async () => null, { termId: 207, curricula: [5344] }, { list: null, courses: {} }).catch(
      (e) => e
    );
    expect(err).toMatchObject({ code: "unknown_curriculum", fatal: true });
    expect(err.message).toMatch(/curriculum 5344.*term 207/);
    http = eeHttp({ notFound: true });
    const run = await runToEnd(T1, connection(1, PUBLIC, { schedule: "manual" }), { entities: ["session"] });
    expect(run.status).toBe("failed");
    expect(run.errors.some((e) => e.code === "unknown_curriculum")).toBe(true);
    expect(net.gets).toHaveLength(1); // fatal: not retried
  });

  it("a failing list is retried as a page and fails the run after three tries, with no URL in the record", async () => {
    http = eeHttp({ failList: true });
    const run = await runToEnd(T1, connection(1, PUBLIC, { schedule: "manual" }), { entities: ["session"] });
    expect(run.status).toBe("failed");
    expect(JSON.stringify(run)).not.toContain("/tumonline/");
  });
});
