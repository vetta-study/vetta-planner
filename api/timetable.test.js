import { beforeEach, describe, expect, it, vi } from "vitest";

let selectQueue = [];
const inserts = [];
function chain(value) {
  const c = {
    from: () => c,
    where: () => c,
    limit: () => c,
    values: (v) => {
      inserts.push(v);
      return c;
    },
    onConflictDoUpdate: () => c,
    returning: () => c,
    // biome-ignore lint/suspicious/noThenProperty: thenable query mock
    then: (res, rej) => Promise.resolve(value).then(res, rej),
  };
  return c;
}
const mockDb = { select: vi.fn(() => chain(selectQueue.shift())), insert: vi.fn(() => chain([])) };

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    plans: { id: "plans.id", userId: "plans.userId", tenantId: "plans.tenantId" },
    timetablePlanSettings: { planId: "tps.planId", tenantId: "tps.tenantId" },
    memberships: { userId: "m.userId", tenantId: "m.tenantId", intake: "m.intake" },
  },
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal()),
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
}));
const mockCtx = vi.fn();
vi.mock("./_lib/studentContext.js", () => ({ resolveStudentContext: (...a) => mockCtx(...a) }));
vi.mock("./_lib/auth.js", () => ({ handleCorsAndMethod: () => false, isAuthDependencyError: () => false }));
const mockLimitOk = vi.fn(async () => true);
vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: async () => false,
  ipRateLimitOk: (...a) => mockLimitOk(...a),
}));
vi.mock("./_lib/sentry.js", () => ({ captureServerError: vi.fn() }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));
const mockLoad = vi.fn();
vi.mock("./_lib/timetableData.js", async () => {
  const actual = await vi.importActual("./_lib/timetableData.js");
  return { ...actual, loadPublishedTimetable: (...a) => mockLoad(...a) };
});

const mockFeedStatus = vi.fn();
const mockCreateFeed = vi.fn();
const mockRevokeFeed = vi.fn();
vi.mock("./_lib/timetableFeed.js", async () => {
  const actual = await vi.importActual("./_lib/timetableFeed.js");
  return {
    ...actual,
    readFeedStatus: (...a) => mockFeedStatus(...a),
    createFeed: (...a) => mockCreateFeed(...a),
    revokeFeed: (...a) => mockRevokeFeed(...a),
  };
});

import handler from "./timetable.js";

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  res.setHeader = vi.fn();
  return res;
}
const ON = { id: 3, slug: "tum", featureFlags: { timetable: true }, rulesConfig: { timetable: { slotsPerYear: 2 } } };
const PLAN_ID = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  inserts.length = 0;
  mockLoad.mockResolvedValue({ terms: [], sessions: [], exams: [] });
  mockLimitOk.mockResolvedValue(true);
});

describe("GET /api/timetable", () => {
  it("404s when the flag is off", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: { ...ON, featureFlags: {} }, db: mockDb });
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum" } }, res);
    expect(res.statusCode).toBe(404);
    expect(mockLoad).not.toHaveBeenCalled();
  });
  it("404s when slotsPerYear is missing even with the flag on", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: { ...ON, rulesConfig: {} }, db: mockDb });
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum" } }, res);
    expect(res.statusCode).toBe(404);
  });
  it("returns published data and null settings for a plan that is not the caller's", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ slotsPerYear: 2, terms: [], sessions: [], exams: [], settings: null });
  });
  it("looks rooms up only for a tenant with integrations on", async () => {
    selectQueue = [[]];
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    await handler({ method: "GET", query: { tenant: "tum" } }, makeRes());
    expect(mockLoad).toHaveBeenLastCalledWith(mockDb, 3, { roomInfo: false });
    const withIntegrations = { ...ON, featureFlags: { ...ON.featureFlags, integrations: true } };
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: withIntegrations, db: mockDb });
    await handler({ method: "GET", query: { tenant: "tum" } }, makeRes());
    expect(mockLoad).toHaveBeenLastCalledWith(mockDb, 3, { roomInfo: true });
  });
  it("returns the saved settings row for an owned plan", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [
      [{ id: PLAN_ID }],
      [{ anchor: { academicYear: 2026, slot: 1, period: 2 }, groups: { IN2346: { tutorial: "A" } } }],
    ];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual({
      anchor: { academicYear: 2026, slot: 1, period: 2 },
      groups: { IN2346: { tutorial: "A" } },
    });
  });
  it("returns default settings for an owned plan with no saved row", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [[{ id: PLAN_ID }], []];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual({ anchor: null, groups: {} });
  });
});

