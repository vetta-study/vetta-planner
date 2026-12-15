import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock every module api/agent.js imports ────────────────────────────────────
// agent.js is thin orchestration glue over already-unit-tested building blocks
// (aiRequestGuard, assembleContext, agentLoop, agentTools — each has its own
// test file). These tests verify the orchestration itself: status codes,
// which functions get called with what, and the response shape — not the
// logic inside those building blocks.

const mockHandleCorsAndMethod = vi.fn();
const mockGetOrCreateUser = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  handleCorsAndMethod: (...a) => mockHandleCorsAndMethod(...a),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
}));

const mockCheckAiRateLimit = vi.fn();
const mockResolveTenantId = vi.fn();
const mockComputeAiRemaining = vi.fn();
const mockLogAiCallEvent = vi.fn();
const mockLogCacheHitEvent = vi.fn();
const mockLogGuardRejection = vi.fn();
const mockGuardTenantBudget = vi.fn();
const mockLogRateLimitedEvent = vi.fn();
vi.mock("./_lib/aiRequestGuard.js", () => ({
  checkAiRateLimit: (...a) => mockCheckAiRateLimit(...a),
  resolveTenantId: (...a) => mockResolveTenantId(...a),
  computeAiRemaining: (...a) => mockComputeAiRemaining(...a),
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
  logCacheHitEvent: (...a) => mockLogCacheHitEvent(...a),
  logGuardRejection: (...a) => mockLogGuardRejection(...a),
  logRateLimitedEvent: (...a) => mockLogRateLimitedEvent(...a),
  guardTenantBudget: (...a) => mockGuardTenantBudget(...a),
  // Real implementation (pure, no deps) — agent.js's MAX_MESSAGE_TOKENS guard
  // calls this for real.
  estimateTokens: (text) => Math.ceil(String(text ?? "").length / 4),
}));

const mockGetSuggestCached = vi.fn();
const mockPutSuggestCached = vi.fn();
const mockSuggestCacheKey = vi.fn();
const mockCheapSuggestCacheKey = vi.fn(() => "test-cache-key");
vi.mock("./_lib/aiResponseCache.js", () => ({
  getCached: (...a) => mockGetSuggestCached(...a),
  putCached: (...a) => mockPutSuggestCached(...a),
  cacheKey: (...a) => mockSuggestCacheKey(...a),
  cheapSuggestCacheKey: (...a) => mockCheapSuggestCacheKey(...a),
}));

vi.mock("./_lib/dismissedCourses.js", () => ({
  getDismissedCourseCodes: vi.fn(() => Promise.resolve([])),
}));

const mockAssembleContext = vi.fn();
const mockContextToPromptBlocks = vi.fn();
const mockBuildSuggestionPrelude = vi.fn();
const mockBuildAgentTaskMessage = vi.fn();
// W2-5/H8 — return "" by default (not another mock fn) so string
// concatenation in agent.js's system-prompt construction (`... + buildFewShotBlock(...)`)
// doesn't need every pre-existing test to also stub these.
const mockBuildFewShotBlock = vi.fn(() => "");
const mockBuildCoachPersona = vi.fn(() => "");
vi.mock("./_lib/assembleContext.js", async () => ({
  // Kept REAL (pure, no DB): the suggest prompt's system block and user turn
  // must derive their EC band from the same computation, so stubbing it would
  // defeat the point. Same for the light-period narrowing search_courses
  // inherits via agentCtx.
  ...(await vi.importActual("./_lib/assembleContext.js").then((m) => ({
    computeCourseAllowance: m.computeCourseAllowance,
    computeLightQuarters: m.computeLightQuarters,
    computeSuggestionEcTarget: m.computeSuggestionEcTarget,
    buildAgentCandidateBlock: m.buildAgentCandidateBlock,
    buildStructureRulesBlock: m.buildStructureRulesBlock,
  }))),
  assembleContext: (...a) => mockAssembleContext(...a),
  contextToPromptBlocks: (...a) => mockContextToPromptBlocks(...a),
  buildSuggestionPrelude: (...a) => mockBuildSuggestionPrelude(...a),
  buildAgentTaskMessage: (...a) => mockBuildAgentTaskMessage(...a),
  buildFewShotBlock: (...a) => mockBuildFewShotBlock(...a),
  buildCoachPersona: (...a) => mockBuildCoachPersona(...a),
  // W3-2/H4 — used to build the interest-ranked repair top-up pool; no test
  // asserts on its output, so a plain passthrough stub is enough to satisfy
  // the import (see the aiRequestGuard-mock trap documented in CLAUDE.md —
  // a new export from a manually-mocked file breaks every test in the file
  // until it's added here).
  buildRetrievalQueryText: () => "",
  PROMPT_VERSION: "p1",
}));

const mockPickTools = vi.fn();
vi.mock("./_lib/agentTools.js", () => ({
  pickTools: (...a) => mockPickTools(...a),
  SUGGESTION_TOOL_NAMES: ["compute_constraints"],
  COACH_TOOL_NAMES: ["compute_constraints", "validate_plan"],
}));

const mockRunAgent = vi.fn();
vi.mock("./_lib/agentLoop.js", async () => {
  const actual = await vi.importActual("./_lib/agentLoop.js");
  return {
    ...actual,
    runAgent: (...a) => mockRunAgent(...a),
  };
});

