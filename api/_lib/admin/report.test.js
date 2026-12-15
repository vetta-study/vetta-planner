import { beforeEach, describe, expect, it, vi } from "vitest";

// adminStats.js pulls db/client.js (and a DB URL) at import; stub what report.js uses.
const mockAggregateEvents = vi.fn();
vi.mock("../adminStats.js", () => ({
  DASHBOARD_RANGES: { 30: 30, 90: 90, all: null },
  aggregateEvents: (...a) => mockAggregateEvents(...a),
}));
const mockTurnaround = vi.fn();
vi.mock("../coordinatorStats.js", () => ({
  getReviewTurnaround: (...a) => mockTurnaround(...a),
  computeCohortStats: () => {
    throw new Error("the report must never call computeCohortStats (its rows carry emails)");
  },
}));

import { floorCohortCodes, floorTurnaround, getReportExtras, handleReport } from "./report.js";

function flatSql(q) {
  if (q == null) return "";
  if (typeof q !== "object") return `⟨${q}⟩`;
  if (Array.isArray(q.queryChunks)) return q.queryChunks.map(flatSql).join("");
  if (Array.isArray(q.value)) return q.value.join("");
  if ("value" in q) return `⟨${q.value}⟩`;
  return "";
}

let codeRows;
const mockDb = {
  execute: vi.fn(async (q) => {
    const text = flatSql(q);
    if (text.includes("pseudonymous_cohort_codes")) {
      if (codeRows instanceof Error) throw codeRows;
      return { rows: codeRows };
    }
    return { rows: [] };
  }),
};

const code = (o) => ({
  label: o.label ?? "IDE autumn 2026",
  max_uses: o.max ?? 300,
  starts_on: "2026-09-01",
  closed: false,
  joined: o.joined,
  with_plan: o.withPlan ?? 0,
  active: o.active ?? 0,
});

beforeEach(() => {
  mockDb.execute.mockClear();
  mockAggregateEvents.mockReset();
  mockTurnaround.mockReset();
  codeRows = [];
  mockAggregateEvents.mockImplementation(async (_db, _tid, opts) => ({
    groupBy: opts.groupBy,
    rows: [{ group: "course_added", count: 120 }],
  }));
  mockTurnaround.mockResolvedValue({
    avgHours: 20.5,
    totalReviewed: 8,
    studentsReviewed: 6,
    oldestPendingHours: 30,
    pendingStudents: 5,
  });
});

describe("floorCohortCodes", () => {
  it("withholds every figure of a code with 1-4 students", () => {
    const out = floorCohortCodes([code({ joined: 3, withPlan: 2, active: 1 })]);
    expect(out.codes[0]).toEqual(
      expect.objectContaining({ joined: null, withPlan: null, active: null, suppressed: true })
    );
  });
  it("withholds a cell when it or its complement is 1-4 students", () => {
    const out = floorCohortCodes([code({ joined: 12, withPlan: 9, active: 12 })]);
    // 12 - 9 = 3 students without a plan: both halves withheld.
    expect(out.codes[0].withPlan).toBeNull();
    expect(out.codes[0].active).toBe(12);
    expect(out.codes[0].joined).toBe(12);
  });
  it("keeps zero as zero (an unused code is not a small group)", () => {
    const out = floorCohortCodes([code({ joined: 0 })]);
    expect(out.codes[0]).toEqual(expect.objectContaining({ joined: 0, withPlan: 0, active: 0 }));
    expect(out.codes[0].suppressed).toBeUndefined();
  });
  it("hides the total when it would reveal a suppressed code by subtraction", () => {
    const out = floorCohortCodes([code({ label: "A", joined: 20, withPlan: 20 }), code({ label: "B", joined: 3 })]);
    expect(out.codes[0].joined).toBe(20);
    expect(out.total.joined).toBeNull();
  });
  it("shows the total when nothing is hidden", () => {
    const out = floorCohortCodes([
      code({ label: "A", joined: 20, withPlan: 10, active: 15 }),
      code({ label: "B", joined: 6, withPlan: 6, active: 6 }),
    ]);
    expect(out.total).toEqual({ joined: 26, withPlan: 16, active: 21 });
  });
  it("returns no rows for a tenant without codes", () => {
    expect(floorCohortCodes([])).toEqual({ codes: [], total: null });
  });
});

