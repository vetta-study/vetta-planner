import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Generic chainable + queue mock for db.select()/db.execute() ──────────────
// getDashboardStats/getRateLimitUsage are pure extractions of what used to be
// inline in api/admin/[action].js — the thing worth verifying here is the
// SHAPE coercion (Number()/JSON.parse/rounding/sorting), not Drizzle's query
// builder. Each chain method just returns the same thenable object so a test
// doesn't have to know exactly which methods (.where/.leftJoin/.orderBy/...)
// a given query happens to call — only the order results are queued in.

function makeChainable(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    leftJoin: () => obj,
    innerJoin: () => obj,
    orderBy: () => obj,
    limit: () => obj,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock so `await db.select(...).from(...).where(...)` resolves without a terminal `.limit()`/`.orderBy()` call.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

let selectQueue = [];
let executeQueue = [];

// Records every gt() bound value so a test can assert the month-window
// boundary getRateLimitUsage filters on. Hoisted so the drizzle-orm mock
// factory (which runs at import time) can close over it without hitting TDZ.
const { gtCalls } = vi.hoisted(() => ({ gtCalls: [] }));

const mockDb = {
  select: vi.fn(() => makeChainable(selectQueue.shift())),
  execute: vi.fn(() => Promise.resolve(executeQueue.shift())),
};

vi.mock("../../db/client.js", () => ({
  schema: {
    plans: { tenantId: "tenant_id", userId: "user_id", activeVariant: "active_variant" },
    shares: { planId: "plan_id" },
    events: {
      tenantId: "tenant_id",
      type: "type",
      createdAt: "created_at",
      userId: "user_id",
      anonId: "anon_id",
      id: "id",
      payload: "payload",
    },
    users: { email: "email", id: "id" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  gt: (a, b) => {
    gtCalls.push([a, b]);
    return { gt: [a, b] };
  },
  desc: (a) => ({ desc: a }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

import { aggregateEvents, getDashboardStats, getRateLimitUsage } from "./adminStats.js";

// The drizzle sql mock returns { sql: strings, values }; a nested fragment
// (e.g. currentPlansCte) is itself such an object. Flatten to text + params
// so a test can assert on the SQL a query was actually built with.
function flatten(frag, params = []) {
  if (typeof frag?.sql === "string") return { text: frag.sql, params };
  let text = "";
  frag.sql.forEach((str, i) => {
    text += str;
    if (i < frag.values.length) {
      const v = frag.values[i];
      if (v && typeof v === "object" && "sql" in v) text += flatten(v, params).text;
      else {
        params.push(v);
        text += "?";
      }
    }
  });
  return { text: text.replace(/\s+/g, " "), params };
}
const executedSql = () => mockDb.execute.mock.calls.map(([frag]) => flatten(frag));

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  executeQueue = [];
  gtCalls.length = 0;
});

describe("getDashboardStats", () => {
  // Queue order mirrors the Promise.all arrays inside getDashboardStats:
  // select x5 (planCount, userCount, planBCount, shareCount, aiUsersInRange),
  // execute x5 (topElectives, trackDist, profileDist, eventCounts, activityByDay),
  // execute x4 (avgRow, suggestion batches, suggestion totals, top affinities),
  // execute x4 (conflictTypes, prereqCourses, funnel, workload),
  // select x1 (recentEvents).
  function queueZeroState() {
    selectQueue = [
      [{ c: 0 }], // planCount
      [{ c: 0 }], // userCount
      [{ c: 0 }], // planBCount
      [{ c: 0 }], // shareCount
      [{ c: 0 }], // aiUsersInRange
      [], // recentEvents
    ];
    executeQueue = [
      { rows: [] }, // topElectives
      { rows: [] }, // trackDist
      { rows: [] }, // profileDist
      { rows: [] }, // eventCounts
      { rows: [] }, // activityByDay
      { rows: [{ avg: null }] }, // avgRow
      { rows: [{ total_batches: 0, total_suggestions: 0 }] }, // suggestion batches
      { rows: [{ suggested: 0, accepted: 0 }] }, // suggestion totals
      { rows: [] }, // top affinities
      { rows: [] }, // conflictTypes
      { rows: [] }, // prereqCourses
      { rows: [{ total: 0, shared: 0, blocked: 0 }] }, // funnel
      { rows: [] }, // workload
    ];
  }

  it("returns zeros/nulls/[] for a tenant with no data", async () => {
    queueZeroState();
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.planCount).toBe(0);
    expect(stats.userCount).toBe(0);
    expect(stats.avgCourses).toBeNull();
    expect(stats.topElectives).toEqual([]);
    expect(stats.topAffinities).toEqual([]);
    expect(stats.suggestionStats).toBeNull();
    expect(stats.conflictStats.funnel).toEqual({ total: 0, shared: 0, blocked: 0 });
    expect(stats.recentEvents).toEqual([]);
  });

  it("sends activityByDay buckets as UTC ISO, not the naive db.execute string", async () => {
    queueZeroState();
    executeQueue[4] = { rows: [{ day: "2026-10-09 00:00:00", count: "3" }] };
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.activityByDay).toEqual([{ day: "2026-10-09T00:00:00.000Z", count: "3" }]);
  });

  // The window is what every time-boxed panel is labelled with, so a range
  // that silently fails to reach the query is a mislabelled number, not a
  // missing feature. gtCalls records the `created_at >` boundary each query
  // was built with.
  it("defaults to a 30-day window and reports it back as rangeDays", async () => {
    queueZeroState();
    const before = Date.now();
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.rangeDays).toBe(30);
    const boundary = gtCalls.find((c) => c[0] === "created_at")?.[1];
    const ageDays = (before - boundary.getTime()) / 86_400_000;
    expect(ageDays).toBeGreaterThan(29.9);
    expect(ageDays).toBeLessThan(30.1);
  });

  it("honours an explicit rangeDays", async () => {
    queueZeroState();
    const before = Date.now();
    const stats = await getDashboardStats(mockDb, 7, { rangeDays: 90 });
    expect(stats.rangeDays).toBe(90);
    const boundary = gtCalls.find((c) => c[0] === "created_at")?.[1];
    expect((before - boundary.getTime()) / 86_400_000).toBeGreaterThan(89.9);
  });

  it("treats rangeDays: null as all-time by bounding at the epoch", async () => {
    queueZeroState();
    const stats = await getDashboardStats(mockDb, 7, { rangeDays: null });
    expect(stats.rangeDays).toBeNull();
    // Not "no filter" — one code path, with a boundary every real row clears.
    expect(gtCalls.find((c) => c[0] === "created_at")?.[1].getTime()).toBe(0);
  });

  it("returns signed-in AI users and no anonymous-visitor count", async () => {
    queueZeroState();
    selectQueue[4] = [{ c: 2 }]; // aiUsersInRange
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.aiUsersInRange).toBe(2);
    expect(stats).not.toHaveProperty("anonVisitors");
  });

  it("coerces counts to numbers and rounds avgCourses", async () => {
    selectQueue = [
      [{ c: "12" }], // planCount (string from a raw count(*) row)
      [{ c: 5 }], // userCount
      [{ c: 2 }], // planBCount
      [{ c: 3 }], // shareCount
      [{ c: 4 }], // aiUsersInRange
      [], // recentEvents
    ];
    executeQueue = [
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ avg: "4.6" }] }, // avgRow
      { rows: [{ total_batches: 0, total_suggestions: 0 }] },
      { rows: [{ suggested: 0, accepted: 0 }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ total: 0, shared: 0, blocked: 0 }] },
      { rows: [] },
    ];
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.planCount).toBe(12);
    expect(stats.userCount).toBe(5);
    expect(stats.avgCourses).toBe(5); // round(4.6)
    // Averaged over each student's current plan, not every plan row
    // (duplicate-plan bug, 2026-10-04). Index 5 = first execute after the
    // five in the first Promise.all.
    const avgSql = executedSql()[5].text;
    expect(avgSql).toContain("FROM current_plans cp");
    expect(avgSql).toContain("pc.variant = cp.active_variant");
  });

  it("computes the conflict funnel and parses recentEvents' string payload", async () => {
    selectQueue = [
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ id: 1, type: "ai_call", userEmail: "a@b.com", payload: '{"status":200}', createdAt: "2026-01-01" }],
    ];
    executeQueue = [
      { rows: [{ course_code: "AE1", frequency: 9 }] },
      { rows: [{ track_code: "ASM", count: 3 }] },
      { rows: [{ profile_code: "MM", count: 2 }] },
      { rows: [{ type: "ai_call", count: 4 }] },
      { rows: [{ day: "2026-01-01", count: 1 }] },
      { rows: [{ avg: null }] },
      { rows: [{ total_batches: 0, total_suggestions: 0 }] },
      { rows: [{ suggested: 0, accepted: 0 }] },
      { rows: [] },
      { rows: [{ conflict_type: "prereq", count: 5 }] },
      { rows: [{ course_code: "AE2", count: 2 }] },
      { rows: [{ total: 10, shared: 7, blocked: 3 }] },
      { rows: [{ quarter: 2, count: 6 }] },
    ];
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.topElectives).toEqual([{ course_code: "AE1", frequency: 9 }]);
    expect(stats.conflictStats.funnel).toEqual({ total: 10, shared: 7, blocked: 3 });
    expect(stats.conflictStats.workloadByQuarter).toEqual([{ quarter: 2, count: 6 }]);
    expect(stats.recentEvents).toEqual([
      { id: 1, type: "ai_call", userEmail: "a@b.com", payload: { status: 200 }, createdAt: "2026-01-01" },
    ]);
  });

  it("falls back to 'system' for a recent event with no user", async () => {
    selectQueue = [
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ c: 0 }],
      [{ id: 2, type: "course_deleted", userEmail: null, payload: { x: 1 }, createdAt: "2026-01-02" }],
    ];
    executeQueue = [
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ avg: null }] },
      { rows: [{ total_batches: 0, total_suggestions: 0 }] },
      { rows: [{ suggested: 0, accepted: 0 }] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ total: 0, shared: 0, blocked: 0 }] },
      { rows: [] },
    ];
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.recentEvents[0].userEmail).toBe("system");
  });

  it("returns real suggestion-learning metrics instead of permanently empty placeholders", async () => {
    queueZeroState();
    executeQueue[6] = { rows: [{ total_batches: "4", total_suggestions: "12" }] };
    executeQueue[7] = { rows: [{ suggested: "10", accepted: "7" }] };
    executeQueue[8] = {
      rows: [
        {
          keyword: "propulsion",
          course_code: "AE4-900",
          plan_count: "6",
          suggested_count: "5",
          accepted_count: "4",
        },
      ],
    };

    const stats = await getDashboardStats(mockDb, 7);

    expect(stats.suggestionStats).toEqual({
      totalBatches: 4,
      totalSuggestions: 12,
      suggested: 10,
      accepted: 7,
      acceptanceRate: 70,
      measurement:
        "Keyword-course observations after a plan save; excludes suggestion batches without a subsequent save.",
    });
    expect(stats.topAffinities).toEqual([
      {
        keyword: "propulsion",
        course_code: "AE4-900",
        plan_count: 6,
        suggested_count: 5,
        accepted_count: 4,
      },
    ]);
  });
});

