import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock every module api/_lib/agentHandler.js imports ─────────────────────
// agentHandler.js is the business-logic layer split out of api/agent.js
// (api/agent.test.js covers the route/orchestration; these tests exercise
// each exported function directly). Same mocking convention as
// api/agent.test.js, re-pathed one directory shallower to match
// agentHandler.js's own imports.

const mockGetCourseAcceptanceRates = vi.fn();
const mockLogSuggestion = vi.fn();
vi.mock("./affinity.js", () => ({
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
  logSuggestion: (...a) => mockLogSuggestion(...a),
}));

const mockRunAgent = vi.fn();
vi.mock("./agentLoop.js", async () => {
  const actual = await vi.importActual("./agentLoop.js");
  return { ...actual, runAgent: (...a) => mockRunAgent(...a) };
});

const mockPickTools = vi.fn();
vi.mock("./agentTools.js", () => ({
  pickTools: (...a) => mockPickTools(...a),
  SUGGESTION_TOOL_NAMES: ["compute_constraints"],
  COACH_TOOL_NAMES: ["compute_constraints", "validate_plan"],
}));

const mockCallModelGuarded = vi.fn();
vi.mock("./aiProvider.js", async () => {
  const actual = await vi.importActual("./aiProvider.js");
  return { ...actual, callModelGuarded: (...a) => mockCallModelGuarded(...a) };
});

const mockComputeAiRemaining = vi.fn();
const mockLogAiCallEvent = vi.fn();
const mockLogCacheHitEvent = vi.fn();
const mockResolveTenantId = vi.fn();
vi.mock("./aiRequestGuard.js", () => ({
  computeAiRemaining: (...a) => mockComputeAiRemaining(...a),
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
  logCacheHitEvent: (...a) => mockLogCacheHitEvent(...a),
  resolveTenantId: (...a) => mockResolveTenantId(...a),
  // Real implementation (pure, no deps) — parseAgentRequest's MAX_MESSAGE_TOKENS
  // guard calls this for real, same as api/agent.test.js's convention.
  estimateTokens: (text) => Math.ceil(String(text ?? "").length / 4),
}));

const mockGetSuggestCached = vi.fn();
const mockPutSuggestCached = vi.fn();
const mockCheapSuggestCacheKey = vi.fn(() => "test-cache-key");
vi.mock("./aiResponseCache.js", () => ({
  getCached: (...a) => mockGetSuggestCached(...a),
  putCached: (...a) => mockPutSuggestCached(...a),
  cheapSuggestCacheKey: (...a) => mockCheapSuggestCacheKey(...a),
}));

const mockAssembleContext = vi.fn();
const mockBuildAgentTaskMessage = vi.fn();
const mockBuildCoachPersona = vi.fn(() => "");
const mockBuildFewShotBlock = vi.fn(() => "");
const mockBuildRetrievalQueryText = vi.fn(() => "");
const mockBuildSuggestionPrelude = vi.fn();
const mockContextToPromptBlocks = vi.fn();
// computeSuggestionEcTarget / computeLightQuarters stay REAL: both are pure
// functions of the assembled context, and the whole point of the EC-band
// unification is that the system prompt and the user turn derive their band
// from the same computation — mocking it would make that untestable here.
vi.mock("./assembleContext.js", async () => {
  const actual = await vi.importActual("./assembleContext.js");
  return {
    computeCourseAllowance: actual.computeCourseAllowance,
    computeLightQuarters: actual.computeLightQuarters,
    computeSuggestionEcTarget: actual.computeSuggestionEcTarget,
    buildAgentCandidateBlock: actual.buildAgentCandidateBlock,
    // REAL: pure, returns "" below n=5, so every default-4 test keeps its exact
    // system string while the n>4 assertion below can see the real block.
    buildStructureRulesBlock: actual.buildStructureRulesBlock,
    assembleContext: (...a) => mockAssembleContext(...a),
    buildAgentTaskMessage: (...a) => mockBuildAgentTaskMessage(...a),
    buildCoachPersona: (...a) => mockBuildCoachPersona(...a),
    buildFewShotBlock: (...a) => mockBuildFewShotBlock(...a),
    buildRetrievalQueryText: (...a) => mockBuildRetrievalQueryText(...a),
    buildSuggestionPrelude: (...a) => mockBuildSuggestionPrelude(...a),
    contextToPromptBlocks: (...a) => mockContextToPromptBlocks(...a),
    PROMPT_VERSION: "p1",
  };
});

// CATALOGUE-TRUST-HARDENING — keep filterAddsToAuthoritative REAL (pure),
// mock only the DB-backed getAuthoritativeCodeSet. Default (beforeEach)
// resolves null = "no authority available", which skips the final filter.
const mockGetAuthoritativeCodeSet = vi.fn();
vi.mock("./authoritativeCourseCodes.js", async () => {
  const actual = await vi.importActual("./authoritativeCourseCodes.js");
  return { ...actual, getAuthoritativeCodeSet: (...a) => mockGetAuthoritativeCodeSet(...a) };
});

const mockScoreCoursesForContext = vi.fn(() => []);
// excludeDismissedIfNarrow stays REAL (pure): the candidate shortlist the
// suggest prompt is seeded with runs through it, and stubbing it would hide
// whether dismissed courses actually get excluded.
vi.mock("./courseRetrieval.js", async () => {
  const actual = await vi.importActual("./courseRetrieval.js");
  return {
    ...actual,
    scoreCoursesForContext: (...a) => mockScoreCoursesForContext(...a),
  };
});

const mockGetDismissedCourseCodes = vi.fn(() => Promise.resolve([]));
vi.mock("./dismissedCourses.js", () => ({
  getDismissedCourseCodes: (...a) => mockGetDismissedCourseCodes(...a),
}));

const mockHydratePlanForAgent = vi.fn();
const mockHydrateLivePlanForAgent = vi.fn();
vi.mock("./hydratePlan.js", () => ({
  hydratePlanForAgent: (...a) => mockHydratePlanForAgent(...a),
  hydrateLivePlanForAgent: (...a) => mockHydrateLivePlanForAgent(...a),
}));

const mockStampPlacementQuarters = vi.fn();
// persistSuggestion stays REAL: it only sequences the affinity/cache/
// aiRequestGuard calls, which are mocked above/below, so assertions on those
// mocks keep covering the persist step.
vi.mock("./suggestionPipeline.js", async (importOriginal) => ({
  ...(await importOriginal()),
  stampPlacementQuarters: (...a) => mockStampPlacementQuarters(...a),
}));

// suggestionVerifier.js — keep deriveEcTarget/deriveMaxTokens/normalizeItem
// REAL (pure), mock only verifySuggestions/repairSuggestions — same split as
// api/agent.test.js.
const mockVerifySuggestions = vi.fn();
const mockRepairSuggestions = vi.fn();
vi.mock("./suggestionVerifier.js", async () => {
  const actual = await vi.importActual("./suggestionVerifier.js");
  return {
    ...actual,
    verifySuggestions: (...a) => mockVerifySuggestions(...a),
    repairSuggestions: (...a) => mockRepairSuggestions(...a),
  };
});

const mockResolveTenantCourses = vi.fn();
vi.mock("./tenantCatalogueCache.js", () => ({
  resolveTenantCourses: (...a) => mockResolveTenantCourses(...a),
}));

const {
  MAX_MESSAGE_TOKENS,
  MAX_SOFT_EXCLUDE_CODES,
  MODE_CONFIG,
  OUTPUT_INSTRUCTION,
  SUGGEST_CACHE_VERSION,
  buildAndRunAgent,
  mergeExclusions,
  parseAgentRequest,
  sanitizeCodeList,
  persistAgentResult,
  probeAgentSuggestCache,
  resolveExcludeCodes,
  resolveAgentPlanAndTenant,
  sendSseEvent,
  verifyAndRepairAgentSuggestions,
} = await import("./agentHandler.js");
const { OUTPUT_INSTRUCTION_REQUESTED_SWAP } = await import("./agentModeConfig.js");

function makeRes() {
  const res = { written: [] };
  res.write = vi.fn((chunk) => {
    res.written.push(chunk);
    return true;
  });
  return res;
}

function parseSseEvents(res) {
  return res.written.map((chunk) => JSON.parse(chunk.replace(/^data: /, "").trim()));
}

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
// A genuine suggestion defect (unknown code), so suggestionOk is false too —
// distinct from the merely-incomplete-plan case covered by incompletePlanVerification.
const failedVerification = (unknownCodes = []) => ({
  ok: false,
  suggestionOk: false,
  planComplete: false,
  findings: [],
  newBlockingFindings: [],
  unknownCodes,
  invalidRemovals: [],
  band: { sum: 0, min: null, max: null },
});
// The suggestion is valid; the plan just isn't finished yet (the normal state
// on a fresh plan). Must never be treated as degraded.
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

