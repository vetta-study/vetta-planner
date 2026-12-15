import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// api/owner/[action].js computes OWNER_EMAILS = parseOwnerEmails(...) at its
// own MODULE TOP LEVEL, exactly like api/admin/[action].js's OWNER_EMAILS —
// so parseOwnerEmails must be in a vi.hoisted() block (see the identical
// comment in api/admin/[action].test.js for why a plain top-level const
// isn't hoisted early enough). requireOwner's own gate logic (401/403/503/200,
// including the empty-allowlist branch) is unit-tested directly against the
// real implementation in api/_lib/ownerAuth.test.js — this file only needs to
// verify [action].js calls it and respects its null-vs-ctx result.
const { mockParseOwnerEmails, mockRequireOwner } = vi.hoisted(() => ({
  mockParseOwnerEmails: vi.fn(() => ["owner@example.com"]),
  mockRequireOwner: vi.fn(),
}));
vi.mock("../_lib/ownerAuth.js", () => ({
  parseOwnerEmails: (...a) => mockParseOwnerEmails(...a),
  requireOwner: (...a) => mockRequireOwner(...a),
}));

const mockHandleCorsAndMethod = vi.fn();
vi.mock("../_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCorsAndMethod(...a),
}));

const mockDb = { marker: "owner-db" };
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {},
}));

const mockGetPlatformTotals = vi.fn();
const mockGetMonthOverMonth = vi.fn();
const mockGetActiveIdentityCounts = vi.fn();
const mockGetDbSizeBytes = vi.fn();
const mockGetAiUsageThisMonth = vi.fn();
const mockGetDailyAiUsage = vi.fn();
const mockGetTenantRoster = vi.fn();
const mockGetFeatureFlagsByTenant = vi.fn();
const mockGetIncidentsCrossTenant = vi.fn();
const mockGetRateLimitHitsByTenant = vi.fn();
const mockGetOpenIncidentCount = vi.fn();
vi.mock("../_lib/ownerStats.js", () => ({
  getPlatformTotals: (...a) => mockGetPlatformTotals(...a),
  getMonthOverMonth: (...a) => mockGetMonthOverMonth(...a),
  getActiveIdentityCounts: (...a) => mockGetActiveIdentityCounts(...a),
  getDbSizeBytes: (...a) => mockGetDbSizeBytes(...a),
  getAiUsageThisMonth: (...a) => mockGetAiUsageThisMonth(...a),
  getDailyAiUsage: (...a) => mockGetDailyAiUsage(...a),
  getTenantRoster: (...a) => mockGetTenantRoster(...a),
  getFeatureFlagsByTenant: (...a) => mockGetFeatureFlagsByTenant(...a),
  getIncidentsCrossTenant: (...a) => mockGetIncidentsCrossTenant(...a),
  getRateLimitHitsByTenant: (...a) => mockGetRateLimitHitsByTenant(...a),
  getOpenIncidentCount: (...a) => mockGetOpenIncidentCount(...a),
}));

const mockGetAcquisitionTiles = vi.fn();
const mockGetEngagementTiles = vi.fn();
const mockGetPlanTiles = vi.fn();
const mockGetAiTiles = vi.fn();
const mockGetReviewTiles = vi.fn();
const mockGetRetentionTiles = vi.fn();
const mockGetQualityTiles = vi.fn();
const mockGetFunnelF1 = vi.fn();
const mockGetFunnelF2 = vi.fn();
const mockGetFunnelF3 = vi.fn();
const mockGetFunnelF4 = vi.fn();
vi.mock("../_lib/ownerAnalytics.js", () => ({
  getAcquisitionTiles: (...a) => mockGetAcquisitionTiles(...a),
  getEngagementTiles: (...a) => mockGetEngagementTiles(...a),
  getPlanTiles: (...a) => mockGetPlanTiles(...a),
  getAiTiles: (...a) => mockGetAiTiles(...a),
  getReviewTiles: (...a) => mockGetReviewTiles(...a),
  getRetentionTiles: (...a) => mockGetRetentionTiles(...a),
  getQualityTiles: (...a) => mockGetQualityTiles(...a),
  getFunnelF1: (...a) => mockGetFunnelF1(...a),
  getFunnelF2: (...a) => mockGetFunnelF2(...a),
  getFunnelF3: (...a) => mockGetFunnelF3(...a),
  getFunnelF4: (...a) => mockGetFunnelF4(...a),
}));