const mockLogSuggestion = vi.fn();
const mockGetCourseAcceptanceRates = vi.fn();
vi.mock("./_lib/affinity.js", () => ({
  logSuggestion: (...a) => mockLogSuggestion(...a),
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
}));

const mockHydratePlanForAgent = vi.fn();
const mockHydrateLivePlanForAgent = vi.fn();
vi.mock("./_lib/hydratePlan.js", () => ({
  hydratePlanForAgent: (...a) => mockHydratePlanForAgent(...a),
  hydrateLivePlanForAgent: (...a) => mockHydrateLivePlanForAgent(...a),
}));

// suggestionVerifier is its own unit-tested building block (suggestionVerifier.test.js)
// — mocked here so these orchestration tests aren't coupled to its internal rules
// logic. Default: verification always passes, so pre-existing tests (which don't
// pass a real allCourses catalogue) keep behaving exactly as before this feature.
const mockVerifySuggestions = vi.fn();
const mockRepairSuggestions = vi.fn();
vi.mock("./_lib/suggestionVerifier.js", async () => {
  const actual = await vi.importActual("./_lib/suggestionVerifier.js");
  return {
    ...actual,
    verifySuggestions: (...a) => mockVerifySuggestions(...a),
    repairSuggestions: (...a) => mockRepairSuggestions(...a),
  };
});

// CATALOGUE-TRUST-HARDENING — the DB-backed authoritative code set. Default
// (beforeEach) resolves null = "no authority available", which skips the
// final filter, so every pre-existing test keeps behaving exactly as before.
// filterAddsToAuthoritative stays real (pure).
const mockGetAuthoritativeCodeSet = vi.fn();
vi.mock("./_lib/authoritativeCourseCodes.js", async () => {
  const actual = await vi.importActual("./_lib/authoritativeCourseCodes.js");
  return {
    ...actual,
    getAuthoritativeCodeSet: (...a) => mockGetAuthoritativeCodeSet(...a),
  };
});

// aiProvider is mocked only for callModelGuarded (the corrective retry call) —
// GEMINI_MODELS stays real so model-id assertions below are unaffected.
const mockCallModelGuarded = vi.fn();
vi.mock("./_lib/aiProvider.js", async () => {
  const actual = await vi.importActual("./_lib/aiProvider.js");
  return { ...actual, callModelGuarded: (...a) => mockCallModelGuarded(...a) };
});

vi.mock("./_lib/sentry.js", () => ({
  captureServerError: vi.fn().mockResolvedValue(undefined),
}));

import handler from "./agent.js";

function makeRes() {
  const res = { statusCode: null, body: null, headersSent: false, written: [], ended: false };
  res.status = vi.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body) => {
    res.body = body;
    return res;
  });
  res.writeHead = vi.fn((code) => {
    res.statusCode = code;
    res.headersSent = true;
    return res;
  });
  res.write = vi.fn((chunk) => {
    res.written.push(chunk);
    return true;
  });
  res.end = vi.fn(() => {
    res.ended = true;
    return res;
  });
  return res;
}

// SSE frames are written as `data: <json>\n\n` — parse them back into the
// objects the client-side reader (src/App.jsx) would have received.
function parseSseEvents(res) {
  return res.written.map((chunk) => JSON.parse(chunk.replace(/^data: /, "").trim()));
}

function makeReq(body) {
  return { body, headers: {}, socket: {} };
}

beforeEach(() => {
  // resetAllMocks (not clearAllMocks) so a mockImplementation set by one test
  // (e.g. the headersSent-fallback test below, which makes logAiCallEvent
  // throw) doesn't leak into the next test.
  vi.resetAllMocks();
  mockHandleCorsAndMethod.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue({ id: "u1", clerkId: "clerk_u1" });
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2 });
  mockGuardTenantBudget.mockResolvedValue(null);
  mockResolveTenantId.mockResolvedValue(1);
  mockHydrateLivePlanForAgent.mockImplementation(async ({ req, plan, intent }) => ({
    ok: true,
    tenantId: 1,
    plan,
    rulesConfig: req.body?.rulesConfig || {},
    allCourses: req.body?.allCourses || [],
    intent,
    completedCredits: [],
    completedCodes: new Set(),
  }));
  mockGetSuggestCached.mockResolvedValue(null);
  mockSuggestCacheKey.mockReturnValue("test-cache-key");
  mockAssembleContext.mockResolvedValue({ intent: { trackCode: "ASM", profileCode: "MM", keywords: ["cfd"] } });
  mockContextToPromptBlocks.mockReturnValue("SYSTEM PROMPT");
  mockBuildSuggestionPrelude.mockReturnValue("PRELUDE\n");
  mockBuildAgentTaskMessage.mockReturnValue("TASK MESSAGE");
  mockPickTools.mockReturnValue({ tools: [], toolImpls: {} });
  mockRunAgent.mockResolvedValue({
    ok: true,
    status: 200,
    data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}]}', usage: null },
    hops: 0,
  });
  mockLogSuggestion.mockReturnValue(Promise.resolve());
  mockGetCourseAcceptanceRates.mockResolvedValue({});
  mockComputeAiRemaining.mockReturnValue(5);
  mockVerifySuggestions.mockReturnValue({
    ok: true,
    // The real verifySuggestions defines ok = suggestionOk && planComplete, so
    // an ok:true verification always carries both. Spelled out here because the
    // suggest-cache gate keys off suggestionOk (a servable suggestion), not ok
    // (a servable suggestion AND a finished plan).
    suggestionOk: true,
    planComplete: true,
    findings: [],
    unknownCodes: [],
    invalidRemovals: [],
    band: { sum: 0, min: null, max: null },
  });
  mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: [], toppedUp: [] });
  mockGetAuthoritativeCodeSet.mockResolvedValue(null);
  mockCallModelGuarded.mockResolvedValue({
    ok: false,
    status: 500,
    stopReason: "error",
    text: "",
    usage: null,
  });
});

