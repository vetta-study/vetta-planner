import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/coordinator.js ────────────────────────────────────
// Public, token-gated cohort dashboard. Focus: the token/enable gate ladder
// (invalid slug / missing token / unknown tenant / disabled / bad token → the
// right status) and the aggregate cache branch. The handler keeps module-level
// in-memory caches keyed by tenantId and a per-IP rate map, so each test uses a
// unique tenant id + IP to stay isolated.

let selectQueue = [];
let updateQueue = [];

function chain(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    set: () => obj,
    limit: () => obj,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

const mockDb = {
  select: vi.fn(() => chain(selectQueue.shift())),
  update: vi.fn(() => chain(updateQueue.shift())),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: { tenants: { slug: "tenants.slug", id: "tenants.id" } },
}));

vi.mock("drizzle-orm", () => ({ eq: (a, b) => ({ eq: [a, b] }) }));

vi.mock("./_lib/atRiskFlags.js", () => ({ noSubmissionFlag: vi.fn(() => false) }));

const mockHandleCors = vi.fn(() => false);
vi.mock("./_lib/auth.js", () => ({ handleCorsAndMethod: (...a) => mockHandleCors(...a) }));

const mockVerifyToken = vi.fn();
const mockTokenFingerprint = vi.fn(() => "FPRINT");
vi.mock("./_lib/coordinatorAuth.js", () => ({
  verifyCoordinatorToken: (...a) => mockVerifyToken(...a),
  tokenFingerprint: (...a) => mockTokenFingerprint(...a),
}));

// Opaque stand-ins for the two one-way functions in the audit payload. They
// deliberately do NOT echo their input: the real ones are sha256-derived, and
// an echoing stub would make the "no raw token / no raw IP in the payload"
// assertions below fail against correct code. What the stub is CALLED with is
// asserted separately.
const mockHashClientIp = vi.fn(() => "IPHASH");
vi.mock("./_lib/anonId.js", () => ({ hashClientIp: (...a) => mockHashClientIp(...a) }));

const mockLogServerEvent = vi.fn();
vi.mock("./_lib/logServerEvent.js", () => ({ logServerEvent: (...a) => mockLogServerEvent(...a) }));

const mockCohortStats = vi.fn();
const mockCoordinatorStats = vi.fn();
vi.mock("./_lib/coordinatorStats.js", () => ({
  computeCohortStats: (...a) => mockCohortStats(...a),
  computeCoordinatorStats: (...a) => mockCoordinatorStats(...a),
}));

const mockIsValidSlug = vi.fn();
vi.mock("./_lib/rateLimit.js", () => ({ isValidTenantSlug: (...a) => mockIsValidSlug(...a) }));

vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./coordinator.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headers: {},
    setHeader(k, v) {
      res.headers[k] = v;
    },
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

let ipCounter = 0;
// Fresh IP + fresh query wrapper per call so the module-level rate map and
// cohort cache never bleed between tests. `extraHeaders` lets a test present
// the token as `Authorization: Bearer <t>` instead of (or alongside) ?token=.
function makeReq(query, extraHeaders = {}) {
  ipCounter += 1;
  return {
    headers: { "x-forwarded-for": `10.0.0.${ipCounter}`, ...extraHeaders },
    socket: {},
    query,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  updateQueue = [];
  mockHandleCors.mockReturnValue(false);
  mockIsValidSlug.mockReturnValue(true);
  mockVerifyToken.mockReturnValue(true);
});

it("400s an invalid tenant slug", async () => {
  mockIsValidSlug.mockReturnValueOnce(false);
  const res = makeRes();
  await handler(makeReq({ tenant: "bad slug", token: "t" }), res);
  expect(res.statusCode).toBe(400);
  expect(res.body).toEqual({ error: "Invalid tenant" });
});

it("401s a missing token", async () => {
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft" }), res);
  expect(res.statusCode).toBe(401);
  expect(res.body).toEqual({ error: "Missing token" });
});

it("404s an unknown tenant", async () => {
  selectQueue = [[]];
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "t" }), res);
  expect(res.statusCode).toBe(404);
  expect(res.body).toEqual({ error: "Tenant not found" });
});

it("403s when the coordinator dashboard is disabled for the tenant", async () => {
  selectQueue = [[{ id: 101, slug: "tudelft", coordinatorEnabled: false }]];
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "t" }), res);
  expect(res.statusCode).toBe(403);
  expect(res.body.error).toMatch(/not enabled/);
  expect(mockVerifyToken).not.toHaveBeenCalled();
});

it("401s an invalid/expired token even when the tenant is enabled", async () => {
  selectQueue = [[{ id: 102, slug: "tudelft", coordinatorEnabled: true }]];
  mockVerifyToken.mockReturnValueOnce(false);
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "wrong" }), res);
  expect(res.statusCode).toBe(401);
  expect(res.body).toEqual({ error: "Invalid or expired token" });
  expect(mockCoordinatorStats).not.toHaveBeenCalled();
});