describe("floorTurnaround", () => {
  it("drops the average when fewer than 5 students were reviewed", () => {
    const out = floorTurnaround({
      avgHours: 3,
      totalReviewed: 2,
      studentsReviewed: 2,
      oldestPendingHours: 4,
      pendingStudents: 2,
    });
    expect(out).toEqual(
      expect.objectContaining({ avgHours: null, studentsReviewed: null, pendingStudents: null, suppressed: true })
    );
    expect(out).not.toHaveProperty("totalReviewed");
  });
  it("keeps figures for 5 or more students", () => {
    const out = floorTurnaround({
      avgHours: 20.5,
      totalReviewed: 8,
      studentsReviewed: 6,
      oldestPendingHours: 30,
      pendingStudents: 5,
    });
    expect(out).toEqual({ avgHours: 20.5, studentsReviewed: 6, oldestPendingHours: 30, pendingStudents: 5 });
  });
  it("keeps zero pending as zero", () => {
    const out = floorTurnaround({
      avgHours: null,
      totalReviewed: 0,
      studentsReviewed: 0,
      oldestPendingHours: null,
      pendingStudents: 0,
    });
    expect(out.pendingStudents).toBe(0);
    expect(out.studentsReviewed).toBe(0);
  });
  it("withholds the oldest wait when 1-4 students are pending (a lone submission's age)", () => {
    const out = floorTurnaround({
      avgHours: 20,
      totalReviewed: 9,
      studentsReviewed: 9,
      oldestPendingHours: 1341,
      pendingStudents: 2,
    });
    expect(out.oldestPendingHours).toBeNull();
    expect(out.pendingStudents).toBeNull();
    expect(out.avgHours).toBe(20);
  });
  it("never serves an average with no students behind it", () => {
    const out = floorTurnaround({
      avgHours: 7,
      totalReviewed: 0,
      studentsReviewed: 0,
      oldestPendingHours: null,
      pendingStudents: 0,
    });
    expect(out.avgHours).toBeNull();
  });
});

describe("getReportExtras", () => {
  it("composes floored blocks, scoped to the tenant and the range", async () => {
    codeRows = [code({ joined: 8, withPlan: 8, active: 8 })];
    const out = await getReportExtras(mockDb, { id: 7, featureFlags: { hideSubmit: true } }, { rangeDays: 30 });
    expect(out.hideSubmit).toBe(true);
    expect(out.reviewTurnaround.avgHours).toBe(20.5);
    expect(out.activityByType).toEqual([{ type: "course_added", actions: 120 }]);
    expect(out.cohortCodes.codes[0].joined).toBe(8);
    expect(mockTurnaround).toHaveBeenCalledWith(mockDb, 7);
    for (const [, tid, opts] of mockAggregateEvents.mock.calls) {
      expect(tid).toBe(7);
      expect(Date.now() - new Date(opts.since).getTime()).toBeLessThan(31 * 86400000);
    }
    const codeSql = flatSql(mockDb.execute.mock.calls[0][0]);
    expect(codeSql).toContain("⟨7⟩");
    expect(codeSql).toContain("role = 'student'");
  });
  it("reads a full year of events for the all-time range", async () => {
    await getReportExtras(mockDb, { id: 7 }, { rangeDays: null });
    const since = new Date(mockAggregateEvents.mock.calls[0][2].since);
    expect(Date.now() - since.getTime()).toBeGreaterThan(364 * 86400000);
  });
  it("blanks one failing block, not the report", async () => {
    codeRows = new Error("relation does not exist");
    const out = await getReportExtras(mockDb, { id: 7 }, { rangeDays: 30 });
    expect(out.cohortCodes).toBeNull();
    expect(out.activityByType).toHaveLength(1);
  });
  it("never returns per-student or contact fields", async () => {
    codeRows = [code({ joined: 8, withPlan: 8, active: 8 })];
    const text = JSON.stringify(await getReportExtras(mockDb, { id: 7 }, { rangeDays: 30 }));
    expect(text).not.toMatch(/email|userId|user_id|name"/);
  });
});

describe("handleReport", () => {
  const res = () => {
    const r = { statusCode: 0, body: null };
    r.status = (c) => {
      r.statusCode = c;
      return r;
    };
    r.json = (b) => {
      r.body = b;
      return r;
    };
    return r;
  };
  it("rejects an unknown range", async () => {
    const r = res();
    await handleReport({ method: "GET", query: { range: "7" } }, r, { tenant: { id: 7 }, db: mockDb });
    expect(r.statusCode).toBe(400);
  });
  it("rejects non-GET", async () => {
    const r = res();
    await handleReport({ method: "POST", query: {} }, r, { tenant: { id: 7 }, db: mockDb });
    expect(r.statusCode).toBe(405);
  });
  it("returns the extras for a valid range", async () => {
    const r = res();
    await handleReport({ method: "GET", query: { range: "90" } }, r, { tenant: { id: 7 }, db: mockDb });
    expect(r.statusCode).toBe(200);
    expect(r.body.rangeDays).toBe(90);
  });
});