describe("POST settings-save", () => {
  const body = (extra) => ({
    tenant: "tum",
    action: "settings-save",
    planId: PLAN_ID,
    anchor: { academicYear: 2026, slot: 1, period: 1 },
    groups: { IN2346: { tutorial: "A" } },
    ...extra,
  });
  it("404s a plan the caller does not own", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "POST", body: body() }, res);
    expect(res.statusCode).toBe(404);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });
  it("400s a slot outside slotsPerYear", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    const res = makeRes();
    await handler({ method: "POST", body: body({ anchor: { academicYear: 2026, slot: 3, period: 1 } }) }, res);
    expect(res.statusCode).toBe(400);
  });
  it("400s an unknown kind in groups", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    const res = makeRes();
    await handler({ method: "POST", body: body({ groups: { X: { seminar: "A" } } }) }, res);
    expect(res.statusCode).toBe(400);
  });
  // JSON.parse gives "__proto__" an own enumerable data property (unlike a
  // {"__proto__": ...} object literal, which sets the prototype instead), so
  // the request body a real client sends can carry it as a plain key.
  it("400s a __proto__ key in groups", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    const res = makeRes();
    const groups = JSON.parse('{"__proto__":{"lecture":"A"}}');
    await handler({ method: "POST", body: body({ groups }) }, res);
    expect(res.statusCode).toBe(400);
  });
  it("upserts with the tenant id for an owned plan", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [[{ id: PLAN_ID }]];
    const res = makeRes();
    await handler({ method: "POST", body: body() }, res);
    expect(res.statusCode).toBe(200);
    expect(inserts[0]).toMatchObject({ planId: PLAN_ID, tenantId: 3, groups: { IN2346: { tutorial: "A" } } });
  });
});

// ── Calendar subscription (timetable-next spec §6.2 "Student API", T2) ──────
const FEED_ON = { ...ON, featureFlags: { timetable: true, calendarFeed: true } };
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
const ANCHOR = { academicYear: 2026, slot: 1, period: 1 };
const ACTIVE = { active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: null };
const INACTIVE = { active: false, createdAt: null, lastFetchedAt: null };

describe("calendar feed — switched off", () => {
  it("GET carries no feed key at all while calendarFeed is off", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    selectQueue = [[{ id: PLAN_ID }], []];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.body).not.toHaveProperty("feed");
    expect(mockFeedStatus).not.toHaveBeenCalled();
  });
  it.each([
    "feed-create",
    "feed-revoke",
  ])("%s 404s while calendarFeed is off, before any plan lookup", async (action) => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: ON, db: mockDb });
    const res = makeRes();
    await handler({ method: "POST", body: { tenant: "tum", action, planId: PLAN_ID } }, res);
    expect(res.statusCode).toBe(404);
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(mockCreateFeed).not.toHaveBeenCalled();
    expect(mockRevokeFeed).not.toHaveBeenCalled();
  });
});

describe("calendar feed — GET status", () => {
  it("adds the owned plan's link status: never the token, never the hash", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: FEED_ON, db: mockDb });
    selectQueue = [[{ id: PLAN_ID }], []];
    mockFeedStatus.mockResolvedValue(ACTIVE);
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.body.feed).toEqual(ACTIVE);
    expect(mockFeedStatus).toHaveBeenCalledWith(mockDb, 3, PLAN_ID);
    expect(JSON.stringify(res.body)).not.toMatch(/token|hash/i);
  });
  it("feed is null for a plan that is not the caller's", async () => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: FEED_ON, db: mockDb });
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tum", planId: PLAN_ID } }, res);
    expect(res.body.feed).toBeNull();
    expect(mockFeedStatus).not.toHaveBeenCalled();
  });
});