describe("POST /api/agent", () => {
  it("returns 400 for an invalid mode", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "bogus", message: "hi" }), res);
    expect(res.statusCode).toBe(400);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  // Register OPEN-32: the guard's in-flight slot must be freed on every path,
  // and before the response on the paths that matter (a release queued after
  // res.end can be lost when the instance freezes).
  describe("in-flight AI slot release", () => {
    function trackOrder(res) {
      const order = [];
      const release = vi.fn(async () => order.push("release"));
      mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2, release });
      res.json.mockImplementation((body) => {
        order.push("respond");
        res.body = body;
        return res;
      });
      return { order, release };
    }

    it("releases on an early 400", async () => {
      const res = makeRes();
      const { release } = trackOrder(res);
      await handler(makeReq({ mode: "bogus", message: "hi" }), res);
      expect(res.statusCode).toBe(400);
      expect(release).toHaveBeenCalled();
    });

    it.each([
      ["a parse 400", () => {}, { mode: "bogus", message: "hi" }],
      [
        "an unresolved tenant",
        () => mockHydrateLivePlanForAgent.mockResolvedValueOnce({ ok: false, status: 404, error: "Unknown tenant" }),
        { mode: "suggest", message: "hi", plan: [] },
      ],
      [
        "a tenant budget block",
        () =>
          mockGuardTenantBudget.mockResolvedValueOnce({ status: 429, error: "budget", reason: "tenant_token_budget" }),
        { mode: "coach", message: "hi", plan: [] },
      ],
    ])("releases BEFORE responding on %s", async (_label, arrange, body) => {
      const res = makeRes();
      const { order } = trackOrder(res);
      arrange();
      await handler(makeReq(body), res);
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(order.slice(0, 2)).toEqual(["release", "respond"]);
      expect(mockRunAgent).not.toHaveBeenCalled();
    });

    it("releases after the ai_call row is logged and before responding", async () => {
      const res = makeRes();
      const { order } = trackOrder(res);
      mockLogAiCallEvent.mockImplementation(async () => order.push("ai_call"));
      await handler(
        makeReq({
          mode: "suggest",
          message: "Suggest something",
          plan: [],
          rulesConfig: {},
          allCourses: [],
          intent: {},
        }),
        res
      );
      expect(res.statusCode).toBe(200);
      expect(order.slice(0, 3)).toEqual(["ai_call", "release", "respond"]);
    });

    it("releases before serving a cache hit", async () => {
      mockGetSuggestCached.mockResolvedValue({ reasoning: "cached", courses: [{ code: "AE9", reason: "z" }] });
      const res = makeRes();
      const { order } = trackOrder(res);
      await handler(makeReq({ mode: "suggest", message: "hi" }), res);
      expect(order.slice(0, 2)).toEqual(["release", "respond"]);
    });
  });

  it("returns 400 when message is missing for coach mode (message IS the coaching instruction)", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "coach" }), res);
    expect(res.statusCode).toBe(400);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  // Suggest mode's message is now just an optional free-text refine request
  // (see api/_lib/assembleContext.js's buildSuggestionPrelude/buildAgentTaskMessage) —
  // the actual model-facing task message is always server-built, so an absent
  // message is valid and means "no specific request, just suggest".
  it("allows a missing message for suggest mode", async () => {
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: '{"reasoning":"","courses":[]}' }, hops: 1 });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(res.statusCode).toBe(200);
    expect(mockRunAgent).toHaveBeenCalled();
  });

  it("W2-5/H8: includes the tool-aware few-shot block for suggest mode, without a coach persona block", async () => {
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: '{"reasoning":"","courses":[]}' }, hops: 1 });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(res.statusCode).toBe(200);
    expect(mockBuildFewShotBlock).toHaveBeenCalledWith("AE", { toolAware: true });
    expect(mockBuildCoachPersona).not.toHaveBeenCalled();
  });

  it("W2-5/H8: includes both the coach persona block and the tool-aware few-shot block for coach mode", async () => {
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: '{"reasoning":"","courses":[]}' }, hops: 1 });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(res.statusCode).toBe(200);
    expect(mockBuildCoachPersona).toHaveBeenCalled();
    expect(mockBuildFewShotBlock).toHaveBeenCalledWith("AE", { toolAware: true });
  });

  it("returns 401 for a signed-out caller before any rate-limit or model work", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi" }), res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "Sign-in required" });
    expect(mockCheckAiRateLimit).not.toHaveBeenCalled();
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("short-circuits with the rate-limit guard's status/error when blocked", async () => {
    mockCheckAiRateLimit.mockResolvedValue({ ok: false, status: 429, error: "Rate limit: 50 AI calls/hour" });
    const res = makeRes();
    const req = makeReq({ mode: "suggest", message: "hi" });
    await handler(req, res);
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: "Rate limit: 50 AI calls/hour" });
    expect(mockRunAgent).not.toHaveBeenCalled();
    expect(mockLogGuardRejection).toHaveBeenCalledWith(
      req,
      { id: "u1", clerkId: "clerk_u1" },
      { ok: false, status: 429, error: "Rate limit: 50 AI calls/hour" },
      "suggest"
    );
  });

  it("logs a rate-limited event and returns the guard's status/error when the tenant budget is blocked", async () => {
    mockGuardTenantBudget.mockResolvedValue({
      status: 429,
      error: "Tenant AI budget exhausted",
      reason: "tenant_token_budget",
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan" }), res);
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: "Tenant AI budget exhausted" });
    expect(mockLogRateLimitedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 1, reason: "tenant_token_budget", mode: "agent:coach" })
    );
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("logs a cache-hit event and serves the cached response without calling the agent", async () => {
    mockGetSuggestCached.mockResolvedValue({ reasoning: "cached", courses: [{ code: "AE9", reason: "z" }] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi" }), res);
    expect(res.statusCode).toBe(200);
    expect(mockRunAgent).not.toHaveBeenCalled();
    expect(mockLogCacheHitEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 1, mode: "agent:suggest" }));
  });

  it("happy path: returns reasoning/courses/_aiRemaining and logs exactly one ai_call event", async () => {
    const res = makeRes();
    await handler(
      makeReq({ mode: "suggest", message: "Suggest something", plan: [], rulesConfig: {}, allCourses: [], intent: {} }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.reasoning).toBe("r");
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "x", provenance: "ai" }]);
    expect(res.body._aiRemaining).toBe(5);
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(expect.objectContaining({ mode: "agent:suggest", tenantId: 1 }));
    // C4 — observability logging: quality signal must actually be logged,
    // not just computed and discarded.
    expect(mockLogAiCallEvent.mock.calls[0][0].extra).toEqual(
      expect.objectContaining({
        verifyStatus: "ok",
        repaired: false,
        droppedCount: 0,
        promptVersion: "p1",
        durationMs: expect.any(Number),
      })
    );
    expect(res.body.promptVersion).toBe("p1");
  });

  it("returns an empty remove array when the model's response has none", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi" }), res);
    expect(res.body.remove).toEqual([]);
  });

  it("passes through the model's remove suggestions (overloaded-quarter fix)", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        text: '{"reasoning":"Q1 is overloaded","courses":[],"remove":[{"code":"AE2","reason":"lightest elective in Q1"}]}',
        usage: null,
      },
      hops: 1,
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.remove).toEqual([{ code: "AE2", reason: "lightest elective in Q1" }]);
    expect(res.body.courses).toEqual([]);
  });

  it("logs the suggestion batch and fetches acceptance stats when courses were suggested", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi" }), res);
    expect(mockLogSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 1, suggestedCodes: ["AE1"], trackCode: "ASM", profileCode: "MM" })
    );
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
  });

  it("propagates the agent's failure status without crashing", async () => {
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: { error: "upstream down" }, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan" }), res);
    expect(res.statusCode).toBe(503);
    // The status propagates, the upstream's own message does not: the client
    // gets a fixed, student-readable string, never the internal result object.
    expect(res.body).toEqual({ error: "The AI request failed. Please try again.", stopReason: undefined });
    // Still logs the (failed) call for analytics — same as chat.js.
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
  });

  it("selects the coach toolset and sonnet-tier model for mode=coach", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan" }), res);
    expect(mockPickTools).toHaveBeenCalledWith(["compute_constraints", "validate_plan"]);
    expect(mockRunAgent).toHaveBeenCalledWith(expect.objectContaining({ model: "gemini-3.6-flash", maxHops: 4 }));
    expect(res.statusCode).toBe(200);
  });

  it("C2: passes the suggestion responseFormat to runAgent (reaches only agentLoop's forced-final call, never a tool-hop)", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(mockRunAgent).toHaveBeenCalledWith(expect.objectContaining({ responseFormat: { type: "json_object" } }));
  });
});