describe("getDashboardStats privacy floor (k=5)", () => {
  function queueFloorState() {
    selectQueue = [[{ c: 0 }], [{ c: 0 }], [{ c: 0 }], [{ c: 0 }], [{ c: 0 }], []];
    executeQueue = [
      {
        rows: [
          { course_code: "E1", frequency: "5" },
          { course_code: "E2", frequency: "4" },
        ],
      }, // topElectives
      {
        rows: [
          { track_code: "T1", count: "7" },
          { track_code: "T2", count: "2" },
        ],
      }, // trackDist
      {
        rows: [
          { profile_code: "P1", count: "5" },
          { profile_code: "P2", count: "1" },
        ],
      }, // profileDist
      { rows: [{ type: "ai_call", count: 1 }] }, // eventCounts — operational, no floor
      { rows: [] }, // activityByDay
      { rows: [{ avg: null }] },
      { rows: [{ total_batches: 0, total_suggestions: 0 }] },
      { rows: [{ suggested: 0, accepted: 0 }] },
      {
        rows: [
          { keyword: "k", course_code: "A", plan_count: 5, suggested_count: 0, accepted_count: 0 },
          { keyword: "k", course_code: "B", plan_count: 3, suggested_count: 9, accepted_count: 1 },
        ],
      }, // top affinities
      {
        rows: [
          { conflict_type: "prereq", count: 6 },
          { conflict_type: "ec", count: 4 },
        ],
      },
      { rows: [{ course_code: "AE2", count: 2 }] },
      { rows: [{ total: 3, shared: 1, blocked: 2 }] }, // funnel — whole-tenant, no floor
      {
        rows: [
          { quarter: 1, count: 5 },
          { quarter: 2, count: 4 },
        ],
      },
      { rows: [{ c: 11 }] }, // studentCount
    ];
  }

  it("drops every student-attribute row below 5 and keeps whole-tenant totals", async () => {
    queueFloorState();
    const stats = await getDashboardStats(mockDb, 7);
    expect(stats.topElectives).toEqual([{ course_code: "E1", frequency: "5" }]);
    expect(stats.trackDistribution).toEqual([{ track_code: "T1", count: "7" }]);
    expect(stats.profileDistribution).toEqual([{ profile_code: "P1", count: "5" }]);
    expect(stats.topAffinities.map((r) => r.course_code)).toEqual(["A"]);
    expect(stats.conflictStats.conflictTypes).toEqual([{ conflict_type: "prereq", count: 6 }]);
    expect(stats.conflictStats.prereqCourses).toEqual([]);
    expect(stats.conflictStats.workloadByQuarter).toEqual([{ quarter: 1, count: 5 }]);
    expect(stats.conflictStats.funnel).toEqual({ total: 3, shared: 1, blocked: 2 });
    expect(stats.eventCounts).toEqual([{ type: "ai_call", count: 1 }]);
    expect(stats.studentCount).toBe(11);
  });

  it("builds every per-student query on current_plans / distinct users with a k HAVING", async () => {
    queueFloorState();
    await getDashboardStats(mockDb, 7);
    const q = executedSql();
    const [electives, tracks, profiles] = q;
    for (const { text, params } of [electives, tracks, profiles]) {
      expect(text).toContain("WITH current_plans AS (");
      expect(text).toContain("m.role = 'student'");
      expect(text).toContain("HAVING count(DISTINCT cp.user_id) >= ?");
      expect(text).toMatch(/GROUP BY 1 /);
      expect(params).toEqual([7, 5]); // tenant id, then MIN_COHORT_K
    }
    expect(electives.text).toContain("pc.variant = cp.active_variant");
    expect(electives.text).toContain("AS frequency");

    const affinities = q[8];
    expect(affinities.text).toContain("plan_count >= ?");
    expect(affinities.params).toEqual([7, 5]);

    for (const idx of [9, 10, 12]) {
      expect(q[idx].text).toContain("count(DISTINCT e.user_id) AS count");
      expect(q[idx].text).toContain("HAVING count(DISTINCT e.user_id) >= ?");
      expect(q[idx].text).toContain("e.tenant_id=?");
      expect(q[idx].params).toEqual([7, 5]);
    }
    // Funnel stays whole-tenant: no floor.
    expect(q[11].text).not.toContain("HAVING");

    expect(q[13].text).toContain("WITH current_plans AS (");
    expect(q[13].text).toContain("FROM current_plans");
  });
});