describe("calendar feed — POST feed-create", () => {
  const create = (extra) => ({ tenant: "tum", action: "feed-create", planId: PLAN_ID, lang: "de", ...extra });
  beforeEach(() => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: FEED_ON, db: mockDb });
  });

  it("404s another user's plan", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(404);
    expect(mockCreateFeed).not.toHaveBeenCalled();
  });
  it("400s a plan without a valid anchor", async () => {
    selectQueue = [[{ id: PLAN_ID }], [], [{ intake: "autumn" }]];
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Choose your first column first");
    expect(mockCreateFeed).not.toHaveBeenCalled();
  });
  it("400s an anchor picked under another intake", async () => {
    const tenant = { ...FEED_ON, featureFlags: { ...FEED_ON.featureFlags, intakeChoice: true } };
    mockCtx.mockResolvedValue({
      user: { id: "u1" },
      tenant: { ...tenant, rulesConfig: { ...tenant.rulesConfig, intake: { springOffset: 1 } } },
      db: mockDb,
    });
    selectQueue = [[{ id: PLAN_ID }], [{ anchor: ANCHOR }], [{ intake: "spring" }]];
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(400);
  });
  it("returns the path ONCE (no-store) and the status, minting through createFeed", async () => {
    selectQueue = [[{ id: PLAN_ID }], [{ anchor: ANCHOR }], [{ intake: "autumn" }]];
    mockCreateFeed.mockResolvedValue({ token: TOKEN, feed: ACTIVE });
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ feed: ACTIVE, path: `/api/calendar/${TOKEN}.ics?lang=de` });
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    expect(mockCreateFeed).toHaveBeenCalledWith(mockDb, 3, PLAN_ID);
    expect(mockLimitOk).toHaveBeenCalledWith("feed-create", 10, "1 h", 3600000, "u1");
  });
  it("closes the lang value to de|en", async () => {
    selectQueue = [[{ id: PLAN_ID }], [{ anchor: ANCHOR }], [{ intake: "autumn" }]];
    mockCreateFeed.mockResolvedValue({ token: TOKEN, feed: ACTIVE });
    const res = makeRes();
    await handler({ method: "POST", body: create({ lang: "<script>" }) }, res);
    expect(res.body.path).toBe(`/api/calendar/${TOKEN}.ics?lang=en`);
  });
  it("429s past 10 links an hour per user", async () => {
    selectQueue = [[{ id: PLAN_ID }], [{ anchor: ANCHOR }], [{ intake: "autumn" }]];
    mockLimitOk.mockResolvedValue(false);
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(429);
    expect(mockCreateFeed).not.toHaveBeenCalled();
  });
  it("409s a concurrent create that trips the one-active-link index", async () => {
    selectQueue = [[{ id: PLAN_ID }], [{ anchor: ANCHOR }], [{ intake: "autumn" }]];
    mockCreateFeed.mockRejectedValue(Object.assign(new Error("Failed query"), { cause: { code: "23505" } }));
    const res = makeRes();
    await handler({ method: "POST", body: create() }, res);
    expect(res.statusCode).toBe(409);
  });
});

describe("calendar feed — POST feed-revoke", () => {
  beforeEach(() => {
    mockCtx.mockResolvedValue({ user: { id: "u1" }, tenant: FEED_ON, db: mockDb });
  });
  it("revokes the owned plan's link (idempotent: the same answer every time)", async () => {
    mockRevokeFeed.mockResolvedValue(INACTIVE);
    for (let i = 0; i < 2; i++) {
      selectQueue = [[{ id: PLAN_ID }]];
      const res = makeRes();
      await handler({ method: "POST", body: { tenant: "tum", action: "feed-revoke", planId: PLAN_ID } }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ feed: INACTIVE });
    }
    expect(mockRevokeFeed).toHaveBeenCalledWith(mockDb, 3, PLAN_ID);
  });
  it("404s another user's plan", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "POST", body: { tenant: "tum", action: "feed-revoke", planId: PLAN_ID } }, res);
    expect(res.statusCode).toBe(404);
    expect(mockRevokeFeed).not.toHaveBeenCalled();
  });
});
