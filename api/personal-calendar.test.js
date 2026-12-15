// /api/personal-calendar end to end against the in-memory db (integrations
// spec §I3.7): flag gate, SSRF refusals, oversized feeds, the URL never in a
// response or a log, cross-tenant / cross-user isolation, disconnect = gone,
// a revoked source is never fetched again, lazy refresh only while used.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", async () => {
  const { drizzleOps } = await import("../tests/helpers/memoryDb.js");
  return drizzleOps(await vi.importActual("drizzle-orm"));
});
vi.mock("../db/client.js", async () => ({
  schema: await vi.importActual("../db/schema.js"),
  getDb: () => {
    throw new Error("no real db in tests");
  },
}));
const mockCtx = vi.fn();
vi.mock("./_lib/studentContext.js", () => ({ resolveStudentContext: (...a) => mockCtx(...a) }));
vi.mock("./_lib/auth.js", () => ({ handleCorsAndMethod: () => false, isAuthDependencyError: () => false }));
const mockLimitOk = vi.fn(async () => true);
vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: async () => false,
  ipRateLimitOk: (...a) => mockLimitOk(...a),
}));
const mockCapture = vi.fn();
vi.mock("./_lib/sentry.js", () => ({ captureServerError: (...a) => mockCapture(...a) }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));
vi.mock("./_lib/timetableData.js", () => ({
  loadPublishedTimetable: async () => ({
    terms: [{ academicYear: 2026, catalogueSlot: 1, lectureStart: "2026-10-19", lectureEnd: "2027-02-12" }],
  }),
}));
// The real fetch path (safeHttp allowlist, redirects, caps) with the socket
// replaced by `mockSend`.
const mockSend = vi.fn();
vi.mock("./_lib/personalCalendar/fetch.js", async () => {
  const actual = await vi.importActual("./_lib/personalCalendar/fetch.js");
  return { ...actual, fetchFeed: (url, opts) => actual.fetchFeed(url, { ...opts, send: (...a) => mockSend(...a) }) };
});

import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../db/schema.js";
import { makeMemoryDb } from "../tests/helpers/memoryDb.js";
import { SafeHttpError } from "./_lib/integrations/safeHttp.js";
import handler from "./personal-calendar.js";

const SECRET = "pToken=S3CR3T-feed-token";
const FEED = `https://campus.tum.de/tumonline/wbKalender.cbExport?pStud=42&${SECRET}`;
const KEY = Buffer.alloc(32, 7).toString("base64");
const ON = (id, slug) => ({
  id,
  slug,
  featureFlags: { personalCalendarImport: true },
  rulesConfig: { personalCalendar: { hosts: ["campus.tum.de"], maxEvents: 100 } },
});
const T1 = ON(1, "tum-sandbox");
const T2 = ON(2, "tum");
const ALICE = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const BOB = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };

let db;
let clock;
const logs = [];

const ics = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flat(), "END:VCALENDAR"].join("\r\n");
const vevent = (uid, start, summary) => [
  "BEGIN:VEVENT",
  `UID:${uid}`,
  `DTSTART:${start}`,
  "DURATION:PT1H30M",
  `SUMMARY:${summary}`,
  "DESCRIPTION:private note",
  "ATTENDEE:mailto:alice@tum.de",
  "END:VEVENT",
];
const FEED_BODY = ics(
  vevent("e1", "20261020T080000Z", "Fluid Mechanics (MW1420) VO"),
  vevent("e2", "20261022T080000Z", "Strömungsmechanik UE"),
  vevent("e3", "20261023T080000Z", "Sprechstunde")
);
const ok = (body = FEED_BODY, headers = { etag: '"v1"' }) => ({ status: 200, headers, body });

function res() {
  const r = { statusCode: null, body: null, headers: {} };
  r.status = (c) => {
    r.statusCode = c;
    return r;
  };
  r.json = (b) => {
    r.body = b;
    return r;
  };
  r.setHeader = (k, v) => {
    r.headers[k.toLowerCase()] = v;
  };
  return r;
}

