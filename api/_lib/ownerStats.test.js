import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every ownerStats.js query goes through db.execute(sql...) — no db.select()
// chains — so the mock only needs a queue for execute() calls, consumed in
// the exact order each function's Promise.all array issues them (Promise.all
// invokes each executor synchronously in array order before any await, so
// .shift() order always matches source order).
let executeQueue = [];
const mockDb = {
  execute: vi.fn(() => Promise.resolve(executeQueue.shift())),
};

vi.mock("../../db/client.js", () => ({ schema: {} }));
vi.mock("drizzle-orm", () => ({
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

import {
  getActiveIdentityCounts,
  getAiUsageThisMonth,
  getDailyAiUsage,
  getDbSizeBytes,
  getFeatureFlagsByTenant,
  getIncidentsCrossTenant,
  getMonthOverMonth,
  getOpenIncidentCount,
  getPlatformTotals,
  getRateLimitHitsByTenant,
  getTenantRoster,
  getWeeklyFunnelSnapshot,
} from "./ownerStats.js";

beforeEach(() => {
  vi.clearAllMocks();
  executeQueue = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-07-13T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

// ── getPlatformTotals ────────────────────────────────────────────────────────

describe("getPlatformTotals", () => {
  it("coerces the three counts to numbers", async () => {
    executeQueue = [{ rows: [{ c: 2 }] }, { rows: [{ c: 15 }] }, { rows: [{ c: 40 }] }];
    const totals = await getPlatformTotals(mockDb);
    expect(totals).toEqual({ totalTenants: 2, totalUsers: 15, totalPlans: 40 });
  });

  it("defaults to 0 when a query returns no rows", async () => {
    executeQueue = [{ rows: [] }, { rows: [] }, { rows: [] }];
    const totals = await getPlatformTotals(mockDb);
    expect(totals).toEqual({ totalTenants: 0, totalUsers: 0, totalPlans: 0 });
  });
});

// ── getMonthOverMonth ─────────────────────────────────────────────────────────

describe("getMonthOverMonth", () => {
  it("returns thisMonth/lastMonth counts from the two queued queries", async () => {
    executeQueue = [{ rows: [{ c: 5 }] }, { rows: [{ c: 3 }] }];
    const result = await getMonthOverMonth(mockDb, "plans");
    expect(result).toEqual({ thisMonth: 5, lastMonth: 3 });
  });

  it("uses UTC month boundaries (system clock 2026-07-13 → this-month window starts 2026-07-01)", async () => {
    executeQueue = [{ rows: [{ c: 0 }] }, { rows: [{ c: 0 }] }];
    await getMonthOverMonth(mockDb, "users");
    const thisMonthCall = mockDb.execute.mock.calls[0][0];
    // template: `... from ${tableSql} where created_at >= ${thisMonthStart}`
    // → values[0] is the nested tableSql fragment, values[1] is the boundary date.
    const boundaryArg = thisMonthCall.values[1];
    expect(boundaryArg.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });
});

// ── getWeeklyFunnelSnapshot ───────────────────────────────────────────────────

describe("getWeeklyFunnelSnapshot", () => {
  it("returns this-week/last-week counts plus current MAU", async () => {
    executeQueue = [
      { rows: [{ c: 7 }] }, // signups this week
      { rows: [{ c: 4 }] }, // signups last week
      { rows: [{ c: 2 }] }, // plan_submitted this week
      { rows: [{ c: 1 }] }, // plan_submitted last week
      { rows: [{ dau: 3, wau: 10, mau: 25 }] }, // getActiveIdentityCounts
    ];
    const result = await getWeeklyFunnelSnapshot(mockDb);
    expect(result).toEqual({
      signups: { thisWeek: 7, lastWeek: 4 },
      planSubmissions: { thisWeek: 2, lastWeek: 1 },
      mau: 25,
    });
  });

  it("defaults every count to 0 when queries return no rows", async () => {
    executeQueue = [{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }];
    const result = await getWeeklyFunnelSnapshot(mockDb);
    expect(result).toEqual({
      signups: { thisWeek: 0, lastWeek: 0 },
      planSubmissions: { thisWeek: 0, lastWeek: 0 },
      mau: 0,
    });
  });
});

// ── getActiveIdentityCounts ───────────────────────────────────────────────────

describe("getActiveIdentityCounts", () => {
  it("returns dau/wau/mau from the single grouped query", async () => {
    executeQueue = [{ rows: [{ dau: 4, wau: 10, mau: 22 }] }];
    await expect(getActiveIdentityCounts(mockDb)).resolves.toEqual({ dau: 4, wau: 10, mau: 22 });
  });

  it("defaults to 0 when the query returns no rows", async () => {
    executeQueue = [{ rows: [] }];
    await expect(getActiveIdentityCounts(mockDb)).resolves.toEqual({ dau: 0, wau: 0, mau: 0 });
  });
});

// ── getDbSizeBytes ────────────────────────────────────────────────────────────

describe("getDbSizeBytes", () => {
  it("coerces the bigint bytes value to a number", async () => {
    executeQueue = [{ rows: [{ bytes: "104857600" }] }];
    await expect(getDbSizeBytes(mockDb)).resolves.toBe(104857600);
  });
});

// ── getAiUsageThisMonth ───────────────────────────────────────────────────────

describe("getAiUsageThisMonth", () => {
  it("sums cost/tokens/calls across buckets and prices via the stored model", async () => {
    executeQueue = [
      {
        rows: [
          {
            tenant_id: 1,
            model: "gemini-2.5-flash-lite",
            mode: "interest",
            calls: 2,
            input_tokens: "1000000",
            output_tokens: "500000",
            cache_read_tokens: "0",
            unknown_cost_calls: 0,
          },
        ],
      },
      { rows: [{ hits: 0 }] }, // cache-hit query
    ];
    const result = await getAiUsageThisMonth(mockDb);
    // 1M input @ 0.10/M + 0.5M output @ 0.40/M = 0.10 + 0.20 = 0.30
    expect(result.aiSpendMonthUsd).toBeCloseTo(0.3, 6);
    expect(result.aiTokensMonth).toBe(1_500_000);
    expect(result.aiCallsMonth).toBe(2);
    expect(result.unknownCostCalls).toBe(0);
    expect(result.byTenant).toEqual([{ tenantId: 1, calls: 2, costUsd: expect.closeTo(0.3, 6) }]);
    expect(result.byMode).toEqual([{ mode: "interest", calls: 2, costUsd: expect.closeTo(0.3, 6) }]);
  });

  it("buckets a null tenant_id (cortex events) separately instead of dropping it", async () => {
    executeQueue = [
      {
        rows: [
          {
            tenant_id: null,
            model: "gemini-2.5-flash",
            mode: "cortex_os",
            calls: 1,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
            unknown_cost_calls: 0,
          },
        ],
      },
      { rows: [{ hits: 0 }] },
    ];
    const result = await getAiUsageThisMonth(mockDb);
    expect(result.byTenant).toEqual([{ tenantId: null, calls: 1, costUsd: 0 }]);
  });

  it("falls back to the frozen mode map to price a pre-instrumentation event with no stored model", async () => {
    executeQueue = [
      {
        rows: [
          {
            tenant_id: 1,
            model: null,
            mode: "plan", // falls back to gemini-2.5-flash per MODE_MODEL_FALLBACK
            calls: 1,
            input_tokens: "1000000",
            output_tokens: "0",
            cache_read_tokens: "0",
            unknown_cost_calls: 0,
          },
        ],
      },
      { rows: [{ hits: 0 }] },
    ];
    const result = await getAiUsageThisMonth(mockDb);
    expect(result.aiSpendMonthUsd).toBeCloseTo(0.3, 6); // gemini-2.5-flash input rate
  });

  it("returns null cacheHitRate when there is no cacheable-mode volume at all", async () => {
    executeQueue = [{ rows: [] }, { rows: [{ hits: 0 }] }];
    const result = await getAiUsageThisMonth(mockDb);
    expect(result.cacheHitRate).toBeNull();
  });

  it("computes cacheHitRate from cacheable-mode calls + cache hits", async () => {
    executeQueue = [
      {
        rows: [
          {
            tenant_id: 1,
            model: "gemini-2.5-flash-lite",
            mode: "interest",
            calls: 3,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
            unknown_cost_calls: 0,
          },
        ],
      },
      { rows: [{ hits: 7 }] },
    ];
    const result = await getAiUsageThisMonth(mockDb);
    // 7 hits, 3 misses (ai_call rows) → rate 7/10
    expect(result.cacheHitRate).toEqual({ hits: 7, misses: 3, rate: 0.7 });
  });

  it("counts unknown-cost calls (grounded search, no usage) without letting them break pricing", async () => {
    executeQueue = [
      {
        rows: [
          {
            tenant_id: 1,
            model: null,
            mode: "profession_lookup",
            calls: 4,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
            unknown_cost_calls: 4,
          },
        ],
      },
      { rows: [{ hits: 0 }] },
    ];
    const result = await getAiUsageThisMonth(mockDb);
    expect(result.unknownCostCalls).toBe(4);
  });
});

// ── getDailyAiUsage ───────────────────────────────────────────────────────────

describe("getDailyAiUsage", () => {
  it("rolls multiple model/mode buckets on the same day into one entry", async () => {
    executeQueue = [
      {
        rows: [
          {
            day: "2026-07-10T00:00:00.000Z",
            model: "gemini-2.5-flash-lite",
            mode: "interest",
            calls: 2,
            input_tokens: "1000000",
            output_tokens: "0",
            cache_read_tokens: "0",
          },
          {
            day: "2026-07-10T00:00:00.000Z",
            model: "gemini-2.5-flash",
            mode: "agent:coach",
            calls: 1,
            input_tokens: "0",
            output_tokens: "1000000",
            cache_read_tokens: "0",
          },
        ],
      },
    ];
    const rows = await getDailyAiUsage(mockDb);
    expect(rows).toHaveLength(1);
    expect(rows[0].day).toBe("2026-07-10");
    expect(rows[0].calls).toBe(3);
    expect(rows[0].costUsd).toBeCloseTo(0.1 + 2.5, 6); // flash-lite input + flash output
  });

  it("sorts multiple days ascending", async () => {
    executeQueue = [
      {
        rows: [
          {
            day: "2026-07-11T00:00:00.000Z",
            model: "gemini-2.5-flash",
            mode: "plan",
            calls: 1,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
          },
          {
            day: "2026-07-10T00:00:00.000Z",
            model: "gemini-2.5-flash",
            mode: "plan",
            calls: 1,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
          },
        ],
      },
    ];
    const rows = await getDailyAiUsage(mockDb);
    expect(rows.map((r) => r.day)).toEqual(["2026-07-10", "2026-07-11"]);
  });

  // East of UTC, new Date("2026-07-10 00:00:00") is the 9th in UTC.
  it("keys a naive date_trunc day as UTC, whatever the server zone", async () => {
    executeQueue = [
      {
        rows: [
          {
            day: "2026-07-10 00:00:00",
            model: "gemini-2.5-flash",
            mode: "plan",
            calls: 1,
            input_tokens: "0",
            output_tokens: "0",
            cache_read_tokens: "0",
          },
        ],
      },
    ];
    const rows = await getDailyAiUsage(mockDb);
    expect(rows.map((r) => r.day)).toEqual(["2026-07-10"]);
  });
});

// ── getTenantRoster ───────────────────────────────────────────────────────────

describe("getTenantRoster", () => {
  it("includes a tenant with zero events/plans instead of dropping it (left-join semantics)", async () => {
    executeQueue = [
      { rows: [{ id: 1, slug: "tudelft", name: "TU Delft", created_at: "2026-01-01T00:00:00.000Z" }] }, // tenants
      { rows: [] }, // userCounts
      { rows: [] }, // planCounts
      { rows: [] }, // mau
      { rows: [] }, // lastActive
      { rows: [] }, // ai buckets (getAiCallBuckets)
    ];
    const roster = await getTenantRoster(mockDb);
    expect(roster).toEqual([
      {
        id: 1,
        slug: "tudelft",
        name: "TU Delft",
        createdAt: "2026-01-01T00:00:00.000Z",
        userCount: 0,
        planCount: 0,
        mau: 0,
        aiSpendMonthUsd: 0,
        lastActiveAt: null,
      },
    ]);
  });

  it("attaches per-tenant counts and AI spend by tenant_id", async () => {
    executeQueue = [
      { rows: [{ id: 1, slug: "tum", name: "TUM", created_at: "2026-01-01T00:00:00.000Z" }] },
      { rows: [{ tenant_id: 1, c: 12 }] },
      { rows: [{ tenant_id: 1, c: 8 }] },
      { rows: [{ tenant_id: 1, c: 5 }] },
      { rows: [{ tenant_id: 1, last_active: "2026-07-12T00:00:00.000Z" }] },
      {
        rows: [
          {
            tenant_id: 1,
            model: "gemini-2.5-flash-lite",
            mode: "interest",
            calls: 1,
            input_tokens: "1000000",
            output_tokens: "0",
            cache_read_tokens: "0",
            unknown_cost_calls: 0,
          },
        ],
      },
    ];
    const roster = await getTenantRoster(mockDb);
    expect(roster[0]).toEqual(
      expect.objectContaining({
        slug: "tum",
        userCount: 12,
        planCount: 8,
        mau: 5,
        lastActiveAt: "2026-07-12T00:00:00.000Z",
        aiSpendMonthUsd: expect.closeTo(0.1, 6),
      })
    );
  });

  it("sends naive created_at / last_active as ISO-with-Z", async () => {
    executeQueue = [
      { rows: [{ id: 1, slug: "tum", name: "TUM", created_at: "2026-01-01 09:15:00" }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ tenant_id: 1, last_active: "2026-07-12 23:30:00.123" }] },
      { rows: [] },
    ];
    const [t] = await getTenantRoster(mockDb);
    expect(t.createdAt).toBe("2026-01-01T09:15:00.000Z");
    expect(t.lastActiveAt).toBe("2026-07-12T23:30:00.123Z");
  });
});

// ── getOpenIncidentCount ──────────────────────────────────────────────────────

describe("getOpenIncidentCount", () => {
  it("coerces the count to a number", async () => {
    executeQueue = [{ rows: [{ c: 3 }] }];
    await expect(getOpenIncidentCount(mockDb)).resolves.toBe(3);
  });

  it("defaults to 0 when the query returns no rows", async () => {
    executeQueue = [{ rows: [] }];
    await expect(getOpenIncidentCount(mockDb)).resolves.toBe(0);
  });
});

// ── getFeatureFlagsByTenant ───────────────────────────────────────────────────

describe("getFeatureFlagsByTenant", () => {
  it("defaults a null feature_flags column to an empty object", async () => {
    executeQueue = [{ rows: [{ slug: "tum", name: "TUM", feature_flags: null }] }];
    const rows = await getFeatureFlagsByTenant(mockDb);
    expect(rows).toEqual([{ slug: "tum", name: "TUM", featureFlags: {} }]);
  });
});

// ── getIncidentsCrossTenant ───────────────────────────────────────────────────

describe("getIncidentsCrossTenant", () => {
  it("maps rows without ever including a `samples` field", async () => {
    executeQueue = [
      {
        rows: [
          {
            id: "inc-1",
            tenant_id: 1,
            tenant_slug: "tum",
            scope: "ai",
            classification: "timeout",
            severity: "high",
            status: "open",
            error_signature: "err-sig",
            first_seen: "2026-07-01T00:00:00.000Z",
            last_seen: "2026-07-02T00:00:00.000Z",
            count: 3,
            resolved_at: null,
            deploy_sha: "abc123",
            fix_deploy_sha: null,
            pr_url: null,
          },
        ],
      },
    ];
    const rows = await getIncidentsCrossTenant(mockDb, 50);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("samples");
    expect(rows[0]).toEqual({
      id: "inc-1",
      tenantId: 1,
      tenantSlug: "tum",
      scope: "ai",
      classification: "timeout",
      severity: "high",
      status: "open",
      errorSignature: "err-sig",
      firstSeen: "2026-07-01T00:00:00.000Z",
      lastSeen: "2026-07-02T00:00:00.000Z",
      count: 3,
      resolvedAt: null,
      deploySha: "abc123",
      fixDeploySha: null,
      prUrl: null,
    });
  });

  it("sends naive UTC timestamps as ISO-with-Z so the browser does not read them as local time", async () => {
    executeQueue = [
      {
        rows: [
          {
            id: "inc-3",
            tenant_id: 1,
            tenant_slug: "tum",
            first_seen: "2026-10-09 05:00:00",
            last_seen: "2026-10-09 07:29:29.35",
            resolved_at: "2026-10-09 08:00:00.5",
          },
        ],
      },
    ];
    const [row] = await getIncidentsCrossTenant(mockDb, 50);
    expect(row.firstSeen).toBe("2026-10-09T05:00:00.000Z");
    expect(row.lastSeen).toBe("2026-10-09T07:29:29.350Z");
    expect(row.resolvedAt).toBe("2026-10-09T08:00:00.500Z");
  });

  it("nulls tenantSlug for an infra-scoped (tenant-less) incident", async () => {
    executeQueue = [
      {
        rows: [
          {
            id: "inc-2",
            tenant_id: null,
            tenant_slug: null,
            scope: "deploy",
            classification: null,
            severity: "critical",
            status: "open",
            error_signature: null,
            first_seen: "2026-07-01T00:00:00.000Z",
            last_seen: "2026-07-01T00:00:00.000Z",
            count: 1,
            resolved_at: null,
            deploy_sha: null,
            fix_deploy_sha: null,
            pr_url: null,
          },
        ],
      },
    ];
    const rows = await getIncidentsCrossTenant(mockDb, 50);
    expect(rows[0].tenantSlug).toBeNull();
  });
});

// ── getRateLimitHitsByTenant ──────────────────────────────────────────────────

describe("getRateLimitHitsByTenant", () => {
  it("zero-fills tenants with no rate_limited events (left-join semantics)", async () => {
    executeQueue = [{ rows: [{ id: 1, slug: "tudelft", name: "TU Delft" }] }, { rows: [] }];
    const rows = await getRateLimitHitsByTenant(mockDb);
    expect(rows).toEqual([{ slug: "tudelft", name: "TU Delft", count: 0 }]);
  });

  it("attaches non-zero counts by tenant_id", async () => {
    executeQueue = [{ rows: [{ id: 1, slug: "tum", name: "TUM" }] }, { rows: [{ tenant_id: 1, c: 4 }] }];
    const rows = await getRateLimitHitsByTenant(mockDb);
    expect(rows).toEqual([{ slug: "tum", name: "TUM", count: 4 }]);
  });
});