beforeEach(() => {
  vi.resetAllMocks();
  mockAssembleContext.mockResolvedValue({
    intent: { trackCode: "ASM", profileCode: "MM", keywords: ["cfd"] },
    rulesConfig: {},
    aiCourseStats: {},
    dismissedCodes: [],
  });
  mockContextToPromptBlocks.mockReturnValue("BLOCKS");
  mockBuildSuggestionPrelude.mockReturnValue("PRELUDE\n");
  mockBuildAgentTaskMessage.mockReturnValue("TASK MESSAGE");
  mockBuildFewShotBlock.mockReturnValue("");
  mockBuildCoachPersona.mockReturnValue("");
  mockBuildRetrievalQueryText.mockReturnValue("");
  mockPickTools.mockReturnValue({ tools: [], toolImpls: {} });
  mockScoreCoursesForContext.mockReturnValue([]);
  mockRunAgent.mockResolvedValue({
    ok: true,
    status: 200,
    data: { text: '{"reasoning":"r","courses":[]}', usage: null },
    hops: 0,
  });
  mockGetDismissedCourseCodes.mockResolvedValue([]);
  mockCheapSuggestCacheKey.mockReturnValue("test-cache-key");
  mockGetSuggestCached.mockResolvedValue(null);
  mockComputeAiRemaining.mockReturnValue(5);
  mockVerifySuggestions.mockReturnValue(OK_VERIFICATION);
  mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: [], toppedUp: [] });
  mockGetAuthoritativeCodeSet.mockResolvedValue(null);
  mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
  mockCallModelGuarded.mockResolvedValue({ ok: false, status: 500, stopReason: "error", text: "", usage: null });
  mockResolveTenantCourses.mockReturnValue([]);
  mockResolveTenantId.mockResolvedValue(1);
  mockHydratePlanForAgent.mockResolvedValue({ ok: true, tenantId: 1, plan: [], rulesConfig: {}, allCourses: [] });
  mockHydrateLivePlanForAgent.mockImplementation(async ({ plan, intent }) => ({
    ok: true,
    tenantId: 1,
    plan,
    rulesConfig: {},
    allCourses: [],
    intent,
    completedCredits: [],
    completedCodes: new Set(),
  }));
  mockLogSuggestion.mockReturnValue(Promise.resolve());
  mockGetCourseAcceptanceRates.mockResolvedValue({});
});

describe("sendSseEvent", () => {
  it("writes exactly one `data: <json>\\n\\n` frame", () => {
    const res = makeRes();
    sendSseEvent(res, { type: "tool", name: "x" });
    expect(res.write).toHaveBeenCalledTimes(1);
    expect(res.write).toHaveBeenCalledWith('data: {"type":"tool","name":"x"}\n\n');
  });
});

describe("parseAgentRequest", () => {
  function req(body, headers = {}) {
    return { body, headers };
  }

  it("rejects an invalid mode", () => {
    const result = parseAgentRequest(req({ mode: "bogus" }));
    expect(result).toEqual({ ok: false, status: 400, error: "Invalid mode (expected suggest or coach)" });
  });

  it("requires a message for coach mode", () => {
    const result = parseAgentRequest(req({ mode: "coach" }));
    expect(result).toEqual({ ok: false, status: 400, error: "Missing message" });
  });

  it("allows a missing/blank message for suggest mode", () => {
    const result = parseAgentRequest(req({ mode: "suggest" }));
    expect(result.ok).toBe(true);
    expect(result.message).toBe("");
  });

  it("rejects a message over MAX_MESSAGE_TOKENS", () => {
    const longMessage = "x".repeat((MAX_MESSAGE_TOKENS + 10) * 4);
    const result = parseAgentRequest(req({ mode: "coach", message: longMessage }));
    expect(result).toEqual({ ok: false, status: 400, error: "Message too large" });
  });

  it("trims planId and defaults blank/whitespace-only to null", () => {
    expect(parseAgentRequest(req({ mode: "suggest", planId: "  plan-1  " })).planId).toBe("plan-1");
    expect(parseAgentRequest(req({ mode: "suggest", planId: "   " })).planId).toBe(null);
    expect(parseAgentRequest(req({ mode: "suggest" })).planId).toBe(null);
  });

  it("defaults non-array plan/allCourses to [] and non-object rulesConfig/intent to {}", () => {
    const result = parseAgentRequest(
      req({ mode: "suggest", plan: "not-an-array", allCourses: null, rulesConfig: "nope", intent: 5 })
    );
    expect(result.safePlan).toEqual([]);
    expect(result.safeAllCourses).toEqual([]);
    expect(result.safeRulesConfig).toEqual({});
    expect(result.rawIntent).toEqual({});
  });

  it("clamps a negative ecTargetMin to 0 and leaves a non-numeric one undefined", () => {
    expect(parseAgentRequest(req({ mode: "suggest", ecTargetMin: -5 })).ecTargetMin).toBe(0);
    expect(parseAgentRequest(req({ mode: "suggest", ecTargetMin: "not-a-number" })).ecTargetMin).toBe(undefined);
    expect(parseAgentRequest(req({ mode: "suggest", ecTargetMin: 30 })).ecTargetMin).toBe(30);
  });

  it("sanitizes locale to exactly 'de' or 'en'", () => {
    expect(parseAgentRequest(req({ mode: "suggest", locale: "de" })).locale).toBe("de");
    expect(parseAgentRequest(req({ mode: "suggest", locale: "fr" })).locale).toBe("en");
    expect(parseAgentRequest(req({ mode: "suggest" })).locale).toBe("en");
  });

  it("derives wantsStream from body.stream or an SSE Accept header", () => {
    expect(parseAgentRequest(req({ mode: "suggest", stream: true })).wantsStream).toBe(true);
    expect(parseAgentRequest(req({ mode: "suggest" }, { accept: "text/event-stream" })).wantsStream).toBe(true);
    expect(parseAgentRequest(req({ mode: "suggest" })).wantsStream).toBe(false);
  });

  it("defaults excludeCodes/targetCategories to [] when not arrays", () => {
    const result = parseAgentRequest(req({ mode: "suggest", excludeCodes: "AE1", targetCategories: null }));
    expect(result.excludeCodes).toEqual([]);
    expect(result.targetCategories).toEqual([]);
  });

  // Declined-suggestion memory (docs/plans/2026-09-18-ai-declined-memory.md).
  it("sanitizes softExcludeCodes: code-shaped strings only, de-duplicated", () => {
    const result = parseAgentRequest(
      req({
        mode: "suggest",
        softExcludeCodes: ["AE4874", " AE4874 ", "AE2230", 42, null, "", "not a code!", "x"],
      })
    );
    expect(result.softExcludeCodes).toEqual(["AE4874", "AE2230"]);
  });

  it("defaults softExcludeCodes to [] when absent or not an array", () => {
    expect(parseAgentRequest(req({ mode: "suggest" })).softExcludeCodes).toEqual([]);
    expect(parseAgentRequest(req({ mode: "suggest", softExcludeCodes: "AE4874" })).softExcludeCodes).toEqual([]);
  });

  it("caps softExcludeCodes and keeps the TAIL (the most recently shown codes)", () => {
    const many = Array.from({ length: MAX_SOFT_EXCLUDE_CODES + 5 }, (_, i) => `AE${1000 + i}`);
    const result = parseAgentRequest(req({ mode: "suggest", softExcludeCodes: many }));
    expect(result.softExcludeCodes).toHaveLength(MAX_SOFT_EXCLUDE_CODES);
    expect(result.softExcludeCodes[result.softExcludeCodes.length - 1]).toBe(many[many.length - 1]);
    expect(result.softExcludeCodes).not.toContain(many[0]);
  });
});

describe("sanitizeCodeList / mergeExclusions", () => {
  it("rejects a code longer than the DB column allows (api/ai-feedback.js's 64-char bound)", () => {
    expect(sanitizeCodeList(["A".repeat(65)], 10)).toEqual([]);
    expect(sanitizeCodeList(["A".repeat(64)], 10)).toEqual(["A".repeat(64)]);
  });

  it("unions every list, de-duplicates, and tolerates null/undefined members", () => {
    expect(mergeExclusions(["AE1", "AE2"], null, ["AE2", "AE3"], undefined, new Set(["AE4"]))).toEqual([
      "AE1",
      "AE2",
      "AE3",
      "AE4",
    ]);
  });

  it("drops non-string and empty entries rather than letting them reach the prompt", () => {
    expect(mergeExclusions(["AE1", "", null, 7, {}])).toEqual(["AE1"]);
  });
});

