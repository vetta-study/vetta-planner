import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks ────────────────────────────────────────────────────────
// Focus: tenant/track isolation on the two new advisor actions — an advisor
// must never see or coach a plan outside their own trackCode, and the
// guardAdvisorTrack 403 (no track configured) must fire before any DB work.
// Same mocking convention as submissions.test.js.

vi.mock("drizzle-orm", () => ({ sql: (strings, ...values) => ({ strings, values }) }));

const mockGuardAdvisorTrack = vi.fn(() => null);
vi.mock("../auth.js", () => ({ guardAdvisorTrack: (...a) => mockGuardAdvisorTrack(...a) }));

const mockHydratePlanForAdvisor = vi.fn();
vi.mock("../hydratePlan.js", () => ({ hydratePlanForAdvisor: (...a) => mockHydratePlanForAdvisor(...a) }));

const mockComputeCohortStats = vi.fn();
vi.mock("../coordinatorStats.js", () => ({ computeCohortStats: (...a) => mockComputeCohortStats(...a) }));

const mockComputePacingTier = vi.fn(() => ({ tier: "ok", reasons: [] }));
vi.mock("../pacingRisk.js", async () => {
  const actual = await vi.importActual("../pacingRisk.js");
  return { ...actual, computePacingTier: (...a) => mockComputePacingTier(...a) };
});

const mockBuildRecoveryPlan = vi.fn(() => ({ feasible: true, changes: { adds: [], removes: [], moves: [] } }));
vi.mock("../../../src/lib/recoveryPlan.js", () => ({ buildRecoveryPlan: (...a) => mockBuildRecoveryPlan(...a) }));

import { handlePacingRisk, handleRecoveryPlan } from "./recovery.js";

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

const TENANT = { id: 1, slug: "tum", rulesConfig: {} };

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardAdvisorTrack.mockReturnValue(null);
  mockComputePacingTier.mockReturnValue({ tier: "ok", reasons: [] });
  mockBuildRecoveryPlan.mockReturnValue({ feasible: true, changes: { adds: [], removes: [], moves: [] } });
});

describe("handlePacingRisk", () => {
  it("405s a non-GET request", async () => {
    const res = makeRes();
    await handlePacingRisk({ method: "POST" }, res, {});
    expect(res.statusCode).toBe(405);
  });

  it("403s when guardAdvisorTrack blocks (advisor with no track configured)", async () => {
    mockGuardAdvisorTrack.mockReturnValue({ status: 403, error: "Advisor track not configured" });
    const res = makeRes();
    await handlePacingRisk({ method: "GET" }, res, { role: "advisor", trackCode: null });
    expect(res.statusCode).toBe(403);
    expect(mockComputeCohortStats).not.toHaveBeenCalled();
  });

  it("scopes the roster query to the advisor's own trackCode, not the whole tenant", async () => {
    mockComputeCohortStats.mockResolvedValue({ rows: [] });
    const res = makeRes();
    await handlePacingRisk({ method: "GET" }, res, { tenant: TENANT, db: {}, role: "advisor", trackCode: "AE" });
    expect(mockComputeCohortStats).toHaveBeenCalledWith({}, TENANT, "AE");
    expect(res.statusCode).toBe(200);
  });

  it("passes no track filter for an admin (sees every track)", async () => {
    mockComputeCohortStats.mockResolvedValue({ rows: [] });
    const res = makeRes();
    await handlePacingRisk({ method: "GET" }, res, { tenant: TENANT, db: {}, role: "admin", trackCode: "AE" });
    expect(mockComputeCohortStats).toHaveBeenCalledWith({}, TENANT, null);
  });

  it("only surfaces submitted plans in the default 'submitted' roster mode, tiering each via hydratePlanForAdvisor", async () => {
    mockComputeCohortStats.mockResolvedValue({
      rows: [
        { userId: "u1", userName: "A", planId: "p1", trackCode: "AE", submissionStatus: "pending" },
        { userId: "u2", userName: "B", planId: "p2", trackCode: "AE", submissionStatus: null },
      ],
    });
    mockHydratePlanForAdvisor.mockResolvedValue({
      ok: true,
      plan: [],
      rulesConfig: {},
      allCourses: [],
      intent: {},
      periodCount: 4,
      completedCredits: [],
      completedCodes: new Set(),
    });
    const res = makeRes();
    await handlePacingRisk({ method: "GET" }, res, { tenant: TENANT, db: {}, role: "advisor", trackCode: "AE" });
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0].userId).toBe("u1");
    expect(mockHydratePlanForAdvisor).toHaveBeenCalledTimes(1);
  });

  it("skips a roster entry whose plan failed to hydrate instead of failing the whole request", async () => {
    mockComputeCohortStats.mockResolvedValue({
      rows: [{ userId: "u1", userName: "A", planId: "p1", trackCode: "AE", submissionStatus: "pending" }],
    });
    mockHydratePlanForAdvisor.mockResolvedValue({ ok: false, status: 404, error: "Plan not found" });
    const res = makeRes();
    await handlePacingRisk({ method: "GET" }, res, { tenant: TENANT, db: {}, role: "advisor", trackCode: "AE" });
    expect(res.statusCode).toBe(200);
    expect(res.body.rows).toEqual([]);
  });
});

