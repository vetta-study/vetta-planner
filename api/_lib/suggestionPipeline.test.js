import { beforeEach, describe, expect, it, vi } from "vitest";
import { persistSuggestion, stampPlacementQuarters } from "./suggestionPipeline.js";

const calls = [];
const mockLogSuggestion = vi.fn();
const mockGetCourseAcceptanceRates = vi.fn();
const mockPutCached = vi.fn();
const mockLogAiCallEvent = vi.fn();
vi.mock("./affinity.js", () => ({
  logSuggestion: (...a) => mockLogSuggestion(...a),
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
}));
vi.mock("./aiResponseCache.js", () => ({ putCached: (...a) => mockPutCached(...a) }));
vi.mock("./aiRequestGuard.js", () => ({ logAiCallEvent: (...a) => mockLogAiCallEvent(...a) }));

// stampPlacementQuarters is a thin wrapper around suggestionVerifier.js's
// assignPlacementQuarters — these tests pin its own value-add: normalizing
// each assigned item down to {code,reason[,q][,provenance]}, since
// assignPlacementQuarters itself is already covered directly in
// suggestionVerifier.test.js. Fixtures mirror that file's course()/entry()
// helpers and the FLEX1/GHOST404 cases so behavior stays pinned identically.

function course(code, ec, quarters, extra) {
  return { code, name: code, ec, quarters, span: 1, type: "elective", category: null, prereqs: [], ...extra };
}
function entry(course_, assignedQ, displayType) {
  return { course: course_, assignedQ, displayType };
}

const TUD_RULES = { minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12, quarterLabel: "Q" };

describe("stampPlacementQuarters", () => {
  it("honors a caller-supplied assignedQ instead of computing a placement", () => {
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = stampPlacementQuarters({
      plan: [],
      adds: [{ code: "FLEX1", reason: "explicit", assignedQ: 3 }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [flexCourse],
    });
    expect(result).toEqual([{ code: "FLEX1", reason: "explicit", q: 3 }]);
  });

  it("picks a light (higher-headroom) quarter over the course's first-offered quarter", () => {
    // Q1 loaded to 18 EC (headroom 1 of 19), Q3 empty (headroom 19) — a course
    // offered in [1,3] should land in Q3, not default to quarters[0]=1.
    const plan = [entry(course("FILL1", 18, [1]), 1, "elective")];
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = stampPlacementQuarters({
      plan,
      adds: [{ code: "FLEX1", reason: "fits your interests" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [course("AE1", 6, [1], { type: "core" }), flexCourse],
    });
    expect(result).toEqual([{ code: "FLEX1", reason: "fits your interests", q: 3 }]);
  });

  it("returns q:null for a code that doesn't resolve against allCourses, without throwing, and omits q from the shape", () => {
    const result = stampPlacementQuarters({
      plan: [],
      adds: [{ code: "GHOST404", reason: "hallucinated" }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [],
    });
    expect(result).toEqual([{ code: "GHOST404", reason: "hallucinated" }]);
    expect(result[0]).not.toHaveProperty("q");
  });

  it("preserves a provenance field passed through on the add item, for both resolved and unresolved codes", () => {
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = stampPlacementQuarters({
      plan: [],
      adds: [
        { code: "FLEX1", reason: "explicit", assignedQ: 1, provenance: "ai" },
        { code: "GHOST404", reason: "hallucinated", provenance: "auto" },
      ],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [flexCourse],
    });
    expect(result).toEqual([
      { code: "FLEX1", reason: "explicit", q: 1, provenance: "ai" },
      { code: "GHOST404", reason: "hallucinated", provenance: "auto" },
    ]);
  });

  it("omits provenance entirely when the add item didn't carry one (never invented)", () => {
    const flexCourse = course("FLEX1", 5, [1, 3]);
    const result = stampPlacementQuarters({
      plan: [],
      adds: [{ code: "FLEX1", reason: "explicit", assignedQ: 1 }],
      removes: [],
      rulesConfig: TUD_RULES,
      allCourses: [flexCourse],
    });
    expect(result[0]).not.toHaveProperty("provenance");
  });
});

describe("persistSuggestion", () => {
  beforeEach(() => {
    calls.length = 0;
    mockLogSuggestion.mockReset().mockImplementation(() => {
      calls.push("log");
      return Promise.resolve();
    });
    mockGetCourseAcceptanceRates.mockReset().mockImplementation(() => {
      calls.push("stats");
      return Promise.resolve({ A1: { acceptanceRate: 50 } });
    });
    mockPutCached.mockReset().mockImplementation(() => {
      calls.push("cache");
      return Promise.resolve();
    });
    mockLogAiCallEvent.mockReset().mockImplementation(() => {
      calls.push("aiCall");
      return Promise.resolve();
    });
  });

  const base = () => ({
    tenantId: 7,
    user: { id: "u1" },
    suggestedCodes: ["A1"],
    logBatch: true,
    trackCode: "T",
    profileCode: undefined,
    keywords: ["k"],
    cacheKey: "key",
    shouldCache: true,
    cacheBody: () => ({ body: 1 }),
    aiCallEvent: () => ({ mode: "x" }),
  });

  it("runs log -> stats -> cache -> ai_call in order and returns the stats", async () => {
    const result = await persistSuggestion(base());
    expect(calls).toEqual(["log", "stats", "cache", "aiCall"]);
    expect(mockLogSuggestion).toHaveBeenCalledWith({
      tenantId: 7,
      userId: "u1",
      trackCode: "T",
      profileCode: null,
      keywords: ["k"],
      suggestedCodes: ["A1"],
    });
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(7, ["A1"]);
    expect(mockPutCached).toHaveBeenCalledWith("key", 7, { body: 1 });
    expect(mockLogAiCallEvent).toHaveBeenCalledWith({ mode: "x" });
    expect(result).toEqual({ courseStats: { A1: { acceptanceRate: 50 } } });
  });

  it("uses a caller-supplied getCourseStats instead of querying", async () => {
    const result = await persistSuggestion({ ...base(), getCourseStats: () => ({ A1: "cached" }) });
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
    expect(result.courseStats).toEqual({ A1: "cached" });
  });

  it("skips logging and stats without a tenant, codes, or logBatch", async () => {
    for (const override of [{ tenantId: null }, { suggestedCodes: [] }, { logBatch: false }]) {
      const result = await persistSuggestion({ ...base(), ...override });
      expect(result.courseStats).toBeNull();
    }
    expect(mockLogSuggestion).not.toHaveBeenCalled();
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(3);
  });

  it("never builds or writes a cache body when it should not cache", async () => {
    const cacheBody = vi.fn();
    await persistSuggestion({ ...base(), shouldCache: false, cacheBody });
    await persistSuggestion({ ...base(), cacheKey: null, cacheBody });
    expect(cacheBody).not.toHaveBeenCalled();
    expect(mockPutCached).not.toHaveBeenCalled();
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(2);
  });

  it("returns null stats when the acceptance-rate query fails", async () => {
    mockGetCourseAcceptanceRates.mockImplementation(() => Promise.reject(new Error("db down")));
    const result = await persistSuggestion(base());
    expect(result.courseStats).toBeNull();
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
  });
});
