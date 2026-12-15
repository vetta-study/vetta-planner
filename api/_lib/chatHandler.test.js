import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Unit tests for api/_lib/chatHandler.js's exported functions ────────────
// api/chat.test.js already covers this module black-box, wired together
// through the route handler. This file adds function-level coverage: return
// values, branch combinations, and call-arg assertions for each exported
// step (validate -> resolve tenant/budget -> build prompt -> call model ->
// verify/repair -> persist), with every sibling module mocked the same way
// api/chat.test.js and api/_lib/aiRequestGuard.test.js already do.
//
// Scope note: the signed-out refusal lives in aiRequestGuard.js (already
// covered by aiRequestGuard.test.js), not in chatHandler.js — grepped, zero
// hits here. chatHandler.js also has no streaming path (single non-streaming
// callModelGuarded await). Neither is exercised below; see the report.

// Multi-semester tenant-flag gate (buildChatPrompt) — a queue of rows
// returned by the one guarded `db.select().from(tenants).where(...).limit(1)`
// lookup. Defaults to "no row" (tenant not found / lookup skipped), which
// resolves to multiSemesterOn:false — the same as every pre-existing test
// below that never touches periodCount gating.
let tenantRowQueue = [];
const mockTenantSelect = vi.fn();
vi.mock("../../db/client.js", () => ({
  getDb: () => ({ select: (...a) => mockTenantSelect(...a) }),
  schema: {
    tenants: { id: "tenants.id", featureFlags: "tenants.featureFlags", rulesConfig: "tenants.rulesConfig" },
  },
}));
vi.mock("drizzle-orm", () => ({ and: (...a) => ({ and: a }), eq: (a, b) => ({ eq: [a, b] }) }));

const mockGetCourseAcceptanceRates = vi.fn();
const mockLogSuggestion = vi.fn();
vi.mock("./affinity.js", () => ({
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
  logSuggestion: (...a) => mockLogSuggestion(...a),
}));

const mockCallModelGuarded = vi.fn();
vi.mock("./aiProvider.js", async () => {
  const actual = await vi.importActual("./aiProvider.js");
  return {
    ...actual,
    callModelGuarded: (...a) => mockCallModelGuarded(...a),
    GEMINI_MODELS: { suggest: "suggest-model", coach: "coach-model", planCheck: "plancheck-model" },
    GEMINI_TEMPERATURES: { suggest: 0.2, coach: 0.7, planCheck: 0.2 },
  };
});

const mockComputeAiRemaining = vi.fn();
const mockGuardTenantBudget = vi.fn();
const mockLogAiCallEvent = vi.fn();
const mockLogCacheHitEvent = vi.fn();
const mockLogRateLimitedEvent = vi.fn();
const mockResolveTenantId = vi.fn();
vi.mock("./aiRequestGuard.js", () => ({
  computeAiRemaining: (...a) => mockComputeAiRemaining(...a),
  estimateTokens: (text) => Math.ceil(String(text ?? "").length / 4),
  guardTenantBudget: (...a) => mockGuardTenantBudget(...a),
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
  logCacheHitEvent: (...a) => mockLogCacheHitEvent(...a),
  logRateLimitedEvent: (...a) => mockLogRateLimitedEvent(...a),
  resolveTenantId: (...a) => mockResolveTenantId(...a),
  SUGGEST_CONTENT_TOKEN_BUDGET: 30_000,
}));

const mockCheapSuggestCacheKey = vi.fn();
const mockGetSuggestCached = vi.fn();
const mockPutSuggestCached = vi.fn();
vi.mock("./aiResponseCache.js", () => ({
  cheapSuggestCacheKey: (...a) => mockCheapSuggestCacheKey(...a),
  getCached: (...a) => mockGetSuggestCached(...a),
  putCached: (...a) => mockPutSuggestCached(...a),
}));

// aiSchemas.js is a static object module (SUGGESTION_RESPONSE_FORMAT is
// env-gated but not a function) — kept real/unmocked, same as api/chat.test.js.

const mockAssembleContext = vi.fn();
const mockBuildSuggestionPrompt = vi.fn();
vi.mock("./assembleContext.js", () => ({
  assembleContext: (...a) => mockAssembleContext(...a),
  buildSuggestionPrompt: (...a) => mockBuildSuggestionPrompt(...a),
  PROMPT_VERSION: "p1",
}));

const mockGetAuthoritativeCodeSet = vi.fn();
vi.mock("./authoritativeCourseCodes.js", async () => {
  const actual = await vi.importActual("./authoritativeCourseCodes.js");
  return {
    ...actual,
    getAuthoritativeCodeSet: (...a) => mockGetAuthoritativeCodeSet(...a),
  };
});

const mockGetDismissedCourseCodes = vi.fn();
vi.mock("./dismissedCourses.js", () => ({
  getDismissedCourseCodes: (...a) => mockGetDismissedCourseCodes(...a),
}));

const mockExtractKeywords = vi.fn();
vi.mock("./keywords.js", () => ({
  extractKeywords: (...a) => mockExtractKeywords(...a),
}));

const mockLogServerEvent = vi.fn();
vi.mock("./logServerEvent.js", () => ({
  logServerEvent: (...a) => mockLogServerEvent(...a),
}));

const mockStampPlacementQuarters = vi.fn();
// persistSuggestion stays REAL: it only sequences the affinity/cache/
// aiRequestGuard calls, which are mocked above/below, so assertions on those
// mocks keep covering the persist step.
vi.mock("./suggestionPipeline.js", async (importOriginal) => ({
  ...(await importOriginal()),
  stampPlacementQuarters: (...a) => mockStampPlacementQuarters(...a),
}));

const mockDeriveEcTarget = vi.fn();
const mockDeriveMaxTokens = vi.fn();
const mockRepairSuggestions = vi.fn();
const mockVerifySuggestions = vi.fn();
vi.mock("./suggestionVerifier.js", () => ({
  deriveEcTarget: (...a) => mockDeriveEcTarget(...a),
  deriveMaxTokens: (...a) => mockDeriveMaxTokens(...a),
  repairSuggestions: (...a) => mockRepairSuggestions(...a),
  verifySuggestions: (...a) => mockVerifySuggestions(...a),
}));

