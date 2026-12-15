import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/peer-stats.js ────────────────────────────────────
// Focus: auth AND authz. OPEN-05 was closed by adding authentication (401
// without a session) and the authorization half was never added — a signed-in
// student at any tenant could read any other tenant's cohort aggregates by
// passing a different slug. Both halves are asserted here.
// Aggregate-generation logic itself is peerElectives.test.js's job.

const mockHandleCors = vi.fn(() => false);
const mockGetOrCreateUser = vi.fn();
const mockEnsureMembership = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  ensureMembership: (...a) => mockEnsureMembership(...a),
}));

const mockGetPeerElectives = vi.fn();
vi.mock("./_lib/peerElectives.js", () => ({
  getPeerElectives: (...a) => mockGetPeerElectives(...a),
}));

const mockGetTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({
  getTenant: (...a) => mockGetTenant(...a),
}));

const mockEnforceIpRateLimit = vi.fn(async () => false);
const mockIpRateLimitOk = vi.fn(async () => true);
vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: (...a) => mockEnforceIpRateLimit(...a),
  ipRateLimitOk: (...a) => mockIpRateLimitOk(...a),
}));

vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h) => h,
  reportIncident: vi.fn(() => Promise.resolve()),
}));

// Membership lookup chain: db.select().from().where().limit() → rows
const mockMembershipRows = vi.fn(() => []);
const mockSelect = vi.fn(() => ({
  from: () => ({ where: () => ({ limit: () => Promise.resolve(mockMembershipRows()) }) }),
}));
const mockInsert = vi.fn();
vi.mock("../db/client.js", () => ({
  getDb: () => ({ select: (...a) => mockSelect(...a), insert: (...a) => mockInsert(...a) }),
  schema: { memberships: { userId: "userId", tenantId: "tenantId" } },
}));

import handler from "./peer-stats.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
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

beforeEach(() => {
  vi.clearAllMocks();
  mockHandleCors.mockReturnValue(false);
  mockMembershipRows.mockReturnValue([]);
  mockEnforceIpRateLimit.mockResolvedValue(false);
  mockIpRateLimitOk.mockResolvedValue(true);
});

// ── CTL-50: rate limits ─────────────────────────────────────────────────────
it("stops at the per-IP limit before auth or any DB read", async () => {
  mockEnforceIpRateLimit.mockImplementation(async (_req, res) => {
    res.status(429).json({ error: "Too many requests" });
    return true;
  });
  const res = makeRes();

  await handler({ query: { tenant: "tudelft", track: "SP" } }, res);

  expect(res.statusCode).toBe(429);
  expect(mockEnforceIpRateLimit).toHaveBeenCalledWith(
    expect.anything(),
    res,
    "peer-stats-burst",
    2000,
    "10 m",
    600_000
  );
  expect(mockGetOrCreateUser).not.toHaveBeenCalled();
  expect(mockGetPeerElectives).not.toHaveBeenCalled();
});

it("429s a signed-in caller over the per-user limit, keyed on the verified user id", async () => {
  mockGetOrCreateUser.mockResolvedValue({ id: "user-1" });
  mockIpRateLimitOk.mockResolvedValue(false);
  const res = makeRes();

  await handler({ query: { tenant: "tudelft", track: "SP" } }, res);

  expect(res.statusCode).toBe(429);
  expect(mockIpRateLimitOk).toHaveBeenCalledWith("peer-stats-user", 60, "10 m", 600_000, "u:user-1");
  expect(mockGetTenant).not.toHaveBeenCalled();
  expect(mockGetPeerElectives).not.toHaveBeenCalled();
});

it("rejects an anonymous request with 401 and never reads the DB", async () => {
  mockGetOrCreateUser.mockResolvedValue(null);
  const req = { query: { tenant: "tudelft", track: "SP" } };
  const res = makeRes();

  await handler(req, res);

  expect(res.statusCode).toBe(401);
  expect(mockGetTenant).not.toHaveBeenCalled();
  expect(mockGetPeerElectives).not.toHaveBeenCalled();
});

it("returns peer electives for a signed-in member of the tenant", async () => {
  mockGetOrCreateUser.mockResolvedValue({ id: "user-1" });
  mockGetTenant.mockResolvedValue({ id: "tenant-1", slug: "tudelft" });
  mockMembershipRows.mockReturnValue([{ userId: "user-1" }]);
  mockGetPeerElectives.mockResolvedValue([{ code: "AE1234", count: 5 }]);
  const req = { query: { tenant: "tudelft", track: "SP", profile: "control" } };
  const res = makeRes();

  await handler(req, res);

  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ courses: [{ code: "AE1234", count: 5 }], total: 1 });
  expect(mockGetPeerElectives).toHaveBeenCalledWith("tenant-1", "SP", "control");
});

// ── The OPEN-05 authorization half ──────────────────────────────────────────
it("rejects a signed-in NON-member with 403 and never reads the cohort", async () => {
  mockGetOrCreateUser.mockResolvedValue({ id: "tum-student" });
  mockGetTenant.mockResolvedValue({ id: "tenant-tudelft", slug: "tudelft" });
  mockMembershipRows.mockReturnValue([]); // no membership at tudelft
  const req = { query: { tenant: "tudelft", track: "SP" } };
  const res = makeRes();

  await handler(req, res);

  expect(res.statusCode).toBe(403);
  expect(mockGetPeerElectives).not.toHaveBeenCalled();
});

it("never self-enrols the caller into the tenant it is checking", async () => {
  // Guards against a future 'fix' that reaches for ensureMembership (as
  // api/analytics.js:295 legitimately does) — that call WRITES, so it would
  // let a caller self-grant the authorization this handler enforces.
  mockGetOrCreateUser.mockResolvedValue({ id: "tum-student" });
  mockGetTenant.mockResolvedValue({ id: "tenant-tudelft", slug: "tudelft" });
  mockMembershipRows.mockReturnValue([]);
  const req = { query: { tenant: "tudelft", track: "SP" } };

  await handler(req, makeRes());

  expect(mockEnsureMembership).not.toHaveBeenCalled();
  expect(mockInsert).not.toHaveBeenCalled();
});