vi.mock("../_lib/aiPricing.js", () => ({ PRICES_AS_OF: "2026-07" }));

const mockReportIncident = vi.fn().mockResolvedValue(undefined);
vi.mock("../_lib/withErrorHandler.js", () => ({
  reportIncident: (...a) => mockReportIncident(...a),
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

function makeReq({ action, method = "GET" }) {
  return { method, query: { action } };
}

// The internal 60s response cache is a module-level Map that survives across
// tests (it's real production state, not something a mock can reset). Fake
// timers + a monotonically-advancing clock (5 min per test, well past the
// 60s TTL) means every test starts with a guaranteed-cold cache for every
// action key, regardless of what earlier tests cached.
let clock = new Date("2026-07-13T00:00:00Z").getTime();
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  clock += 5 * 60_000;
  vi.setSystemTime(new Date(clock));

  mockHandleCorsAndMethod.mockReturnValue(false);
  mockRequireOwner.mockResolvedValue({ user: { id: "owner-1" }, db: mockDb });

  mockGetPlatformTotals.mockResolvedValue({ totalTenants: 2, totalUsers: 10, totalPlans: 20 });
  mockGetMonthOverMonth.mockResolvedValue({ thisMonth: 1, lastMonth: 1 });
  mockGetActiveIdentityCounts.mockResolvedValue({ dau: 1, wau: 2, mau: 3 });
  mockGetDbSizeBytes.mockResolvedValue(1024);
  mockGetAiUsageThisMonth.mockResolvedValue({
    aiSpendMonthUsd: 0.5,
    aiTokensMonth: 100,
    aiCallsMonth: 2,
    unknownCostCalls: 0,
    byTenant: [],
    byMode: [],
    cacheHitRate: null,
  });
  mockGetDailyAiUsage.mockResolvedValue([]);
  mockGetTenantRoster.mockResolvedValue([{ slug: "tudelft", name: "TU Delft" }]);
  mockGetFeatureFlagsByTenant.mockResolvedValue([{ slug: "tudelft", name: "TU Delft", featureFlags: {} }]);
  mockGetIncidentsCrossTenant.mockResolvedValue([]);
  mockGetRateLimitHitsByTenant.mockResolvedValue([{ slug: "tudelft", name: "TU Delft", count: 0 }]);
  mockGetOpenIncidentCount.mockResolvedValue(0);

  mockGetAcquisitionTiles.mockResolvedValue({ newSignupsByTenant: [], activationRate: null, aiOnEntryRate: null });
  mockGetEngagementTiles.mockResolvedValue({ wauByTenant: [], returningRate: null, medianSessionDurationS: null });
  mockGetPlanTiles.mockResolvedValue({
    plansCreatedThisWeek: 0,
    medianTimeToFirstPlanMinutes: null,
    submissionRate30d: null,
    validationBlockRate: null,
  });
  mockGetAiTiles.mockResolvedValue({
    callsByMode: [],
    acceptRate: null,
    assistedSubmissionLift: null,
    errorRate: null,
  });
  mockGetReviewTiles.mockResolvedValue({
    submissionsPending: 0,
    approvalRate30d: null,
    medianTurnaroundHours: null,
    advisorWauByTenant: [],
  });
  mockGetRetentionTiles.mockResolvedValue({
    d1Retention: null,
    d7Retention: null,
    d30Retention: null,
    healthyStudentCohortSize: 0,
  });
  mockGetQualityTiles.mockResolvedValue({ apiErrors7d: 0 });
  mockGetFunnelF1.mockResolvedValue([{ step: "session_started", count: 0, conversionFromPrevPct: null }]);
  mockGetFunnelF2.mockResolvedValue([{ step: "track_selected", count: 0, conversionFromPrevPct: null }]);
  mockGetFunnelF3.mockResolvedValue([{ step: "ai_suggested", count: 0, conversionFromPrevPct: null }]);
  mockGetFunnelF4.mockResolvedValue([{ step: "admin_logged_in", count: 0, conversionFromPrevPct: null }]);
});

afterEach(() => {
  vi.useRealTimers();
});

// ── requireOwner wiring ──────────────────────────────────────────────────────
// requireOwner's own gate behavior (401/403/503/200, the empty-allowlist
// branch, unexpected-error propagation) is unit-tested directly against the
// real implementation in api/_lib/ownerAuth.test.js. Here we only verify
// [action].js calls the shared requireOwner with OWNER_EMAILS and respects
// its null-vs-ctx result.

describe("requireOwner wiring", () => {
  it("404s for an unknown action before checking auth", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "not-a-real-action" }), res);
    expect(res.statusCode).toBe(404);
    expect(mockRequireOwner).not.toHaveBeenCalled();
  });

  it("passes the parsed OWNER_EMAILS allowlist through to requireOwner", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "overview" }), res);
    expect(mockRequireOwner).toHaveBeenCalledWith(expect.anything(), res, ["owner@example.com"]);
  });

  it("returns immediately without calling a handler when requireOwner denies (writes its own response)", async () => {
    mockRequireOwner.mockImplementation(async (_req, res) => {
      res.status(403).json({ error: "Owner access required" });
      return null;
    });
    const res = makeRes();
    await handler(makeReq({ action: "overview" }), res);
    expect(res.statusCode).toBe(403);
    expect(mockGetPlatformTotals).not.toHaveBeenCalled();
  });

  it("200s for a verified owner", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "overview" }), res);
    expect(res.statusCode).toBe(200);
  });

  it("short-circuits on the CORS/method guard before touching auth", async () => {
    mockHandleCorsAndMethod.mockReturnValue(true);
    const res = makeRes();
    const result = await handler(makeReq({ action: "overview" }), res);
    expect(result).toBeUndefined();
    expect(mockRequireOwner).not.toHaveBeenCalled();
  });
});

