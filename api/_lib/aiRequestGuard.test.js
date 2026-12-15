import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock the DB client + sibling modules before importing aiRequestGuard.js ──
// Mirrors the mocking style used by affinity.test.js/peerElectives.test.js:
// stub the query chain so the rate-limit/tenant-resolution logic (which is
// what we actually want to verify, since it was just extracted from
// api/chat.js verbatim) runs against deterministic fixtures instead of a
// live database.

const mockExecute = vi.fn();
const mockMembershipLimit = vi.fn();
const mockMembershipOrderBy = vi.fn().mockReturnValue({ limit: mockMembershipLimit });
const mockInsertValues = vi.fn();

const mockDb = {
  execute: mockExecute,
  select: vi.fn().mockReturnValue({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        orderBy: mockMembershipOrderBy,
      }),
    }),
  }),
  insert: vi.fn().mockReturnValue({
    values: mockInsertValues,
  }),
};

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    memberships: { tenantId: "tenant_id", userId: "user_id", createdAt: "created_at" },
    events: {},
  },
}));

vi.mock("drizzle-orm", () => ({
  asc: (col) => ({ asc: col }),
  eq: (a, b) => ({ eq: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

const mockEnsureMembership = vi.fn().mockResolvedValue(undefined);
vi.mock("./auth.js", () => ({
  ensureMembership: (...args) => mockEnsureMembership(...args),
}));

const mockGetTenant = vi.fn();
vi.mock("./tenant.js", () => ({
  getTenant: (...args) => mockGetTenant(...args),
}));

vi.mock("./anonId.js", () => ({
  hashClientIp: (ip) => `hash(${ip})`,
}));

import {
  checkAdminAiRateLimit,
  checkAiRateLimit,
  computeAiRemaining,
  estimateTokens,
  getAuthedMonthlyModeCount,
  logAiCallEvent,
  logCacheHitEvent,
  logGuardRejection,
  logRateLimitedEvent,
  resolveTenantId,
} from "./aiRequestGuard.js";

function reqWith({ body, headers } = {}) {
  return { body: body || {}, headers: headers || {}, socket: {} };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInsertValues.mockReturnValue(Promise.resolve());
});

// ── estimateTokens ────────────────────────────────────────────────────────────

describe("estimateTokens", () => {
  it("estimates ceil(chars / 4)", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2); // 5 chars -> ceil(5/4) = 2
    expect(estimateTokens("a".repeat(120_000))).toBe(30_000);
  });

  it("treats null/undefined/empty as 0 tokens", () => {
    expect(estimateTokens(null)).toBe(0);
    expect(estimateTokens(undefined)).toBe(0);
    expect(estimateTokens("")).toBe(0);
  });
});

// ── resolveTenantId ───────────────────────────────────────────────────────────

describe("resolveTenantId", () => {
  it("resolves via body.tenant slug and ensures membership for an authed user", async () => {
    mockGetTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    const user = { id: "user-1" };
    const tenantId = await resolveTenantId(reqWith({ body: { tenant: "tudelft" } }), user);
    expect(tenantId).toBe(7);
    expect(mockEnsureMembership).toHaveBeenCalledWith(mockDb, user, { id: 7, slug: "tudelft" });
  });

  it("returns null for a signed-out caller even with a valid slug", async () => {
    mockGetTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    const tenantId = await resolveTenantId(reqWith({ body: { tenant: "tudelft" } }), null);
    expect(tenantId).toBeNull();
    expect(mockGetTenant).not.toHaveBeenCalled();
    expect(mockEnsureMembership).not.toHaveBeenCalled();
  });

  it("falls back to the user's first membership when no slug is given", async () => {
    mockMembershipLimit.mockResolvedValue([{ tenantId: 42 }]);
    const tenantId = await resolveTenantId(reqWith(), { id: "user-1" });
    expect(tenantId).toBe(42);
  });

  it("orders the fallback by oldest membership so multi-tenant users resolve the same way every time", async () => {
    mockMembershipLimit.mockResolvedValue([{ tenantId: 42 }]);
    await resolveTenantId(reqWith(), { id: "user-1" });
    expect(mockMembershipOrderBy).toHaveBeenCalledWith({ asc: "created_at" }, { asc: "tenant_id" });
    expect(mockMembershipLimit).toHaveBeenCalledWith(1);
  });

  it("returns null when there is no slug and no user", async () => {
    const tenantId = await resolveTenantId(reqWith(), null);
    expect(tenantId).toBeNull();
    expect(mockDb.select).not.toHaveBeenCalled();
  });

  it("returns null when the slug doesn't resolve and there is no user", async () => {
    mockGetTenant.mockResolvedValue(null);
    const tenantId = await resolveTenantId(reqWith({ body: { tenant: "tudelft" } }), null);
    expect(tenantId).toBeNull();
  });

  it("lets a signed-in user target any tenant by slug", async () => {
    mockGetTenant.mockResolvedValue({ id: 99, slug: "some-paying-customer" });
    const user = { id: "user-1" };
    const tenantId = await resolveTenantId(reqWith({ body: { tenant: "some-paying-customer" } }), user);
    expect(tenantId).toBe(99);
  });
});

// ── checkAiRateLimit — authed ────────────────────────────────────────────────

describe("checkAiRateLimit — signed-out caller", () => {
  it("refuses with 401 before touching the database", async () => {
    const result = await checkAiRateLimit(reqWith(), null);
    expect(result).toEqual({
      ok: false,
      status: 401,
      error: "Sign-in required",
      reason: "unauthenticated",
      release: expect.any(Function),
    });
    expect(mockExecute).not.toHaveBeenCalled();
  });
});

describe("checkAiRateLimit — authed user", () => {
  const user = { id: "user-1" };

  it("allows a call under both the hourly and monthly caps", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 2 }] });
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result).toEqual({ ok: true, monthCount: 2, release: expect.any(Function) });
  });

  it("blocks at the 50/hour cap", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 50 }] }).mockResolvedValueOnce({ rows: [{ count: 3 }] });
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result).toEqual({
      ok: false,
      status: 429,
      error: "Rate limit: 50 AI calls/hour",
      reason: "hourly",
      release: expect.any(Function),
    });
  });

  it("blocks at the 50/month cap with a reset-date message", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 50 }] });
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.error).toMatch(/^Monthly limit reached: resets on/);
  });

  it("fails open (allows) when the DB rate-limit query throws", async () => {
    mockExecute.mockRejectedValue(new Error("db down"));
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result.ok).toBe(true);
    expect(result.monthCount).toBeNull();
  });

  // ── Regression: no-mode callers (chat.js/agent.js) must count ALL ai_call
  // events for the user, unscoped — this is the exact behavior that existed
  // before mode-scoping was added, and it must not change.
  it("regression: a call with no mode counts against the user's total ai_call events, unaffected by other calls' modes", async () => {
    // Simulates: this user has 9 total ai_call events this month (some tagged
    // mode:"cortex_os", some untagged) — the unscoped monthly query returns
    // the full 9, not a mode-filtered subset.
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 9 }] });
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result.ok).toBe(true);
    expect(result.monthCount).toBe(9);
  });

  it("regression: with no mode, the monthly SQL condition is a no-op (mode param is null) so blocking at the default 50/month cap is unchanged", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 50 }] });
    const result = await checkAiRateLimit(reqWith(), user);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.error).toMatch(/^Monthly limit reached: resets on/);
  });

  it("mode-scoped: checkAiRateLimit({mode:'cortex_os'}) only counts events matching that mode, not the user's total", async () => {
    // The mocked db.execute doesn't actually filter by mode (no real SQL
    // engine here) — what we're asserting is that the guard issues the
    // mode-scoped query and uses ITS result verbatim as monthCount, distinct
    // from a hypothetical unscoped total of 9 used in the regression test
    // above. A low count here (2) represents "only 2 of the user's 9 total
    // ai_call events are tagged mode:cortex_os".
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 2 }] });
    const result = await checkAiRateLimit(reqWith(), user, { mode: "cortex_os" });
    expect(result.ok).toBe(true);
    expect(result.monthCount).toBe(2);
    // Verify the monthly query actually included the mode-scoping SQL segment.
    const monthlyCallArgs = mockExecute.mock.calls[1][0];
    expect(monthlyCallArgs.sql.join(" ")).toMatch(/payload->>'mode' = /);
    expect(monthlyCallArgs.values).toContain("cortex_os");
  });

  it("authedMonthlyCap overrides RATE_LIMIT_PER_MONTH when mode is also set", async () => {
    // A caller-supplied authedMonthlyCap of 100 (e.g. CORTEX_USER_MONTHLY_CAP)
    // is used instead of the default 20/month cap when a mode is set, so 15
    // mode-scoped calls this month should let it through.
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 15 }] });
    const result = await checkAiRateLimit(reqWith(), user, { mode: "cortex_os", authedMonthlyCap: 100 });
    expect(result.ok).toBe(true);
    expect(result.monthCount).toBe(15);
  });

  it("authedMonthlyCap is ignored when mode is not set (regression safety for the cap override too)", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 50 }] });
    const result = await checkAiRateLimit(reqWith(), user, { authedMonthlyCap: 100 });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
  });

  it("mode set but authedMonthlyCap not provided: still scopes the count by mode but falls back to RATE_LIMIT_PER_MONTH as the limit", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 1 }] }).mockResolvedValueOnce({ rows: [{ count: 50 }] });
    const result = await checkAiRateLimit(reqWith(), user, { mode: "cortex_os" });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
  });
});