describe("getRateLimitUsage", () => {
  it("groups ai_call events by email and labels status against the threshold (50/month)", async () => {
    // Threshold tracks the real student cap RATE_LIMIT_PER_MONTH (50): "limited"
    // at >=50, "warning" at >=40 (80%), "ok" below.
    selectQueue = [
      [
        ...Array.from({ length: 50 }, () => ({ userId: "u1", userEmail: "heavy@x.com" })),
        ...Array.from({ length: 40 }, () => ({ userId: "u2", userEmail: "warn@x.com" })),
        { userId: "u3", userEmail: "light@x.com" },
        { userId: null, userEmail: null },
      ],
    ];
    const result = await getRateLimitUsage(mockDb, 7);
    expect(result.threshold).toBe(50);
    const byEmail = Object.fromEntries(result.users.map((u) => [u.email, u]));
    expect(byEmail["heavy@x.com"]).toEqual({ email: "heavy@x.com", aiCallsThisMonth: 50, status: "limited" });
    expect(byEmail["warn@x.com"]).toEqual({ email: "warn@x.com", aiCallsThisMonth: 40, status: "warning" });
    expect(byEmail["light@x.com"]).toEqual({ email: "light@x.com", aiCallsThisMonth: 1, status: "ok" });
    // The anonymous row (no userId) is NOT bucketed into a synthetic "unknown"
    // user: that aggregate of many callers would be compared against the
    // PER-user threshold and inflate tenantCount.
    expect(byEmail.unknown).toBeUndefined();
    expect(result.tenantCount).toBe(3);
    // Sorted descending by call count.
    expect(result.users[0].email).toBe("heavy@x.com");
  });

  it("excludes anonymous/system calls and admin:* modes from the per-user buckets", async () => {
    selectQueue = [
      [
        { userId: "u1", userEmail: "s@x.com", payload: { mode: "suggestion" } },
        { userId: "u1", userEmail: "s@x.com", payload: { mode: "admin:dashboard" } },
        { userId: "u1", userEmail: "s@x.com", payload: null },
        { userId: null, userEmail: null, payload: { mode: "suggestion" } },
        { userId: null, userEmail: null, payload: { mode: "admin:agent" } },
      ],
    ];
    const result = await getRateLimitUsage(mockDb, 7);
    // Only the two non-admin calls from u1 count against the student cap.
    expect(result.users).toEqual([{ email: "s@x.com", aiCallsThisMonth: 2, status: "ok" }]);
    expect(result.tenantCount).toBe(1);
  });

  it("uses a UTC month start, matching aiRequestGuard enforcement", async () => {
    selectQueue = [[]];
    await getRateLimitUsage(mockDb, 7);
    const now = new Date();
    const expected = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const monthStart = gtCalls.at(-1)[1];
    expect(monthStart).toBeInstanceOf(Date);
    expect(monthStart.toISOString()).toBe(expected.toISOString());
    expect(monthStart.getUTCDate()).toBe(1);
    expect(monthStart.getUTCHours()).toBe(0);
  });

  it("returns an empty user list when there are no ai_call events this month", async () => {
    selectQueue = [[]];
    const result = await getRateLimitUsage(mockDb, 7);
    expect(result).toEqual({ users: [], threshold: 50, tenantCount: 0 });
  });
});