describe("POST /api/agent — response shape snapshot (must stay stable)", () => {
  it("returns exactly {reasoning, courses, remove, _aiRemaining, _courseStats, _hops, _offset, promptVersion, verification} (non-stream suggest)", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      [
        "_aiRemaining",
        "_courseQuality",
        "_courseStats",
        "_hops",
        "_offset",
        "courses",
        "move",
        "promptVersion",
        "reasoning",
        "remove",
        "verification",
      ].sort()
    );
    expect(Object.keys(res.body.verification).sort()).toEqual(["adjustedRemovals", "droppedCodes", "repaired"].sort());
  });

  it("streams a terminal result frame carrying the same keys as the non-stream body", async () => {
    const res = makeRes();
    await handler(
      makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [], stream: true }),
      res
    );
    const events = parseSseEvents(res);
    const result = events.find((e) => e.type === "result");
    expect(Object.keys(result).sort()).toEqual(
      [
        "_aiRemaining",
        "_courseQuality",
        "_courseStats",
        "_hops",
        "_offset",
        "courses",
        "move",
        "promptVersion",
        "reasoning",
        "remove",
        "type",
        "verification",
      ].sort()
    );
  });
});

describe("POST /api/agent (mode B — planId hydration)", () => {
  it("hydrates plan/rulesConfig/allCourses/intent from hydratePlanForAgent instead of the body", async () => {
    mockHydratePlanForAgent.mockResolvedValue({
      ok: true,
      tenantId: 7,
      plan: [{ course: { code: "AE1" }, assignedQ: 1 }],
      rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
      allCourses: [{ code: "AE1" }],
      intent: { trackCode: "ASM", profileCode: "MM" },
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "review this saved plan", planId: "plan-123" }), res);

    expect(mockHydratePlanForAgent).toHaveBeenCalledWith(expect.objectContaining({ planId: "plan-123" }));
    // Body-supplied plan/rulesConfig/allCourses are ignored once planId hydration succeeds.
    expect(mockResolveTenantId).not.toHaveBeenCalled();
    expect(mockAssembleContext).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 7,
        plan: [{ course: { code: "AE1" }, assignedQ: 1 }],
        rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
        allCourses: [{ code: "AE1" }],
        intent: { trackCode: "ASM", profileCode: "MM" },
      })
    );
    expect(res.statusCode).toBe(200);
  });

  it("propagates hydratePlanForAgent's error status without calling the agent (tenant/owner isolation)", async () => {
    mockHydratePlanForAgent.mockResolvedValue({ ok: false, status: 404, error: "Plan not found" });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "hi", planId: "someone-elses-plan" }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "Plan not found" });
    expect(mockRunAgent).not.toHaveBeenCalled();
    expect(mockAssembleContext).not.toHaveBeenCalled();
  });

  it("ignores a blank/whitespace planId and falls back to Mode A", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", planId: "   " }), res);
    expect(mockHydratePlanForAgent).not.toHaveBeenCalled();
    expect(mockHydrateLivePlanForAgent).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });
});