describe("resolveExcludeCodes", () => {
  const columns = [{ key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null }];
  const prop = (code) => ({ code, ec: 5, category: "mastermodule", tracks: ["ANTRIEB"] });
  const assembled = (short) => ({
    rulesConfig: { moduleColumns: columns },
    dismissedCodes: ["P3"],
    availableElectives: [prop("P1"), prop("P2"), prop("P3")],
    constraints: {
      electivesWithUnmetPrereqs: [],
      columnHeadroom: [{ key: "ANTRIEB", label: "Propulsion Systems", ecRemainingToMin: short }],
    },
  });

  it("lifts a soft exclusion that would close an under-minimum column, keeping dismissals and Plan B codes", () => {
    const out = resolveExcludeCodes(assembled(5), ["PLANB"], ["P1", "P2", "OTHER"]);
    expect(out).toEqual(expect.arrayContaining(["P3", "PLANB", "OTHER"]));
    expect(out).not.toContain("P1");
    expect(out).not.toContain("P2");
  });

  it("keeps every soft exclusion once the column is satisfied", () => {
    expect(resolveExcludeCodes(assembled(0), [], ["P1", "P2"])).toEqual(expect.arrayContaining(["P1", "P2", "P3"]));
  });
});

describe("resolveAgentPlanAndTenant", () => {
  it("Mode B: hydrates via hydratePlanForAgent and skips resolveTenantId/resolveTenantCourses", async () => {
    mockHydratePlanForAgent.mockResolvedValue({
      ok: true,
      tenantId: 7,
      plan: [{ course: { code: "AE1" } }],
      rulesConfig: { minTotalEC: 60 },
      allCourses: [{ code: "AE1" }],
      intent: { trackCode: "ASM" },
      completedCredits: [{ code: "AE0" }],
      completedCodes: new Set(["AE0"]),
    });
    const result = await resolveAgentPlanAndTenant({
      req: {},
      user: { id: "u1" },
      planId: "plan-123",
      safePlan: [],
      safeRulesConfig: {},
      rawIntent: {},
      body: {},
    });
    expect(mockHydratePlanForAgent).toHaveBeenCalledWith(
      expect.objectContaining({ planId: "plan-123", user: { id: "u1" } })
    );
    expect(mockResolveTenantId).not.toHaveBeenCalled();
    expect(mockResolveTenantCourses).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      tenantId: 7,
      safePlan: [{ course: { code: "AE1" } }],
      safeRulesConfig: { minTotalEC: 60 },
      safeAllCourses: [{ code: "AE1" }],
      rawIntent: { trackCode: "ASM" },
      completedCredits: [{ code: "AE0" }],
      completedCodes: new Set(["AE0"]),
    });
  });

  it("Mode B: propagates a hydration failure verbatim", async () => {
    mockHydratePlanForAgent.mockResolvedValue({ ok: false, status: 404, error: "Plan not found" });
    const result = await resolveAgentPlanAndTenant({
      req: {},
      user: { id: "u1" },
      planId: "someone-elses-plan",
      safePlan: [],
      safeRulesConfig: {},
      rawIntent: {},
      body: {},
    });
    expect(result).toEqual({ ok: false, status: 404, error: "Plan not found" });
  });

  it("Mode A: hydrates authoritative tenant, plan, rules, and catalogue", async () => {
    const hydrated = {
      ok: true,
      tenantId: 3,
      plan: [{ course: { code: "AE1" } }],
      rulesConfig: { minTotalEC: 60 },
      allCourses: [{ code: "AE1" }],
      intent: { trackCode: "ASM" },
      completedCredits: [],
      completedCodes: new Set(),
    };
    mockHydrateLivePlanForAgent.mockResolvedValueOnce(hydrated);
    const req = {};
    const user = { id: "u1" };
    const safePlan = [{ course: { code: "AE1" } }];
    const rawIntent = { trackCode: "ASM" };
    const result = await resolveAgentPlanAndTenant({
      req,
      user,
      planId: null,
      safePlan,
      safeRulesConfig: { minTotalEC: 60 },
      rawIntent,
      body: { allCourses: [{ code: "CLIENT" }] },
    });
    expect(mockHydrateLivePlanForAgent).toHaveBeenCalledWith({
      req,
      user,
      plan: safePlan,
      intent: rawIntent,
    });
    expect(result).toEqual({
      ok: true,
      tenantId: 3,
      safePlan: [{ course: { code: "AE1" } }],
      safeRulesConfig: { minTotalEC: 60 },
      safeAllCourses: [{ code: "AE1" }],
      rawIntent: { trackCode: "ASM" },
      completedCredits: [],
      completedCodes: new Set(),
    });
  });

  it("Mode A: authoritative hydration failure fails closed", async () => {
    mockHydrateLivePlanForAgent.mockRejectedValueOnce(new Error("db down"));
    const result = await resolveAgentPlanAndTenant({
      req: {},
      user: { id: "u1" },
      planId: null,
      safePlan: [],
      safeRulesConfig: {},
      rawIntent: {},
      body: {},
    });
    expect(result).toEqual({
      ok: false,
      status: 503,
      error: "Authoritative course data is temporarily unavailable",
    });
  });
});

describe("probeAgentSuggestCache", () => {
  const baseParams = {
    mode: "suggest",
    tenantId: 1,
    user: { id: "u1" },
    monthCount: 2,
    body: {},
    safePlan: [],
    safeRulesConfig: {},
    safeAllCourses: [],
    rawIntent: {},
    message: "hi",
    ecTargetMin: undefined,
    excludeCodes: [],
    targetCategories: [],
    locale: "en",
    model: "gemini-2.5-flash-lite",
    finalTemperature: 0.2,
    completedCredits: [],
    completedCodes: new Set(),
  };

  it("short-circuits for coach mode without touching cache/dismissed-code lookups", async () => {
    const result = await probeAgentSuggestCache({ ...baseParams, mode: "coach" });
    expect(result).toEqual({ hit: false, suggestKey: null });
    expect(mockGetDismissedCourseCodes).not.toHaveBeenCalled();
    expect(mockGetSuggestCached).not.toHaveBeenCalled();
  });

  it("skips getDismissedCourseCodes when tenantId is falsy", async () => {
    await probeAgentSuggestCache({ ...baseParams, tenantId: null });
    expect(mockGetDismissedCourseCodes).not.toHaveBeenCalled();
  });

  it("a failed dismissed-codes fetch skips the cache entirely (never reads/writes a wrong-key entry)", async () => {
    mockGetDismissedCourseCodes.mockRejectedValue(new Error("db down"));
    const result = await probeAgentSuggestCache(baseParams);
    // preDismissedCodes is withheld too: `[]` after a failed fetch means
    // "unknown", not "none", so assembleContext must try the query itself.
    expect(result).toEqual({ hit: false, suggestKey: null, preDismissedCodes: undefined });
    expect(mockGetSuggestCached).not.toHaveBeenCalled();
  });

  it("cache hit: logs the event, computes aiRemaining, and returns the cached payload", async () => {
    mockGetSuggestCached.mockResolvedValue({ reasoning: "cached", courses: [] });
    const result = await probeAgentSuggestCache(baseParams);
    expect(mockLogCacheHitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 1, user: baseParams.user, mode: "agent:suggest" })
    );
    expect(result).toEqual({ hit: true, cached: { reasoning: "cached", courses: [] }, aiRemaining: 5 });
  });

  it("cache miss: returns the computed suggestKey and the dismissed codes it already fetched", async () => {
    const result = await probeAgentSuggestCache(baseParams);
    // preDismissedCodes is handed back so assembleContext can reuse it instead
    // of repeating the identical query on the same request.
    expect(result).toEqual({ hit: false, suggestKey: "test-cache-key", preDismissedCodes: [] });
    expect(mockLogCacheHitEvent).not.toHaveBeenCalled();
  });

  it("treats a cached response with a defective suggestion as a miss", async () => {
    mockVerifySuggestions.mockReturnValueOnce({ ok: false, suggestionOk: false });
    mockGetSuggestCached.mockResolvedValue({
      reasoning: "stale",
      courses: [{ code: "UNKNOWN" }],
      remove: [],
    });

    const result = await probeAgentSuggestCache(baseParams);

    expect(result).toEqual({ hit: false, suggestKey: "test-cache-key", preDismissedCodes: [] });
    expect(mockLogCacheHitEvent).not.toHaveBeenCalled();
  });

  it("serves a cached suggestion whose adds are still safe even though the plan is not yet complete", async () => {
    // The normal state of a real student: valid suggestions, plan still under
    // the EC minimum. Gating on `ok` (which also requires planComplete) made
    // this cache unservable in exactly that case.
    mockVerifySuggestions.mockReturnValueOnce({ ok: false, planComplete: false, suggestionOk: true });
    mockGetSuggestCached.mockResolvedValue({ reasoning: "still valid", courses: [{ code: "AE1" }], remove: [] });

    const result = await probeAgentSuggestCache(baseParams);

    expect(result.hit).toBe(true);
    expect(result.cached.reasoning).toBe("still valid");
    expect(mockLogCacheHitEvent).toHaveBeenCalled();
  });

  it("unions server-recorded dismissed codes with excludeCodes into the cache key's dismissedCodes", async () => {
    mockGetDismissedCourseCodes.mockResolvedValue(["AE9"]);
    await probeAgentSuggestCache({ ...baseParams, excludeCodes: ["AE8", "AE9"] });
    expect(mockCheapSuggestCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ dismissedCodes: expect.arrayContaining(["AE8", "AE9"]), v: SUGGEST_CACHE_VERSION })
    );
    const [[call]] = mockCheapSuggestCacheKey.mock.calls;
    expect(call.dismissedCodes.sort()).toEqual(["AE8", "AE9"]);
  });

  // Declined-suggestion memory: softExcludeCodes changes what the model is
  // told (buildSuggestionPrelude's DO NOT SUGGEST line), so it MUST
  // discriminate the cache key — a version bump only invalidates old entries,
  // it does not separate two live variants of the same request.
  it("folds softExcludeCodes into the cache key's dismissedCodes", async () => {
    mockGetDismissedCourseCodes.mockResolvedValue(["AE9"]);
    await probeAgentSuggestCache({ ...baseParams, excludeCodes: ["AE8"], softExcludeCodes: ["AE7", "AE9"] });
    const [[call]] = mockCheapSuggestCacheKey.mock.calls;
    expect(call.dismissedCodes.sort()).toEqual(["AE7", "AE8", "AE9"]);
  });

  it("keys two requests differing ONLY in softExcludeCodes to different dismissedCodes sets", async () => {
    await probeAgentSuggestCache({ ...baseParams, softExcludeCodes: [] });
    await probeAgentSuggestCache({ ...baseParams, softExcludeCodes: ["AE7"] });
    const [first, second] = mockCheapSuggestCacheKey.mock.calls.map(([c]) => c.dismissedCodes);
    expect(first).toEqual([]);
    expect(second).toEqual(["AE7"]);
  });

  it("keys the client's max_tokens override so a small-budget answer can't be replayed to a large-budget request", async () => {
    await probeAgentSuggestCache({ ...baseParams, body: { ...baseParams.body, max_tokens: 512 } });
    expect(mockCheapSuggestCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ intent: expect.objectContaining({ maxTokensOverride: 512 }) })
    );
  });

  it("keys a missing max_tokens override as null rather than omitting it", async () => {
    await probeAgentSuggestCache(baseParams);
    expect(mockCheapSuggestCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ intent: expect.objectContaining({ maxTokensOverride: null }) })
    );
  });

  it("tags the cache key with the agent route so chat-route entries can never be served here", async () => {
    await probeAgentSuggestCache(baseParams);
    expect(mockCheapSuggestCacheKey).toHaveBeenCalledWith(expect.objectContaining({ route: "agent" }));
  });

  it("includes authoritative completed progress in the cache key", async () => {
    await probeAgentSuggestCache({
      ...baseParams,
      completedCredits: [{ code: "DONE", ec: 5 }],
      completedCodes: new Set(["DONE"]),
    });
    expect(mockCheapSuggestCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({
        completedCredits: [{ code: "DONE", ec: 5 }],
        completedCodes: new Set(["DONE"]),
      })
    );
  });
});

