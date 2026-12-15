import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same mock shape as ownerStats.test.js: a FIFO queue consumed by db.execute,
// order matching each function's Promise.all array (synchronous executor
// start order) or its single sequential await.
let executeQueue = [];
const mockDb = {
  execute: vi.fn(() => Promise.resolve(executeQueue.shift())),
};

vi.mock("../../db/client.js", () => ({ schema: {} }));
vi.mock("drizzle-orm", () => ({
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

import {
  getAcquisitionTiles,
  getAiTiles,
  getEngagementTiles,
  getFunnelF1,
  getFunnelF2,
  getFunnelF3,
  getFunnelF4,
  getPlanTiles,
  getQualityTiles,
  getRetentionTiles,
  getReviewTiles,
} from "./ownerAnalytics.js";

beforeEach(() => {
  vi.clearAllMocks();
  executeQueue = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-01T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

// ── getAcquisitionTiles ──────────────────────────────────────────────────────

describe("getAcquisitionTiles", () => {
  it("computes activation rate and AI-on-entry rate from queued rows", async () => {
    executeQueue = [
      { rows: [{ tenant_slug: "tudelft", c: 3 }] },
      { rows: [{ signups: 10, activated: 4 }] },
      { rows: [{ asked: 6, total: 8 }] },
    ];
    const result = await getAcquisitionTiles(mockDb);
    expect(result).toEqual({
      newSignupsByTenant: [{ tenantSlug: "tudelft", count: 3 }],
      activationRate: 0.4,
      aiOnEntryRate: 0.75,
    });
  });

  it("returns null rates rather than dividing by zero when there are no signups", async () => {
    executeQueue = [{ rows: [] }, { rows: [{ signups: 0, activated: 0 }] }, { rows: [{ asked: 0, total: 0 }] }];
    const result = await getAcquisitionTiles(mockDb);
    expect(result.activationRate).toBeNull();
    expect(result.aiOnEntryRate).toBeNull();
    expect(result.newSignupsByTenant).toEqual([]);
  });
});

// ── getEngagementTiles ───────────────────────────────────────────────────────

describe("getEngagementTiles", () => {
  it("computes returning rate and median session duration", async () => {
    executeQueue = [
      { rows: [{ tenant_slug: "tum", c: 12 }] },
      { rows: [{ returning: 5, total: 20 }] },
      { rows: [{ median_s: 245.5 }] },
    ];
    const result = await getEngagementTiles(mockDb);
    expect(result).toEqual({
      wauByTenant: [{ tenantSlug: "tum", count: 12 }],
      returningRate: 0.25,
      medianSessionDurationS: 245.5,
    });
  });

  it("returns nulls when there is no session data yet", async () => {
    executeQueue = [{ rows: [] }, { rows: [{ returning: 0, total: 0 }] }, { rows: [{ median_s: null }] }];
    const result = await getEngagementTiles(mockDb);
    expect(result.returningRate).toBeNull();
    expect(result.medianSessionDurationS).toBeNull();
  });
});

// ── getPlanTiles ──────────────────────────────────────────────────────────────

describe("getPlanTiles", () => {
  it("computes submission and validation-block rates", async () => {
    executeQueue = [
      { rows: [{ c: 7 }] },
      { rows: [{ median_minutes: 18.2 }] },
      { rows: [{ activated: 10, submitted: 4 }] },
      { rows: [{ blocked: 3, total: 12 }] },
    ];
    const result = await getPlanTiles(mockDb);
    expect(result).toEqual({
      plansCreatedThisWeek: 7,
      medianTimeToFirstPlanMinutes: 18.2,
      submissionRate30d: 0.4,
      validationBlockRate: 0.25,
    });
  });

  it("defaults counts to 0 and rates to null with no data", async () => {
    executeQueue = [
      { rows: [] },
      { rows: [{ median_minutes: null }] },
      { rows: [{ activated: 0, submitted: 0 }] },
      { rows: [{ blocked: 0, total: 0 }] },
    ];
    const result = await getPlanTiles(mockDb);
    expect(result.plansCreatedThisWeek).toBe(0);
    expect(result.medianTimeToFirstPlanMinutes).toBeNull();
    expect(result.submissionRate30d).toBeNull();
    expect(result.validationBlockRate).toBeNull();
  });
});

// ── getAiTiles ────────────────────────────────────────────────────────────────

describe("getAiTiles", () => {
  it("computes accept rate, assisted lift and error rate", async () => {
    executeQueue = [
      { rows: [{ mode: "suggest", c: 30 }] },
      { rows: [{ suggested: 40, accepted: 16 }] },
      { rows: [{ ai_total: 20, ai_submitted: 10, non_ai_total: 20, non_ai_submitted: 4 }] },
      { rows: [{ errors: 2, calls: 40 }] },
    ];
    const result = await getAiTiles(mockDb);
    expect(result.callsByMode).toEqual([{ mode: "suggest", count: 30 }]);
    expect(result.acceptRate).toBe(0.4);
    expect(result.assistedSubmissionLift).toBeCloseTo(0.3, 5); // (10/20) - (4/20)
    expect(result.errorRate).toBe(0.05);
  });

  it("returns null lift when either cohort is empty", async () => {
    executeQueue = [
      { rows: [] },
      { rows: [{ suggested: 0, accepted: 0 }] },
      { rows: [{ ai_total: 0, ai_submitted: 0, non_ai_total: 5, non_ai_submitted: 1 }] },
      { rows: [{ errors: 0, calls: 0 }] },
    ];
    const result = await getAiTiles(mockDb);
    expect(result.acceptRate).toBeNull();
    expect(result.assistedSubmissionLift).toBeNull();
    expect(result.errorRate).toBeNull();
  });
});

// ── getReviewTiles ────────────────────────────────────────────────────────────

describe("getReviewTiles", () => {
  it("sources pending/approval/turnaround from submissions, not events", async () => {
    executeQueue = [
      { rows: [{ c: 5 }] },
      { rows: [{ approved: 8, decided: 10 }] },
      { rows: [{ median_hours: 36.5 }] },
      { rows: [{ tenant_slug: "tudelft", c: 2 }] },
    ];
    const result = await getReviewTiles(mockDb);
    expect(result).toEqual({
      submissionsPending: 5,
      approvalRate30d: 0.8,
      medianTurnaroundHours: 36.5,
      advisorWauByTenant: [{ tenantSlug: "tudelft", count: 2 }],
    });
  });

  it("returns null approval rate when nothing was decided in the window", async () => {
    executeQueue = [
      { rows: [{ c: 0 }] },
      { rows: [{ approved: 0, decided: 0 }] },
      { rows: [{ median_hours: null }] },
      { rows: [] },
    ];
    const result = await getReviewTiles(mockDb);
    expect(result.approvalRate30d).toBeNull();
    expect(result.medianTurnaroundHours).toBeNull();
    expect(result.advisorWauByTenant).toEqual([]);
  });
});

// ── getRetentionTiles ─────────────────────────────────────────────────────────

describe("getRetentionTiles", () => {
  it("computes D1/D7/D30 retention against each metric's own eligible cohort", async () => {
    executeQueue = [
      {
        rows: [
          {
            d1_cohort: 100,
            d1_returned: 40,
            d7_cohort: 80,
            d7_returned: 20,
            d30_cohort: 50,
            d30_returned: 5,
          },
        ],
      },
      { rows: [{ c: 3 }] },
    ];
    const result = await getRetentionTiles(mockDb);
    expect(result).toEqual({
      d1Retention: 0.4,
      d7Retention: 0.25,
      d30Retention: 0.1,
      healthyStudentCohortSize: 3,
    });
  });

  it("returns null retention when no cohort is old enough yet", async () => {
    executeQueue = [
      { rows: [{ d1_cohort: 0, d1_returned: 0, d7_cohort: 0, d7_returned: 0, d30_cohort: 0, d30_returned: 0 }] },
      { rows: [{ c: 0 }] },
    ];
    const result = await getRetentionTiles(mockDb);
    expect(result.d1Retention).toBeNull();
    expect(result.d7Retention).toBeNull();
    expect(result.d30Retention).toBeNull();
    expect(result.healthyStudentCohortSize).toBe(0);
  });
});

// ── getQualityTiles ───────────────────────────────────────────────────────────

describe("getQualityTiles", () => {
  it("returns the API error count, not a rate", async () => {
    executeQueue = [{ rows: [{ c: 9 }] }];
    const result = await getQualityTiles(mockDb);
    expect(result).toEqual({ apiErrors7d: 9 });
  });

  it("defaults to 0 with no rows", async () => {
    executeQueue = [{ rows: [] }];
    const result = await getQualityTiles(mockDb);
    expect(result).toEqual({ apiErrors7d: 0 });
  });
});

// ── Funnels ───────────────────────────────────────────────────────────────────

describe("getFunnelF1", () => {
  it("returns 7 steps with conversion-from-previous percentages", async () => {
    executeQueue = [{ rows: [{ step0: 100, step1: 50, step2: 40, step3: 30, step4: 10, step5: 8, step6: 4 }] }];
    const result = await getFunnelF1(mockDb);
    expect(result).toHaveLength(7);
    expect(result[0]).toEqual({ step: "session_started", count: 100, conversionFromPrevPct: null });
    expect(result[1]).toEqual({ step: "auth_sign_up", count: 50, conversionFromPrevPct: 0.5 });
    expect(result[6]).toEqual({ step: "returned_d7", count: 4, conversionFromPrevPct: 0.5 });
  });

  it("handles an all-zero funnel without dividing by zero", async () => {
    executeQueue = [{ rows: [{ step0: 0, step1: 0, step2: 0, step3: 0, step4: 0, step5: 0, step6: 0 }] }];
    const result = await getFunnelF1(mockDb);
    expect(result[1].conversionFromPrevPct).toBeNull();
  });
});

describe("getFunnelF2", () => {
  it("returns the 4-step activation funnel", async () => {
    executeQueue = [{ rows: [{ step0: 50, step1: 45, step2: 30, step3: 25 }] }];
    const result = await getFunnelF2(mockDb);
    expect(result.map((s) => s.step)).toEqual([
      "track_selected",
      "profile_completed",
      "planner_opened",
      "course_added",
    ]);
    expect(result[3]).toEqual({ step: "course_added", count: 25, conversionFromPrevPct: 25 / 30 });
  });
});

describe("getFunnelF3", () => {
  it("returns the 3-step AI value funnel", async () => {
    executeQueue = [{ rows: [{ step0: 20, step1: 8, step2: 5 }] }];
    const result = await getFunnelF3(mockDb);
    expect(result.map((s) => s.step)).toEqual(["ai_suggested", "ai_accepted", "plan_submitted"]);
    expect(result[1].conversionFromPrevPct).toBe(0.4);
  });
});

describe("getFunnelF4", () => {
  it("returns the 4-step advisor funnel", async () => {
    executeQueue = [{ rows: [{ step0: 6, step1: 6, step2: 5, step3: 5 }] }];
    const result = await getFunnelF4(mockDb);
    expect(result.map((s) => s.step)).toEqual([
      "admin_logged_in",
      "admin_submission_opened",
      "admin_plan_viewed",
      "plan_reviewed",
    ]);
    expect(result[2]).toEqual({ step: "admin_plan_viewed", count: 5, conversionFromPrevPct: 5 / 6 });
  });

  it("handles an empty result row (no rows returned) as all-zero", async () => {
    executeQueue = [{ rows: [] }];
    const result = await getFunnelF4(mockDb);
    expect(result.every((s) => s.count === 0)).toBe(true);
  });
});