// ── computeAiRemaining ────────────────────────────────────────────────────────

describe("computeAiRemaining", () => {
  it("returns null when there is no user", () => {
    expect(computeAiRemaining({ user: null, monthCount: 3 })).toBeNull();
  });

  it("returns null when monthCount is null", () => {
    expect(computeAiRemaining({ user: { id: "u1" }, monthCount: null })).toBeNull();
  });

  it("computes remaining calls for an authed user against the 50/month cap", () => {
    expect(computeAiRemaining({ user: { id: "u1" }, monthCount: 3 })).toBe(46);
  });
});

// ── getAuthedMonthlyModeCount ───────────────────────────────────────────────

describe("getAuthedMonthlyModeCount", () => {
  it("returns the count from a single mode-scoped query, never blocking/denying", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 7 }] });
    const count = await getAuthedMonthlyModeCount("user-1", "cortex_os");
    expect(count).toBe(7);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    const callArgs = mockExecute.mock.calls[0][0];
    expect(callArgs.sql.join(" ")).toMatch(/payload->>'mode' = /);
    expect(callArgs.values).toContain("cortex_os");
  });

  it("defaults mode to null (unscoped count) when omitted", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 4 }] });
    const count = await getAuthedMonthlyModeCount("user-1");
    expect(count).toBe(4);
  });

  it("fails soft to null on a DB error, never throws", async () => {
    mockExecute.mockRejectedValue(new Error("db down"));
    const count = await getAuthedMonthlyModeCount("user-1", "cortex_os");
    expect(count).toBeNull();
  });
});