describe("buildAndRunAgent", () => {
  const baseParams = {
    res: makeRes(),
    wantsStream: false,
    mode: "suggest",
    message: "hi",
    body: {},
    user: { id: "u1" },
    tenantId: 1,
    safePlan: [],
    safeRulesConfig: {},
    safeAllCourses: [],
    rawIntent: {},
    ecTargetMin: undefined,
    excludeCodes: [],
    targetCategories: [],
    locale: "en",
    deadlineMs: Date.now() + 55_000,
    modeConfig: MODE_CONFIG.suggest,
  };

  it("suggest mode: builds system from prelude+blocks+few-shot, never the coach persona", async () => {
    await buildAndRunAgent(baseParams);
    expect(mockBuildSuggestionPrelude).toHaveBeenCalled();
    expect(mockContextToPromptBlocks).toHaveBeenCalled();
    expect(mockBuildFewShotBlock).toHaveBeenCalledWith("AE", expect.objectContaining({ toolAware: true }));
    expect(mockBuildCoachPersona).not.toHaveBeenCalled();
    expect(mockBuildAgentTaskMessage).toHaveBeenCalled();
  });

  it("coach mode: builds the coach persona block and passes the raw message through as userTurnContent", async () => {
    const result = await buildAndRunAgent({
      ...baseParams,
      mode: "coach",
      message: "fix my plan",
      modeConfig: MODE_CONFIG.coach,
    });
    expect(mockBuildCoachPersona).toHaveBeenCalled();
    expect(mockBuildSuggestionPrelude).not.toHaveBeenCalled();
    expect(result.userTurnContent).toBe("fix my plan");
  });

  it("picks the 'MW' few-shot code prefix when assembled.rulesConfig.quarterLabel is 'Sem', else 'AE'", async () => {
    // codePrefix reads assembled.rulesConfig (assembleContext's own output),
    // not the raw safeRulesConfig param — stub assembleContext's resolved
    // value directly to exercise both branches.
    mockAssembleContext.mockResolvedValueOnce({
      intent: {},
      rulesConfig: { quarterLabel: "Sem" },
      aiCourseStats: {},
      dismissedCodes: [],
    });
    await buildAndRunAgent(baseParams);
    expect(mockBuildFewShotBlock).toHaveBeenCalledWith("MW", { toolAware: true, rulesConfig: { quarterLabel: "Sem" } });
    mockBuildFewShotBlock.mockClear();
    await buildAndRunAgent(baseParams);
    expect(mockBuildFewShotBlock).toHaveBeenCalledWith("AE", expect.objectContaining({ toolAware: true }));
  });

  // The structure rules only reach the model through the system prompt, and
  // only on a stretched plan — at the default 4 they must be absent so every
  // flag-OFF prompt (and the golden cases pinning it) is unchanged.
  it("puts the plan-structure rules in the system prompt at periodCount 8, and nothing at 4", async () => {
    mockAssembleContext.mockResolvedValueOnce({
      intent: {},
      rulesConfig: { quarterLabel: "Sem", minTotalEC: 120 },
      aiCourseStats: {},
      dismissedCodes: [],
      periodCount: 8,
    });
    const stretched = await buildAndRunAgent(baseParams);
    expect(stretched.system).toContain("PLAN STRUCTURE");
    expect(stretched.system).toContain("spans 8 semesters");
    expect(stretched.system).toMatch(/thesis is fixed in the last semester/);

    const base = await buildAndRunAgent(baseParams);
    expect(base.system).not.toContain("PLAN STRUCTURE");
  });

  it("scales max_tokens past the mode floor for a large EC deficit, and an explicit client cap still wins", async () => {
    const result = await buildAndRunAgent({
      ...baseParams,
      safeRulesConfig: { minTotalEC: 120, maxTotalEC: 120 },
      body: {},
    });
    expect(result.max_tokens).toBeGreaterThan(MODE_CONFIG.suggest.maxTokens);

    const capped = await buildAndRunAgent({
      ...baseParams,
      safeRulesConfig: { minTotalEC: 120, maxTotalEC: 120 },
      body: { max_tokens: 200 },
    });
    expect(capped.max_tokens).toBe(200);
  });

  it("passes pickTools' output and a properly-seeded ctx (dismissedCodes union, empty surfacedCodes) to runAgent", async () => {
    const tools = [{ name: "search_courses" }];
    const toolImpls = { search_courses: vi.fn() };
    mockPickTools.mockReturnValue({ tools, toolImpls });
    mockAssembleContext.mockResolvedValue({
      intent: { trackCode: "ASM" },
      rulesConfig: {},
      aiCourseStats: { AE1: { acceptRate: 0.5 } },
      dismissedCodes: ["AE7"],
    });
    await buildAndRunAgent({ ...baseParams, excludeCodes: ["AE8"] });
    expect(mockPickTools).toHaveBeenCalledWith(MODE_CONFIG.suggest.toolNames);
    const call = mockRunAgent.mock.calls[0][0];
    expect(call.tools).toBe(tools);
    expect(call.toolImpls).toBe(toolImpls);
    expect(call.ctx.tenantId).toBe(1);
    expect([...call.ctx.dismissedCodes].sort()).toEqual(["AE7", "AE8"]);
    expect(call.ctx.surfacedCodes).toEqual(new Set());
    expect(call.ctx.aiCourseStats).toEqual({ AE1: { acceptRate: 0.5 } });
  });

  it("wires onToolStep to sendSseEvent only when wantsStream is true", async () => {
    const res = makeRes();
    mockRunAgent.mockImplementation(async ({ onToolStep }) => {
      onToolStep?.({ name: "validate_plan", status: "running" });
      return { ok: true, status: 200, data: { text: "{}" }, hops: 1 };
    });
    await buildAndRunAgent({ ...baseParams, res, wantsStream: true });
    expect(parseSseEvents(res)).toEqual([{ type: "tool", name: "validate_plan", status: "running" }]);

    mockRunAgent.mockClear();
    await buildAndRunAgent({ ...baseParams, res, wantsStream: false });
    expect(mockRunAgent.mock.calls[0][0].onToolStep).toBeUndefined();
  });

  // 2026-09-25 tum-sandbox: "replace Aircraft Design Basics with …" on a valid
  // 120 EC plan was answered "cannot be fulfilled due to the EC constraints" —
  // the remove gate only allowed removals when something was over a limit.
  describe("student-requested swap", () => {
    const lrg = { code: "LRG0100", name: "Aircraft Design Basics", ec: 5, category: "mastermodule" };
    const assembledWithPlan = () => ({
      intent: { trackCode: "ASM", profileCode: "MM", keywords: [] },
      rulesConfig: { quarterLabel: "Sem" },
      aiCourseStats: {},
      dismissedCodes: [],
      plan: [{ course: lrg, assignedQ: 1, displayType: "mastermodule" }],
      constraints: {
        removableEntries: [{ code: "LRG0100", ec: 5, gateEc: 5, prereqForInPlan: [] }],
      },
    });

    it("uses the REQUESTED SWAP remove gate and hands the swap to both prompt halves", async () => {
      mockAssembleContext.mockResolvedValue(assembledWithPlan());
      const result = await buildAndRunAgent({
        ...baseParams,
        message: "replace Aircraft Design Basics with a course that has no prerequisite conflict",
      });
      const expected = [{ code: "LRG0100", compulsory: false, prereqFor: [], swappable: true }];
      expect(mockContextToPromptBlocks.mock.calls[0][1].requestedSwaps).toEqual(expected);
      expect(mockBuildAgentTaskMessage.mock.calls[0][1].requestedSwaps).toEqual(expected);
      expect(mockRunAgent.mock.calls[0][0].messages[0].content).toBe(
        `TASK MESSAGE${OUTPUT_INSTRUCTION_REQUESTED_SWAP}`
      );
      expect(result.outputInstruction).toBe(OUTPUT_INSTRUCTION_REQUESTED_SWAP);
      // The repair must not undo this swap by re-adding LRG0100.
      expect(result.requestedSwapCodes).toEqual(["LRG0100"]);
    });

    it("keeps the plain remove gate and passes no requestedSwaps for any other request", async () => {
      mockAssembleContext.mockResolvedValue(assembledWithPlan());
      const result = await buildAndRunAgent({ ...baseParams, message: "more courses like Aircraft Design Basics" });
      expect(mockContextToPromptBlocks.mock.calls[0][1]).not.toHaveProperty("requestedSwaps");
      expect(mockBuildAgentTaskMessage.mock.calls[0][1]).not.toHaveProperty("requestedSwaps");
      expect(mockRunAgent.mock.calls[0][0].messages[0].content).toBe(`TASK MESSAGE${OUTPUT_INSTRUCTION}`);
      expect(result.outputInstruction).toBe(OUTPUT_INSTRUCTION);
      expect(result.requestedSwapCodes).toEqual([]);
    });

    it("the REQUESTED SWAP variant differs from OUTPUT_INSTRUCTION only in the remove gate", () => {
      const [before, after] = OUTPUT_INSTRUCTION.split(" — pick codes only from that list");
      expect(OUTPUT_INSTRUCTION_REQUESTED_SWAP.startsWith(before)).toBe(true);
      expect(OUTPUT_INSTRUCTION_REQUESTED_SWAP.endsWith(after)).toBe(true);
      expect(OUTPUT_INSTRUCTION_REQUESTED_SWAP).toContain("REQUESTED SWAP section lists a course");
    });
  });

  it("returns the assembled/agentCtx/rankedTopUpPool bundle alongside runAgent's result", async () => {
    mockRunAgent.mockResolvedValue({ ok: true, status: 200, data: { text: '{"courses":[]}' }, hops: 2 });
    const result = await buildAndRunAgent(baseParams);
    expect(result.ok).toBe(true);
    expect(result.hops).toBe(2);
    expect(result.assembled).toBeDefined();
    expect(result.agentCtx).toBeDefined();
    expect(result.rankedTopUpPool).toEqual([]);
    expect(result.model).toBe(MODE_CONFIG.suggest.model);
  });
});