describe("POST /api/agent (stream:true — Phase 3 SSE)", () => {
  it("opens an SSE stream, forwards onToolStep as tool frames, and ends with a result frame", async () => {
    mockRunAgent.mockImplementation(async ({ onToolStep }) => {
      onToolStep({ name: "validate_plan", status: "running" });
      onToolStep({ name: "validate_plan", status: "done" });
      return {
        ok: true,
        status: 200,
        data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}]}', usage: null },
        hops: 1,
      };
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan", stream: true }), res);

    expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({ "Content-Type": "text/event-stream" }));
    const events = parseSseEvents(res);
    // Coach mode now runs the same verify_plan guardrail as suggest ("Ask AI to
    // fix this" — see verificationMeta), so a clean pass still emits a
    // verify_plan frame (status "ok") ahead of the final result frame.
    expect(events).toEqual([
      { type: "tool", name: "validate_plan", status: "running" },
      { type: "tool", name: "validate_plan", status: "done" },
      { type: "tool", name: "verify_plan", status: "ok" },
      expect.objectContaining({
        type: "result",
        reasoning: "r",
        courses: [{ code: "AE1", reason: "x", provenance: "ai" }],
        verification: { repaired: false, droppedCodes: [], adjustedRemovals: [] },
      }),
    ]);
    expect(res.ended).toBe(true);
    expect(res.json).not.toHaveBeenCalled();
  });

  it("ends the stream with an error frame instead of a JSON body when the agent run fails", async () => {
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: { error: "upstream down" }, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", stream: true }), res);

    expect(res.writeHead).toHaveBeenCalled();
    const events = parseSseEvents(res);
    expect(events).toEqual([{ type: "error", error: "The AI request failed. Please try again." }]);
    expect(res.ended).toBe(true);
    expect(res.json).not.toHaveBeenCalled();
  });

  it("falls back to a terminal error frame (not res.json) when a crash happens after headers are sent", async () => {
    mockLogAiCallEvent.mockImplementation(() => {
      throw new Error("log failed");
    });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", stream: true }), res);

    expect(res.headersSent).toBe(true);
    const events = parseSseEvents(res);
    // Suggest mode now always emits a verify_plan tool frame ahead of the
    // final answer (even on a clean pass) before the log-event crash below aborts it.
    expect(events).toEqual([
      { type: "tool", name: "verify_plan", status: "ok" },
      { type: "error", error: "Internal server error" },
    ]);
    expect(res.ended).toBe(true);
    expect(res.json).not.toHaveBeenCalled();
  });

  it("does not open an SSE stream for non-streaming requests (regression guard)", async () => {
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi" }), res);
    expect(res.writeHead).not.toHaveBeenCalled();
    expect(res.write).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });
});