describe("handleRecoveryPlan", () => {
  it("405s a non-GET request", async () => {
    const res = makeRes();
    await handleRecoveryPlan({ method: "POST" }, res, {});
    expect(res.statusCode).toBe(405);
  });

  it("403s when guardAdvisorTrack blocks", async () => {
    mockGuardAdvisorTrack.mockReturnValue({ status: 403, error: "Advisor track not configured" });
    const res = makeRes();
    await handleRecoveryPlan({ method: "GET", query: {} }, res, { role: "advisor", trackCode: null });
    expect(res.statusCode).toBe(403);
  });

  it("400s when planId is missing", async () => {
    const res = makeRes();
    await handleRecoveryPlan({ method: "GET", query: {} }, res, { tenant: TENANT, role: "admin" });
    expect(res.statusCode).toBe(400);
    expect(mockHydratePlanForAdvisor).not.toHaveBeenCalled();
  });

  it("403s an advisor coaching a plan outside their own track", async () => {
    mockHydratePlanForAdvisor.mockResolvedValue({
      ok: true,
      plan: [],
      rulesConfig: {},
      allCourses: [],
      intent: { trackCode: "ME" },
      periodCount: 4,
      completedCredits: [],
      completedCodes: new Set(),
    });
    const res = makeRes();
    await handleRecoveryPlan({ method: "GET", query: { planId: "p1" } }, res, {
      tenant: TENANT,
      role: "advisor",
      trackCode: "AE",
    });
    expect(res.statusCode).toBe(403);
    expect(mockBuildRecoveryPlan).not.toHaveBeenCalled();
  });

  it("allows an advisor to coach a plan inside their own track", async () => {
    mockHydratePlanForAdvisor.mockResolvedValue({
      ok: true,
      plan: [],
      rulesConfig: {},
      allCourses: [],
      intent: { trackCode: "AE" },
      periodCount: 4,
      completedCredits: [],
      completedCodes: new Set(),
    });
    const res = makeRes();
    await handleRecoveryPlan({ method: "GET", query: { planId: "p1" } }, res, {
      tenant: TENANT,
      role: "advisor",
      trackCode: "AE",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body.planId).toBe("p1");
    expect(mockBuildRecoveryPlan).toHaveBeenCalledTimes(1);
  });

  it("propagates hydratePlanForAdvisor's own error status (e.g. 404 plan not found)", async () => {
    mockHydratePlanForAdvisor.mockResolvedValue({ ok: false, status: 404, error: "Plan not found" });
    const res = makeRes();
    await handleRecoveryPlan({ method: "GET", query: { planId: "missing" } }, res, { tenant: TENANT, role: "admin" });
    expect(res.statusCode).toBe(404);
  });
});