const mockResolveTenantCourses = vi.fn();
vi.mock("./tenantCatalogueCache.js", () => ({
  resolveTenantCourses: (...a) => mockResolveTenantCourses(...a),
}));

import {
  buildChatPrompt,
  persistChatResult,
  resolveChatTenantAndBudget,
  respondWithCachedSuggestion,
  runChatModel,
  validateChatRequest,
  verifyAndRepairChatSuggestion,
} from "./chatHandler.js";

function makeReq(body) {
  return { body, headers: {}, socket: {} };
}

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body) => {
    res.body = body;
    return res;
  });
  return res;
}

beforeEach(() => {
  vi.resetAllMocks();
  tenantRowQueue = [];
  mockTenantSelect.mockImplementation(() => ({
    from: () => ({
      where: () => ({
        limit: () => Promise.resolve(tenantRowQueue.shift() ?? []),
      }),
    }),
  }));
  mockGetCourseAcceptanceRates.mockResolvedValue({});
  mockLogSuggestion.mockReturnValue(Promise.resolve());
  mockComputeAiRemaining.mockReturnValue(5);
  mockGuardTenantBudget.mockResolvedValue(null);
  mockResolveTenantId.mockResolvedValue(1);
  mockCheapSuggestCacheKey.mockReturnValue("test-cache-key");
  mockGetSuggestCached.mockResolvedValue(null);
  mockAssembleContext.mockResolvedValue({});
  mockBuildSuggestionPrompt.mockReturnValue({ system: "SYSTEM PROMPT", message: "MSG", electivesPool: [] });
  mockGetAuthoritativeCodeSet.mockResolvedValue(null);
  mockGetDismissedCourseCodes.mockResolvedValue([]);
  mockExtractKeywords.mockReturnValue([]);
  mockDeriveEcTarget.mockReturnValue({ min: 0, max: 8 });
  mockDeriveMaxTokens.mockReturnValue(2000);
  mockResolveTenantCourses.mockImplementation((_tenantId, body) => body?.allCourses || []);
});

// ── validateChatRequest (pure) ──────────────────────────────────────────────
describe("validateChatRequest", () => {
  it("returns ok with the default max_tokens when omitted", () => {
    const req = makeReq({ mode: "suggest", plan: [], messages: [{ role: "user", content: "hi" }] });
    expect(validateChatRequest(req)).toEqual({
      ok: true,
      messages: req.body.messages,
      rawMaxTokens: 1500,
    });
  });

  it("rejects a missing messages field", () => {
    expect(validateChatRequest(makeReq({}))).toEqual({ ok: false, status: 400, error: "Invalid request body" });
  });

  // An empty array cleared the isArray check and reached the provider — a
  // contentless conversation billed as a real round trip. Confirmed live before
  // the fix: an anonymous POST with `messages: []` returned Gemini's own
  // INVALID_ARGUMENT error, which only happens once the call has gone out.
  it("rejects an empty messages array before any model call", () => {
    expect(validateChatRequest(makeReq({ messages: [] }))).toEqual({
      ok: false,
      status: 400,
      error: "Missing message content",
    });
  });

  it("rejects a non-array messages field", () => {
    expect(validateChatRequest(makeReq({ messages: "nope" }))).toEqual({
      ok: false,
      status: 400,
      error: "Invalid request body",
    });
  });

  it("rejects more than 10 messages", () => {
    const messages = Array.from({ length: 11 }, (_, i) => ({ role: "user", content: `m${i}` }));
    expect(validateChatRequest(makeReq({ messages }))).toEqual({
      ok: false,
      status: 400,
      error: "Too many messages",
    });
  });

  it("accepts exactly 10 messages", () => {
    const messages = Array.from({ length: 10 }, (_, i) => ({ role: "user", content: `m${i}` }));
    expect(validateChatRequest(makeReq({ mode: "suggest", plan: [], messages })).ok).toBe(true);
  });

  it("rejects content whose estimated tokens exceed the budget", () => {
    const big = "a".repeat(120_001); // ceil(120001/4) = 30001 > 30000
    const req = makeReq({ messages: [{ role: "user", content: big }] });
    expect(validateChatRequest(req)).toEqual({ ok: false, status: 400, error: "Message content too large" });
  });

  it("rejects an allCourses array over 3000 entries", () => {
    const allCourses = Array.from({ length: 3001 }, (_, i) => ({ code: `C${i}` }));
    const req = makeReq({ messages: [{ role: "user", content: "hi" }], allCourses });
    expect(validateChatRequest(req)).toEqual({ ok: false, status: 400, error: "Course catalogue too large" });
  });

  it("accepts exactly 3000 allCourses entries", () => {
    const allCourses = Array.from({ length: 3000 }, (_, i) => ({ code: `C${i}` }));
    const req = makeReq({ mode: "suggest", plan: [], messages: [{ role: "user", content: "hi" }], allCourses });
    expect(validateChatRequest(req).ok).toBe(true);
  });

  // Register OPEN-32: only the server-built suggest flow may reach the model.
  it.each([
    ["planCheck", { mode: "planCheck", plan: [] }],
    ["coach", { mode: "coach", plan: [] }],
    ["suggest without a plan", { mode: "suggest" }],
    ["no mode and no suggestion markers", { plan: [] }],
  ])("refuses %s with 400", (_label, extra) => {
    const req = makeReq({ ...extra, messages: [{ role: "user", content: "hi" }] });
    expect(validateChatRequest(req)).toEqual({
      ok: false,
      status: 400,
      error: 'Unsupported request: /api/chat only serves mode "suggest" with a plan',
    });
  });

  it("accepts a sniffed suggestion prompt with a plan when mode is absent", () => {
    const content = "Available electives: []\nJSON only";
    expect(validateChatRequest(makeReq({ plan: [], messages: [{ role: "user", content }] })).ok).toBe(true);
  });
});