describe("POST /api/agent (suggest mode — verification/repair)", () => {
  const OK_VERIFICATION = {
    ok: true,
    suggestionOk: true,
    planComplete: true,
    findings: [],
    newBlockingFindings: [],
    unknownCodes: [],
    invalidRemovals: [],
    band: { sum: 0, min: null, max: null },
  };
  const failedVerification = (unknownCodes) => ({
    ok: false,
    suggestionOk: false,
    planComplete: false,
    findings: [],
    newBlockingFindings: [],
    unknownCodes,
    invalidRemovals: [],
    band: { sum: 0, min: null, max: null },
  });
  // The (empty) repaired set is itself valid (suggestionOk true — nothing to
  // be invalid about), but the plan remains incomplete for a reason that
  // predates this call (a pre-existing total_ec_low here) — distinct from
  // failedVerification, whose suggestionOk:false makes it a genuine defect.
  const incompletePlanVerification = () => ({
    ok: false,
    suggestionOk: true,
    planComplete: false,
    findings: [{ type: "total_ec_low" }],
    newBlockingFindings: [],
    unknownCodes: [],
    invalidRemovals: [],
    band: { sum: 12, min: 60, max: 65 },
  });

  it("stamps a rules-recommended placement quarter (q) onto each returned course when it resolves against allCourses", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValue(OK_VERIFICATION);
    const res = makeRes();
    await handler(
      makeReq({
        mode: "suggest",
        message: "hi",
        plan: [],
        rulesConfig: {},
        allCourses: [{ code: "AE1", name: "AE1", ec: 5, quarters: [1, 3], span: 1, type: "elective" }],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "x", q: expect.any(Number), provenance: "ai" }]);
  });

  it("omits q for a course that doesn't resolve against allCourses (e.g. empty catalogue in a test/degraded call)", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValue(OK_VERIFICATION);
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "x", provenance: "ai" }]);
  });

  it("scales max_tokens up past the mode floor for a large EC deficit, and an explicit client cap still wins", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValue(OK_VERIFICATION);
    const res = makeRes();
    await handler(
      makeReq({
        mode: "suggest",
        message: "hi",
        plan: [], // deficit = full 120 EC against a TUM-shaped minimum
        rulesConfig: { minTotalEC: 120, maxTotalEC: 120 },
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    // MODE_CONFIG.suggest.maxTokens is 1024 — a 120 EC deficit must push past it.
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.max_tokens).toBeGreaterThan(1024);

    // An explicit, lower client-requested cap still wins over the dynamic value.
    mockRunAgent.mockClear();
    const res2 = makeRes();
    await handler(
      makeReq({
        mode: "suggest",
        message: "hi",
        plan: [],
        rulesConfig: { minTotalEC: 120, maxTotalEC: 120 },
        allCourses: [],
        max_tokens: 200,
      }),
      res2
    );
    expect(mockRunAgent.mock.calls[0][0].max_tokens).toBe(200);
  });

  it("corrective retry recovers from a failed first-pass verification: one extra model call, verification.repaired false, cache written", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["BOGUS"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE1","reason":"y"}],"remove":[]}',
      usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      // W2-5/H8 — the corrective retry only ever produces a final JSON
      // answer, so it uses MODE_CONFIG.suggest.finalTemperature (0.2), not
      // a general tool-hop temperature.
      expect.objectContaining({ tools: [], responseFormat: { type: "json_object" }, temperature: 0.2 })
    );
    expect(mockRepairSuggestions).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "y", provenance: "ai" }]);
    expect(res.body.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [], degraded: false });
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
    expect(mockPutSuggestCached).toHaveBeenCalledWith(
      "test-cache-key",
      1,
      expect.objectContaining({ courses: [{ code: "AE1", reason: "y", provenance: "ai" }] })
    );
  });

  it("W3-1/H6: an empty/unverified corrective response does NOT overwrite the original adds — repair operates on the ORIGINAL suggestion", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([])) // original fails (e.g. EC band)
      .mockReturnValueOnce(failedVerification([])) // corrective's own (empty) verification also fails
      .mockReturnValueOnce(OK_VERIFICATION); // re-verify after repair
    // Corrective retry returns a parseable but entirely empty suggestion —
    // the bug this guards against: the old code adopted this unconditionally
    // the moment `correctiveResult.ok` was true, nuking the valid "AE1" add.
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE1", reason: "x" }], removes: [], dropped: [] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    // repairSuggestions must have been called with the ORIGINAL "AE1" add,
    // never the corrective retry's empty set.
    expect(mockRepairSuggestions).toHaveBeenCalledWith(
      expect.objectContaining({ adds: [{ code: "AE1", reason: "x", provenance: "ai" }] })
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.verification.degraded).toBe(false); // the original DID have content
  });

  it("W3-1/H6: serves the deterministic picks (flagged degraded) when BOTH model attempts are empty but repair found something", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"","courses":[],"remove":[]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([])) // original (empty) fails, e.g. under the EC minimum
      .mockReturnValueOnce(failedVerification([])) // corrective's (also empty) verification fails too
      .mockReturnValueOnce(OK_VERIFICATION); // re-verify after the deterministic repair tops up
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE9", reason: "topped up" }], removes: [], dropped: [] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    // The deterministic repair produced a usable, labeled pick. Blanking it and
    // returning 422 would leave the student with nothing despite having a valid
    // suggestion in hand; the honest move is to serve it and say it's a default
    // pick. `degraded` is the caption, not a reason to withhold the result.
    expect(res.statusCode).toBe(200);
    expect(res.body.courses.map((c) => c.code)).toEqual(["AE9"]);
    expect(res.body.verification.degraded).toBe(true);
    // Structural WHY: the model contributed nothing on either attempt — the
    // client must not have to infer this from empty reasoning text.
    expect(res.body.verification.degradedReason).toBe("no_model_output");
  });

  // no_model_output outranks repair_incomplete, so this defective fallback is
  // still served as a 200. Its repairDefects summary is ai_call telemetry: it
  // must not reach the response body or the suggest cache.
  it("keeps repairDefects out of the 200 body and the cache, and on the ai_call event", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"","courses":[],"remove":[]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(failedVerification(["GHOST"])); // the fallback repair is defective too
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE9", reason: "topped up" }], removes: [], dropped: [] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.verification.degradedReason).toBe("no_model_output");
    expect(JSON.stringify(res.body)).not.toContain("repairDefects");
    for (const [, , cached] of mockPutSuggestCached.mock.calls) {
      expect(JSON.stringify(cached)).not.toContain("repairDefects");
    }
    expect(mockLogAiCallEvent.mock.calls[0][0].extra.repairDefects).toEqual(
      expect.objectContaining({ unknownCount: 1 })
    );
  });

  // Coach mode's deliverable is the advice itself: reasoning with no course
  // changes is a normal answer, not a failure. Gating the 422 on `degraded`
  // alone turned every such answer into "The AI could not produce a fully
  // verified repair."
  it("serves coach advice that carries reasoning but no course changes", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        text: '{"reasoning":"Your Q3 is overloaded — move one course to Q4.","courses":[],"remove":[]}',
        usage: null,
      },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: [] });
    const res = makeRes();
    await handler(
      makeReq({ mode: "coach", message: "how is my plan?", plan: [], rulesConfig: {}, allCourses: [] }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.reasoning).toMatch(/Q3 is overloaded/);
    expect(res.body.error).toBeUndefined();
  });

  // The honest-failure path survives: nothing to show at all still 422s.
  it("fails closed when the model, the retry, AND the repair all come back empty", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"","courses":[],"remove":[]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(failedVerification([]))
      .mockReturnValueOnce(failedVerification([]));
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: [] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(res.statusCode).toBe(422);
    expect(res.body.error).toMatch(/fully verified repair/i);
  });

  it("falls back to deterministic repair when the corrective retry also fails verification: response still 200, verification.repaired true, cache written with repaired data", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS2"]))
      .mockReturnValueOnce(OK_VERIFICATION); // re-verify after repair
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS2","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: [{ code: "AE1", reason: "topped up" }],
      removes: [],
      dropped: ["BOGUS2"],
      toppedUp: ["AE1"],
    });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    expect(mockRepairSuggestions).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "topped up" }]);
    expect(res.body.verification).toEqual({
      repaired: true,
      droppedCodes: ["BOGUS2"],
      adjustedRemovals: [],
      degraded: false,
    });
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
    expect(mockPutSuggestCached).toHaveBeenCalledWith(
      "test-cache-key",
      1,
      expect.objectContaining({ courses: [{ code: "AE1", reason: "topped up" }] })
    );
  });

  it("sets verification.degraded true when the model DID contribute content but the deterministic repair's re-verify still fails (no eligible course exists anywhere) — mirrors api/chat.js", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // original fails
      .mockReturnValueOnce(failedVerification(["BOGUS2"])) // corrective's own also fails
      .mockReturnValueOnce(failedVerification([])); // re-verify after repair STILL fails
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS2","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: [{ code: "AE1", reason: "best effort" }],
      removes: [],
      dropped: ["BOGUS2"],
      toppedUp: ["AE1"],
    });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(res.statusCode).toBe(422);
    // Best-effort repair result is still returned — never a 500 — but flagged.
    expect(res.body.error).toMatch(/fully verified repair/i);
    expect(res.body.verification).toEqual({
      repaired: true,
      droppedCodes: ["BOGUS2"],
      adjustedRemovals: [],
      degraded: true,
      // Structural WHY: the model DID contribute — the degradation is the
      // deterministic repair failing its own re-verify, not empty model output.
      degradedReason: "repair_incomplete",
    });
  });

  // Root-cause regression for the 2026-08-07/2026-09-07 tudelft incidents: a
  // student whose plan already had an unresolved gap (any pre-existing
  // blocking finding — total_ec_low here) that the AI's own adds/removes had
  // no way to touch used to get the SAME hard 422 ("The AI could not produce
  // a fully verified repair. Manual review is required.") as a genuinely
  // broken repair, because both shared degradedReason "repair_incomplete".
  // Distinguishing them (agentHandler.js's repairDefective vs
  // repairEmptyIncomplete) must serve this case as a normal 200 instead.
  it("serves a 200 (not a 422) when an empty-handed repair is stuck on a PRE-EXISTING incomplete plan, not a defective repair", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"here you go","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // original fails
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // corrective's own also fails
      // Repair's re-verify: the (empty) repaired set is valid, the plan just
      // isn't finished — and was already like that before this call.
      .mockReturnValueOnce(incompletePlanVerification());
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    // The deterministic repair finds nothing safe to add.
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: ["BOGUS"], toppedUp: [] });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([]);
    expect(res.body.verification).toEqual(
      expect.objectContaining({
        degraded: true,
        degradedReason: "plan_incomplete",
        planIncomplete: {
          band: { sum: 12, min: 60, max: 65 },
          findings: ["total_ec_low"],
          newFindingTypes: [],
        },
      })
    );
  });

  it("does not write to the cache before verification completes — only the final (possibly repaired) result is cached", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["BOGUS"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE1","reason":"y"}],"remove":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    // putCached is only ever invoked once, after the corrective retry resolved —
    // never with the original (unverified) "BOGUS" suggestion.
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
    const [, , cachedPayload] = mockPutSuggestCached.mock.calls[0];
    expect(cachedPayload.courses).not.toEqual([{ code: "BOGUS", reason: "x" }]);
  });

  it("emits a verify_plan tool frame before the final result frame when streaming", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    // callModelGuarded (corrective retry) fails, so the corrective-parse branch
    // is skipped entirely — verifySuggestions is only called twice: once for
    // the initial (failing) check, once to re-verify after repairSuggestions.
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["BOGUS"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: false,
      status: 500,
      stopReason: "error",
      text: "",
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: ["BOGUS"], toppedUp: [] });
    const res = makeRes();
    await handler(
      makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [], stream: true }),
      res
    );

    const events = parseSseEvents(res);
    expect(events[0]).toEqual({ type: "tool", name: "verify_plan", status: "repaired" });
    expect(events[events.length - 1]).toEqual(expect.objectContaining({ type: "result" }));
  });
});

