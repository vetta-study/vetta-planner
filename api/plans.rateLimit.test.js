import { beforeEach, describe, expect, it, vi } from "vitest";

// Pilot-day rate limits (docs/qa/loadtest-2026-10-04.md). 300 TUM students on
// eduroam may reach us from a handful of NAT addresses, so the per-IP limit on
// /api/plans is only a high abuse backstop and the real cap is keyed on the
// VERIFIED user id. Runs the real limiter (in-memory fallback — Upstash is
// mocked away) so the numbers below are the ones production enforces.

vi.mock("../db/redis.js", () => ({ getRedis: () => null, getRateLimiter: () => null }));

const listChain = {
  from: () => listChain,
  where: () => listChain,
  orderBy: () => Promise.resolve([]),
};
const mockDb = { select: vi.fn(() => listChain) };
vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: { plans: { id: "plans.id", userId: "plans.userId", tenantId: "plans.tenantId", updatedAt: "u" } },
}));

const mockResolveStudentContext = vi.fn();
vi.mock("./_lib/studentContext.js", () => ({ resolveStudentContext: (...a) => mockResolveStudentContext(...a) }));
vi.mock("./_lib/auth.js", () => ({ handleCorsAndMethod: () => false, isAuthDependencyError: () => false }));
vi.mock("./_lib/enrichPlanCourses.js", () => ({ enrichPlanCourses: vi.fn() }));
vi.mock("./_lib/keywords.js", () => ({ extractKeywords: () => [] }));
vi.mock("./_lib/affinity.js", () => ({ recordAcceptance: vi.fn(), recordPlanAffinity: vi.fn() }));
vi.mock("./_lib/sentry.js", () => ({ captureServerError: vi.fn() }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import { _resetIpRateLimitState } from "./_lib/ipRateLimit.js";
import handler from "./plans.js";

const tenant = { id: 7, slug: "tum" };

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    setHeader: () => {},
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

function reqFrom(ip) {
  return { method: "GET", query: { tenant: "tum" }, headers: { "x-forwarded-for": ip } };
}

async function getAs(userId, ip = "131.159.0.1") {
  mockResolveStudentContext.mockImplementationOnce(async (_req, res) => {
    if (userId) return { user: { id: userId }, tenant, db: mockDb };
    // resolveStudentContext writes the 401 itself when there is no user.
    res.status(401).json({ error: "Sign-in required" });
    return null;
  });
  const res = makeRes();
  await handler(reqFrom(ip), res);
  return res.statusCode;
}

beforeEach(() => {
  _resetIpRateLimitState();
  mockResolveStudentContext.mockReset();
});

describe("api/plans.js — rate limits", () => {
  it("lets 300 different signed-in students behind ONE NAT address all save", async () => {
    const statuses = [];
    for (let i = 0; i < 300; i++) statuses.push(await getAs(`student-${i}`));
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it("caps a single signed-in student at 120 per 10 minutes, keyed on the verified user id", async () => {
    for (let i = 0; i < 120; i++) expect(await getAs("student-a")).toBe(200);
    expect(await getAs("student-a")).toBe(429);
    // Another student on the same IP is unaffected — the key is the user, not the address.
    expect(await getAs("student-b")).toBe(200);
  });

  it("the per-user key follows the user across IPs (changing network does not reset it)", async () => {
    for (let i = 0; i < 120; i++) expect(await getAs("student-a", `10.0.0.${i % 200}`)).toBe(200);
    expect(await getAs("student-a", "192.168.1.1")).toBe(429);
  });

  it("keeps a 2000-per-IP backstop that applies before auth (unauthenticated floods)", async () => {
    for (let i = 0; i < 2000; i++) await getAs(null, "203.0.113.9");
    // Request 2001 from that address is refused before auth even runs.
    const res = makeRes();
    mockResolveStudentContext.mockClear();
    await handler(reqFrom("203.0.113.9"), res);
    expect(res.statusCode).toBe(429);
    expect(mockResolveStudentContext).not.toHaveBeenCalled();
    // A different address is fine.
    expect(await getAs("student-z", "203.0.113.10")).toBe(200);
  });
});