async function call({ tenant = T1, user = ALICE, method = "GET", query = {}, body } = {}) {
  mockCtx.mockResolvedValueOnce({ tenant, user, db });
  const out = res();
  await handler({ method, query: { tenant: tenant.slug, ...query }, body, headers: {} }, out);
  return out;
}
const connectAs = (user, tenant = T1, url = FEED) =>
  call({ user, tenant, method: "POST", body: { action: "connect", url } });

function seedTenant(id, slug) {
  db.seed("tenants", [{ id, slug, name: slug }]);
  db.seed("courses", [
    { tenantId: id, code: "MW1420", name: "Fluid Mechanics", ec: 5, i18n: { de: { name: "Strömungsmechanik" } } },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  clock = Date.parse("2026-10-19T12:00:00Z");
  // Only Date is faked: the server code's "now" and the db's now() agree.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  db = makeMemoryDb({ schema, getTableName, getTableColumns, is, PgTable, now: () => Date.now() });
  seedTenant(1, "tum-sandbox");
  seedTenant(2, "tum");
  db.seed("users", [{ id: ALICE.id }, { id: BOB.id }]);
  vi.stubEnv("PERSONAL_FEED_KEY_V1", KEY);
  vi.stubEnv("PERSONAL_FEED_KEY_CURRENT", "1");
  vi.stubEnv("PERSONAL_FEED_FP_KEY", "f".repeat(40));
  logs.length = 0;
  for (const level of ["log", "info", "warn", "error"])
    vi.spyOn(console, level).mockImplementation((...a) => logs.push(a.map(String).join(" ")));
  mockSend.mockImplementation(async () => ok());
  mockLimitOk.mockImplementation(async () => true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const advance = (ms) => {
  clock += ms;
  vi.setSystemTime(clock);
};

const everythingSaid = (...responses) =>
  JSON.stringify([responses.map((r) => r.body), logs, mockCapture.mock.calls.map((c) => String(c[0]?.message))]);

describe("gate", () => {
  it("404s with the flag off, before any read", async () => {
    const out = await call({ tenant: { ...T1, featureFlags: {} } });
    expect(out.statusCode).toBe(404);
    expect(db.log).toHaveLength(0);
  });
  it("404s with the flag on but no host allowlist", async () => {
    const out = await call({ tenant: { ...T1, rulesConfig: { personalCalendar: { hosts: [] } } } });
    expect(out.statusCode).toBe(404);
  });
});

describe("connect", () => {
  it("stores the URL sealed only, fetches, matches and never echoes the URL", async () => {
    const out = await connectAs(ALICE);
    expect(out.statusCode).toBe(200);
    expect(out.body).toEqual({ status: "ok", eventCount: 3, matched: 1 });
    expect(out.headers["cache-control"]).toBe("no-store");
    const [src] = db.tables.personal_calendar_sources;
    expect(src.urlCiphertext).toMatch(/^v1\./);
    expect(JSON.stringify(db.tables)).not.toContain("S3CR3T");
    expect(src.urlFingerprint).toMatch(/^[0-9a-f]{64}$/);
    const events = db.tables.personal_calendar_events;
    expect(events.map((e) => e.matchKind)).toEqual(["code", "title", null]);
    expect(JSON.stringify(events)).not.toMatch(/private note|alice@tum/);
    const status = await call();
    expect(status.body).toMatchObject({ connected: true, host: "campus.tum.de", status: "ok", eventCount: 3 });
    expect(Object.keys(status.body).sort()).toEqual(
      ["connected", "eventCount", "host", "lastError", "lastSuccessAt", "stale", "status"].sort()
    );
    expect(everythingSaid(out, status)).not.toMatch(/S3CR3T|pToken|wbKalender|v1\./);
  });

  it.each([
    ["https://cal.tum.app/feed.ics", "host_refused", 422],
    ["http://campus.tum.de/x.ics", "host_refused", 422],
    ["https://10.0.0.1/x", "host_refused", 422],
    ["https://user:pw@campus.tum.de/x", "host_refused", 422],
    ["javascript:alert(1)", "host_refused", 422],
    ["nope", "invalid_url", 400],
  ])("refuses %s before storing or fetching anything", async (url, error, code) => {
    const out = await connectAs(ALICE, T1, url);
    expect(out.statusCode).toBe(code);
    expect(out.body).toEqual({ error });
    expect(mockSend).not.toHaveBeenCalled();
    expect(db.tables.personal_calendar_sources).toHaveLength(0);
  });

  it("refuses a redirect off the allowlist (cloud metadata) and keeps the row as error", async () => {
    mockSend.mockResolvedValueOnce({ status: 302, headers: { location: "https://169.254.169.254/" }, body: "" });
    const out = await connectAs(ALICE);
    expect(out.statusCode).toBe(422);
    expect(out.body).toEqual({ error: "host_refused" });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(db.tables.personal_calendar_sources[0]).toMatchObject({ status: "error", lastError: "host_refused" });
  });

  it("refuses an oversized feed and a feed with too many events", async () => {
    mockSend.mockRejectedValueOnce(new SafeHttpError("body_too_large", { host: "campus.tum.de" }));
    expect((await connectAs(ALICE)).body).toEqual({ error: "too_large" });
    const many = ics(...Array.from({ length: 150 }, (_, i) => vevent(`m${i}`, "20261020T080000Z", "X")));
    mockSend.mockResolvedValueOnce(ok(many));
    expect((await connectAs(ALICE)).body).toEqual({ error: "too_many_events" });
  });

  it("a new paste replaces the old link and clears its events", async () => {
    await connectAs(ALICE);
    mockSend.mockResolvedValueOnce(ok(ics(vevent("z", "20261021T080000Z", "Only one"))));
    await connectAs(ALICE, T1, `${FEED}&v=2`);
    expect(db.tables.personal_calendar_sources).toHaveLength(1);
    expect(db.tables.personal_calendar_events.map((e) => e.title)).toEqual(["Only one"]);
  });

  it("503s without the feed key and stores nothing", async () => {
    vi.stubEnv("PERSONAL_FEED_KEY_CURRENT", "");
    const out = await connectAs(ALICE);
    expect(out.statusCode).toBe(503);
    expect(out.body).toEqual({ error: "personal_feed_key_missing" });
    expect(db.tables.personal_calendar_sources).toHaveLength(0);
  });

  it("rate-limits connects per user", async () => {
    mockLimitOk.mockImplementation(async (prefix) => prefix !== "personal-cal-connect");
    expect((await connectAs(ALICE)).statusCode).toBe(429);
    expect(mockLimitOk).toHaveBeenCalledWith("personal-cal-connect", 10, "1 h", 3600000, ALICE.id);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("rate-limits every request per signed-in user, not per campus IP", async () => {
    mockLimitOk.mockImplementation(async (prefix) => prefix !== "personal-cal-user");
    const out = await call();
    expect(out.statusCode).toBe(429);
    expect(mockLimitOk).toHaveBeenCalledWith("personal-cal-user", 60, "10 m", 600000, `u:${ALICE.id}`);
    expect(db.log).toHaveLength(0);
  });
});

describe("isolation", () => {
  it("another student, or the same student in another tenant, sees nothing", async () => {
    await connectAs(ALICE);
    expect((await call({ user: BOB })).body).toEqual({ connected: false });
    expect((await call({ tenant: T2 })).body).toEqual({ connected: false });
    expect((await call({ user: BOB, query: { view: "courses" } })).body).toEqual({ courses: [], unmatched: [] });
    const range = { view: "events", from: "2026-10-19", to: "2026-10-31" };
    expect((await call({ user: BOB, query: range })).body).toEqual({ events: [] });
    expect((await call({ tenant: T2, query: range })).body).toEqual({ events: [] });
    // Bob's disconnect cannot touch Alice's link.
    await call({ user: BOB, method: "POST", body: { action: "disconnect" } });
    expect(db.tables.personal_calendar_sources).toHaveLength(1);
  });

  it("a ciphertext copied into another student's row does not open (row-bound AAD)", async () => {
    await connectAs(ALICE);
    const [alice] = db.tables.personal_calendar_sources;
    db.seed("personal_calendar_sources", [{ ...alice, id: 99, userId: BOB.id, lastFetchedAt: null }]);
    const out = await call({ user: BOB, method: "POST", body: { action: "refresh" } });
    expect(out.statusCode).toBe(200);
    expect(out.body).toMatchObject({ connected: true, status: "error", lastError: "auth_failed" });
    expect(mockSend).toHaveBeenCalledTimes(1); // Alice's connect only
  });

  it("matches only against the caller's tenant catalogue", async () => {
    db.seed("courses", [{ tenantId: 2, code: "IN2346", name: "Sprechstunde", ec: 6, i18n: null }]);
    await connectAs(ALICE);
    expect(db.tables.personal_calendar_events.map((e) => e.courseCode)).toEqual(["MW1420", "MW1420", null]);
  });
});

describe("views", () => {
  it("courses: matched courses with terms and match kind, unmatched titles", async () => {
    await connectAs(ALICE);
    const out = await call({ query: { view: "courses" } });
    expect(out.body).toEqual({
      courses: [
        {
          code: "MW1420",
          name: "Fluid Mechanics",
          ec: 5,
          kinds: ["lecture", "tutorial"],
          firstDate: "2026-10-20",
          terms: [{ academicYear: 2026, slot: 1 }],
          matchKind: "code",
        },
      ],
      unmatched: [{ title: "Sprechstunde", count: 1 }],
    });
  });

  it("events: a bounded range, no uid hash or source id", async () => {
    await connectAs(ALICE);
    const out = await call({ query: { view: "events", from: "2026-10-19", to: "2026-10-25" } });
    expect(out.body.events).toHaveLength(3);
    expect(Object.keys(out.body.events[0]).sort()).toEqual(
      ["allDay", "courseCode", "endsAt", "id", "kind", "location", "startsAt", "status", "title"].sort()
    );
    for (const query of [
      { view: "events", from: "2026-10-19", to: "2027-10-19" },
      { view: "events", from: "2026-10-19" },
      { view: "events", from: "2026-10-25", to: "2026-10-19" },
      { view: "nope" },
    ])
      expect((await call({ query })).statusCode).toBe(400);
  });
});

describe("refresh and revoke", () => {
  it("refresh is a no-op within 15 minutes and conditional after", async () => {
    await connectAs(ALICE);
    expect(mockSend).toHaveBeenCalledTimes(1);
    await call({ method: "POST", body: { action: "refresh" } });
    expect(mockSend).toHaveBeenCalledTimes(1);
    advance(16 * 60_000);
    mockSend.mockResolvedValueOnce({ status: 304, headers: {}, body: "" });
    const out = await call({ method: "POST", body: { action: "refresh" } });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[1][1].headers["if-none-match"]).toBe('"v1"');
    expect(out.body).toMatchObject({ connected: true, status: "ok", eventCount: 3 });
  });

  it("the status read refreshes lazily only after 6 hours", async () => {
    await connectAs(ALICE);
    advance(60 * 60_000);
    await call();
    expect(mockSend).toHaveBeenCalledTimes(1);
    advance(6 * 3600_000);
    await call();
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it("disconnect deletes the link and every event; a revoked source is never fetched again", async () => {
    await connectAs(ALICE);
    const out = await call({ method: "POST", body: { action: "disconnect" } });
    expect(out.body).toEqual({ connected: false });
    expect(db.tables.personal_calendar_sources).toHaveLength(0);
    expect(db.tables.personal_calendar_events).toHaveLength(0);
    advance(7 * 3600_000);
    expect((await call({ method: "POST", body: { action: "refresh" } })).body).toEqual({ connected: false });
    expect((await call()).body).toEqual({ connected: false });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  describe("a new link pasted while a refresh of the old one is in flight", () => {
    const lateFeed = () => {
      let release;
      mockSend.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            release = {
              ok: () => resolve(ok(ics(vevent("old", "20261021T080000Z", "Old link event")), { etag: '"old"' })),
              fail: reject,
            };
          })
      );
      return { release: (how = "ok", ...a) => release[how](...a) };
    };
    const NEW_FEED = ics(vevent("new", "20261022T080000Z", "New link event"));

    async function pasteWhileRefreshing(finish) {
      await connectAs(ALICE);
      advance(16 * 60_000);
      const late = lateFeed();
      const inflight = call({ method: "POST", body: { action: "refresh" } });
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
      mockSend.mockResolvedValueOnce(ok(NEW_FEED, { etag: '"new"' }));
      await connectAs(ALICE, T1, `${FEED}&v=2`);
      finish(late);
      return inflight;
    }

    it("does not overwrite the new link's events or validators with the old link's", async () => {
      await pasteWhileRefreshing((late) => late.release("ok"));
      expect(db.tables.personal_calendar_events.map((e) => e.title)).toEqual(["New link event"]);
      expect(db.tables.personal_calendar_sources[0]).toMatchObject({ status: "ok", etag: '"new"', eventCount: 1 });
      // The new link was fetched unconditionally: nothing of the old one carried over.
      expect(mockSend.mock.calls[2][1].headers["if-none-match"]).toBeUndefined();
    });

    it("does not mark the new link as failed when the old fetch fails", async () => {
      await pasteWhileRefreshing((late) => late.release("fail", new TypeError("socket hang up")));
      expect(db.tables.personal_calendar_sources[0]).toMatchObject({ status: "ok", lastError: null });
      expect(db.tables.personal_calendar_events.map((e) => e.title)).toEqual(["New link event"]);
    });

    it("does not resurrect events of a source that was disconnected meanwhile", async () => {
      await connectAs(ALICE);
      advance(16 * 60_000);
      const late = lateFeed();
      const inflight = call({ method: "POST", body: { action: "refresh" } });
      await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
      await call({ method: "POST", body: { action: "disconnect" } });
      late.release("ok");
      await inflight;
      expect(db.tables.personal_calendar_sources).toHaveLength(0);
      expect(db.tables.personal_calendar_events).toHaveLength(0);
    });
  });

  describe("a stored link that cannot be opened", () => {
    const sourceOf = () => db.tables.personal_calendar_sources[0];

    it("a missing server key is the server's problem: 503, the source is left as it was", async () => {
      await connectAs(ALICE);
      advance(16 * 60_000);
      vi.stubEnv("PERSONAL_FEED_KEY_V1", "");
      const out = await call({ method: "POST", body: { action: "refresh" } });
      expect(out.statusCode).toBe(503);
      expect(sourceOf()).toMatchObject({ status: "ok", lastError: null });
    });

    it("a ciphertext that fails authentication marks the source auth_failed", async () => {
      await connectAs(ALICE);
      advance(16 * 60_000);
      const [alice] = db.tables.personal_calendar_sources;
      // Flip a whole byte of the GCM tag: editing the last base64url char can
      // land in the padding bits and decode to the same tag, so the test flaked.
      const parts = alice.urlCiphertext.split(".");
      const tag = Buffer.from(parts[3], "base64url");
      tag[0] ^= 0xff;
      parts[3] = tag.toString("base64url");
      alice.urlCiphertext = parts.join(".");
      const out = await call({ method: "POST", body: { action: "refresh" } });
      expect(out.statusCode).toBe(200);
      expect(out.body).toMatchObject({ connected: true, status: "error", lastError: "auth_failed" });
      expect(sourceOf()).toMatchObject({ status: "error", lastError: "auth_failed" });
    });

    it("a malformed ciphertext marks the source bad_format", async () => {
      await connectAs(ALICE);
      advance(16 * 60_000);
      sourceOf().urlCiphertext = "garbage";
      const out = await call({ method: "POST", body: { action: "refresh" } });
      expect(out.body).toMatchObject({ status: "error", lastError: "bad_format" });
    });

    it("the lazy status read surfaces it as an error state the student can act on", async () => {
      await connectAs(ALICE);
      advance(7 * 3600_000);
      sourceOf().urlCiphertext = "garbage";
      const out = await call();
      expect(out.statusCode).toBe(200);
      expect(out.body).toMatchObject({ connected: true, status: "error", lastError: "bad_format" });
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    it("the lazy status read without the server key serves the cached data, stale, and logs the cause", async () => {
      await connectAs(ALICE);
      advance(7 * 3600_000);
      vi.stubEnv("PERSONAL_FEED_KEY_V1", "");
      const out = await call();
      expect(out.statusCode).toBe(200);
      expect(out.body).toMatchObject({ connected: true, status: "ok", stale: true });
      expect(sourceOf()).toMatchObject({ status: "ok", lastError: null });
      expect(logs.join("\n")).toMatch(/key_missing/);
    });
  });

  it("refuses to fetch a stored host the tenant no longer allowlists", async () => {
    await connectAs(ALICE);
    advance(16 * 60_000);
    const narrowed = { ...T1, rulesConfig: { personalCalendar: { hosts: ["other.tum.de"] } } };
    const out = await call({ tenant: narrowed, method: "POST", body: { action: "refresh" } });
    expect(out.body).toMatchObject({ status: "error", lastError: "host_refused" });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});

describe("review fixes (2026-10-20)", () => {
  it("a 304 prunes events past 180 days and the stored event count follows", async () => {
    mockSend.mockResolvedValueOnce(
      ok(
        ics(
          vevent("old", "20260425T080000Z", "Old session"),
          vevent("e1", "20261020T080000Z", "Fluid Mechanics (MW1420) VO")
        )
      )
    );
    expect((await connectAs(ALICE)).body).toMatchObject({ status: "ok", eventCount: 2 });
    advance(10 * 86_400_000);
    mockSend.mockResolvedValueOnce({ status: 304, headers: {}, body: "" });
    const out = await call({ method: "POST", body: { action: "refresh" } });
    expect(db.tables.personal_calendar_events.map((e) => e.title)).toEqual(["Fluid Mechanics (MW1420) VO"]);
    expect(db.tables.personal_calendar_sources[0].eventCount).toBe(1);
    expect(out.body).toMatchObject({ status: "ok", eventCount: 1 });
  });

  it("a 304 for a link replaced meanwhile touches neither the new link nor its events", async () => {
    await connectAs(ALICE);
    advance(16 * 60_000);
    let release;
    mockSend.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const inflight = call({ method: "POST", body: { action: "refresh" } });
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
    mockSend.mockResolvedValueOnce(ok(ics(vevent("n", "20260425T080000Z", "New link session")), { etag: '"new"' }));
    await connectAs(ALICE, T1, `${FEED}&v=2`);
    advance(10 * 86_400_000);
    release({ status: 304, headers: {}, body: "" });
    await inflight;
    expect(db.tables.personal_calendar_events.map((e) => e.title)).toEqual(["New link session"]);
    expect(db.tables.personal_calendar_sources[0]).toMatchObject({ etag: '"new"', eventCount: 1 });
  });

  it("a connect overtaken by another paste answers 409, not a 200 without counts", async () => {
    let release;
    mockSend.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = connectAs(ALICE);
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect((await connectAs(ALICE, T1, `${FEED}&v=2`)).statusCode).toBe(200);
    release(ok());
    const out = await first;
    expect(out.statusCode).toBe(409);
    expect(out.body).toEqual({ error: "superseded" });
  });

  it("the events read writes nothing: the status read on the same load already keeps the link alive", async () => {
    await connectAs(ALICE);
    db.log.length = 0;
    await call({ query: { view: "events", from: "2026-10-19", to: "2026-10-25" } });
    expect(db.log.filter((e) => e.op !== "select")).toEqual([]);
  });

  it("events past the stored window do not count towards maxEvents", async () => {
    const inWindow = Array.from({ length: 90 }, (_, i) => vevent(`in${i}`, "20261020T080000Z", `In ${i}`));
    const farAhead = Array.from({ length: 20 }, (_, i) => vevent(`far${i}`, "20280601T080000Z", `Far ${i}`));
    mockSend.mockResolvedValueOnce(ok(ics(...inWindow, ...farAhead)));
    const out = await connectAs(ALICE);
    expect(out.statusCode).toBe(200);
    expect(out.body.eventCount).toBe(90);
  });
});

describe("errors", () => {
  it("never logs the URL when something throws mid-request", async () => {
    mockSend.mockRejectedValueOnce(Object.assign(new TypeError(`boom ${FEED}`), { input: FEED }));
    const out = await connectAs(ALICE);
    expect(out.statusCode).toBe(422);
    expect(out.body).toEqual({ error: "network" });
    const crash = vi.spyOn(db, "batch").mockRejectedValueOnce(new Error(`insert failed params: ${FEED}`));
    const out2 = await connectAs(ALICE);
    crash.mockRestore();
    expect(out2.statusCode).toBe(500);
    expect(everythingSaid(out, out2)).not.toMatch(/S3CR3T|pToken|wbKalender/);
  });
});