it("computes + caches aggregate stats on a valid token with a cold cache", async () => {
  selectQueue = [[{ id: 103, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 42 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ tenant: { name: "TU Delft", slug: "tudelft" }, stats: { totalStudents: 42 } });
  expect(mockCoordinatorStats).toHaveBeenCalledWith(mockDb, 103);
  expect(mockDb.update).toHaveBeenCalledTimes(1); // wrote the cache back
});

it("serves fresh cached aggregate stats without recomputing", async () => {
  selectQueue = [
    [
      {
        id: 104,
        name: "TU Delft",
        slug: "tudelft",
        coordinatorEnabled: true,
        coordinatorCacheAt: new Date(),
        coordinatorCacheJson: { totalStudents: 7 },
      },
    ],
  ];
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.stats).toEqual({ totalStudents: 7 });
  expect(mockCoordinatorStats).not.toHaveBeenCalled();
  expect(mockDb.update).not.toHaveBeenCalled();
});

// ── PII-exposure hardening (CSO 2026-08-09 finding 2) ───────────────────────

it("sets Cache-Control: no-store, private on every response, including rejections", async () => {
  // The cohort view returns student names + emails against a URL-borne token;
  // a shared or disk cache holding that response is the leak. Asserted on a
  // rejection too, since the header is set before any gate runs.
  mockIsValidSlug.mockReturnValueOnce(false);
  const res = makeRes();
  await handler(makeReq({ tenant: "bad slug", token: "t" }), res);
  expect(res.statusCode).toBe(400);
  expect(res.headers["Cache-Control"]).toBe("no-store, private");
});

it("accepts the token as an Authorization: Bearer header", async () => {
  selectQueue = [[{ id: 105, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 3 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft" }, { authorization: "Bearer header-token" }), res);
  expect(res.statusCode).toBe(200);
  expect(mockVerifyToken).toHaveBeenCalledWith(expect.anything(), "header-token");
});

it("prefers the Authorization header over a stale ?token= query value", async () => {
  // A bookmarked link can carry an expired token in its query string long
  // after the holder started sending the header; silently preferring the URL
  // would downgrade them to the weaker, log-leaking channel.
  selectQueue = [[{ id: 106, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 1 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "stale-query" }, { authorization: "Bearer fresh-header" }), res);
  expect(mockVerifyToken).toHaveBeenCalledWith(expect.anything(), "fresh-header");
});

it("audit-logs a cohort-view fetch without the raw token, IP, or any student PII", async () => {
  selectQueue = [[{ id: 107, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, semesterStartAt: null }]];
  mockCohortStats.mockResolvedValueOnce({
    rows: [{ userEmail: "student@tudelft.nl", userName: "A Student", flags: {} }],
    summary: {},
  });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "secret-token", view: "cohort" }), res);

  expect(res.statusCode).toBe(200);
  // Two rows now: the PII audit trail below, plus the coordinator_viewed usage
  // row asserted separately. The audit row is written first and is the one
  // under test here.
  expect(mockLogServerEvent).toHaveBeenCalledTimes(2);
  const logged = mockLogServerEvent.mock.calls[0][0];
  expect(logged.type).toBe("coordinator_cohort_access");
  expect(logged.tenantId).toBe(107);
  expect(logged.payload.rowCount).toBe(1);
  // The raw token and raw IP are fed to the one-way helpers, and only their
  // outputs reach the payload.
  expect(mockTokenFingerprint).toHaveBeenCalledWith("secret-token");
  expect(mockHashClientIp).toHaveBeenCalledWith(expect.stringContaining("10.0.0."));
  expect(logged.payload.tokenFingerprint).toBe("FPRINT");
  expect(logged.payload.ipHash).toBe("IPHASH");
  // The audit trail must never itself become a copy of what it audits.
  const serialized = JSON.stringify(logged);
  expect(serialized).not.toContain("secret-token");
  expect(serialized).not.toContain("student@tudelft.nl");
  expect(serialized).not.toContain("A Student");
  expect(serialized).not.toContain("10.0.0.");
});

