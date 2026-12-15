// Gap 4 (2026-09-10): /api/chat suggest mode used to render at offset 0 for
// everyone — it called assembleContext with no `offset` at all, so a spring
// student asking here would have been briefed in autumn columns. Harmless only
// because nothing under src/ posts to this route; this file pins the fix so it
// stays closed if a client is ever pointed at it.
//
// resolveOwnerOffset itself is NOT re-tested here — api/_lib/hydratePlan.intake.test.js
// owns its logic. What this file proves is the THREADING: that buildChatPrompt
// asks for the offset at all, and that the answer reaches assembleContext, the
// suggest cache key, and the value handed on to the verifier.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockResolveOwnerOffset = vi.fn();
vi.mock("./hydratePlan.js", () => ({
  resolveOwnerOffset: (...a) => mockResolveOwnerOffset(...a),
}));

// The tenant row buildChatPrompt reads for its feature flags. Shaped as the
// drizzle select chain it actually calls, so the code under test is unmodified.
const mockTenantRow = { featureFlags: {}, rulesConfig: {} };
vi.mock("../../db/client.js", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([mockTenantRow]),
        }),
      }),
    }),
  }),
  schema: { tenants: { id: "id", featureFlags: "feature_flags", rulesConfig: "rules_config" } },
}));

vi.mock("drizzle-orm", () => ({
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
}));

const mockAssembleContext = vi.fn(() => ({ rulesConfig: {}, availableElectives: [], plan: [] }));
vi.mock("./assembleContext.js", () => ({
  assembleContext: (...a) => mockAssembleContext(...a),
  buildSuggestionPrompt: () => ({ system: "sys", message: "msg", electivesPool: [], fullCatalogue: [] }),
  PROMPT_VERSION: "p1",
}));

const mockCheapSuggestCacheKey = vi.fn(() => "key");
vi.mock("./aiResponseCache.js", () => ({
  cheapSuggestCacheKey: (...a) => mockCheapSuggestCacheKey(...a),
  getCached: () => Promise.resolve(null),
  putCached: () => Promise.resolve(),
}));

vi.mock("./tenantCatalogueCache.js", () => ({
  resolveTenantCourses: (courses) => Promise.resolve(courses || []),
}));

vi.mock("./dismissedCourses.js", () => ({
  getDismissedCourseCodes: () => Promise.resolve([]),
}));

vi.mock("./keywords.js", () => ({ extractKeywords: () => [] }));

vi.mock("./aiProvider.js", async () => {
  const actual = await vi.importActual("./aiProvider.js");
  return {
    ...actual,
    GEMINI_MODELS: { suggest: "m", coach: "m", planCheck: "m" },
    GEMINI_TEMPERATURES: { suggest: 0.2, coach: 0.7, planCheck: 0.2 },
  };
});

import { buildChatPrompt } from "./chatHandler.js";

// The shape buildChatPrompt sniffs as a suggestion request (see
// extractUserContext) — without both markers it routes to planCheck and never
// reaches the assembleContext branch this file is about.
const SUGGEST_MESSAGE = "Interests: cfd\nAvailable electives: AE1\nJSON only";

function makeReq(body = {}) {
  return { body: { mode: "suggest", plan: [], rulesConfig: {}, allCourses: [], ...body } };
}

function run(extra = {}) {
  return buildChatPrompt({
    req: makeReq(),
    messages: [{ role: "user", content: SUGGEST_MESSAGE }],
    rawMaxTokens: undefined,
    tenantId: 7,
    user: { id: "user_1" },
    locale: "en",
    ...extra,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveOwnerOffset.mockResolvedValue(0);
  mockAssembleContext.mockResolvedValue({ rulesConfig: {}, availableElectives: [], plan: [] });
});

describe("/api/chat suggest mode resolves the caller's own intake", () => {
  it("asks for the offset with the resolved tenant and the CALLER's user id", async () => {
    await run();
    expect(mockResolveOwnerOffset).toHaveBeenCalledTimes(1);
    const [, tenant, ownerUserId] = mockResolveOwnerOffset.mock.calls[0];
    expect(tenant.id).toBe(7);
    expect(ownerUserId).toBe("user_1");
  });

  it("passes the resolved offset to assembleContext", async () => {
    mockResolveOwnerOffset.mockResolvedValue(2);
    await run();
    expect(mockAssembleContext).toHaveBeenCalledTimes(1);
    expect(mockAssembleContext.mock.calls[0][0].offset).toBe(2);
  });

  it("includes the offset in the suggest cache key, so two intakes cannot share a row", async () => {
    mockResolveOwnerOffset.mockResolvedValue(2);
    await run();
    expect(mockCheapSuggestCacheKey).toHaveBeenCalled();
    expect(mockCheapSuggestCacheKey.mock.calls[0][0].offset).toBe(2);
  });

  it("returns the offset so the route can hand it to the verifier", async () => {
    mockResolveOwnerOffset.mockResolvedValue(2);
    const result = await run();
    expect(result.offset).toBe(2);
  });

  it("stays at 0 for an autumn caller — byte-identical to the pre-fix behaviour", async () => {
    mockResolveOwnerOffset.mockResolvedValue(0);
    const result = await run();
    expect(mockAssembleContext.mock.calls[0][0].offset).toBe(0);
    expect(result.offset).toBe(0);
  });

  // Same fail-closed posture as the multiSemester flag read this shares a
  // try/catch with: a lookup that throws must leave today's arithmetic in
  // place, never a guess.
  it("falls back to 0 when the offset lookup throws", async () => {
    mockResolveOwnerOffset.mockRejectedValue(new Error("neon exploded"));
    const result = await run();
    expect(result.offset).toBe(0);
  });
});
