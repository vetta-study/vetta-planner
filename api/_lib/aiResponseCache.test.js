import { beforeEach, describe, expect, it, vi } from "vitest";

// aiResponseCache.js drives every AI-suggestion cache read/write in both
// api/agent.js and api/chat.js. drizzle's sql tag is mocked to capture what's
// passed to db.execute (same pattern as ownerStats.test.js/pitfalls.test.js);
// getDb is mocked per tenant.test.js's pattern since aiResponseCache.js calls
// it directly (no db param threaded through).
let executeQueue = [];
const mockExecute = vi.fn(() => Promise.resolve(executeQueue.shift()));
const mockDb = { execute: mockExecute };
let getDbImpl = () => mockDb;

vi.mock("../../db/client.js", () => ({
  getDb: (...a) => getDbImpl(...a),
}));

vi.mock("drizzle-orm", () => ({
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

const { cacheKey, cheapSuggestCacheKey, getCached, putCached } = await import("./aiResponseCache.js");

beforeEach(() => {
  vi.clearAllMocks();
  executeQueue = [];
  getDbImpl = () => mockDb;
});

describe("cacheKey", () => {
  it("is deterministic — same input produces the same hash", () => {
    const parts = { tenantId: "t1", model: "gemini", message: "hi" };
    expect(cacheKey(parts)).toBe(cacheKey({ tenantId: "t1", model: "gemini", message: "hi" }));
  });

  it("changes when any input differs", () => {
    expect(cacheKey({ a: 1 })).not.toBe(cacheKey({ a: 2 }));
  });

  it("returns a 64-char hex sha256 digest", () => {
    expect(cacheKey({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("cheapSuggestCacheKey", () => {
  const base = {
    tenantId: "tud",
    model: "gemini-flash",
    temperature: 0.2,
    mode: "suggest",
    plan: [
      { course: { code: "AE1" }, quarter: 1 },
      { course: { code: "AE2" }, quarter: 2 },
    ],
    rulesConfig: { minTotalEC: 60 },
    allCourses: [{ code: "AE1" }, { code: "AE2" }, { code: "AE3" }],
    intent: { track: "ASM" },
    dismissedCodes: ["AE9", "AE8"],
    completedCredits: [{ code: "DONE1", ec: 5, category: "elective" }],
    completedCodes: new Set(["DONE1"]),
    locale: "en",
    v: "v11",
  };

  it("separates two students who differ only in intake offset", () => {
    // agentHandler.js:517 has always passed `offset` here with a comment
    // saying it is part of the key, but the destructure never named it and
    // there is no rest parameter, so it was silently dropped. Two students in
    // one tenant with the same track, profile, plan and intent but different
    // start terms shared a cache row, and whoever asked first decided what the
    // other one saw.
    //
    // SUGGEST_CACHE_VERSION cannot substitute for this: it separates
    // deployments, not two students who are concurrent.
    const autumn = { ...base, route: "agent", offset: 0 };
    const spring = { ...base, route: "agent", offset: 2 };
    expect(cheapSuggestCacheKey(autumn)).not.toBe(cheapSuggestCacheKey(spring));
  });

  it("treats an omitted offset as 0, so flag-off tenants keep one stable key", () => {
    const omitted = { ...base, route: "agent" };
    const zero = { ...base, route: "agent", offset: 0 };
    expect(cheapSuggestCacheKey(omitted)).toBe(cheapSuggestCacheKey(zero));
  });

  it("separates the agent and chat routes even when every other input matches", () => {
    // The two handlers build materially different prompts from these same
    // inputs; today they only avoid collision because their version strings
    // differ, which a routine version bump would undo.
    const agent = { ...base, route: "agent" };
    const chat = { ...base, route: "chat" };
    expect(cheapSuggestCacheKey(agent)).not.toBe(cheapSuggestCacheKey(chat));
  });

  it("changes when prompt-relevant course metadata changes", () => {
    const original = { ...base, allCourses: [{ code: "AE1", name: "Old", desc: "old", tags: ["cfd"] }] };
    const renamed = { ...original, allCourses: [{ code: "AE1", name: "New", desc: "old", tags: ["cfd"] }] };
    const retagged = { ...original, allCourses: [{ code: "AE1", name: "Old", desc: "new", tags: ["ml"] }] };

    expect(cheapSuggestCacheKey(original)).not.toBe(cheapSuggestCacheKey(renamed));
    expect(cheapSuggestCacheKey(original)).not.toBe(cheapSuggestCacheKey(retagged));
  });

  it("is stable under plan array reordering", () => {
    const reordered = { ...base, plan: [...base.plan].reverse() };
    expect(cheapSuggestCacheKey(base)).toBe(cheapSuggestCacheKey(reordered));
  });

  it("is stable under allCourses array reordering", () => {
    const reordered = { ...base, allCourses: [...base.allCourses].reverse() };
    expect(cheapSuggestCacheKey(base)).toBe(cheapSuggestCacheKey(reordered));
  });

  it("changes when authoritative course facts change without a code change", () => {
    const changed = {
      ...base,
      allCourses: base.allCourses.map((course) => (course.code === "AE1" ? { ...course, ec: 10 } : course)),
    };
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey(changed));
  });

  it("is stable under dismissedCodes array reordering (and de-dupes)", () => {
    const reordered = { ...base, dismissedCodes: ["AE8", "AE9", "AE9"] };
    expect(cheapSuggestCacheKey(base)).toBe(cheapSuggestCacheKey(reordered));
  });

  it("plan entries reduce to code:quarter form — insensitive to extra keys / key order on each entry", () => {
    const reshaped = {
      ...base,
      plan: [
        { quarter: 2, course: { name: "AE2", code: "AE2" }, displayType: "elective" },
        { course: { code: "AE1" }, quarter: 1, extra: "ignored" },
      ],
    };
    expect(cheapSuggestCacheKey(base)).toBe(cheapSuggestCacheKey(reshaped));
  });

  it("changes when model differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, model: "gemini-pro" }));
  });

  it("changes when temperature differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, temperature: 0.9 }));
  });

  it("changes when mode differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, mode: "chat" }));
  });

  it("changes when locale differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, locale: "de" }));
  });

  it("defaults an omitted locale to 'en' — same key as an explicit locale:'en'", () => {
    const { locale, ...withoutLocale } = base;
    expect(cheapSuggestCacheKey(withoutLocale)).toBe(cheapSuggestCacheKey(base));
  });

  it("changes when v (cache version) differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, v: "v12" }));
  });

  it("changes when authoritative completed progress differs", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(
      cheapSuggestCacheKey({ ...base, completedCredits: [], completedCodes: new Set() })
    );
  });

  it("is stable under completed progress reordering", () => {
    const withMoreProgress = {
      ...base,
      completedCredits: [
        { code: "DONE1", ec: 5, category: "elective" },
        { code: "DONE2", ec: 3, category: "ppd" },
      ],
      completedCodes: new Set(["DONE1", "DONE2"]),
    };
    const reordered = {
      ...withMoreProgress,
      completedCredits: [...withMoreProgress.completedCredits].reverse(),
      completedCodes: new Set(["DONE2", "DONE1"]),
    };
    expect(cheapSuggestCacheKey(withMoreProgress)).toBe(cheapSuggestCacheKey(reordered));
  });

  // ── Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2) ──
  it("changes when periodCount differs — an empty n=4 and n=8 plan render different prompts", () => {
    expect(cheapSuggestCacheKey(base)).not.toBe(cheapSuggestCacheKey({ ...base, periodCount: 8 }));
  });

  it("defaults an omitted periodCount to 4 — same key as an explicit periodCount:4", () => {
    expect(cheapSuggestCacheKey(base)).toBe(cheapSuggestCacheKey({ ...base, periodCount: 4 }));
  });

  it("changes when splitCourseCodes differs — a thesis split changes the per-entry span the prompt sees", () => {
    expect(cheapSuggestCacheKey({ ...base, periodCount: 8, splitCourseCodes: [] })).not.toBe(
      cheapSuggestCacheKey({ ...base, periodCount: 8, splitCourseCodes: ["AE1"] })
    );
  });

  it("is stable under splitCourseCodes array reordering (and de-dupes)", () => {
    const withSplits = { ...base, periodCount: 8, splitCourseCodes: ["AE1", "AE2"] };
    const reordered = { ...base, periodCount: 8, splitCourseCodes: ["AE2", "AE2", "AE1"] };
    expect(cheapSuggestCacheKey(withSplits)).toBe(cheapSuggestCacheKey(reordered));
  });
});

describe("getCached", () => {
  it("returns the cached response on a hit", async () => {
    executeQueue = [{ rows: [{ response: { courses: [] } }] }];
    const result = await getCached("some-key", "tenant1");
    expect(result).toEqual({ courses: [] });
    expect(mockExecute.mock.calls[0][0].values).toContain("tenant1");
  });

  it("returns null when no row matches (miss, or the row aged out of the TTL window)", async () => {
    executeQueue = [{ rows: [] }];
    const result = await getCached("some-key", "tenant1");
    expect(result).toBeNull();
  });

  it("returns null when the DB throws, instead of propagating", async () => {
    getDbImpl = () => {
      throw new Error("connection refused");
    };
    const result = await getCached("some-key", "tenant1");
    expect(result).toBeNull();
  });

  it("returns null when db.execute rejects, instead of propagating", async () => {
    mockExecute.mockImplementationOnce(() => Promise.reject(new Error("query failed")));
    const result = await getCached("some-key", "tenant1");
    expect(result).toBeNull();
  });

  it("fails closed without a tenant scope", async () => {
    expect(await getCached("some-key", null)).toBeNull();
    expect(mockExecute).not.toHaveBeenCalled();
  });
});

describe("putCached", () => {
  it("does not throw when getDb throws", () => {
    getDbImpl = () => {
      throw new Error("connection refused");
    };
    expect(() => putCached("key", "tenant1", { courses: [] })).not.toThrow();
  });

  it("does not throw when db.execute rejects (insert failure swallowed)", async () => {
    mockExecute.mockImplementationOnce(() => Promise.reject(new Error("insert failed")));
    expect(() => putCached("key", "tenant1", { courses: [] })).not.toThrow();
    // let the swallowed rejection's .catch() microtask settle before the test ends
    await Promise.resolve();
    await Promise.resolve();
  });

  it("issues an insert via db.execute when the DB is reachable", () => {
    putCached("key", "tenant1", { courses: [] });
    expect(mockExecute).toHaveBeenCalled();
  });
});