// ── resolveChatTenantAndBudget ──────────────────────────────────────────────
describe("resolveChatTenantAndBudget", () => {
  it("resolves tenantId and returns ok when the budget guard is clear", async () => {
    mockResolveTenantId.mockResolvedValue(7);
    mockGuardTenantBudget.mockResolvedValue(null);
    const result = await resolveChatTenantAndBudget({ req: makeReq({}), user: null });
    expect(result).toEqual({ ok: true, tenantId: 7 });
    expect(mockGuardTenantBudget).toHaveBeenCalledWith(7);
  });

  // Fail-closed, replacing an earlier test that pinned the opposite. Proceeding
  // tenant-less put the call outside every tenant-scoped control: both
  // guardTenantBudget and checkTenantTokenBudget short-circuit to "allowed" on a
  // null tenantId, so naming a tenant the resolver deliberately refuses
  // (e.g. a signed-out caller) disabled the
  // tenant spend cap outright and logged the spend against tenant_id NULL.
  it("refuses with 404 when resolveTenantId throws", async () => {
    mockResolveTenantId.mockRejectedValue(new Error("db down"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await resolveChatTenantAndBudget({ req: makeReq({}), user: null });
    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
    expect(mockGuardTenantBudget).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("refusing the request"), expect.any(String));
    warnSpy.mockRestore();
  });

  it("refuses with 404 when resolveTenantId returns null (no signed-in caller or unknown tenant)", async () => {
    mockResolveTenantId.mockResolvedValue(null);
    const result = await resolveChatTenantAndBudget({ req: makeReq({ tenant: "tum" }), user: null });
    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
    // The budget guard is never consulted, because there is no tenant to bill.
    expect(mockGuardTenantBudget).not.toHaveBeenCalled();
  });

  it("returns the budget block and logs a rate_limited event when the tenant budget is blocked", async () => {
    mockResolveTenantId.mockResolvedValue(3);
    mockGuardTenantBudget.mockResolvedValue({
      status: 429,
      error: "Tenant AI budget exhausted",
      reason: "tenant_token_budget",
    });
    const result = await resolveChatTenantAndBudget({ req: makeReq({}), user: { id: "u1" } });
    expect(result).toEqual({ ok: false, status: 429, error: "Tenant AI budget exhausted" });
    expect(mockLogRateLimitedEvent).toHaveBeenCalledWith({
      tenantId: 3,
      userId: "u1",
      reason: "tenant_token_budget",
      mode: null,
      authed: true,
    });
  });

  it("defaults the logged reason to tenant_token_budget when the guard block omits one", async () => {
    mockResolveTenantId.mockResolvedValue(3);
    mockGuardTenantBudget.mockResolvedValue({ status: 429, error: "blocked" });
    await resolveChatTenantAndBudget({ req: makeReq({}), user: null });
    expect(mockLogRateLimitedEvent).toHaveBeenCalledWith(expect.objectContaining({ reason: "tenant_token_budget" }));
  });
});

// ── buildChatPrompt ──────────────────────────────────────────────────────────
describe("buildChatPrompt", () => {
  it("passes non-suggest messages through unchanged with no system prompt assembled", async () => {
    const req = makeReq({ mode: "coach", messages: [{ role: "user", content: "hello" }] });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.isSuggestFlow).toBe(false);
    expect(result.finalMessages).toEqual(req.body.messages);
    expect(result.system).toBeUndefined();
    expect(result.electivesPool).toEqual([]);
    expect(result.fullCatalogue).toEqual([]);
    expect(mockAssembleContext).not.toHaveBeenCalled();
  });

  it("strips messages with roles other than user/assistant", async () => {
    const req = makeReq({
      mode: "planCheck",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
        { role: "assistant", content: "hey" },
      ],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.safeMessages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hey" },
    ]);
  });

  it("clamps an explicit max_tokens to the dynamic ceiling", async () => {
    mockDeriveMaxTokens.mockReturnValue(2000);
    const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], max_tokens: 5000 });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 5000,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.max_tokens).toBe(2000);
  });

  it("uses the explicit max_tokens when it is under the dynamic ceiling", async () => {
    mockDeriveMaxTokens.mockReturnValue(2000);
    const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], max_tokens: 800 });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 800,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.max_tokens).toBe(800);
  });

  it("falls back to the dynamic ceiling when max_tokens is omitted", async () => {
    mockDeriveMaxTokens.mockReturnValue(1700);
    const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }] });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.max_tokens).toBe(1700);
  });

  it("resolves the suggest mode to the suggest model/temperature", async () => {
    const req = makeReq({ mode: "suggest", messages: [{ role: "user", content: "hi" }] });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.safeModel).toBe("suggest-model");
    expect(result.temperature).toBe(0.2);
  });

  it("warns and falls back to content-sniffing when mode is invalid", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const req = makeReq({ mode: "bogus", messages: [{ role: "user", content: "plain text" }] });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.chatMode).toBe("planCheck");
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("falling back to content-sniffing regex"));
    warnSpy.mockRestore();
  });

  it("returns a cache hit without calling assembleContext when a non-empty cached suggestion exists", async () => {
    mockGetSuggestCached.mockResolvedValue({
      content: [{ type: "text", text: '{"reasoning":"cached","courses":[{"code":"AE1"}]}' }],
    });
    const req = makeReq({
      mode: "suggest",
      plan: [],
      rulesConfig: {},
      allCourses: [],
      messages: [{ role: "user", content: "hi" }],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.cacheHit).toBe(true);
    expect(result.cached).toBeDefined();
    expect(mockAssembleContext).not.toHaveBeenCalled();
    expect(mockLogCacheHitEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 1, mode: "interest" }));
  });

  it("treats a cache entry with no courses and no reasoning as a miss", async () => {
    mockGetSuggestCached.mockResolvedValue({ content: [{ type: "text", text: '{"reasoning":"","courses":[]}' }] });
    const req = makeReq({
      mode: "suggest",
      plan: [],
      rulesConfig: {},
      allCourses: [],
      messages: [{ role: "user", content: "hi" }],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.cacheHit).toBe(false);
    expect(mockAssembleContext).toHaveBeenCalled();
  });

  it("skips the cache probe entirely when the dismissed-codes fetch fails", async () => {
    mockGetDismissedCourseCodes.mockRejectedValue(new Error("db down"));
    const req = makeReq({
      mode: "suggest",
      plan: [],
      rulesConfig: {},
      allCourses: [],
      messages: [{ role: "user", content: "hi" }],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 1,
      user: null,
      locale: "en",
    });
    expect(result.suggestKey).toBeNull();
    expect(mockGetSuggestCached).not.toHaveBeenCalled();
  });

  it("skips the cache key entirely when there is no tenantId", async () => {
    const req = makeReq({
      mode: "suggest",
      plan: [],
      rulesConfig: {},
      allCourses: [],
      messages: [{ role: "user", content: "hi" }],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: null,
      user: null,
      locale: "en",
    });
    expect(result.suggestKey).toBeNull();
    expect(mockGetSuggestCached).not.toHaveBeenCalled();
  });

  it("assembles context and builds the suggestion prompt on a cache miss", async () => {
    mockBuildSuggestionPrompt.mockReturnValue({ system: "SYS", message: "MSG", electivesPool: [{ code: "AE9" }] });
    const req = makeReq({
      mode: "suggest",
      plan: [{ code: "AE0" }],
      rulesConfig: { minTotalEC: 0 },
      allCourses: [{ code: "AE9" }],
      messages: [{ role: "user", content: "hi" }],
    });
    const result = await buildChatPrompt({
      req,
      messages: req.body.messages,
      rawMaxTokens: 1500,
      tenantId: 5,
      user: null,
      locale: "en",
    });
    expect(mockAssembleContext).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 5,
        plan: req.body.plan,
        // The client's rulesConfig plus the server-derived borrowed-electives
        // flag. /api/tenants ships the raw rules_config column, so the client
        // body can never carry it and this route merges it in from the tenant
        // row; no row / flag unset => false, today's behaviour.
        rulesConfig: { ...req.body.rulesConfig, borrowedElectives: false },
      })
    );
    expect(result.isSuggestFlow).toBe(true);
    expect(result.system).toBe("SYS");
    expect(result.finalMessages).toEqual([{ role: "user", content: "MSG" }]);
    expect(result.electivesPool).toEqual([{ code: "AE9" }]);
  });

  // Multi-semester structure gate (docs/archive/multi-semester-structure-plan.md
  // §2) — this handler used to honor req.body.periodCount unconditionally,
  // unlike api/plans.js and api/_lib/agentHandler.js/hydratePlan.js, which
  // both force periodCount back to the tenant's baseCount when
  // featureFlags.multiSemester is off. A direct POST to /api/chat could claim
  // an inflated periodCount for a tenant that never enabled the feature.
  describe("multi-semester periodCount gate", () => {
    it("flag OFF (no tenant row / flag unset): forces periodCount back to baseCount(4) even when the client claims 8", async () => {
      tenantRowQueue = [[]]; // no tenant row found
      const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], periodCount: 8 });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: 7,
        user: null,
        locale: "en",
      });
      expect(result.periodCount).toBe(4);
    });

    it("flag ON: honors the client-supplied periodCount within the tenant's configured bounds", async () => {
      tenantRowQueue = [
        [{ featureFlags: { multiSemester: true }, rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } } }],
      ];
      const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], periodCount: 8 });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: 7,
        user: null,
        locale: "en",
      });
      expect(result.periodCount).toBe(8);
    });

    it("fails CLOSED (multiSemester OFF) when the tenant lookup throws", async () => {
      mockTenantSelect.mockImplementation(() => {
        throw new Error("db down");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], periodCount: 8 });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: 7,
        user: null,
        locale: "en",
      });
      expect(result.periodCount).toBe(4);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("tenant flag lookup failed"), expect.any(String));
      warnSpy.mockRestore();
    });

    it("skips the tenant lookup entirely when there is no tenantId", async () => {
      const req = makeReq({ mode: "planCheck", messages: [{ role: "user", content: "hi" }], periodCount: 8 });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: null,
        user: null,
        locale: "en",
      });
      expect(result.periodCount).toBe(4);
      expect(mockTenantSelect).not.toHaveBeenCalled();
    });

    it("never seeds the clamp bounds from the client: flag-off tenant with no planStructure block still yields 4 when the body smuggles baseCount=50", async () => {
      // Regression: planStructureRules used to be seeded from
      // req.body.rulesConfig.planStructure, so on a tenant row WITHOUT a
      // planStructure block (every flag-off production tenant) the client's
      // own baseCount survived as the sanitizer floor and a direct POST got
      // periodCount=50 out of a flag-OFF tenant.
      tenantRowQueue = [[{ featureFlags: {}, rulesConfig: {} }]]; // tenant row exists, flag off, no planStructure
      const req = makeReq({
        mode: "planCheck",
        messages: [{ role: "user", content: "hi" }],
        periodCount: 50,
        rulesConfig: { planStructure: { baseCount: 50, customMax: 50 } },
      });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: 7,
        user: null,
        locale: "en",
      });
      expect(result.periodCount).toBe(4);
    });

    it("drops client splitCourseCodes entirely when the flag is off (no cache-key fragmentation)", async () => {
      tenantRowQueue = [[]]; // no tenant row — flag off
      const req = makeReq({
        mode: "planCheck",
        messages: [{ role: "user", content: "hi" }],
        splitCourseCodes: ["THESIS", "AE9999"],
      });
      const result = await buildChatPrompt({
        req,
        messages: req.body.messages,
        rawMaxTokens: 1500,
        tenantId: 7,
        user: null,
        locale: "en",
      });
      expect(result.splitCourseCodes).toEqual([]);
    });
  });
});