describe("verifyAndRepairAgentSuggestions", () => {
  const baseParams = {
    res: makeRes(),
    wantsStream: false,
    ok: true,
    data: { text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}],"remove":[]}', usage: null },
    shouldVerify: true,
    safePlan: [],
    safeRulesConfig: {},
    safeAllCourses: [{ code: "AE1", name: "AE1", ec: 5, quarters: [1], span: 1, type: "elective" }],
    assembled: { intent: { trackCode: "ASM", profileCode: "MM" } },
    system: "SYSTEM",
    userTurnContent: `TASK${OUTPUT_INSTRUCTION}`,
    model: "gemini-2.5-flash-lite",
    finalTemperature: 0.2,
    max_tokens: 1024,
    deadlineMs: Date.now() + 55_000,
    tenantId: 1,
    rankedTopUpPool: [],
  };

  it("tags every model-sourced course/remove with provenance:'ai' when parsing the initial response", async () => {
    const result = await verifyAndRepairAgentSuggestions({ ...baseParams, shouldVerify: false });
    expect(result.courses).toEqual([{ code: "AE1", reason: "x", provenance: "ai" }]);
    expect(mockVerifySuggestions).not.toHaveBeenCalled();
  });

  it("verify passes on the first try: no corrective call, verifyStatus 'ok'", async () => {
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(result.verifyStatus).toBe("ok");
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
    expect(result.verificationMeta).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [] });
  });

  it("treats schema-invalid model output as a failed attempt and adopts a valid corrective response", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE1","reason":"valid"}],"remove":[]}',
      usage: null,
    });

    const result = await verifyAndRepairAgentSuggestions({
      ...baseParams,
      // Genuinely unsalvageable: `courses` is not an array, so there is no
      // suggestion to extract. (An extra top-level key is NOT invalid — the
      // parser strips it rather than throwing the whole answer away; see
      // validateSuggestionOutput in aiSchemas.js.)
      data: { text: '{"reasoning":"bad","courses":"AE1","remove":[]}', usage: null },
    });

    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({ content: expect.stringContaining("required JSON schema") }),
        ]),
      })
    );
    expect(result.parsed.reasoning).toBe("fixed");
    expect(result.courses).toEqual([{ code: "AE1", reason: "valid", provenance: "ai" }]);
    expect(result.verificationMeta.degraded).toBe(false);
  });

  it("corrective retry repeats the remove gate the first call used (requested swap)", async () => {
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["AE1"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE9","reason":"y"}],"remove":[]}',
      usage: null,
    });
    await verifyAndRepairAgentSuggestions({
      ...baseParams,
      userTurnContent: "TASK",
      outputInstruction: OUTPUT_INSTRUCTION_REQUESTED_SWAP,
    });
    const { messages } = mockCallModelGuarded.mock.calls[0][0];
    expect(messages[0].content).toBe(`TASK${OUTPUT_INSTRUCTION_REQUESTED_SWAP}`);
    expect(messages[2].content.endsWith(OUTPUT_INSTRUCTION_REQUESTED_SWAP)).toBe(true);
  });

  it("corrective retry recovers a failed verification: one extra call at finalTemperature, repairSuggestions never runs", async () => {
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["AE1"])).mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[{"code":"AE9","reason":"y"}],"remove":[]}',
      usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({ tools: [], temperature: 0.2, responseFormat: { type: "json_object" } })
    );
    expect(mockRepairSuggestions).not.toHaveBeenCalled();
    expect(result.courses).toEqual([{ code: "AE9", reason: "y", provenance: "ai" }]);
    expect(result.verificationMeta).toEqual({
      repaired: false,
      droppedCodes: [],
      adjustedRemovals: [],
      degraded: false,
    });
  });

  // buildCorrectiveMessage had no invalidMoves branch, so a suggestion whose
  // ONLY defect was a move produced "Your previous suggestion is invalid:"
  // followed by an empty list — a full model round-trip that told the model
  // nothing and invited it to repeat the same move.
  it("names the rejected move in the corrective message", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce({
        ok: false,
        suggestionOk: false,
        planComplete: false,
        findings: [],
        newBlockingFindings: [],
        unknownCodes: [],
        invalidRemovals: [],
        invalidMoves: [{ code: "TH1", reason: "the thesis stays in the last period" }],
        band: { sum: 0, min: null, max: null },
      })
      .mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fixed","courses":[],"remove":[]}',
      usage: { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    await verifyAndRepairAgentSuggestions(baseParams);
    const sent = JSON.stringify(mockCallModelGuarded.mock.calls[0][0]);
    expect(sent).toContain("Invalid moves");
    expect(sent).toContain("TH1");
    expect(sent).toContain("the thesis stays in the last period");
  });

  it("W3-1/H6: an empty/unverified corrective response does NOT overwrite the original adds", async () => {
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
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE1", reason: "x" }], removes: [], dropped: [] });
    await verifyAndRepairAgentSuggestions(baseParams);
    expect(mockRepairSuggestions).toHaveBeenCalledWith(
      expect.objectContaining({ adds: [{ code: "AE1", reason: "x", provenance: "ai" }] })
    );
  });

  it("W3-1/H6: sets degraded:true / degradedReason:'no_model_output' when both attempts are empty", async () => {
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
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE9", reason: "topped up" }], removes: [], dropped: [] });
    const result = await verifyAndRepairAgentSuggestions({
      ...baseParams,
      data: { text: '{"reasoning":"","courses":[],"remove":[]}', usage: null },
    });
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({ content: expect.stringContaining("fallback additions as safe: AE9") }),
        ]),
      })
    );
    expect(mockRepairSuggestions).toHaveBeenCalledTimes(1);
    expect(result.verificationMeta.degraded).toBe(true);
    expect(result.verificationMeta.degradedReason).toBe("no_model_output");
  });

  it("sets degraded:true / degradedReason:'repair_incomplete' when the repair's re-verify still fails", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS2"]))
      .mockReturnValueOnce(failedVerification([]));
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
    });
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(result.verificationMeta).toEqual({
      repaired: true,
      droppedCodes: ["BOGUS2"],
      adjustedRemovals: [],
      degraded: true,
      degradedReason: "repair_incomplete",
    });
    // Telemetry rides beside verificationMeta, never inside it.
    expect(result.repairDefects).toEqual(expect.objectContaining({ unknownCount: 0, newBlockingTypes: [] }));
  });

  // Telemetry: which check a repair_incomplete failed. Counts and finding-type
  // enums only — never a course code or a free-text reason.
  it("records the failing defect types of a repair_incomplete re-verify, without course codes", async () => {
    const reVerify = {
      ...failedVerification(["GHOST1", "GHOST2"]),
      invalidRemovals: [{ code: "AE9", reason: "compulsory course" }],
      invalidMoves: [{ code: "AE8", reason: "not offered in that period" }],
      prereqViolatingCodes: ["AE7"],
      ineligibleCodes: [],
      applyGuardFindings: [{ type: "workload_overload" }, { type: "workload_overload" }],
      newBlockingFindings: [{ type: "category_low", data: { category: "core" } }],
    };
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(reVerify);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE1", reason: "x" }], removes: [], dropped: [] });
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(result.verificationMeta.degradedReason).toBe("repair_incomplete");
    expect(result.verificationMeta).not.toHaveProperty("repairDefects");
    expect(result.repairDefects).toEqual({
      unknownCount: 2,
      excludedCount: 0,
      duplicateAddCount: 0,
      duplicateRemovalCount: 0,
      invalidRemovalCount: 1,
      invalidMoveCount: 1,
      prereqViolationCount: 1,
      ineligibleCount: 0,
      applyGuardTypes: ["workload_overload"],
      newBlockingTypes: ["category_low"],
    });
    const serialized = JSON.stringify(result.repairDefects);
    for (const leak of ["GHOST1", "AE9", "AE8", "AE7", "compulsory", "offered"]) {
      expect(serialized).not.toContain(leak);
    }
  });

  it("falls back to deterministic repair when the corrective retry also fails verification", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS2"]))
      .mockReturnValueOnce(OK_VERIFICATION);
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
    });
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(mockRepairSuggestions).toHaveBeenCalledTimes(1);
    expect(result.courses).toEqual([{ code: "AE1", reason: "topped up" }]);
    expect(result.verifyStatus).toBe("repaired");
  });

  // Regression: the repaired set is a valid suggestion that simply doesn't
  // finish the degree (fresh plan, 12/60 EC). This must return the courses with
  // a non-blocking planIncomplete advisory — NOT degraded, which api/agent.js
  // turns into a 422 with the courses blanked.
  it("does not degrade when the repaired set is valid but the plan is still incomplete", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(incompletePlanVerification());
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"here you go","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: [{ code: "AE1", reason: "topped up" }],
      removes: [],
      dropped: ["BOGUS"],
    });

    const result = await verifyAndRepairAgentSuggestions(baseParams);

    expect(result.courses).toEqual([{ code: "AE1", reason: "topped up" }]);
    expect(result.verifyStatus).toBe("repaired");
    expect(result.verificationMeta.degraded).toBe(false);
    expect(result.verificationMeta.degradedReason).toBeUndefined();
    expect(result.verificationMeta.planIncomplete).toEqual({
      band: { sum: 12, min: 60, max: 65 },
      findings: ["total_ec_low"],
      // Pre-existing here: newBlockingFindings is empty on incompletePlanVerification.
      newFindingTypes: [],
    });
  });

  // Root-cause regression for the 2026-08-07/2026-09-07 tudelft incidents:
  // a repair that changes NOTHING (no adds/removes/moves survive) because the
  // plan is stuck on something pre-existing must be flagged degraded (so the
  // client/telemetry know it isn't finished) WITHOUT being classified the
  // same as a genuinely defective repair — api/agent.js's hard 422
  // ("The AI could not produce a fully verified repair. Manual review is
  // required.") keys specifically off degradedReason "repair_incomplete",
  // and this case must not trip it.
  it("W-PLAN-INCOMPLETE: an empty-handed repair on a pre-existing incomplete plan degrades as 'plan_incomplete', not 'repair_incomplete'", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      // Repair's re-verify: the (empty) repaired set is itself valid
      // (suggestionOk true — nothing to be invalid about), but the plan
      // remains incomplete for reasons that predate this call.
      .mockReturnValueOnce(incompletePlanVerification());
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    // The deterministic repair finds nothing safe to add — the pool is
    // exhausted, or every remaining candidate would violate a rule.
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: ["BOGUS"] });

    const result = await verifyAndRepairAgentSuggestions(baseParams);

    expect(result.courses).toEqual([]);
    expect(result.remove).toEqual([]);
    expect(result.verificationMeta.degraded).toBe(true);
    expect(result.verificationMeta.degradedReason).toBe("plan_incomplete");
    expect(result.verificationMeta.planIncomplete).toEqual({
      band: { sum: 12, min: 60, max: 65 },
      findings: ["total_ec_low"],
      newFindingTypes: [],
    });
  });

  // 2026-09-27, TUM "Suggest for me": the repair placed MW0007 in Sem 3 and
  // MW0877 (which requires it) in Sem 4, but the placements were stripped on
  // the way to the re-verify. The re-verify re-placed all 16 adds by its own
  // heuristic, put MW0877 first, flagged the prerequisite ordering, and the
  // student got "The AI could not produce a fully verified repair" on a
  // package that was valid as the repair built it.
  it("REPAIR-PLACEMENT: re-verifies and stamps the repair's adds at the periods the repair chose", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(failedVerification(["BOGUS"]))
      .mockReturnValueOnce(OK_VERIFICATION);
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: [
        { code: "PRE", reason: "a", assignedQ: 3, provenance: "auto" },
        { code: "POST", reason: "b", assignedQ: 4, provenance: "auto" },
      ],
      removes: [],
      dropped: ["BOGUS"],
    });

    const result = await verifyAndRepairAgentSuggestions(baseParams);

    const reVerifyAdds = mockVerifySuggestions.mock.calls.at(-1)[0].adds;
    expect(reVerifyAdds.map((a) => [a.code, a.assignedQ])).toEqual([
      ["PRE", 3],
      ["POST", 4],
    ]);
    const stampedAdds = mockStampPlacementQuarters.mock.calls.at(-1)[0].adds;
    expect(stampedAdds.map((a) => [a.code, a.assignedQ])).toEqual([
      ["PRE", 3],
      ["POST", 4],
    ]);
    expect(result.verificationMeta.degradedReason).toBeUndefined();
  });

  it("W3-3/H7: skips the corrective retry when too little of the shared deadline remains, falling straight to repair", async () => {
    mockVerifySuggestions.mockReturnValueOnce(failedVerification(["AE1"])).mockReturnValueOnce(OK_VERIFICATION);
    mockRepairSuggestions.mockReturnValue({ adds: [], removes: [], dropped: ["AE1"] });
    const result = await verifyAndRepairAgentSuggestions({ ...baseParams, deadlineMs: Date.now() + 1_000 });
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
    expect(mockRepairSuggestions).toHaveBeenCalledTimes(1);
    expect(result.verifyStatus).toBe("repaired");
  });

  it("CATALOGUE-TRUST-HARDENING: drops a suggested code missing from the DB-authoritative set", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE1"]));
    const result = await verifyAndRepairAgentSuggestions({
      ...baseParams,
      data: {
        text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"real"},{"code":"FAKE-999","reason":"fake"}]}',
        usage: null,
      },
    });
    expect(mockGetAuthoritativeCodeSet).toHaveBeenCalledWith(1);
    expect(result.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(result.verifyStatus).toBe("repaired");
    expect(result.verificationMeta.droppedCodes).toContain("FAKE-999");
  });

  it("skips the DB-authority gate entirely when no authority is available (null)", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(null);
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(result.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(result.verificationMeta.repaired).toBe(false);
  });

  it("stamps placement quarters onto the final courses/remove after verify/repair settle", async () => {
    mockStampPlacementQuarters.mockReturnValue([{ code: "AE1", reason: "x", q: 2, provenance: "ai" }]);
    const result = await verifyAndRepairAgentSuggestions(baseParams);
    expect(mockStampPlacementQuarters).toHaveBeenCalledWith(
      expect.objectContaining({ plan: baseParams.safePlan, allCourses: baseParams.safeAllCourses })
    );
    expect(result.courses).toEqual([{ code: "AE1", reason: "x", q: 2, provenance: "ai" }]);
  });

  it("emits a verify_plan SSE frame only when wantsStream is true", async () => {
    const res = makeRes();
    await verifyAndRepairAgentSuggestions({ ...baseParams, res, wantsStream: true });
    expect(parseSseEvents(res)).toEqual([{ type: "tool", name: "verify_plan", status: "ok" }]);

    const res2 = makeRes();
    await verifyAndRepairAgentSuggestions({ ...baseParams, res: res2, wantsStream: false });
    expect(res2.write).not.toHaveBeenCalled();
  });

  it("skips the entire verify/repair branch when the agent run itself failed (ok:false)", async () => {
    const result = await verifyAndRepairAgentSuggestions({
      ...baseParams,
      ok: false,
      data: { text: "", usage: null },
    });
    expect(mockVerifySuggestions).not.toHaveBeenCalled();
    expect(result.courses).toEqual([]);
    expect(result.verifyStatus).toBe("ok");
  });

  it("skips the verify/repair branch when shouldVerify is false, even on a successful run", async () => {
    const result = await verifyAndRepairAgentSuggestions({ ...baseParams, shouldVerify: false });
    expect(mockVerifySuggestions).not.toHaveBeenCalled();
    expect(mockStampPlacementQuarters).not.toHaveBeenCalled();
    expect(result.courses).toEqual([{ code: "AE1", reason: "x", provenance: "ai" }]);
  });
});

