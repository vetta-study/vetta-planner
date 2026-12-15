import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Generic chainable + queue mock for db.select()/insert()/update() ─────────
// Mirrors the pattern in api/_lib/adminStats.test.js: each chain method
// returns the same thenable object so a test doesn't need to know exactly
// which methods (.where/.limit/.orderBy/...) a given query happens to call —
// only the order of queued results matters.

function makeChainable(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    innerJoin: () => obj,
    leftJoin: () => obj,
    orderBy: () => obj,
    limit: () => obj,
    values: () => obj,
    set: () => obj,
    returning: () => Promise.resolve(value),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

let selectQueue = [];
let insertQueue = [];

const mockDb = {
  select: vi.fn(() => makeChainable(selectQueue.shift())),
  insert: vi.fn(() => makeChainable(insertQueue.shift())),
  update: vi.fn(() => makeChainable(undefined)),
};

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    plans: { id: "id", userId: "user_id", tenantId: "tenant_id", trackCode: "track_code" },
    submissions: {
      id: "id",
      planId: "plan_id",
      userId: "user_id",
      tenantId: "tenant_id",
      status: "status",
      submittedAt: "submitted_at",
      trackCode: "track_code",
    },
    messages: {
      id: "id",
      userId: "user_id",
      tenantId: "tenant_id",
      submissionId: "submission_id",
      readAt: "read_at",
      createdAt: "created_at",
    },
    planCourses: {
      planId: "plan_id",
      variant: "variant",
      courseCode: "course_code",
      assignedQ: "assigned_q",
      displayType: "display_type",
      note: "note",
    },
    events: { tenantId: "tenant_id", userId: "user_id", type: "type", payload: "payload" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  desc: (a) => ({ desc: a }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  isNull: (a) => ({ isNull: a }),
}));

const mockGetOrCreateUser = vi.fn();
const mockHandleCorsAndMethod = vi.fn();
const mockEnsureMembership = vi.fn();
vi.mock("../_lib/auth.js", () => ({
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  handleCorsAndMethod: (...a) => mockHandleCorsAndMethod(...a),
  ensureMembership: (...a) => mockEnsureMembership(...a),
}));

const mockResolveTenant = vi.fn();
vi.mock("../_lib/tenant.js", () => ({
  resolveTenant: (...a) => mockResolveTenant(...a),
}));

const mockEnforceIpRateLimit = vi.fn(async () => false);
const mockIpRateLimitOk = vi.fn(async () => true);
vi.mock("../_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: (...a) => mockEnforceIpRateLimit(...a),
  ipRateLimitOk: (...a) => mockIpRateLimitOk(...a),
}));

vi.mock("../_lib/sentry.js", () => ({
  captureServerError: vi.fn().mockResolvedValue(undefined),
}));

import handler from "./[action].js";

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
  return res;
}

function makeReq({ action, body, query, method = "POST" }) {
  return { method, query: { action, ...query }, body: body || {} };
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  insertQueue = [];
  mockHandleCorsAndMethod.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue({ id: "user-1" });
  mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
  mockEnsureMembership.mockResolvedValue(undefined);
  mockEnforceIpRateLimit.mockResolvedValue(false);
  mockIpRateLimitOk.mockResolvedValue(true);
});

describe("rate limits (CTL-50)", () => {
  it("stops at the per-IP limit before auth or any DB read", async () => {
    mockEnforceIpRateLimit.mockImplementation(async (_req, res) => {
      res.status(429).json({ error: "Too many requests" });
      return true;
    });
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(429);
    expect(mockEnforceIpRateLimit).toHaveBeenCalledWith(
      expect.anything(),
      res,
      "submissions-burst",
      2000,
      "10 m",
      600_000
    );
    expect(mockGetOrCreateUser).not.toHaveBeenCalled();
    expect(mockDb.select).not.toHaveBeenCalled();
  });

  it("429s a signed-in caller over the per-user limit, keyed on the verified user id", async () => {
    mockIpRateLimitOk.mockResolvedValue(false);
    const res = makeRes();
    await handler(makeReq({ action: "status", method: "GET" }), res);
    expect(res.statusCode).toBe(429);
    expect(mockIpRateLimitOk).toHaveBeenCalledWith("submissions-user", 120, "10 m", 600_000, "u:user-1");
    expect(mockDb.select).not.toHaveBeenCalled();
  });
});

describe("auth/tenant gate", () => {
  it("404s for an unknown action", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "not-a-real-action" }), res);
    expect(res.statusCode).toBe(404);
  });

  it("401s when there is no signed-in user", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(401);
  });

  it("400s when the tenant can't be resolved", async () => {
    mockResolveTenant.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/submissions/create", () => {
  it("409s on a tenant whose featureFlags.hideSubmit is on, before any read or write (OPEN-17 class)", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tum", featureFlags: { hideSubmit: true } });
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: "Plan submission is not enabled for this tenant" });
    expect(mockDb.select).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("does not gate the read actions on hideSubmit (a pre-flag submission still shows)", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tum", featureFlags: { hideSubmit: true } });
    selectQueue = [[{ id: "sub-1", status: "pending" }]];
    const res = makeRes();
    await handler(makeReq({ action: "status", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.pending).toEqual({ id: "sub-1", status: "pending" });
  });

  it("400s when planId is missing", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "create", body: {} }), res);
    expect(res.statusCode).toBe(400);
  });

  it("404s when the plan doesn't belong to this user/tenant", async () => {
    selectQueue = [[]]; // plan lookup returns nothing
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(404);
  });

  it("one-pending gate: 409s when a pending submission already exists", async () => {
    selectQueue = [
      [{ id: "p1", trackCode: "ASM" }], // plan lookup
      [{ id: "sub-existing" }], // existing pending submission
    ];
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(409);
  });

  it("creates a submission when no pending submission exists (and allows resubmission after a decision)", async () => {
    selectQueue = [
      [{ id: "p1", trackCode: "ASM", activeVariant: "A" }], // plan lookup
      [], // no pending submission — gate clear (e.g. after prior decision)
      [], // plan_courses snapshot (empty plan)
    ];
    insertQueue = [[{ id: "sub-1", status: "pending" }], [{}]]; // insert submission, then event log
    const res = makeRes();
    await handler(makeReq({ action: "create", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.submission).toEqual({ id: "sub-1", status: "pending" });
  });
});

describe("GET /api/submissions/status", () => {
  it("returns null when there is no pending submission", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler(makeReq({ action: "status", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ pending: null });
  });

  it("returns the pending submission row", async () => {
    selectQueue = [[{ id: "sub-1", status: "pending" }]];
    const res = makeRes();
    await handler(makeReq({ action: "status", method: "GET" }), res);
    expect(res.body.pending).toEqual({ id: "sub-1", status: "pending" });
  });
});

describe("GET /api/submissions/inbox", () => {
  it("computes unreadCount from messages with a null readAt", async () => {
    selectQueue = [
      [
        { id: "m1", readAt: null },
        { id: "m2", readAt: "2026-01-01T00:00:00Z" },
        { id: "m3", readAt: null },
      ],
    ];
    const res = makeRes();
    await handler(makeReq({ action: "inbox", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.unreadCount).toBe(2);
    expect(res.body.messages).toHaveLength(3);
  });
});

describe("POST /api/submissions/read", () => {
  it("400s when ids is missing or empty", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "read", body: {} }), res);
    expect(res.statusCode).toBe(400);
  });

  it("marks the given ids read", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "read", body: { ids: ["m1", "m2"] } }), res);
    expect(res.statusCode).toBe(200);
    expect(mockDb.update).toHaveBeenCalled();
  });
});