// ── per-action handlers ──────────────────────────────────────────────────────

describe("GET /api/owner/overview", () => {
  it("405s for a non-GET method", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "overview", method: "POST" }), res);
    expect(res.statusCode).toBe(405);
  });

  it("returns the platform KPI shape", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "overview" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        totalTenants: 2,
        totalUsers: 10,
        totalPlans: 20,
        plansMoM: { thisMonth: 1, lastMonth: 1 },
        newUsersMoM: { thisMonth: 1, lastMonth: 1 },
        activeUsers: { dau: 1, wau: 2, mau: 3 },
        aiSpendMonthUsd: 0.5,
        aiTokensMonth: 100,
        aiCallsMonth: 2,
        dbSizeBytes: 1024,
        openIncidents: 0,
        // Not expect.any(String): getAppVersion() swallows a read error and returns
        // "unknown", which a loose matcher accepts. Assert the repo-root VERSION file
        // actually came through, so a broken read fails here instead of surfacing as a
        // "vunknown" badge that only a signed-in owner can see.
        appVersion: readFileSync(new URL("../../VERSION", import.meta.url), "utf-8").trim(),
        pricesAsOf: "2026-07",
      })
    );
  });
});

describe("GET /api/owner/tenants", () => {
  it("returns the tenant roster wrapped in { tenants }", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "tenants" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tenants: [{ slug: "tudelft", name: "TU Delft" }] });
    expect(mockGetTenantRoster).toHaveBeenCalledWith(mockDb);
  });
});

describe("GET /api/owner/ai-usage", () => {
  it("merges the month summary with the daily series", async () => {
    mockGetDailyAiUsage.mockResolvedValue([{ day: "2026-07-10", calls: 1, costUsd: 0.1 }]);
    const res = makeRes();
    await handler(makeReq({ action: "ai-usage" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        aiSpendMonthUsd: 0.5,
        daily: [{ day: "2026-07-10", calls: 1, costUsd: 0.1 }],
      })
    );
  });
});

describe("GET /api/owner/flags", () => {
  it("returns the feature-flag matrix wrapped in { tenants }", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "flags" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tenants: [{ slug: "tudelft", name: "TU Delft", featureFlags: {} }] });
  });
});

