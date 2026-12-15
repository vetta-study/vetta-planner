import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock the DB client before importing affinity.js ──────────────────────────
// affinity.js calls getDb() which requires DATABASE_URL. We mock the whole
// client module so tests can run without a live database.

const mockInsert = vi.fn().mockReturnValue({
  values: vi.fn().mockReturnValue({
    onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
  }),
});
const _mockSelect = vi.fn();
const mockDb = {
  insert: mockInsert,
  select: vi.fn().mockReturnValue({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue([]),
    }),
  }),
};

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    aiSuggestions: { tenantId: "tenant_id", userId: "user_id", createdAt: "created_at" },
    courseKeywordAffinity: {
      tenantId: "tenant_id",
      courseCode: "course_code",
      keyword: "keyword",
      planCount: "plan_count",
      suggestedCount: "suggested_count",
      acceptedCount: "accepted_count",
    },
  },
}));

// Also mock drizzle operators used in affinity.js
vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  gte: (a, b) => ({ gte: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

import { getTopCoursesForKeywords, logSuggestion, recordAcceptance, recordPlanAffinity } from "./affinity.js";

beforeEach(() => {
  vi.clearAllMocks();
  // Reset select mock chain
  mockDb.select.mockReturnValue({
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue([]),
    }),
  });
  // Reset insert mock chain
  mockInsert.mockReturnValue({
    values: vi.fn().mockReturnValue({
      onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
    }),
  });
});

describe("logSuggestion", () => {
  it("does nothing when tenantId is missing", async () => {
    await logSuggestion({ tenantId: null, suggestedCodes: ["AE4001"] });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("does nothing when suggestedCodes is empty", async () => {
    await logSuggestion({ tenantId: 1, suggestedCodes: [] });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("inserts a row when tenantId and codes are present", async () => {
    await logSuggestion({
      tenantId: 1,
      userId: "user-123",
      keywords: ["aerodynamics"],
      suggestedCodes: ["AE4001", "AE4002"],
    });
    expect(mockInsert).toHaveBeenCalledOnce();
  });

  it("does not throw on DB error — fire-and-forget", async () => {
    mockInsert.mockReturnValueOnce({
      values: vi.fn().mockRejectedValue(new Error("DB down")),
    });
    await expect(logSuggestion({ tenantId: 1, suggestedCodes: ["AE4001"] })).resolves.toBeUndefined();
  });
});

describe("recordPlanAffinity", () => {
  it("does nothing when keywords is empty", async () => {
    await recordPlanAffinity({ tenantId: 1, keywords: [], electiveCodes: ["AE4001"] });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("does nothing when electiveCodes is empty", async () => {
    await recordPlanAffinity({ tenantId: 1, keywords: ["aero"], electiveCodes: [] });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("upserts a row for each (keyword, course) combination", async () => {
    const valuesFn = vi.fn().mockReturnValue({
      onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
    });
    mockInsert.mockReturnValueOnce({ values: valuesFn });

    await recordPlanAffinity({
      tenantId: 1,
      keywords: ["aero", "composites"],
      electiveCodes: ["AE4001", "AE4002"],
    });

    expect(mockInsert).toHaveBeenCalledOnce();
    // 2 keywords × 2 courses = 4 rows
    const rows = valuesFn.mock.calls[0][0];
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ courseCode: "AE4001", keyword: "aero", planCount: 1 });
  });

  it("does not throw on DB error", async () => {
    mockInsert.mockReturnValueOnce({
      values: vi.fn().mockRejectedValue(new Error("timeout")),
    });
    await expect(
      recordPlanAffinity({ tenantId: 1, keywords: ["aero"], electiveCodes: ["AE4001"] })
    ).resolves.toBeUndefined();
  });

  // Regression: duplicate electiveCodes must not emit two rows with the same
  // (tenantId, courseCode, keyword) — Postgres ON CONFLICT DO UPDATE throws
  // "cannot affect row a second time" when a statement targets one row twice.
  it("dedupes duplicate electiveCodes to one row per (code, keyword)", async () => {
    const valuesFn = vi.fn().mockReturnValue({
      onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
    });
    mockInsert.mockReturnValueOnce({ values: valuesFn });

    await recordPlanAffinity({
      tenantId: 1,
      keywords: ["aero"],
      electiveCodes: ["AE4001", "AE4001", "AE4002"],
    });

    const rows = valuesFn.mock.calls[0][0];
    // 2 distinct codes × 1 keyword = 2 rows (not 3)
    expect(rows).toHaveLength(2);
    const keys = rows.map((r) => `${r.courseCode}|${r.keyword}`);
    expect(new Set(keys).size).toBe(rows.length);
  });
});

describe("recordAcceptance", () => {
  it("does nothing when userId is missing", async () => {
    await recordAcceptance({ tenantId: 1, userId: null, electiveCodes: ["AE4001"] });
    expect(mockInsert).not.toHaveBeenCalled();
  });

  // Regression: a course suggested across multiple recent batches (or a keyword
  // repeated within a batch) must collapse to a single insert row per
  // (code, keyword) with summed counts — otherwise ON CONFLICT DO UPDATE throws
  // "cannot affect row a second time".
  it("collapses duplicate suggested (code, keyword) pairs into one summed row", async () => {
    // Two recent batches both suggest AE4001 under keyword "aero".
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([
          { suggestedCodes: ["AE4001"], keywords: ["aero"] },
          { suggestedCodes: ["AE4001"], keywords: ["aero"] },
        ]),
      }),
    });
    const valuesFn = vi.fn().mockReturnValue({
      onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
    });
    mockInsert.mockReturnValueOnce({ values: valuesFn });

    await recordAcceptance({
      tenantId: 1,
      userId: "user-1",
      keywords: ["aero"],
      electiveCodes: ["AE4001"], // course ended up in the plan → accepted
    });

    const rows = valuesFn.mock.calls[0][0];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      courseCode: "AE4001",
      keyword: "aero",
      suggestedCount: 2,
      acceptedCount: 2,
    });
  });

  it("does not throw on DB error", async () => {
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockRejectedValue(new Error("connection reset")),
      }),
    });
    await expect(
      recordAcceptance({ tenantId: 1, userId: "user-1", keywords: ["aero"], electiveCodes: ["AE4001"] })
    ).resolves.toBeUndefined();
  });
});