describe("persistAgentResult", () => {
  const baseParams = {
    ok: true,
    status: 200,
    hops: 1,
    courses: [{ code: "AE1", reason: "x", provenance: "ai" }],
    remove: [],
    courseQuality: { AE1: { score: 88, label: "strong_match" } },
    parsed: { reasoning: "r" },
    finalUsage: null,
    verifyStatus: "ok",
    verificationMeta: { repaired: false, droppedCodes: [], adjustedRemovals: [] },
    shouldVerify: true,
    mode: "suggest",
    tenantId: 1,
    user: { id: "u1" },
    model: "gemini-2.5-flash-lite",
    startedAt: Date.now(),
    suggestKey: "test-cache-key",
    safePlan: [],
    safeAllCourses: [],
    assembled: { intent: { trackCode: "ASM", profileCode: "MM", keywords: ["cfd"] } },
    agentCtx: { surfacedCodes: new Set() },
  };

  it("logs the suggestion batch and fetches acceptance stats when courses were suggested for a known tenant", async () => {
    await persistAgentResult(baseParams);
    expect(mockLogSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 1, suggestedCodes: ["AE1"], trackCode: "ASM", profileCode: "MM" })
    );
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
  });

  it("serves acceptance stats from the already-assembled pool instead of a second DB round-trip", async () => {
    await persistAgentResult({
      ...baseParams,
      assembled: {
        ...baseParams.assembled,
        availableElectives: [{ code: "AE1" }, { code: "AE2" }],
        aiCourseStats: { AE1: { accepted: 3, total: 4 }, AE2: { accepted: 1, total: 9 } },
      },
    });
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
  });

  it("still queries when a suggested code is outside the pool that was fetched", async () => {
    await persistAgentResult({
      ...baseParams,
      // AE1 was suggested but never in the elective pool, so its absence from
      // aiCourseStats is uninformative — only the DB can answer.
      assembled: { ...baseParams.assembled, availableElectives: [{ code: "AE2" }], aiCourseStats: {} },
    });
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
  });

  it("swallows a logSuggestion/getCourseAcceptanceRates rejection without throwing", async () => {
    mockLogSuggestion.mockReturnValue(Promise.reject(new Error("db down")));
    mockGetCourseAcceptanceRates.mockRejectedValue(new Error("db down"));
    await expect(persistAgentResult(baseParams)).resolves.toBeDefined();
  });

  it("does not log a suggestion when there's no tenant or no suggested courses", async () => {
    await persistAgentResult({ ...baseParams, tenantId: null });
    expect(mockLogSuggestion).not.toHaveBeenCalled();
    mockLogSuggestion.mockClear();
    await persistAgentResult({ ...baseParams, courses: [] });
    expect(mockLogSuggestion).not.toHaveBeenCalled();
  });

  it("W3-2/H4b: counts a suggested code as a pool-miss only when absent from surfacedCodes/plan/mandatory courses", async () => {
    const params = {
      ...baseParams,
      courses: [
        { code: "AE1", reason: "surfaced" },
        { code: "AE2", reason: "already-in-plan" },
        { code: "AE3", reason: "mandatory" },
        { code: "AE4", reason: "never surfaced" },
      ],
      safePlan: [{ course: { code: "AE2" }, assignedQ: 1 }],
      safeAllCourses: [{ code: "AE3", type: "core" }],
      agentCtx: { surfacedCodes: new Set(["AE1"]) },
    };
    await persistAgentResult(params);
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({ extra: expect.objectContaining({ poolMissCount: 1 }) })
    );
  });

  it("logs a degraded verified response using the student-visible 422 status", async () => {
    await persistAgentResult({
      ...baseParams,
      courses: [],
      courseQuality: {},
      verificationMeta: { ...baseParams.verificationMeta, degraded: true },
      suggestKey: null,
    });
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(expect.objectContaining({ status: 422 }));
  });

  // A served (200, cached) no_model_output run whose fallback repair also
  // failed re-verify: the defect summary goes to ai_call and nowhere else.
  it("forwards repairDefects to the ai_call event only — never into the cached body — and null when there are none", async () => {
    const repairDefects = { unknownCount: 1, applyGuardTypes: [], newBlockingTypes: ["category_low"] };
    await persistAgentResult({
      ...baseParams,
      verifyStatus: "failed",
      verificationMeta: {
        repaired: true,
        droppedCodes: [],
        adjustedRemovals: [],
        degraded: true,
        degradedReason: "no_model_output",
      },
      repairDefects,
    });
    expect(mockLogAiCallEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ extra: expect.objectContaining({ repairDefects }) })
    );
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockPutSuggestCached.mock.calls[0][2])).not.toContain("repairDefects");
    await persistAgentResult(baseParams);
    expect(mockLogAiCallEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ extra: expect.objectContaining({ repairDefects: null }) })
    );
  });

  it("caches the final response only after verify/repair settled, keyed by suggestKey", async () => {
    await persistAgentResult(baseParams);
    expect(mockPutSuggestCached).toHaveBeenCalledWith(
      "test-cache-key",
      1,
      expect.objectContaining({
        reasoning: "r",
        courses: baseParams.courses,
        remove: [],
        _courseQuality: baseParams.courseQuality,
        _hops: 1,
        promptVersion: "p1",
        verification: baseParams.verificationMeta,
      })
    );
  });

  it("never caches on a failed run or when there's no suggestKey (coach mode)", async () => {
    await persistAgentResult({ ...baseParams, ok: false });
    expect(mockPutSuggestCached).not.toHaveBeenCalled();
    mockPutSuggestCached.mockClear();
    await persistAgentResult({ ...baseParams, suggestKey: null });
    expect(mockPutSuggestCached).not.toHaveBeenCalled();
  });

  it("omits the verification field from the cached payload when shouldVerify is false (coach's own contract)", async () => {
    await persistAgentResult({ ...baseParams, shouldVerify: false });
    const [, , payload] = mockPutSuggestCached.mock.calls[0];
    expect(payload.verification).toBeUndefined();
  });

  it("always logs exactly one ai_call event with the expected analytics fields", async () => {
    await persistAgentResult(baseParams);
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 1,
        status: 200,
        mode: "agent:suggest",
        model: "gemini-2.5-flash-lite",
        extra: expect.objectContaining({
          hops: 1,
          verifyStatus: "ok",
          repaired: false,
          droppedCount: 0,
          promptVersion: "p1",
          durationMs: expect.any(Number),
          degraded: false,
          averageQuality: 88,
          strongMatchCount: 1,
          // AE1 isn't in agentCtx.surfacedCodes/safePlan/safeAllCourses in
          // this fixture, so it counts as a pool-miss — see the dedicated
          // W3-2/H4b test above for the counting logic itself.
          poolMissCount: 1,
          // Diagnostic detail persistAgentResult forwards from verificationMeta
          // (2026-08-07/2026-09-07 tudelft incidents — see its doc comment).
          // This is a direct regression test: it must fail against the old
          // code, which never forwarded any of these five fields.
          degradedReason: null,
          droppedCodes: [],
          droppedCodesTruncated: 0,
          adjustedRemovals: [],
          planIncompleteFindings: [],
        }),
      })
    );
  });
});