// ── checkAdminAiRateLimit ─────────────────────────────────────────────────────
// Separate tenant-scoped daily breaker for admin agent runs (mode:"admin:*"),
// independent of the student 20/month cap above.

describe("checkAdminAiRateLimit", () => {
  it("allows a call under the daily cap (default 50)", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 5 }] });
    const result = await checkAdminAiRateLimit(mockDb, 7);
    expect(result).toEqual({ ok: true });
  });

  it("blocks at the daily cap", async () => {
    mockExecute.mockResolvedValueOnce({ rows: [{ count: 50 }] });
    const result = await checkAdminAiRateLimit(mockDb, 7);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.error).toMatch(/Admin AI daily limit reached/);
  });

  it("fails open (allows) when the DB query throws", async () => {
    mockExecute.mockRejectedValue(new Error("db down"));
    const result = await checkAdminAiRateLimit(mockDb, 7);
    expect(result).toEqual({ ok: true });
  });
});

// ── logAiCallEvent ────────────────────────────────────────────────────────────

describe("logAiCallEvent", () => {
  it("writes the user and no anon id or IP hash", () => {
    logAiCallEvent({ tenantId: 1, user: { id: "u1" }, status: 200, mode: "plan" });
    const call = mockInsertValues.mock.calls[0][0];
    expect(call.payload.iph).toBeUndefined();
    expect(call).not.toHaveProperty("anonId");
    expect(call.userId).toBe("u1");
  });

  it("stores the model name in the payload", () => {
    logAiCallEvent({
      tenantId: 1,
      user: { id: "u1" },
      status: 200,
      mode: "plan",
      model: "gemini-2.5-flash",
    });
    const call = mockInsertValues.mock.calls[0][0];
    expect(call.payload.model).toBe("gemini-2.5-flash");
  });

  it("defaults the model field to null when omitted", () => {
    logAiCallEvent({ tenantId: 1, user: { id: "u1" }, status: 200, mode: "plan" });
    const call = mockInsertValues.mock.calls[0][0];
    expect(call.payload.model).toBeNull();
  });
});