// ── Coach mode — verification/repair (same guardrail as suggest) ────────────
// "Ask AI to fix this" (src/App.jsx fixConflicts/fixConflictsB) runs
// mode:"coach". Before this, coach's adds/remove were returned to the student
// unverified — a broken plan could come back still broken. These mirror the
// suggest-mode cases above to prove coach gets the identical guardrail.
describe("POST /api/agent (coach mode — verification/repair)", () => {
  const OK_VERIFICATION = {
    ok: true,
    suggestionOk: true,
    planComplete: true,
    findings: [],
    newBlockingFindings: [],
    unknownCodes: [],
    invalidRemovals: [],
    band: { sum: 0, min: null, max: null },
  };
  const failedVerification = (unknownCodes) => ({
    ok: false,
    suggestionOk: false,
    planComplete: false,
    findings: [],
    newBlockingFindings: [],
    unknownCodes,
    invalidRemovals: [],
    band: { sum: 0, min: null, max: null },
  });

  it("corrective retry recovers a failed coach first-pass verification, same as suggest mode", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["BOGUS"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE1","reason":"y"}],"remove":[]}',
      usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    // W2-5/H8 — coach's corrective retry (final-JSON-only, tools:[]) uses
    // MODE_CONFIG.coach.finalTemperature (0.2), not coach's 0.7 tool-hop temperature.
    expect(mockCallModelGuarded).toHaveBeenCalledWith(expect.objectContaining({ temperature: 0.2 }));
    expect(mockRepairSuggestions).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "y", provenance: "ai" }]);
    expect(res.body.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [], degraded: false });
    // Coach never caches — only suggest mode does (suggestKey is mode:"suggest"-gated).
    expect(mockPutSuggestCached).not.toHaveBeenCalled();
  });

  it("W2-5/H8: passes MODE_CONFIG.coach's temperature (0.7, tool-hops) and finalTemperature (0.2) through to runAgent", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[],"remove":[]}', usage: null },
      hops: 0,
    });
    mockVerifySuggestions.mockReturnValue(OK_VERIFICATION);
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan", plan: [], rulesConfig: {}, allCourses: [] }), res);
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.temperature).toBe(0.7);
    expect(call.finalTemperature).toBe(0.2);
  });

  it("falls back to deterministic repair for coach when the corrective retry also fails — response still 200, plan-valid set returned", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: '{"reasoning":"r","courses":[{"code":"BOGUS","reason":"x"}]}', usage: null },
      hops: 1,
    });
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS2"]))
      .mockReturnValueOnce(OK_VERIFICATION); // re-verify after repair
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS2","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: [{ code: "AE1", reason: "topped up to reach the required EC" }],
      removes: [],
      dropped: ["BOGUS2"],
      toppedUp: ["AE1"],
    });
    const res = makeRes();
    await handler(makeReq({ mode: "coach", message: "fix my plan", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(mockRepairSuggestions).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.courses).toEqual([{ code: "AE1", reason: "topped up to reach the required EC" }]);
    expect(res.body.verification).toEqual({
      repaired: true,
      droppedCodes: ["BOGUS2"],
      adjustedRemovals: [],
      degraded: false,
    });
  });
});

