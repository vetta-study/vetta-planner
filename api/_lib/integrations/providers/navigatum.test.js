// NavigaTUM connector (docs/integrations/03-spec.md §I2b): config, input set,
// normaliser on fixtures, and runs end to end against the in-memory db with a
// fake http client — no network. Two tenants hold timetable rooms so every
// scenario also proves the other tenant is never read into the input set or written.

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../../../../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../../../../db/client.js", async () => ({
  schema: await vi.importActual("../../../../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
vi.mock("../../cache.js", () => ({ cacheGet: vi.fn(async () => null), cacheSet: vi.fn(), cacheDel: vi.fn() }));

// The runner builds its own client from the connector's hosts; swap it for the fake.
let http;
vi.mock("../safeHttp.js", async () => ({
  ...(await vi.importActual("../safeHttp.js")),
  createSafeHttp: () => http,
}));

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../../../../db/schema.js";
import { makeMemoryDb } from "../../../../tests/helpers/memoryDb.js";
import { cacheDel } from "../../cache.js";
import { getConnector, validateConnectorConfig } from "../registry.js";
import { runSlice } from "../runner.js";
import { SafeHttpError } from "../safeHttp.js";
import { createRun } from "../store.js";
import navigatum, { ATTRIBUTION, roomInputSet } from "./navigatum.js";

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/navigatum/${name}.json`, import.meta.url), "utf8"));
const HOERSAAL = fixture("5606.EG.011");
const SEMINAR = fixture("0101.01.100");
const BUILDING = fixture("5606");

const DAY = 86_400_000;
const T1 = { id: 1, slug: "tum", featureFlags: { integrations: true }, rulesConfig: {} };
const T2 = { id: 2, slug: "other", featureFlags: { integrations: true }, rulesConfig: {} };

let clock;
let db;
let calls;
let answers;

function fakeHttp() {
  calls = [];
  return {
    stats: { requests: 0, bytes: 0 },
    async getJson(url) {
      calls.push(url);
      this.stats.requests += 1;
      const code = decodeURIComponent(new URL(url).pathname.split("/").pop());
      if (answers[code] instanceof Error) throw answers[code];
      if (!answers[code]) throw new SafeHttpError("http_status", { status: 404, host: "nav.tum.de" });
      return structuredClone(answers[code]);
    },
  };
}

const session = (tenantId, termId, room) => ({
  tenantId,
  termId,
  courseCode: "MW1420",
  kind: "lecture",
  weekday: 1,
  startMin: 600,
  endMin: 690,
  room,
});

function seed(rooms = {}) {
  db.seed("tenants", [
    { ...T1, name: "TUM", branding: {}, displayConfig: {} },
    { ...T2, name: "Other", branding: {}, displayConfig: {} },
  ]);
  const term = (id, tenantId, status) => ({
    id,
    tenantId,
    label: `T${id}`,
    academicYear: 2026,
    catalogueSlot: id,
    lectureStart: "2026-10-12",
    lectureEnd: "2027-02-05",
    holidays: [],
    timezone: "Europe/Berlin",
    status,
  });
  db.seed("timetable_terms", [term(10, 1, "published"), term(11, 1, "draft"), term(20, 2, "published")]);
  db.seed("timetable_sessions", [
    session(1, 10, "5606.EG.011"),
    session(1, 10, "5606.eg.011@5606"), // same room, written differently
    session(1, 10, "0101.01.100"),
    session(1, 10, "MW 0001"), // free text, no code
    session(1, 10, null),
    session(1, 11, "9999.99.999"), // draft term: not published, not looked up
    session(2, 20, "7777.EG.001"), // another tenant
    ...(rooms.extra || []),
  ]);
  db.seed("timetable_exams", [
    {
      tenantId: 1,
      termId: 10,
      courseCode: "MW1420",
      date: "2027-02-15",
      startMin: 480,
      endMin: 600,
      room: "5606.EG.012",
    },
  ]);
}

function connection(tenantId, config = {}) {
  db.seed("integration_connections", [
    {
      tenantId,
      provider: "navigatum",
      slug: "nav",
      label: "NavigaTUM",
      status: "dry_run",
      config,
      secretCiphertext: null,
      secretKeyVersion: null,
      schedule: "weekly",
      nextRunAt: null,
      leaseUntil: null,
      consecutiveFailures: 0,
    },
  ]);
  return db.tables.integration_connections.at(-1);
}

async function runToEnd(tenant, conn, dryRun) {
  const run = await createRun(db, {
    tenantId: tenant.id,
    connectionId: conn.id,
    trigger: "admin",
    actor: "u1",
    dryRun,
    entities: ["room"],
  });
  for (let i = 0; i < 50; i++) {
    const r = await runSlice(db, { tenant, runId: run.id, budgetMs: 50_000, now: () => clock });
    if (!["queued", "running", "paused"].includes(r.run.status)) return r.run;
  }
  throw new Error("run did not finish");
}

const rooms = (tenantId) => db.tables.campus_rooms.filter((r) => r.tenantId === tenantId);
const ctxFor = (config = {}) => ({ db, tenant: T1, config, now: () => clock, http });

// The room adapter stamps fetched_at with `new Date()`; the connector's cache check reads ctx.now().
const setClock = (ms) => {
  clock = ms;
  vi.setSystemTime(ms);
};

afterEach(() => vi.useRealTimers());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setClock(Date.parse("2026-10-19T10:00:00Z"));
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: () => clock });
  answers = { "5606.EG.011": HOERSAAL, "0101.01.100": SEMINAR, "5606.EG.012": BUILDING };
  http = fakeHttp();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("connector definition", () => {
  it("is registered, public, server-safe and bound to nav.tum.de only", () => {
    expect(getConnector("navigatum")).toBe(navigatum);
    expect(navigatum).toMatchObject({
      provider: "navigatum",
      namespace: "navigatum",
      serverSafe: true,
      entities: ["room"],
    });
    expect(navigatum.requiresSecret).toBe(false);
    expect(navigatum.hosts({})).toEqual(["nav.tum.de"]);
  });

  it("validates its config", () => {
    const check = (c) => validateConnectorConfig(navigatum, c);
    expect(check({})).toBeNull();
    expect(check({ minIntervalMs: 2000, maxAgeDays: 14, lang: "en", endpoint: "get" })).toBeNull();
    expect(check({ minIntervalMs: 100 })).toMatch(/minIntervalMs/);
    expect(check({ maxAgeDays: 0 })).toMatch(/maxAgeDays/);
    expect(check({ lang: "fr" })).toMatch(/lang/);
    expect(check({ endpoint: "elsewhere" })).toMatch(/endpoint/);
    expect(check({ baseUrl: "https://example.com" })).toMatch(/unknown config key/);
    expect(check([])).toMatch(/object/);
    expect(check({ apiKey: "x" })).toMatch(/secrets/);
  });
});

describe("normalise", () => {
  const norm = (data, code) => navigatum.normalise({}, "room", { code, data });

  it("maps a full answer to the canonical room, with ODbL attribution", () => {
    const { ok, record } = norm(HOERSAAL, "5606.EG.011");
    expect(ok).toBe(true);
    expect(record).toEqual({
      externalId: "5606.EG.011",
      code: "5606.EG.011",
      name: "5606.EG.011 (MW 0001, Rudolf-Diesel-Hörsaal)",
      usage: "Hörsaal",
      address: "Boltzmannstr. 15, 85748 Garching b. München",
      buildingCode: "5606",
      floor: "EG",
      buildingName: "MW Gebäude (Maschinenwesen)",
      lat: 48.266251,
      lng: 11.668015,
      seats: 340,
      navUrl: "https://nav.tum.de/room/5606.EG.011",
      attribution: ATTRIBUTION,
    });
    expect(ATTRIBUTION).toMatch(/NavigaTUM contributors, ODbL 1\.0/);
  });

  it("omits what NavigaTUM did not give, so a sparse answer never blanks a field", () => {
    const { record } = norm(SEMINAR, "0101.01.100");
    expect(record).not.toHaveProperty("lat");
    expect(record).not.toHaveProperty("lng");
    expect(record).not.toHaveProperty("seats");
    expect(record).not.toHaveProperty("address");
    expect(record).toMatchObject({
      buildingCode: "0101",
      floor: "01",
      buildingName: "Hauptgebäude",
      attribution: ATTRIBUTION,
    });
  });

  it("reads seat counts with thousands separators whole", () => {
    const seats = (text) =>
      norm({ ...HOERSAAL, props: { computed: [{ name: "Sitzplätze", text }] } }, "5606.EG.011").record.seats;
    expect(seats("340")).toBe(340);
    expect(seats("1.200")).toBe(1200);
    expect(seats("1,200")).toBe(1200);
    expect(seats("1\u202f200")).toBe(1200);
    expect(seats("12.345.678")).toBe(12345678);
    expect(seats("1.200 (davon 8 Rollstuhlplätze)")).toBe(1200);
    expect(seats("350 Plätze")).toBe(350);
  });

  it("rejects a malformed answer", () => {
    expect(navigatum.normalise({}, "room", null)).toEqual({ ok: false, reason: "not_an_object" });
    expect(navigatum.normalise({}, "room", { code: "5606.EG.011", data: "x" })).toEqual({
      ok: false,
      reason: "not_an_object",
    });
    expect(navigatum.normalise({}, "course", { code: "x", data: {} })).toEqual({
      ok: false,
      reason: "unsupported_entity",
    });
  });
});

describe("input set", () => {
  it("is the tenant's published, parseable, distinct room codes — sorted — and counts the unparseable", async () => {
    seed();
    expect(await roomInputSet(ctxFor())).toEqual({
      codes: ["0101.01.100", "5606.EG.011", "5606.EG.012"],
      unparseable: 1,
    });
  });

  it("never includes another tenant's rooms", async () => {
    seed();
    const other = await roomInputSet({ ...ctxFor(), tenant: T2 });
    expect(other.codes).toEqual(["7777.EG.001"]);
  });
});

describe("fetchPage", () => {
  it("pages through the input set in batches with an opaque cursor", async () => {
    const extra = Array.from({ length: 12 }, (_, i) => session(1, 10, `0200.01.${String(100 + i)}`));
    seed({ extra });
    const ctx = ctxFor();
    const first = await navigatum.fetchPage(ctx, "room", null);
    expect(first.next).toEqual({ after: expect.stringMatching(/^\d{4}\./) });
    expect(first.skipped.unparseable_room).toBe(1);
    const rooms_ = (p) => p.records.filter((r) => !r.miss).map((r) => r.code);
    const seen = [...rooms_(first)];
    let page = first;
    while (page.next) {
      page = await navigatum.fetchPage(ctx, "room", page.next);
      expect(page.skipped?.unparseable_room).toBeUndefined();
      seen.push(...rooms_(page));
    }
    // 15 codes: 2 real rooms + 13 misses (404 / a building) that come back as stub records
    expect(seen.sort()).toEqual(["0101.01.100", "5606.EG.011"]);
    expect(calls).toHaveLength(15);
  });

  it("skips 404s, non-rooms and rejected requests per reason, recording each as a miss", async () => {
    seed();
    answers["0101.01.100"] = new SafeHttpError("http_status", { status: 400, host: "nav.tum.de" });
    const page = await navigatum.fetchPage(ctxFor(), "room", null);
    expect(page.records.filter((r) => !r.miss).map((r) => r.code)).toEqual(["5606.EG.011"]);
    expect(page.records.filter((r) => r.miss).map((r) => [r.code, r.miss])).toEqual([
      ["0101.01.100", "rejected"],
      ["5606.EG.012", "not_a_room"],
    ]);
    expect(page.skipped).toMatchObject({ rejected: 1, not_a_room: 1 });
  });

  it("one room's transient failure is a per-room skip, not a page failure, and is not cached as a miss", async () => {
    seed();
    for (const err of [
      new SafeHttpError("timeout", { host: "nav.tum.de" }),
      new SafeHttpError("network", { host: "nav.tum.de" }),
      new SafeHttpError("bad_json", { host: "nav.tum.de" }),
      new SafeHttpError("body_too_large", { host: "nav.tum.de" }),
      new SafeHttpError("host_not_allowed", { host: "nav.tum.de" }),
      new SafeHttpError("http_status", { status: 503, host: "nav.tum.de" }),
      new SafeHttpError("http_status", { status: 429, host: "nav.tum.de" }),
    ]) {
      answers["0101.01.100"] = err;
      const page = await navigatum.fetchPage(ctxFor(), "room", null);
      expect(page.records.map((r) => r.code)).toContain("5606.EG.011");
      expect(page.records.map((r) => r.code)).not.toContain("0101.01.100");
      expect(page.skipped[err.code === "http_status" ? "unavailable" : err.code]).toBe(1);
    }
  });

  it("still fails the page when every room it tried failed (a real outage), so the run can fail", async () => {
    seed();
    const down = new SafeHttpError("http_status", { status: 503, host: "nav.tum.de" });
    answers = { "0101.01.100": down, "5606.EG.011": down, "5606.EG.012": down };
    await expect(navigatum.fetchPage(ctxFor(), "room", null)).rejects.toMatchObject({ status: 503 });
  });

  it("401 and 403 are page errors, never per-room rejections", async () => {
    seed();
    for (const status of [401, 403]) {
      answers["0101.01.100"] = new SafeHttpError("http_status", { status, host: "nav.tum.de" });
      await expect(navigatum.fetchPage(ctxFor(), "room", null)).rejects.toMatchObject({ status });
    }
  });

  it("stops before the slice deadline and resumes after the last room it handled", async () => {
    seed();
    let t = 0;
    const inner = http;
    http = {
      stats: inner.stats,
      getJson(url) {
        t += 1000;
        return inner.getJson(url);
      },
    };
    const ctx = { ...ctxFor(), now: () => t, deadline: 4000 };
    const page = await navigatum.fetchPage(ctx, "room", null);
    expect(calls).toHaveLength(2);
    expect(page.next).toEqual({ after: "5606.EG.011" });
    expect(page.records.map((r) => r.code)).toEqual(["0101.01.100", "5606.EG.011"]);
    // no deadline left at all: it still makes progress on one room
    t = 0;
    calls.length = 0;
    const tight = await navigatum.fetchPage({ ...ctx, deadline: 0 }, "room", page.next);
    expect(calls).toHaveLength(1);
    expect(tight.next).toBeNull();
  });

  it("requests the configured endpoint and language, one room per request", async () => {
    seed();
    await navigatum.fetchPage(ctxFor({ endpoint: "get", lang: "en" }), "room", null);
    expect(calls[0]).toBe("https://nav.tum.de/api/get/0101.01.100?lang=en");
    expect(calls).toHaveLength(3);
  });
});

describe("runs", () => {
  it("a dry run previews creates, counts skips, and writes no room", async () => {
    seed();
    const run = await runToEnd(T1, connection(1), true);
    expect(run.status).toBe("succeeded");
    expect(rooms(1)).toHaveLength(0);
    expect(run.preview.items.map((p) => `${p.entity}:${p.action}:${p.externalId}`).sort()).toEqual([
      "room:create:0101.01.100",
      "room:create:5606.EG.011",
      "room:create:5606.EG.012",
    ]);
    expect(run.counts.room).toMatchObject({ fetched: 3, normalised: 3, created: 3 });
    expect(run.counts.room.skipped).toMatchObject({ unparseable_room: 1, not_a_room: 1 });
    expect(run.counts.requests).toBe(3);
  });

  it("an applying run writes only this tenant's rooms with attribution and fetched_at", async () => {
    seed();
    const run = await runToEnd(T1, connection(1), false);
    expect(run.status).toBe("succeeded");
    expect(rooms(2)).toHaveLength(0);
    const hall = rooms(1).find((r) => r.code === "5606.EG.011");
    expect(hall).toMatchObject({
      source: "navigatum",
      attribution: ATTRIBUTION,
      navUrl: "https://nav.tum.de/room/5606.EG.011",
      buildingName: "MW Gebäude (Maschinenwesen)",
      seats: 340,
    });
    expect(hall.fetchedAt).toEqual(new Date(clock));
    expect(
      rooms(1)
        .map((r) => r.code)
        .sort()
    ).toEqual(["0101.01.100", "5606.EG.011", "5606.EG.012"]);
    const links = db.tables.external_ids.filter((l) => l.entity === "room");
    expect(links.map((l) => `${l.tenantId}:${l.namespace}:${l.externalId}`).sort()).toEqual([
      "1:navigatum:0101.01.100",
      "1:navigatum:5606.EG.011",
      "1:navigatum:5606.EG.012",
    ]);
    // the miss row carries only the code and the licence string: nothing the student would see
    const miss = rooms(1).find((r) => r.code === "5606.EG.012");
    expect(miss).toMatchObject({ source: "navigatum", attribution: ATTRIBUTION });
    expect(miss.name ?? miss.navUrl ?? miss.buildingName ?? null).toBeNull();
    expect(calls.every((u) => u.startsWith("https://nav.tum.de/"))).toBe(true);
  });

  it("campus_rooms.fetched_at is the cache: a fresh room costs no request, an old one is refetched", async () => {
    seed();
    const conn = connection(1);
    await runToEnd(T1, conn, false);
    calls.length = 0;

    setClock(clock + 2 * DAY);
    const again = await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(0); // the building-typed code is a recorded miss: not asked again either
    expect(again.counts.room.skipped.cached).toBe(3);
    expect(again.counts.room.fetched).toBe(0);

    calls.length = 0;
    setClock(clock + 6 * DAY); // 8 days after the first run
    const later = await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(3);
    expect(later.counts.room).toMatchObject({ fetched: 3, unchanged: 3, created: 0, updated: 0 });
    // unchanged rooms are touched, so they age from this run and the next one skips them again
    expect(rooms(1).every((r) => r.fetchedAt.getTime() === clock)).toBe(true);
    calls.length = 0;
    await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(0);
  });

  it("negative cache: 404 / non-room / rejected are not re-requested until maxAgeDays; a transient failure is", async () => {
    seed();
    answers["0101.01.100"] = new SafeHttpError("http_status", { status: 400, host: "nav.tum.de" });
    const conn = connection(1);
    await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(3);
    expect(
      rooms(1)
        .map((r) => r.code)
        .sort()
    ).toEqual(["0101.01.100", "5606.EG.011", "5606.EG.012"]);
    calls.length = 0;
    setClock(clock + DAY);
    await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(0);
    // once the entry is older than maxAgeDays the room is asked again (and a 404 can turn into a room)
    answers["0101.01.100"] = SEMINAR;
    setClock(clock + 7 * DAY);
    await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(3);
    expect(rooms(1).find((r) => r.code === "0101.01.100").buildingName).toBe("Hauptgebäude");
  });

  it("a miss never blanks a room we already have", async () => {
    seed();
    const conn = connection(1, { maxAgeDays: 1 });
    await runToEnd(T1, conn, false);
    answers["5606.EG.011"] = undefined; // gone upstream → 404
    setClock(clock + 2 * DAY);
    await runToEnd(T1, conn, false);
    expect(rooms(1).find((r) => r.code === "5606.EG.011")).toMatchObject({
      seats: 340,
      buildingName: "MW Gebäude (Maschinenwesen)",
    });
  });

  it("a room that failed transiently has no row, so the next run asks again", async () => {
    seed();
    answers["0101.01.100"] = new SafeHttpError("timeout", { host: "nav.tum.de" });
    const conn = connection(1);
    const first = await runToEnd(T1, conn, false);
    expect(first.status).toBe("succeeded");
    expect(first.counts.room.skipped).toMatchObject({ timeout: 1 });
    expect(rooms(1).map((r) => r.code)).not.toContain("0101.01.100");
    calls.length = 0;
    answers["0101.01.100"] = SEMINAR;
    setClock(clock + DAY);
    await runToEnd(T1, conn, false);
    expect(calls).toHaveLength(1);
    expect(rooms(1).map((r) => r.code)).toContain("0101.01.100");
  });

  it("never busts the timetable cache: room facts are looked up after the cache read, per request", async () => {
    seed();
    const conn = connection(1);
    cacheDel.mockClear();
    await runToEnd(T1, conn, true);
    await runToEnd(T1, conn, false);
    expect(rooms(1).length).toBeGreaterThan(0);
    expect(cacheDel).not.toHaveBeenCalled();
  });

  it("applies a changed upstream value to a row we wrote, and keeps an admin edit", async () => {
    seed();
    const conn = connection(1, { maxAgeDays: 1 });
    await runToEnd(T1, conn, false);
    const hall = rooms(1).find((r) => r.code === "5606.EG.011");
    const seminar = rooms(1).find((r) => r.code === "0101.01.100");
    seminar.name = "Edited by an admin";
    answers["5606.EG.011"] = { ...HOERSAAL, props: { computed: [{ name: "Sitzplätze", text: "350" }] } };
    answers["0101.01.100"] = { ...SEMINAR, name: "0101.01.100 (renamed upstream)" };
    setClock(clock + 2 * DAY);
    const run = await runToEnd(T1, conn, false);
    expect(hall.seats).toBe(350);
    expect(seminar.name).toBe("Edited by an admin");
    expect(run.counts.room).toMatchObject({ updated: 1, conflicts: 1 });
  });

  it("fails the run after three consecutive server errors instead of looping", async () => {
    seed();
    const down = new SafeHttpError("http_status", { status: 503, host: "nav.tum.de" });
    answers = { "0101.01.100": down, "5606.EG.011": down, "5606.EG.012": down };
    const run = await runToEnd(T1, connection(1), true);
    expect(run.status).toBe("failed");
    expect(run.counts.error).toMatch(/page errors/);
    expect(JSON.stringify(run.errors)).not.toMatch(/https?:/);
  });
});
