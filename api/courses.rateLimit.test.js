import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// COURSES_RATE_LIMIT became overridable so a load test can measure platform
// capacity instead of measuring this limiter (300 simulated students on one
// machine are one IP). The whole point of that change is that production is
// UNAFFECTED unless the variable is deliberately set, so the default is the
// thing worth pinning down — a regression here silently retires the only
// control on anonymous catalogue reads (register OPEN-06).
//
// The per-IP default is a high NAT-sized backstop (2000); the real per-caller
// cap is keyed on the verified user after canReadCatalogue.
//
// The constant is read at module load, so each case needs a fresh import.

const enforceIpRateLimit = vi.fn(() => false);
const ipRateLimitOk = vi.fn(async () => true);
const verifyClerkSession = vi.fn(async () => ({ clerkId: "user_1" }));

vi.mock("../db/client.js", () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }) }),
  schema: { courses: { tenantId: "courses.tenantId" } },
}));
vi.mock("drizzle-orm", () => ({ eq: (a, b) => ({ eq: [a, b] }) }));
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: () => false,
  verifyClerkSession: (...a) => verifyClerkSession(...a),
  resolveUserByClerkId: async () => ({ id: "uuid-1", email: "s@tudelft.nl" }),
}));
vi.mock("./_lib/cache.js", () => ({ cacheGet: async () => null, cacheSet: async () => {}, cacheDel: async () => {} }));
vi.mock("./_lib/tenant.js", () => ({
  getTenant: async () => ({ id: 1, slug: "tudelft" }),
  tenantSlugFrom: (req) => req.query?.tenant || null,
}));
vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h) => h,
  reportIncident: async () => {},
}));
vi.mock("./_lib/ipRateLimit.js", () => ({
  enforceIpRateLimit: (...args) => enforceIpRateLimit(...args),
  ipRateLimitOk: (...args) => ipRateLimitOk(...args),
}));

function makeRes() {
  const res = {
    statusCode: 0,
    body: null,
    setHeader: () => res,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
  };
  return res;
}

/** Import a fresh copy of the handler, call it once, return the limit it used. */
async function limitUsed() {
  vi.resetModules();
  enforceIpRateLimit.mockClear();
  const { default: handler } = await import("./courses.js");
  await handler({ query: { tenant: "tudelft" } }, makeRes());
  expect(enforceIpRateLimit).toHaveBeenCalled();
  // enforceIpRateLimit(req, res, bucket, limit, windowLabel, windowMs)
  return enforceIpRateLimit.mock.calls[0][3];
}

describe("api/courses.js — COURSES_RATE_LIMIT", () => {
  const original = process.env.COURSES_RATE_LIMIT;
  const originalVercelEnv = process.env.VERCEL_ENV;

  beforeEach(() => {
    delete process.env.COURSES_RATE_LIMIT;
    delete process.env.VERCEL_ENV;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.COURSES_RATE_LIMIT;
    else process.env.COURSES_RATE_LIMIT = original;
    if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalVercelEnv;
  });

  it("defaults to the 2000/IP NAT-sized backstop when the variable is unset", async () => {
    await expect(limitUsed()).resolves.toBe(2000);
  });

  it("uses the override when one is set", async () => {
    process.env.COURSES_RATE_LIMIT = "50000";
    await expect(limitUsed()).resolves.toBe(50000);
  });

  it("falls back to the default on a non-numeric value rather than disabling the limit", async () => {
    process.env.COURSES_RATE_LIMIT = "unlimited";
    await expect(limitUsed()).resolves.toBe(2000);
  });

  it("falls back to the default on 0, empty, or negative — the limiter cannot be switched off or inverted by value", async () => {
    process.env.COURSES_RATE_LIMIT = "0";
    await expect(limitUsed()).resolves.toBe(2000);
    process.env.COURSES_RATE_LIMIT = "";
    await expect(limitUsed()).resolves.toBe(2000);
    process.env.COURSES_RATE_LIMIT = "-5";
    await expect(limitUsed()).resolves.toBe(2000);
  });

  it("ignores the override on production, even a valid positive one", async () => {
    process.env.VERCEL_ENV = "production";
    process.env.COURSES_RATE_LIMIT = "50000";
    await expect(limitUsed()).resolves.toBe(2000);
  });

  it("keeps the 10-minute window regardless of the override", async () => {
    process.env.COURSES_RATE_LIMIT = "50000";
    vi.resetModules();
    enforceIpRateLimit.mockClear();
    const { default: handler } = await import("./courses.js");
    await handler({ query: { tenant: "tudelft" } }, makeRes());
    const [, , bucket, , windowLabel, windowMs] = enforceIpRateLimit.mock.calls[0];
    expect(bucket).toBe("courses-burst");
    expect(windowLabel).toBe("10 m");
    expect(windowMs).toBe(10 * 60 * 1000);
  });
});

describe("api/courses.js — per-member limit", () => {
  beforeEach(() => {
    vi.resetModules();
    enforceIpRateLimit.mockClear();
    ipRateLimitOk.mockReset();
    ipRateLimitOk.mockResolvedValue(true);
    verifyClerkSession.mockReset();
    verifyClerkSession.mockResolvedValue({ clerkId: "user_1" });
  });

  it("keys the per-member limit on the verified user id, 120 per 10 minutes", async () => {
    const { default: handler } = await import("./courses.js");
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" } }, res);
    expect(res.statusCode).toBe(200);
    expect(ipRateLimitOk).toHaveBeenCalledWith("courses-member", 120, "10 m", 10 * 60 * 1000, "u:uuid-1");
  });

  it("returns 429 when the member is over their own limit", async () => {
    ipRateLimitOk.mockResolvedValue(false);
    const { default: handler } = await import("./courses.js");
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" } }, res);
    expect(res.statusCode).toBe(429);
  });

  it("never reaches the member limiter for an unauthenticated caller (IP backstop only)", async () => {
    verifyClerkSession.mockResolvedValue(null);
    const { default: handler } = await import("./courses.js");
    const res = makeRes();
    await handler({ query: { tenant: "tudelft" } }, res);
    expect(res.statusCode).toBe(401);
    expect(enforceIpRateLimit).toHaveBeenCalled();
    expect(ipRateLimitOk).not.toHaveBeenCalled();
  });
});