describe("getTopCoursesForKeywords", () => {
  it("returns empty array when no keywords given", async () => {
    const result = await getTopCoursesForKeywords(1, []);
    expect(result).toEqual([]);
  });

  it("returns empty array when DB returns no rows", async () => {
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
      }),
    });
    const result = await getTopCoursesForKeywords(1, ["aerodynamics"]);
    expect(result).toEqual([]);
  });

  it("aggregates and ranks by score (planCount + 2×acceptedCount)", async () => {
    // Two rows for the same course code, different keywords
    const dbRows = [
      { courseCode: "AE4001", keyword: "aero", planCount: 5, acceptedCount: 3, suggestedCount: 4 },
      { courseCode: "AE4001", keyword: "composites", planCount: 2, acceptedCount: 1, suggestedCount: 2 },
      { courseCode: "AE4002", keyword: "aero", planCount: 10, acceptedCount: 0, suggestedCount: 5 },
    ];
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(dbRows),
      }),
    });

    const result = await getTopCoursesForKeywords(1, ["aero", "composites"], 10);

    // AE4001: planCount=7, acceptedCount=4 → score=7+8=15
    // AE4002: planCount=10, acceptedCount=0 → score=10
    expect(result[0].courseCode).toBe("AE4001");
    expect(result[0].score).toBe(15);
    expect(result[1].courseCode).toBe("AE4002");
    expect(result[1].score).toBe(10);
  });

  it("collects matched keywords per course", async () => {
    const dbRows = [
      { courseCode: "AE4001", keyword: "aero", planCount: 3, acceptedCount: 1, suggestedCount: 2 },
      { courseCode: "AE4001", keyword: "structures", planCount: 2, acceptedCount: 0, suggestedCount: 1 },
    ];
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(dbRows),
      }),
    });

    const result = await getTopCoursesForKeywords(1, ["aero", "structures"]);
    expect(result[0].matchedKeywords).toContain("aero");
    expect(result[0].matchedKeywords).toContain("structures");
  });

  it("respects the limit parameter", async () => {
    const dbRows = Array.from({ length: 20 }, (_, i) => ({
      courseCode: `AE${4000 + i}`,
      keyword: "aero",
      planCount: 20 - i,
      acceptedCount: 0,
      suggestedCount: 0,
    }));
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(dbRows),
      }),
    });

    const result = await getTopCoursesForKeywords(1, ["aero"], 5);
    expect(result).toHaveLength(5);
  });

  it("returns empty array on DB error — never throws", async () => {
    mockDb.select.mockReturnValueOnce({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockRejectedValue(new Error("connection refused")),
      }),
    });
    const result = await getTopCoursesForKeywords(1, ["aero"]);
    expect(result).toEqual([]);
  });
});