describe("GET /api/owner/incidents", () => {
  it("returns the cross-tenant incident feed wrapped in { incidents }, capped at 50", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "incidents" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ incidents: [] });
    expect(mockGetIncidentsCrossTenant).toHaveBeenCalledWith(mockDb, 50);
  });
});

describe("GET /api/owner/rate-limits", () => {
  it("returns per-tenant rate-limit hit counts wrapped in { tenants }", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "rate-limits" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tenants: [{ slug: "tudelft", name: "TU Delft", count: 0 }] });
  });
});

describe("GET /api/owner/analytics", () => {
  it("405s for a non-GET method", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "analytics", method: "POST" }), res);
    expect(res.statusCode).toBe(405);
  });

  it("returns all 11 groups keyed by section, engagement merged with stickiness", async () => {
    mockGetEngagementTiles.mockResolvedValue({ wauByTenant: [], returningRate: 0.5, medianSessionDurationS: 100 });
    mockGetActiveIdentityCounts.mockResolvedValue({ dau: 2, wau: 4, mau: 8 });
    const res = makeRes();
    await handler(makeReq({ action: "analytics" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.engagement).toEqual({
      wauByTenant: [],
      returningRate: 0.5,
      medianSessionDurationS: 100,
      stickiness: 0.25, // dau/mau = 2/8
    });
    expect(res.body).toHaveProperty("acquisition");
    expect(res.body).toHaveProperty("plans");
    expect(res.body).toHaveProperty("ai");
    expect(res.body).toHaveProperty("review");
    expect(res.body).toHaveProperty("retention");
    expect(res.body).toHaveProperty("quality");
    expect(res.body).toHaveProperty("funnelF1");
    expect(res.body).toHaveProperty("funnelF2");
    expect(res.body).toHaveProperty("funnelF3");
    expect(res.body).toHaveProperty("funnelF4");
  });

  // The test the plan calls out as the one that actually matters: this
  // exercises the Promise.allSettled fix. Before it, one rejected group
  // (or a single Promise.all in the handler) would 500 the whole response —
  // the same blast-radius shape as the 2026-07-27 / 7c4b260 incidents, just
  // amplified across ~25 queries instead of a handful.
  it("keeps the other 10 groups populated when exactly one group's query rejects", async () => {
    mockGetPlanTiles.mockRejectedValue(new Error("db timeout"));
    const res = makeRes();
    await handler(makeReq({ action: "analytics" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plans).toEqual({ error: "unavailable" });
    expect(res.body.acquisition).toEqual({ newSignupsByTenant: [], activationRate: null, aiOnEntryRate: null });
    expect(res.body.quality).toEqual({ apiErrors7d: 0 });
  });
});

// ── 60s response cache ────────────────────────────────────────────────────

describe("per-action 60s response cache", () => {
  it("serves a second request within the TTL from cache without recomputing", async () => {
    await handler(makeReq({ action: "flags" }), makeRes());
    await handler(makeReq({ action: "flags" }), makeRes());
    expect(mockGetFeatureFlagsByTenant).toHaveBeenCalledTimes(1);
  });

  it("recomputes once the TTL has elapsed", async () => {
    await handler(makeReq({ action: "flags" }), makeRes());
    vi.advanceTimersByTime(61_000);
    await handler(makeReq({ action: "flags" }), makeRes());
    expect(mockGetFeatureFlagsByTenant).toHaveBeenCalledTimes(2);
  });

  it("caches each action independently", async () => {
    await handler(makeReq({ action: "flags" }), makeRes());
    await handler(makeReq({ action: "rate-limits" }), makeRes());
    expect(mockGetFeatureFlagsByTenant).toHaveBeenCalledTimes(1);
    expect(mockGetRateLimitHitsByTenant).toHaveBeenCalledTimes(1);
  });

  // withCache now memoizes the in-flight PROMISE, not just the resolved
  // value — two requests that arrive before the first compute() has
  // resolved must still only trigger one recompute.
  it("de-dupes two concurrent cold requests for the same action into one compute", async () => {
    await Promise.all([
      handler(makeReq({ action: "flags" }), makeRes()),
      handler(makeReq({ action: "flags" }), makeRes()),
    ]);
    expect(mockGetFeatureFlagsByTenant).toHaveBeenCalledTimes(1);
  });
});