// "Suggest for me" shows 5 cards per click (founder, 2026-09-27): the client
// sends maxAdds, and only suggest mode honours it.
describe("maxAdds (Suggest for me cap)", () => {
  const req = (body) => ({ body, headers: {} });
  const codes = ["A1", "A2", "A3", "A4", "A5", "A6", "A7"];
  const params = (maxAdds) => ({
    res: makeRes(),
    wantsStream: false,
    ok: true,
    data: {
      text: JSON.stringify({ reasoning: "r", courses: codes.map((code) => ({ code, reason: "x" })), remove: [] }),
      usage: null,
    },
    shouldVerify: true,
    safePlan: [],
    safeRulesConfig: {},
    safeAllCourses: codes.map((code) => ({ code, name: code, ec: 5, quarters: [1], span: 1, type: "elective" })),
    assembled: { intent: { trackCode: "ASM", profileCode: "MM" } },
    system: "SYSTEM",
    userTurnContent: `TASK${OUTPUT_INSTRUCTION}`,
    model: "gemini-2.5-flash-lite",
    finalTemperature: 0.2,
    max_tokens: 1024,
    deadlineMs: Date.now() + 55_000,
    tenantId: 1,
    rankedTopUpPool: [],
    maxAdds,
  });

  it("parses a positive integer in suggest mode, clamped to the ceiling", () => {
    expect(parseAgentRequest(req({ mode: "suggest", maxAdds: 5 })).maxAdds).toBe(5);
    expect(parseAgentRequest(req({ mode: "suggest", maxAdds: 50 })).maxAdds).toBe(10);
    for (const junk of [0, -1, 2.5, "five", null]) {
      expect(parseAgentRequest(req({ mode: "suggest", maxAdds: junk })).maxAdds).toBeUndefined();
    }
    expect(parseAgentRequest(req({ mode: "coach", message: "fix", maxAdds: 5 })).maxAdds).toBeUndefined();
  });

  it("keys a capped request apart from an uncapped one", async () => {
    const probe = {
      mode: "suggest",
      tenantId: 1,
      user: { id: "u1" },
      body: {},
      safePlan: [],
      safeRulesConfig: {},
      safeAllCourses: [],
      rawIntent: {},
      message: "hi",
      excludeCodes: [],
      targetCategories: [],
      locale: "en",
      model: "gemini-2.5-flash-lite",
      finalTemperature: 0.2,
      completedCredits: [],
      completedCodes: new Set(),
    };
    await probeAgentSuggestCache({ ...probe, maxAdds: 5 });
    await probeAgentSuggestCache(probe);
    const [capped, uncapped] = mockCheapSuggestCacheKey.mock.calls.map(([c]) => c.intent.maxAdds);
    expect(capped).toBe(5);
    expect(uncapped).toBeNull();
  });

  it("serves at most maxAdds courses and reports what the capped plan still lacks", async () => {
    mockVerifySuggestions.mockReturnValueOnce(OK_VERIFICATION).mockReturnValueOnce(incompletePlanVerification());
    const result = await verifyAndRepairAgentSuggestions(params(5));
    expect(result.courses.map((c) => c.code)).toEqual(["A1", "A2", "A3", "A4", "A5"]);
    expect(result.verificationMeta.planIncomplete.band).toEqual({ sum: 12, min: 60, max: 65 });
    expect(result.verificationMeta.droppedCodes).toEqual([]);
  });

  it("serves the whole package when no cap is asked for, or when the capped one does not verify", async () => {
    expect((await verifyAndRepairAgentSuggestions(params(undefined))).courses).toHaveLength(7);

    mockVerifySuggestions
      .mockReturnValueOnce(OK_VERIFICATION)
      .mockReturnValueOnce(failedVerification(["A1"]))
      .mockReturnValueOnce(failedVerification(["A1"]));
    expect((await verifyAndRepairAgentSuggestions(params(5))).courses).toHaveLength(7);
  });

  // TUM 8-11 Oct 2026: 9 of 22 suggest 422s were packages whose 5-card cap
  // verified fine, but capVerifiedPackage kept the UNCAPPED package's
  // degraded/"repair_incomplete" verdict, so api/agent.js 422'd a valid answer
  // (the rows carried planIncompleteFindings, which only a passing capped
  // check sets).
  it("drops the uncapped repair's failure verdict when the capped package verifies", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // model output
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // corrective retry
      .mockReturnValueOnce(failedVerification(["A7"])) // repair re-verify (uncapped)
      .mockReturnValueOnce(incompletePlanVerification()); // capped package
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"still bad","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: codes.map((code) => ({ code, reason: "x", provenance: "ai" })),
      removes: [],
      dropped: ["BOGUS"],
    });
    const result = await verifyAndRepairAgentSuggestions(params(5));
    expect(result.courses).toHaveLength(5);
    expect(result.verifyStatus).toBe("repaired");
    expect(result.verificationMeta.degraded).toBe(false);
    expect(result.verificationMeta).not.toHaveProperty("degradedReason");
    expect(result.verificationMeta).not.toHaveProperty("repairDefects");
    expect(result.verificationMeta.planIncomplete.findings).toEqual(["total_ec_low"]);
    expect(result.verificationMeta.droppedCodes).toEqual(["BOGUS"]);
  });

  it("clears droppedSwaps when only the adds-only capped package verifies — no swap sentence about a removal that is gone", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // model output
      .mockReturnValueOnce(failedVerification(["BOGUS"])) // corrective retry
      .mockReturnValueOnce(OK_VERIFICATION) // repair re-verify (uncapped)
      .mockReturnValueOnce(failedVerification([])) // capped WITH the removal
      .mockReturnValueOnce(incompletePlanVerification()); // capped, adds only
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"swap X for Y","courses":[{"code":"BOGUS","reason":"z"}],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: codes.map((code) => ({ code, reason: "x", provenance: "ai" })),
      removes: [{ code: "OLD1", reason: "make room", provenance: "auto" }],
      dropped: ["BOGUS"],
      droppedSwaps: [{ code: "OLD2", swapFor: "BOGUS", replacement: null, removedAlone: true, broken: null }],
    });
    const result = await verifyAndRepairAgentSuggestions(params(5));
    expect(result.remove).toEqual([]);
    expect(result.courses).toHaveLength(5);
    expect(result.verificationMeta).not.toHaveProperty("droppedSwaps");
  });

  it("keeps a no_model_output verdict through the cap — provenance, not a defect", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce(failedVerification([])) // empty model output
      .mockReturnValueOnce(failedVerification([])) // empty corrective retry
      .mockReturnValueOnce(OK_VERIFICATION) // repair re-verify
      .mockReturnValueOnce(OK_VERIFICATION); // capped package
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[],"remove":[]}',
      usage: null,
    });
    mockRepairSuggestions.mockReturnValue({
      adds: codes.map((code) => ({ code, reason: "x", provenance: "ai" })),
      removes: [],
      dropped: [],
    });
    const result = await verifyAndRepairAgentSuggestions({
      ...params(5),
      data: { text: '{"reasoning":"","courses":[],"remove":[]}', usage: null },
    });
    expect(result.courses).toHaveLength(5);
    expect(result.verificationMeta.degraded).toBe(true);
    expect(result.verificationMeta.degradedReason).toBe("no_model_output");
  });
});