describe("POST /api/agent — CATALOGUE-TRUST-HARDENING (DB-authoritative code gate)", () => {
  it("drops a suggested code that exists only in the client-sent allCourses, not the tenant's DB catalogue", async () => {
    // A "malicious" client fabricates FAKE-999 into allCourses; the model
    // (whose prompt was built from that client array) suggests it, and the
    // mocked verifier — whose "known codes" universe is that same client
    // array — happily passes it. Only the DB code set knows better.
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE1"]));
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"real"},{"code":"FAKE-999","reason":"fabricated"}]}',
        usage: null,
      },
      hops: 0,
    });
    const res = makeRes();
    await handler(
      makeReq({
        mode: "suggest",
        message: "hi",
        plan: [],
        rulesConfig: {},
        allCourses: [
          { code: "AE1", name: "Real", ec: 5, quarters: [1], span: 1, type: "elective" },
          { code: "FAKE-999", name: "Fabricated", ec: 30, quarters: [1], span: 1, type: "elective" },
        ],
      }),
      res
    );

    expect(mockGetAuthoritativeCodeSet).toHaveBeenCalledWith(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(res.body.verification.repaired).toBe(true);
    expect(res.body.verification.droppedCodes).toContain("FAKE-999");
  });

  it("leaves a fully-legitimate suggestion untouched when every code exists in the DB catalogue", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE1"]));
    const res = makeRes();
    await handler(
      makeReq({
        mode: "suggest",
        message: "hi",
        plan: [],
        rulesConfig: {},
        allCourses: [{ code: "AE1", name: "Real", ec: 5, quarters: [1], span: 1, type: "elective" }],
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(res.body.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [] });
  });

  it("skips the gate entirely when no authority is available (null set — tenant-less or DB error)", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ mode: "suggest", message: "hi", plan: [], rulesConfig: {}, allCourses: [] }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(res.body.verification.repaired).toBe(false);
  });
});