// ── runChatModel ─────────────────────────────────────────────────────────────
describe("runChatModel", () => {
  const baseArgs = {
    safeModel: "m",
    system: "s",
    finalMessages: [{ role: "user", content: "hi" }],
    max_tokens: 100,
    temperature: 0.2,
    tenantId: 1,
    user: null,
    monthCount: 0,
  };

  it("returns the normalized data shape on a successful call", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"a":1}',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const res = makeRes();
    const result = await runChatModel({
      ...baseArgs,
      res,
      chatMode: "planCheck",
      isSuggestFlow: false,
      suggestKey: null,
    });
    expect(result.degradedServed).toBe(false);
    expect(result.data).toEqual({
      content: [{ type: "text", text: '{"a":1}' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });

  it("returns an empty content array when the model returns no text", async () => {
    mockCallModelGuarded.mockResolvedValue({ ok: false, status: 500, stopReason: "error", text: "", usage: null });
    const res = makeRes();
    const result = await runChatModel({
      ...baseArgs,
      res,
      chatMode: "planCheck",
      isSuggestFlow: false,
      suggestKey: null,
    });
    expect(result.data.content).toEqual([]);
  });

  it("serves a cached suggestion and returns degradedServed:true when the breaker is open", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: false,
      status: 503,
      stopReason: "circuit_open",
      text: "",
      usage: null,
    });
    mockGetSuggestCached.mockResolvedValue({
      content: [{ type: "text", text: '{"reasoning":"cached","courses":[]}' }],
      usage: null,
    });
    const res = makeRes();
    const result = await runChatModel({
      ...baseArgs,
      res,
      chatMode: "suggest",
      isSuggestFlow: true,
      suggestKey: "key1",
    });
    expect(result).toEqual({ degradedServed: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body.degraded).toBe(true);
    expect(mockLogServerEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "ai_degraded_served" }));
  });

  // Register OPEN-32: the route's in-flight slot is released before this
  // function writes the degraded response itself.
  it("calls beforeRespond before writing the degraded cache response", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: false,
      status: 503,
      stopReason: "circuit_open",
      text: "",
      usage: null,
    });
    mockGetSuggestCached.mockResolvedValue({
      content: [{ type: "text", text: '{"reasoning":"cached","courses":[]}' }],
      usage: null,
    });
    const res = makeRes();
    const beforeRespond = vi.fn(async () => {
      expect(res.status).not.toHaveBeenCalled();
    });
    await runChatModel({
      ...baseArgs,
      res,
      chatMode: "suggest",
      isSuggestFlow: true,
      suggestKey: "key1",
      beforeRespond,
    });
    expect(beforeRespond).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("falls through to a normal (empty) response when the breaker is open but no cache row exists", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: false,
      status: 503,
      stopReason: "circuit_open",
      text: "",
      usage: null,
    });
    mockGetSuggestCached.mockResolvedValue(null);
    const res = makeRes();
    const result = await runChatModel({
      ...baseArgs,
      res,
      chatMode: "suggest",
      isSuggestFlow: true,
      suggestKey: "key1",
    });
    expect(result.degradedServed).toBe(false);
    expect(result.data.content).toEqual([]);
  });

  it("never probes the cache when there is no suggestKey, even if the breaker is open", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: false,
      status: 503,
      stopReason: "circuit_open",
      text: "",
      usage: null,
    });
    const res = makeRes();
    const result = await runChatModel({
      ...baseArgs,
      res,
      chatMode: "planCheck",
      isSuggestFlow: false,
      suggestKey: null,
    });
    expect(mockGetSuggestCached).not.toHaveBeenCalled();
    expect(result.degradedServed).toBe(false);
  });

  it("passes the suggestion response format only for suggest mode", async () => {
    mockCallModelGuarded.mockResolvedValue({ ok: true, status: 200, stopReason: "end_turn", text: "{}", usage: null });
    const res = makeRes();
    await runChatModel({ ...baseArgs, res, chatMode: "suggest", isSuggestFlow: true, suggestKey: null });
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({ responseFormat: { type: "json_object" } })
    );

    mockCallModelGuarded.mockClear();
    await runChatModel({ ...baseArgs, res, chatMode: "planCheck", isSuggestFlow: false, suggestKey: null });
    expect(mockCallModelGuarded).toHaveBeenCalledWith(expect.objectContaining({ responseFormat: undefined }));
  });

  it("logs the estimated-vs-actual token comparison only for a suggest flow with usage", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: "{}",
      usage: { input_tokens: 10 },
    });
    const res = makeRes();
    await runChatModel({ ...baseArgs, res, chatMode: "suggest", isSuggestFlow: true, suggestKey: null });
    expect(logSpy).toHaveBeenCalledWith(
      "[chat] suggest prompt token estimate",
      expect.objectContaining({ actualTokens: 10 })
    );
    logSpy.mockClear();

    await runChatModel({ ...baseArgs, res, chatMode: "planCheck", isSuggestFlow: false, suggestKey: null });
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });
});