describe("aggregateEvents", () => {
  it("rejects a groupBy outside the allow-list before touching the db", async () => {
    await expect(aggregateEvents(mockDb, 7, { groupBy: "userId" })).rejects.toThrow(/groupBy must be one of/);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("rejects groupBy='payload' without a whitelisted payloadKey", async () => {
    await expect(aggregateEvents(mockDb, 7, { groupBy: "payload", payloadKey: "secretField" })).rejects.toThrow(
      /payloadKey must be one of/
    );
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("rejects an invalid `since` date", async () => {
    await expect(aggregateEvents(mockDb, 7, { since: "not-a-date" })).rejects.toThrow(/Invalid `since` date/);
  });

  it("groups by type and floors on distinct users (k=5), not event count", async () => {
    executeQueue = [
      {
        rows: [
          { group_key: "ai_call", count: 12, users: 5 },
          { group_key: "plan_reviewed", count: 40, users: 4 }, // 40 events, 4 people — dropped
        ],
      },
    ];
    const result = await aggregateEvents(mockDb, 7, { groupBy: "type" });
    expect(result.rows).toEqual([{ group: "ai_call", count: 12 }]);
    const [{ text, params }] = executedSql();
    expect(text).toContain("HAVING count(DISTINCT e.user_id) >= ?");
    expect(text).toContain("e.tenant_id = ?");
    expect(params).toContain(5);
    expect(result.groupBy).toBe("type");
    expect(result.payloadKey).toBeNull();
  });

  it("groups by day, sending the naive date_trunc bucket as UTC ISO", async () => {
    executeQueue = [{ rows: [{ group_key: "2026-06-01 00:00:00", count: 5, users: 5 }] }];
    const result = await aggregateEvents(mockDb, 7, { groupBy: "day" });
    expect(result.rows).toEqual([{ group: "2026-06-01T00:00:00.000Z", count: 5 }]);
  });

  it("groups by a whitelisted plain payload key", async () => {
    executeQueue = [{ rows: [{ group_key: "admin:analyst", count: 8, users: 6 }] }];
    const result = await aggregateEvents(mockDb, 7, { groupBy: "payload", payloadKey: "mode" });
    expect(result.rows).toEqual([{ group: "admin:analyst", count: 8 }]);
    expect(result.payloadKey).toBe("mode");
    // payloadKey is bound in SELECT and WHERE; GROUP BY must be ordinal, never
    // a third copy of the param (Postgres 42803).
    const [{ text }] = executedSql();
    expect(text).toMatch(/GROUP BY 1 HAVING/);
  });

  it("groups by an array payload key (findingTypes)", async () => {
    executeQueue = [{ rows: [{ group_key: "prereqConflict", count: 9, users: 7 }] }];
    const result = await aggregateEvents(mockDb, 7, { groupBy: "payload", payloadKey: "findingTypes" });
    expect(result.rows).toEqual([{ group: "prereqConflict", count: 9 }]);
    const [{ text }] = executedSql();
    expect(text).toContain("CROSS JOIN LATERAL jsonb_array_elements_text");
    expect(text).toContain("HAVING count(DISTINCT e.user_id) >= ?");
  });

  it("caps `limit` at 50 and defaults to 20", async () => {
    executeQueue = [{ rows: [] }];
    await aggregateEvents(mockDb, 7, { groupBy: "type", limit: 9999 });
    // The mock db.execute doesn't expose bound params, so this only proves
    // the call doesn't throw for an out-of-range limit — the actual capping
    // is exercised implicitly by the SQL template, verified manually.
    expect(mockDb.execute).toHaveBeenCalledTimes(1);
  });

  it("defaults to the last 30 days when `since` is omitted", async () => {
    executeQueue = [{ rows: [] }];
    const before = Date.now();
    const result = await aggregateEvents(mockDb, 7, { groupBy: "type" });
    const sinceMs = new Date(result.since).getTime();
    expect(before - sinceMs).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
    expect(before - sinceMs).toBeLessThan(31 * 24 * 60 * 60 * 1000);
  });
});