it("does not write the PII audit row for the aggregate view (no PII in that response)", async () => {
  selectQueue = [[{ id: 108, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 9 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  expect(res.statusCode).toBe(200);
  const types = mockLogServerEvent.mock.calls.map((c) => c[0].type);
  expect(types).not.toContain("coordinator_cohort_access");
});

// ── coordinator_viewed usage metric (analytics spec §8 kill threshold) ───────
// The event was allowlisted from the start and fired from nowhere. The
// aggregate view in particular wrote no row at all, so "is this page used?"
// had no answer — not a rough one, none.

it("logs coordinator_viewed on the aggregate view, which previously logged nothing", async () => {
  selectQueue = [[{ id: 109, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 9 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "secret-token" }), res);

  expect(res.statusCode).toBe(200);
  const viewed = mockLogServerEvent.mock.calls.map((c) => c[0]).find((e) => e.type === "coordinator_viewed");
  expect(viewed).toBeDefined();
  expect(viewed.tenantId).toBe(109);
  expect(viewed.userId).toBeNull();
  expect(viewed.payload.view).toBe("aggregate");
  expect(viewed.payload.cacheHit).toBe(false);
  // Null, not 0: at-risk flags are only computed on the cohort view, and a
  // zero here would read as "nobody is at risk" in any aggregation.
  expect(viewed.payload.atRiskCount).toBeNull();
  expect(viewed.payload.rowCount).toBeNull();
  // Same one-way discipline as the audit row — this event is emitted on a
  // public, token-gated route, so a raw token in it is a replayable credential.
  expect(viewed.payload.tokenFingerprint).toBe("FPRINT");
  expect(viewed.payload.ipHash).toBe("IPHASH");
  expect(JSON.stringify(viewed)).not.toContain("secret-token");
  expect(JSON.stringify(viewed)).not.toContain("10.0.0.");
});

it("reports cacheHit true only when the cached stats were actually served", async () => {
  selectQueue = [
    [
      {
        id: 110,
        name: "TU Delft",
        slug: "tudelft",
        coordinatorEnabled: true,
        coordinatorCacheAt: new Date(),
        coordinatorCacheJson: { totalStudents: 7 },
      },
    ],
  ];
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  const viewed = mockLogServerEvent.mock.calls.map((c) => c[0]).find((e) => e.type === "coordinator_viewed");
  expect(viewed.payload.cacheHit).toBe(true);
  expect(mockCoordinatorStats).not.toHaveBeenCalled();
});

it("reports cacheHit false when a fresh-but-empty cache row forces a recompute", async () => {
  // cacheFresh is true here yet nothing is served from cache. Reporting the
  // timestamp instead of what actually happened would overstate cache hits.
  selectQueue = [
    [
      {
        id: 111,
        name: "TU Delft",
        slug: "tudelft",
        coordinatorEnabled: true,
        coordinatorCacheAt: new Date(),
        coordinatorCacheJson: {},
      },
    ],
  ];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 4 });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  expect(mockCoordinatorStats).toHaveBeenCalled();
  const viewed = mockLogServerEvent.mock.calls.map((c) => c[0]).find((e) => e.type === "coordinator_viewed");
  expect(viewed.payload.cacheHit).toBe(false);
});

it("logs coordinator_viewed alongside — never instead of — the cohort audit row", async () => {
  selectQueue = [[{ id: 112, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, semesterStartAt: null }]];
  mockCohortStats.mockResolvedValueOnce({
    rows: [
      { userEmail: "a@tudelft.nl", flags: { ecOutOfRange: true, noProfileCourse: false } },
      { userEmail: "b@tudelft.nl", flags: { ecOutOfRange: false, noProfileCourse: false } },
      { userEmail: "c@tudelft.nl", flags: { ecOutOfRange: false, noProfileCourse: true } },
    ],
    summary: {},
  });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good", view: "cohort" }), res);

  expect(res.statusCode).toBe(200);
  const types = mockLogServerEvent.mock.calls.map((c) => c[0].type);
  // Both, exactly once each. Summing the two would double-count cohort views:
  // coordinator_viewed is the usage metric, the other is the PII audit trail.
  expect(types).toEqual(["coordinator_cohort_access", "coordinator_viewed"]);

  const viewed = mockLogServerEvent.mock.calls.map((c) => c[0]).find((e) => e.type === "coordinator_viewed");
  expect(viewed.payload.view).toBe("cohort");
  expect(viewed.payload.rowCount).toBe(3);
  // A row counts once no matter how many of its flags are raised, and a row
  // with every flag false is not at risk.
  expect(viewed.payload.atRiskCount).toBe(2);
});

it("still returns the dashboard when the usage log throws", async () => {
  selectQueue = [[{ id: 113, name: "TU Delft", slug: "tudelft", coordinatorEnabled: true, coordinatorCacheAt: null }]];
  updateQueue = [undefined];
  mockCoordinatorStats.mockResolvedValueOnce({ totalStudents: 2 });
  mockLogServerEvent.mockImplementationOnce(() => {
    throw new Error("events table unreachable");
  });
  const res = makeRes();
  await handler(makeReq({ tenant: "tudelft", token: "good" }), res);
  // An analytics write must never cost a coordinator their dashboard.
  expect(res.statusCode).toBe(200);
  expect(res.body.stats).toEqual({ totalStudents: 2 });
});