// ── verifyAndRepairChatSuggestion ────────────────────────────────────────────
describe("verifyAndRepairChatSuggestion", () => {
  it("returns data unchanged when not a suggest flow", async () => {
    const data = { content: [] };
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: false,
      callResult: { ok: true },
      data,
      req: makeReq({}),
      promptFields: null,
      electivesPool: [],
      fullCatalogue: [],
      tenantId: 1,
    });
    expect(result).toBe(data);
    expect(mockVerifySuggestions).not.toHaveBeenCalled();
  });

  it("returns data unchanged when the model call failed", async () => {
    const data = { content: [] };
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: false },
      data,
      req: makeReq({}),
      promptFields: null,
      electivesPool: [],
      fullCatalogue: [],
      tenantId: 1,
    });
    expect(result).toBe(data);
    expect(mockVerifySuggestions).not.toHaveBeenCalled();
  });

  it("builds the verified-ok response shape and tags provenance ai on adds", async () => {
    mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds.map((a) => ({ ...a, q: 1 })));
    const data = {
      content: [{ type: "text", text: '{"reasoning":"fits","courses":[{"code":"AE1","reason":"x"}],"remove":[]}' }],
    };
    const req = makeReq({ plan: [], rulesConfig: {}, allCourses: [] });
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: { trackCode: null, profileCode: null },
      electivesPool: [{ code: "AE1" }],
      fullCatalogue: [],
      tenantId: 1,
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.courses).toEqual([{ code: "AE1", reason: "x", provenance: "ai", q: 1 }]);
    expect(result.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [] });
    expect(result.promptVersion).toBe("p1");
  });

  it("builds the repaired response shape with degradedReason when the re-verify still fails", async () => {
    mockDeriveEcTarget.mockReturnValue({ min: 60, max: 65 });
    mockVerifySuggestions
      .mockReturnValueOnce({ ok: false, invalidRemovals: [{ code: "AE1" }] })
      .mockReturnValueOnce({ ok: false, invalidRemovals: [] });
    mockRepairSuggestions.mockReturnValue({
      adds: [{ code: "AE2", reason: "top-up" }],
      removes: [],
      dropped: ["BOGUS"],
    });
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
    const data = {
      content: [
        {
          type: "text",
          text: '{"reasoning":"fits","courses":[{"code":"BOGUS","reason":"x"}],"remove":[{"code":"AE1","reason":"y"}]}',
        },
      ],
    };
    const req = makeReq({ plan: [], rulesConfig: {}, allCourses: [] });
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: {},
      electivesPool: [],
      fullCatalogue: [{ code: "AE2" }],
      tenantId: 1,
    });
    expect(result.verification.repaired).toBe(true);
    expect(result.verification.droppedCodes).toEqual(["BOGUS"]);
    expect(result.verification.adjustedRemovals).toEqual(["AE1"]);
    expect(result.verification.degraded).toBe(true);
    expect(result.verification.degradedReason).toBe("repair_incomplete");
  });

  it("omits degradedReason when the repaired set re-verifies clean", async () => {
    mockVerifySuggestions
      .mockReturnValueOnce({ ok: false, suggestionOk: false, planComplete: false, invalidRemovals: [] })
      .mockReturnValueOnce({ ok: true, suggestionOk: true, planComplete: true, invalidRemovals: [] });
    mockRepairSuggestions.mockReturnValue({ adds: [{ code: "AE2", reason: "top-up" }], removes: [], dropped: [] });
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
    const data = { content: [{ type: "text", text: '{"reasoning":"fits","courses":[],"remove":[]}' }] };
    const req = makeReq({ plan: [], rulesConfig: {}, allCourses: [] });
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: {},
      electivesPool: [],
      fullCatalogue: [],
      tenantId: 1,
    });
    expect(result.verification.degraded).toBe(false);
    expect(result.verification.degradedReason).toBeUndefined();
  });

  it("drops suggested codes missing from the DB-authoritative set even when verification passes", async () => {
    mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE1"]));
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
    const data = {
      content: [
        {
          type: "text",
          text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"real"},{"code":"FAKE","reason":"fab"}],"remove":[]}',
        },
      ],
    };
    const req = makeReq({ plan: [], rulesConfig: {}, allCourses: [] });
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: {},
      electivesPool: [],
      fullCatalogue: [],
      tenantId: 1,
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toEqual(["AE1"]);
    expect(result.verification.repaired).toBe(true);
    expect(result.verification.droppedCodes).toEqual(["FAKE"]);
  });

  it("skips the authoritative filter when getAuthoritativeCodeSet resolves null", async () => {
    mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
    mockGetAuthoritativeCodeSet.mockResolvedValue(null);
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
    const data = {
      content: [{ type: "text", text: '{"reasoning":"r","courses":[{"code":"ANYTHING","reason":"x"}],"remove":[]}' }],
    };
    const req = makeReq({ plan: [], rulesConfig: {}, allCourses: [] });
    const result = await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: {},
      electivesPool: [],
      fullCatalogue: [],
      tenantId: 1,
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toEqual(["ANYTHING"]);
    expect(result.verification.repaired).toBe(false);
  });

  it("passes the derived verify params through to stampPlacementQuarters", async () => {
    mockDeriveEcTarget.mockReturnValue({ min: 1, max: 2 });
    mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
    mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
    const data = {
      content: [{ type: "text", text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}],"remove":[]}' }],
    };
    const plan = [{ code: "AE0" }];
    const rulesConfig = { minTotalEC: 1 };
    const req = makeReq({ plan, rulesConfig, allCourses: [] });
    await verifyAndRepairChatSuggestion({
      isSuggestFlow: true,
      callResult: { ok: true },
      data,
      req,
      promptFields: { trackCode: "T1", profileCode: "P1" },
      electivesPool: [{ code: "AE1" }],
      fullCatalogue: [],
      tenantId: 1,
    });
    expect(mockStampPlacementQuarters).toHaveBeenCalledWith(
      expect.objectContaining({
        plan,
        // The client's rulesConfig plus the server-derived borrowed-electives
        // flag: the verifier gates on it and the client body cannot carry it.
        // Defaults to false for a legacy caller that passes no flag.
        rulesConfig: { ...rulesConfig, borrowedElectives: false },
        allCourses: [{ code: "AE1" }],
        ecTarget: { min: 1, max: 2 },
        track: "T1",
        profile: "P1",
      })
    );
  });

  // F9 — the verifier must use buildChatPrompt's TENANT-GATED periodCount,
  // never a re-derivation from the client-controlled body: a direct POST with
  // {periodCount:12, rulesConfig:{planStructure:{customMax:12}}} on a
  // flag-off tenant used to buy 12-period validation.
  describe("periodCount trust boundary", () => {
    const suggestionData = () => ({
      content: [{ type: "text", text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}],"remove":[]}' }],
    });

    it("flag-off tenant: verifies against the tenant-gated 4 even when the client claims 12 with matching bounds", async () => {
      mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
      mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
      const req = makeReq({
        plan: [],
        allCourses: [],
        periodCount: 12,
        rulesConfig: { planStructure: { customMax: 12 } },
      });
      await verifyAndRepairChatSuggestion({
        isSuggestFlow: true,
        callResult: { ok: true },
        data: suggestionData(),
        req,
        promptFields: {},
        electivesPool: [],
        fullCatalogue: [],
        tenantId: 1,
        periodCount: 4, // what buildChatPrompt derives for a flag-off tenant
      });
      expect(mockVerifySuggestions).toHaveBeenCalledWith(expect.objectContaining({ periodCount: 4 }));
    });

    it("flag-on tenant: the trusted value passes through unchanged", async () => {
      mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
      mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
      const req = makeReq({ plan: [], allCourses: [], periodCount: 8, rulesConfig: {} });
      await verifyAndRepairChatSuggestion({
        isSuggestFlow: true,
        callResult: { ok: true },
        data: suggestionData(),
        req,
        promptFields: {},
        electivesPool: [],
        fullCatalogue: [],
        tenantId: 1,
        periodCount: 8,
      });
      expect(mockVerifySuggestions).toHaveBeenCalledWith(expect.objectContaining({ periodCount: 8 }));
    });

    it("legacy caller passing no trusted value: body fallback is clamped to the absolute cap of 12", async () => {
      mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
      mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
      const req = makeReq({
        plan: [],
        allCourses: [],
        periodCount: 40,
        rulesConfig: { planStructure: { customMax: 40 } },
      });
      await verifyAndRepairChatSuggestion({
        isSuggestFlow: true,
        callResult: { ok: true },
        data: suggestionData(),
        req,
        promptFields: {},
        electivesPool: [],
        fullCatalogue: [],
        tenantId: 1,
      });
      expect(mockVerifySuggestions).toHaveBeenCalledWith(expect.objectContaining({ periodCount: 12 }));
    });
  });

  // Imported-progress reader — the one-shot chat path used to omit
  // completedCredits/completedCodes from verifyParams entirely (always []/
  // empty Set), unlike the agent path (agentHandler.js), which always threads
  // hydrateLivePlanForAgent's output through. A student with imported credit
  // got verified/repaired against a plan that silently ignored what they'd
  // already passed.
  describe("completedCredits/completedCodes threading", () => {
    it("forwards buildChatPrompt's imported-progress output to verifySuggestions", async () => {
      mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
      mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
      const completedCredits = [{ code: "DONE1", ec: 5 }];
      const completedCodes = new Set(["DONE1"]);
      const req = makeReq({ plan: [], allCourses: [], rulesConfig: {} });
      await verifyAndRepairChatSuggestion({
        isSuggestFlow: true,
        callResult: { ok: true },
        data: {
          content: [{ type: "text", text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}],"remove":[]}' }],
        },
        req,
        promptFields: {},
        electivesPool: [],
        fullCatalogue: [],
        tenantId: 1,
        completedCredits,
        completedCodes,
      });
      expect(mockVerifySuggestions).toHaveBeenCalledWith(expect.objectContaining({ completedCredits, completedCodes }));
    });

    it("defaults to []/empty Set for a legacy caller that never passes them", async () => {
      mockVerifySuggestions.mockReturnValue({ ok: true, invalidRemovals: [] });
      mockStampPlacementQuarters.mockImplementation(({ adds }) => adds);
      const req = makeReq({ plan: [], allCourses: [], rulesConfig: {} });
      await verifyAndRepairChatSuggestion({
        isSuggestFlow: true,
        callResult: { ok: true },
        data: {
          content: [{ type: "text", text: '{"reasoning":"r","courses":[{"code":"AE1","reason":"x"}],"remove":[]}' }],
        },
        req,
        promptFields: {},
        electivesPool: [],
        fullCatalogue: [],
        tenantId: 1,
      });
      expect(mockVerifySuggestions).toHaveBeenCalledWith(
        expect.objectContaining({ completedCredits: [], completedCodes: new Set() })
      );
    });
  });
});