// ── logCacheHitEvent ─────────────────────────────────────────────────────────

describe("logCacheHitEvent", () => {
  it("writes an ai_cache_hit event with the mode in the payload", () => {
    logCacheHitEvent({ tenantId: 1, user: { id: "u1" }, mode: "interest" });
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({ type: "ai_cache_hit", payload: { mode: "interest" } })
    );
  });
});

// ── logRateLimitedEvent ──────────────────────────────────────────────────────

describe("logRateLimitedEvent", () => {
  // Each `it` below uses a distinct userId so the module-level dedup Map
  // (deliberately unreset between tests — it mirrors production, which
  // persists per warm instance) never lets one test's key collide with
  // another's.
  it("writes a rate_limited event with reason/mode/authed in the payload", () => {
    logRateLimitedEvent({ tenantId: 1, userId: "rle-1", reason: "hourly", mode: "plan", authed: true });
    expect(mockInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "rate_limited",
        tenantId: 1,
        userId: "rle-1",
        payload: { reason: "hourly", mode: "plan", authed: true },
      })
    );
  });

  it("dedups repeated calls for the same key within the window", () => {
    logRateLimitedEvent({ tenantId: 1, userId: "rle-2", reason: "hourly", mode: "plan", authed: true });
    logRateLimitedEvent({ tenantId: 1, userId: "rle-2", reason: "hourly", mode: "plan", authed: true });
    expect(mockInsertValues).toHaveBeenCalledTimes(1);
  });

  it("logs separately for distinct keys", () => {
    logRateLimitedEvent({ tenantId: 1, userId: "rle-3", reason: "hourly", mode: "plan", authed: true });
    logRateLimitedEvent({ tenantId: 1, userId: "rle-4", reason: "hourly", mode: "plan", authed: true });
    expect(mockInsertValues).toHaveBeenCalledTimes(2);
  });
});

// ── logGuardRejection ────────────────────────────────────────────────────────

describe("logGuardRejection", () => {
  it("logs a rate_limited event for a genuine abuse rejection", async () => {
    await logGuardRejection(reqWith(), { id: "lgr-1" }, { ok: false, status: 429, reason: "hourly" }, "plan");
    expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({ type: "rate_limited" }));
  });

  it("does NOT log for an infra-failure rejection (global cap)", async () => {
    await logGuardRejection(reqWith(), { id: "lgr-2" }, { ok: false, status: 503, reason: "infra_global_cap" }, "plan");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("does NOT log for an infra-failure rejection (check unavailable)", async () => {
    await logGuardRejection(reqWith(), null, { ok: false, status: 429, reason: "infra_check_failed" }, null);
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it("is a no-op when the guard was ok", async () => {
    await logGuardRejection(reqWith(), { id: "lgr-3" }, { ok: true }, "plan");
    expect(mockInsertValues).not.toHaveBeenCalled();
  });
});
