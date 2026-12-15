import { beforeEach, describe, expect, it, vi } from "vitest";

// computeCoordinatorStats backs the PUBLIC /coordinator/:slug page, so the
// k=5 privacy floor is the thing worth pinning here: groups under it must be
// omitted, and the SQL itself must carry the HAVING so they never leave the db.

vi.mock("drizzle-orm", () => ({
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

let executeQueue = [];
const mockDb = { execute: vi.fn(() => Promise.resolve(executeQueue.shift() ?? { rows: [] })) };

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

import { computeCoordinatorStats } from "./coordinatorStats.js";

beforeEach(() => {
  vi.clearAllMocks();
  // Order mirrors the Promise.all: tracks, avgEc, topElectives, funnel, wau, newVsReturning.
  executeQueue = [
    {
      rows: [
        { track_code: "ASM", count: "6" },
        { track_code: "FPP", count: "4" },
        { track_code: null, count: "5" },
      ],
    },
    { rows: [{ avg: "87.44" }] },
    {
      rows: [
        { course_code: "E1", count: "9" },
        { course_code: "E2", count: "4" },
      ],
    },
    { rows: [{ total: 4, completed: 1 }] },
    { rows: [] },
    { rows: [{ new_count: 1, returning_count: 2 }] },
  ];
});

describe("computeCoordinatorStats privacy floor (k=5)", () => {
  it("omits track and elective groups below 5 students, keeping the response shape", async () => {
    const stats = await computeCoordinatorStats(mockDb, 7);
    expect(stats.trackDistribution).toEqual([
      { trackCode: "ASM", count: 6 },
      { trackCode: null, count: 5 },
    ]);
    expect(stats.topElectives).toEqual([{ courseCode: "E1", count: 9 }]);
    expect(stats.avgEc).toBe(87.4);
    expect(stats.completionRate).toBe(25);
  });

  it("counts tracks per student over current_plans with the floor in SQL", async () => {
    await computeCoordinatorStats(mockDb, 7);
    const [tracks, , electives] = mockDb.execute.mock.calls.map(([frag]) => flatten(frag));
    expect(tracks.text).toContain("WITH current_plans AS (");
    expect(tracks.text).toContain("m.role = 'student'");
    expect(tracks.text).toContain("HAVING count(DISTINCT cp.user_id) >= ?");
    expect(tracks.text).toMatch(/GROUP BY 1 /);
    expect(tracks.params).toEqual([7, 5]);
    expect(electives.text).toContain("HAVING count(DISTINCT p.user_id) >= ?");
    expect(electives.params).toEqual([7, 5]);
  });
});

describe("computeCoordinatorStats timestamps", () => {
  it("sends wauTrend weeks as UTC ISO, not the naive db.execute string", async () => {
    executeQueue[4] = { rows: [{ week: "2026-10-05 00:00:00", count: "7" }] };
    const stats = await computeCoordinatorStats(mockDb, 7);
    expect(stats.wauTrend).toEqual([{ week: "2026-10-05T00:00:00.000Z", wau: 7 }]);
  });
});