// ── persistChatResult ────────────────────────────────────────────────────────
describe("persistChatResult", () => {
  const baseArgs = {
    tenantId: 1,
    user: null,
    promptFields: null,
    promptKeywords: [],
    safeModel: "m",
    suggestKey: null,
    startedAt: Date.now(),
  };

  it("skips suggestion logging/stats when not a suggest flow", async () => {
    const data = { content: [] };
    const result = await persistChatResult({
      ...baseArgs,
      isSuggestFlow: false,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "planCheck",
    });
    expect(mockLogSuggestion).not.toHaveBeenCalled();
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
    expect(result.courseStats).toBeNull();
  });

  it("skips suggestion logging when the model call failed even in a suggest flow", async () => {
    const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
    await persistChatResult({
      ...baseArgs,
      isSuggestFlow: true,
      callResult: { ok: false, status: 500 },
      data,
      chatMode: "suggest",
    });
    expect(mockLogSuggestion).not.toHaveBeenCalled();
  });

  it("skips suggestion logging/stats when tenantId is missing", async () => {
    const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
    await persistChatResult({
      ...baseArgs,
      tenantId: null,
      isSuggestFlow: true,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "suggest",
    });
    expect(mockLogSuggestion).not.toHaveBeenCalled();
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
    expect(mockLogAiCallEvent).toHaveBeenCalled();
  });

  it("logs the suggestion batch and fetches course stats when suggestedCodes exist", async () => {
    mockGetCourseAcceptanceRates.mockResolvedValue({ AE1: 0.8 });
    const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
    const result = await persistChatResult({
      ...baseArgs,
      user: { id: "u1" },
      promptFields: { trackCode: "T1", profileCode: "P1" },
      promptKeywords: ["k1"],
      suggestKey: "key1",
      isSuggestFlow: true,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "suggest",
    });
    expect(mockLogSuggestion).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 1,
        userId: "u1",
        trackCode: "T1",
        profileCode: "P1",
        keywords: ["k1"],
        suggestedCodes: ["AE1"],
      })
    );
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
    expect(result.courseStats).toEqual({ AE1: 0.8 });
  });

  it("swallows a logSuggestion rejection without throwing", async () => {
    mockLogSuggestion.mockReturnValue(Promise.reject(new Error("db down")));
    const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
    await expect(
      persistChatResult({
        ...baseArgs,
        isSuggestFlow: true,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "suggest",
      })
    ).resolves.toBeDefined();
  });

  it("returns null courseStats when getCourseAcceptanceRates rejects", async () => {
    mockGetCourseAcceptanceRates.mockRejectedValue(new Error("db down"));
    const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
    const result = await persistChatResult({
      ...baseArgs,
      isSuggestFlow: true,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "suggest",
    });
    expect(result.courseStats).toBeNull();
  });

  describe("cache write guard (hasUsableSuggestion)", () => {
    it("caches when there are suggested courses", async () => {
      const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }] };
      await persistChatResult({
        ...baseArgs,
        suggestKey: "key1",
        isSuggestFlow: true,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "suggest",
      });
      expect(mockPutSuggestCached).toHaveBeenCalledWith("key1", 1, data);
    });

    it("caches when there is reasoning text even with zero courses", async () => {
      const data = { content: [{ type: "text", text: '{"reasoning":"no fit currently","courses":[]}' }] };
      await persistChatResult({
        ...baseArgs,
        suggestKey: "key1",
        isSuggestFlow: true,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "suggest",
      });
      expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
    });

    it("does not cache an empty suggestion (no courses, no reasoning)", async () => {
      const data = { content: [{ type: "text", text: '{"reasoning":"","courses":[]}' }] };
      await persistChatResult({
        ...baseArgs,
        suggestKey: "key1",
        isSuggestFlow: true,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "suggest",
      });
      expect(mockPutSuggestCached).not.toHaveBeenCalled();
    });

    it("always caches for a non-suggest flow (hasUsableSuggestion short-circuits true)", async () => {
      const data = { content: [] };
      await persistChatResult({
        ...baseArgs,
        suggestKey: "key1",
        isSuggestFlow: false,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "planCheck",
      });
      expect(mockPutSuggestCached).toHaveBeenCalledWith("key1", 1, data);
    });

    it("never caches when there is no suggestKey, regardless of hasUsableSuggestion", async () => {
      const data = { content: [{ type: "text", text: '{"reasoning":"fits","courses":[{"code":"AE1"}]}' }] };
      await persistChatResult({
        ...baseArgs,
        suggestKey: null,
        isSuggestFlow: true,
        callResult: { ok: true, status: 200 },
        data,
        chatMode: "suggest",
      });
      expect(mockPutSuggestCached).not.toHaveBeenCalled();
    });
  });

  it("maps chatMode to the analytics mode field and logs verification/promptVersion extras", async () => {
    const data = {
      content: [{ type: "text", text: '{"reasoning":"","courses":[]}' }],
      usage: { input_tokens: 1 },
      verification: { repaired: true, droppedCodes: ["X"] },
    };
    await persistChatResult({
      ...baseArgs,
      safeModel: "suggest-model",
      isSuggestFlow: true,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "suggest",
    });
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 1,
        status: 200,
        mode: "interest",
        model: "suggest-model",
        usage: { input_tokens: 1 },
        extra: expect.objectContaining({
          verifyStatus: "repaired",
          repaired: true,
          droppedCount: 1,
          promptVersion: "p1",
          durationMs: expect.any(Number),
        }),
      })
    );
  });

  it("maps a non-suggest chatMode to 'plan' and omits promptVersion", async () => {
    const data = { content: [] };
    await persistChatResult({
      ...baseArgs,
      safeModel: "plancheck-model",
      isSuggestFlow: false,
      callResult: { ok: true, status: 200 },
      data,
      chatMode: "planCheck",
    });
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "plan",
        extra: expect.objectContaining({
          verifyStatus: undefined,
          repaired: null,
          droppedCount: 0,
          promptVersion: undefined,
        }),
      })
    );
  });
});

// ── respondWithCachedSuggestion ──────────────────────────────────────────────
describe("respondWithCachedSuggestion", () => {
  it("attaches course stats when the cached suggestion has codes", async () => {
    mockGetCourseAcceptanceRates.mockResolvedValue({ AE1: 0.5 });
    mockComputeAiRemaining.mockReturnValue(10);
    const res = makeRes();
    const cached = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }], usage: null };
    await respondWithCachedSuggestion(res, cached, { tenantId: 1, user: null, monthCount: 2 });
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
    expect(res.body._courseStats).toEqual({ AE1: 0.5 });
    expect(res.body._aiRemaining).toBe(10);
  });

  it("leaves _courseStats undefined when the cached suggestion has no codes", async () => {
    const res = makeRes();
    const cached = { content: [{ type: "text", text: '{"reasoning":"none","courses":[]}' }], usage: null };
    await respondWithCachedSuggestion(res, cached, { tenantId: 1, user: null, monthCount: 2 });
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
    expect(res.body._courseStats).toBeUndefined();
  });

  it("swallows a getCourseAcceptanceRates rejection and leaves _courseStats undefined", async () => {
    mockGetCourseAcceptanceRates.mockRejectedValue(new Error("db down"));
    const res = makeRes();
    const cached = { content: [{ type: "text", text: '{"reasoning":"","courses":[{"code":"AE1"}]}' }], usage: null };
    await respondWithCachedSuggestion(res, cached, { tenantId: 1, user: null, monthCount: 2 });
    expect(res.body._courseStats).toBeUndefined();
  });

  it("includes degraded:true only when explicitly passed", async () => {
    const cached = { content: [], usage: null };

    const res1 = makeRes();
    await respondWithCachedSuggestion(res1, cached, {
      tenantId: 1,
      user: null,
      monthCount: 2,
      degraded: true,
    });
    expect(res1.body.degraded).toBe(true);

    const res2 = makeRes();
    await respondWithCachedSuggestion(res2, cached, { tenantId: 1, user: null, monthCount: 2 });
    expect(Object.keys(res2.body)).not.toContain("degraded");
  });
});
