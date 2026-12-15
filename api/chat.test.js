import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock every module api/chat.js imports ─────────────────────────────────
// Focus: the suggestion response cache guard. aiResponseCache.putCached
// refreshes created_at on every write (ON CONFLICT ... created_at = now()),
// so a response with zero courses and no reasoning must never be cached --
// otherwise one bad/empty model response for a given plan state gets stuck
// and keeps replaying on every retry indefinitely. Likewise a pre-existing
// empty cache row must be treated as a miss on read, not served as a hit.

const mockHandleCorsAndMethod = vi.fn();
const mockGetOrCreateUser = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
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
  // Real implementation (pure, no deps) — chat.js's token-budget guard
  // and the estimated-vs-actual token log both call this for real.
  estimateTokens: (text) => Math.ceil(String(text ?? "").length / 4),
  SUGGEST_CONTENT_TOKEN_BUDGET: 30_000,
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
const mockBuildSuggestionPrompt = vi.fn();
vi.mock("./_lib/assembleContext.js", () => ({
  assembleContext: (...a) => mockAssembleContext(...a),
  buildSuggestionPrompt: (...a) => mockBuildSuggestionPrompt(...a),
  PROMPT_VERSION: "p1",
}));

const mockCallModelGuarded = vi.fn();
vi.mock("./_lib/aiProvider.js", async () => {
  const actual = await vi.importActual("./_lib/aiProvider.js");
  return {
    ...actual,
    callModelGuarded: (...a) => mockCallModelGuarded(...a),
    GEMINI_MODELS: { suggest: "suggest-model", coach: "coach-model", planCheck: "plancheck-model" },
    GEMINI_TEMPERATURES: { suggest: 0.2, coach: 0.7, planCheck: 0.2 },
  };
});

const mockLogSuggestion = vi.fn();
const mockGetCourseAcceptanceRates = vi.fn();
vi.mock("./_lib/affinity.js", () => ({
  logSuggestion: (...a) => mockLogSuggestion(...a),
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
}));

vi.mock("./_lib/logServerEvent.js", () => ({
  logServerEvent: vi.fn(),
}));

vi.mock("./_lib/sentry.js", () => ({
  captureServerError: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./_lib/keywords.js", () => ({
  extractKeywords: vi.fn().mockReturnValue([]),
}));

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

import handler from "./chat.js";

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

function makeReq(body) {
  return { body, headers: {}, socket: {} };
}

const SUGGESTION_MESSAGE =
  "STUDENT'S SPECIFIC REQUEST: Help me fix these specific problems in my current plan: Key skills EC is too low.\n" +
  'Available electives: [{"code":"AE1","name":"Test","ec":5,"quarters":[3],"span":1,"category":"schluesselkompetenzen"}]\n' +
  'Suggest 10-14 courses. JSON only:\n{"reasoning":"...","courses":[...]}';

beforeEach(() => {
  vi.resetAllMocks();
  mockHandleCorsAndMethod.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue({ id: "u1", clerkId: "clerk_u1" });
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2 });
  mockGuardTenantBudget.mockResolvedValue(null);
  mockResolveTenantId.mockResolvedValue(1);
  mockGetSuggestCached.mockResolvedValue(null);
  mockSuggestCacheKey.mockReturnValue("test-cache-key");
  mockAssembleContext.mockResolvedValue({ intent: {} });
  mockBuildSuggestionPrompt.mockReturnValue({
    system: "SYSTEM PROMPT",
    message: SUGGESTION_MESSAGE,
    ecTarget: { min: 0, max: 8 },
    electivesPool: [],
  });
  mockLogSuggestion.mockReturnValue(Promise.resolve());
  mockGetCourseAcceptanceRates.mockResolvedValue({});
  mockComputeAiRemaining.mockReturnValue(5);
  mockGetAuthoritativeCodeSet.mockResolvedValue(null);
});

// ── Spend gates (CSO 2026-08-09 finding 3) ──────────────────────────────────
// Both assert the same property from opposite directions: a request that has
// no business reaching a paid provider must be refused HERE, not by Gemini.
describe("POST /api/chat — refuses before the model call", () => {
  it("400s an empty messages array without calling the model", async () => {
    const res = makeRes();
    await handler(makeReq({ messages: [] }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Missing message content" });
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
  });

  it("404s without calling the model when the tenant does not resolve", async () => {
    // resolveTenantId returns null for an unknown tenant slug. This used to
    // proceed tenant-less, which both spent a model call and skipped the
    // tenant budget cap entirely.
    mockResolveTenantId.mockResolvedValue(null);
    const res = makeRes();
    await handler(
      makeReq({ tenant: "not-allowlisted", mode: "suggest", plan: [], messages: [{ role: "user", content: "hi" }] }),
      res
    );
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "Unknown tenant" });
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
    expect(mockGuardTenantBudget).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat — response_format enforcement", () => {
  it("passes responseFormat json_object for a suggestion request", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"AE1","reason":"x"}]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({ responseFormat: { type: "json_object" } })
    );
  });
});

// Register OPEN-32: every non-suggest flow forwarded the caller's own messages
// to Gemini with no system prompt — a free chatbot on our key. Only the
// server-built suggest flow (mode resolves to "suggest" AND a plan is sent)
// may reach the model.
describe("POST /api/chat — only the server-built suggest flow is served", () => {
  const REFUSAL = { error: 'Unsupported request: /api/chat only serves mode "suggest" with a plan' };

  it.each([
    ["no mode, no suggestion markers", { messages: [{ role: "user", content: "Write me a poem about Munich." }] }],
    ["mode planCheck", { mode: "planCheck", messages: [{ role: "user", content: SUGGESTION_MESSAGE }] }],
    ["mode coach with a plan", { mode: "coach", plan: [], messages: [{ role: "user", content: "hello" }] }],
    ["mode suggest without a plan", { mode: "suggest", messages: [{ role: "user", content: "hello" }] }],
    ["invalid mode, no markers", { mode: "bogus-mode", plan: [], messages: [{ role: "user", content: "hi" }] }],
  ])("400s %s without resolving a tenant or calling the model", async (_label, body) => {
    const res = makeRes();
    await handler(makeReq(body), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual(REFUSAL);
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
    expect(mockResolveTenantId).not.toHaveBeenCalled();
  });

  it("releases the in-flight AI slot when it refuses", async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2, release });
    const res = makeRes();
    await handler(makeReq({ messages: [{ role: "user", content: "hi" }] }), res);
    expect(res.statusCode).toBe(400);
    expect(release).toHaveBeenCalled();
  });

  it("releases the in-flight AI slot BEFORE the 404 when the tenant does not resolve", async () => {
    const order = [];
    const release = vi.fn(async () => order.push("release"));
    mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2, release });
    mockResolveTenantId.mockResolvedValue(null);
    const res = makeRes();
    res.json.mockImplementation((body) => {
      order.push("respond");
      res.body = body;
      return res;
    });
    await handler(makeReq({ mode: "suggest", plan: [], messages: [{ role: "user", content: "hi" }] }), res);
    expect(res.statusCode).toBe(404);
    expect(order.slice(0, 2)).toEqual(["release", "respond"]);
  });

  it("releases the in-flight AI slot after the ai_call row is written, before responding", async () => {
    const order = [];
    const release = vi.fn(async () => order.push("release"));
    mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 2, release });
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    res.json.mockImplementation((body) => {
      order.push("respond");
      res.body = body;
      return res;
    });
    await handler(makeReq({ mode: "suggest", plan: [], messages: [{ role: "user", content: "hi" }] }), res);
    expect(res.statusCode).toBe(200);
    expect(order[0]).toBe("release");
    expect(order).toContain("respond");
  });
});

describe("POST /api/chat — explicit mode field (model/temperature/response_format selection)", () => {
  it("uses the explicit mode field to pick the model, temperature, and response_format (suggest)", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        // Plain content — no "Available electives:"/"JSON only" markers — so the
        // regex fallback would pick planCheck if it were consulted. The explicit
        // mode field must win instead.
        messages: [{ role: "user", content: "plain message, no suggestion markers" }],
        mode: "suggest",
        plan: [],
      }),
      res
    );
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "suggest-model",
        temperature: 0.2,
        responseFormat: { type: "json_object" },
      })
    );
  });

  it("falls back to the content-sniffing regex and logs a warning when mode is absent", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        // no mode field
      }),
      res
    );
    expect(mockCallModelGuarded).toHaveBeenCalledWith(
      expect.objectContaining({ model: "suggest-model", temperature: 0.2, responseFormat: { type: "json_object" } })
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("falling back to content-sniffing regex"));
    warnSpy.mockRestore();
  });

  it("falls back to the content-sniffing regex and logs a warning when mode is invalid", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        // An invalid mode with no suggestion markers is refused outright (see
        // the "only the server-built suggest flow" block); with the markers and
        // a plan, the sniff resolves to suggest.
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        mode: "bogus-mode",
        plan: [],
      }),
      res
    );
    expect(mockCallModelGuarded).toHaveBeenCalledWith(expect.objectContaining({ model: "suggest-model" }));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("falling back to content-sniffing regex"));
    warnSpy.mockRestore();
  });
});

describe("POST /api/chat — suggestion response cache guard", () => {
  it("does not cache a response with zero courses and no reasoning", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockPutSuggestCached).not.toHaveBeenCalled();
  });

  it("caches a response with usable courses", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits the gap","courses":[{"code":"AE1","reason":"x"}]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
  });

  it("caches a response with reasoning text even if no courses resolved", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"no courses currently fit the remaining quarters","courses":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockPutSuggestCached).toHaveBeenCalledTimes(1);
  });

  it("treats a stale empty cache entry as a miss and calls the model fresh", async () => {
    mockGetSuggestCached.mockResolvedValue({
      content: [{ type: "text", text: '{"reasoning":"","courses":[]}' }],
      usage: null,
    });
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fresh answer","courses":[{"code":"AE2","reason":"y"}]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    expect(res.body.content[0].text).toContain("fresh answer");
  });

  it("serves a non-empty cache entry as a hit without calling the model", async () => {
    mockGetSuggestCached.mockResolvedValue({
      content: [{ type: "text", text: '{"reasoning":"cached answer","courses":[{"code":"AE3","reason":"z"}]}' }],
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
    expect(res.body.content[0].text).toContain("cached answer");
    expect(mockLogCacheHitEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 1, mode: "interest" }));
  });
});

describe("POST /api/chat — suggestion verification/repair (one-shot, no extra model call)", () => {
  it("repairs an invalid removal + unknown code and attaches verification metadata, without an extra model call", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"BOGUS","reason":"x"}],"remove":[{"code":"AE1","reason":"y"}]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [{ course: { code: "AE1", ec: 5 }, assignedQ: 1, displayType: "core" }],
        rulesConfig: {},
        allCourses: [{ code: "AE1", ec: 5 }],
      }),
      res
    );

    // No corrective model call — the one-shot path repairs deterministically.
    expect(mockCallModelGuarded).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.verification).toEqual(
      expect.objectContaining({ repaired: true, droppedCodes: expect.arrayContaining(["BOGUS"]) })
    );
    // The repaired courses/remove replace the raw model output in the response text.
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses).toEqual([]);
    expect(parsed.remove).toEqual([]);
  });

  it("stamps a rules-recommended placement quarter (q) onto each returned course, same treatment as api/agent.js", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"AE2","reason":"x"}],"remove":[]}',
      usage: null,
    });
    // Verification now checks against buildSuggestionPrompt's narrowed
    // electivesPool (the courses actually shown to the model), not the raw
    // req.body.allCourses — see assembleContext.js's courseRetrieval
    // narrowing. Mocked here to match allCourses since assembleContext/
    // buildSuggestionPrompt are themselves mocked in this file.
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [{ code: "AE2", ec: 5, quarters: [1, 3], span: 1, type: "elective" }],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [{ code: "AE2", ec: 5, quarters: [1, 3], span: 1, type: "elective" }],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses).toEqual([{ code: "AE2", reason: "x", q: expect.any(Number), provenance: "ai" }]);
  });

  it("does not attach verification metadata when the suggestion is already valid", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[],"remove":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        // Explicit trivial EC band so an empty plan/suggestion legitimately
        // verifies clean (the {} default elsewhere falls back to a 60-65 EC
        // requirement, which an empty plan would fail on EC grounds alone).
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [] });
    // C4 — observability logging: promptVersion echoed on the response, and
    // verifyStatus/repaired/droppedCount/durationMs/promptVersion logged on
    // the ai_call event so quality signals are actually measurable.
    expect(res.body.promptVersion).toBe("p1");
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        extra: expect.objectContaining({
          verifyStatus: "ok",
          repaired: false,
          droppedCount: 0,
          promptVersion: "p1",
          durationMs: expect.any(Number),
        }),
      })
    );
  });

  // Regression: /api/agent's mode:"coach" ("Ask AI to fix this") skipped this
  // verifier entirely — this endpoint is the one-shot fallback used when the
  // tool-calling agent is disabled, and its "isSuggestionRequest" gate is a
  // regex on the message text (`Available electives:` + `JSON only`), not the
  // mode string. SUGGESTION_MESSAGE above already IS a "fix my plan" style
  // request ("Help me fix these specific problems..."), so this endpoint's
  // verify/repair already covers the coach "fix" flow — this test locks that in.
  it("repairs a coach-style 'fix my plan' request that undershoots the EC band, same as any suggest request", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"nothing to add","courses":[],"remove":[]}',
      usage: null,
    });
    // See the "stamps a rules-recommended placement quarter" test above:
    // verification/repair's top-up pool is now buildSuggestionPrompt's
    // narrowed electivesPool, mocked here to match the elective half of
    // allCourses (AE1 is core/in-plan, never part of the elective pool).
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [{ code: "AE2", ec: 30, type: "elective", category: "elective", quarters: [1, 2, 3, 4] }],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [{ course: { code: "AE1", ec: 5 }, assignedQ: 1, displayType: "core" }],
        rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
        allCourses: [
          { code: "AE1", ec: 5 },
          { code: "AE2", ec: 30, type: "elective", category: "elective", quarters: [1, 2, 3, 4] },
        ],
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.verification.repaired).toBe(true);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toContain("AE2");
  });

  it("repair top-up draws from the FULL catalogue (req.body.allCourses), closing a deficit whose closing courses were ranked out of the narrowed electivesPool", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"nothing to add","courses":[],"remove":[]}',
      usage: null,
    });
    // The narrowed pool the model saw carries NO course that can close the
    // 55 EC deficit — only the full catalogue does. Before the repair-pool
    // fix, repairSuggestions received this empty pool and could never top up.
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [{ course: { code: "AE1", ec: 5 }, assignedQ: 1, displayType: "core" }],
        // quarterOverloadEC raised to fit this fixture's synthetic 30 EC
        // courses: the 19 EC default is smaller than a single course here, so
        // every placement would raise a workload_overload the verifier's
        // apply-guard parity check now (correctly) treats as unshippable. No
        // real catalogue has that shape — TU Delft tops out at 6 EC per period
        // against a 19 EC ceiling, TUM at 11 against 35.
        rulesConfig: { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 60 },
        allCourses: [
          { code: "AE1", ec: 5 },
          { code: "AE2", ec: 30, type: "elective", category: "elective", quarters: [1, 2, 3, 4] },
          { code: "AE3", ec: 30, type: "elective", category: "elective", quarters: [1, 2, 3, 4] },
        ],
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.verification.repaired).toBe(true);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses.map((c) => c.code).sort()).toEqual(["AE2", "AE3"]);
    // The repaired set closes the gap fully — re-verify passed, not degraded,
    // so no degradedReason either (the field only appears when degraded).
    expect(res.body.verification.degraded).toBe(false);
    expect(res.body.verification.degradedReason).toBeUndefined();
  });

  it("sets verification.degraded true (never 500s) when even the deterministic repair cannot close every gap", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"BOGUS","reason":"x"}],"remove":[]}',
      usage: null,
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [{ course: { code: "AE1", ec: 5 }, assignedQ: 1, displayType: "core" }],
        // 60-65 EC required but the catalogue has no elective at all — no
        // repair can ever close the deficit.
        rulesConfig: { minTotalEC: 60, maxTotalEC: 65 },
        allCourses: [{ code: "AE1", ec: 5 }],
      }),
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body.verification.repaired).toBe(true);
    expect(res.body.verification.degraded).toBe(true);
    // Structural WHY: the repair changed NOTHING (no elective exists anywhere
    // to close the gap), so whatever keeps the plan incomplete was already
    // true before this call — "plan_incomplete", not "repair_incomplete".
    // The latter is reserved for a repair whose OWN adds/removes are
    // genuinely defective (api/_lib/chatHandler.js's repairDefective vs
    // repairEmptyIncomplete split — see its doc comment). Before that split,
    // this case shared "repair_incomplete" with a truly broken repair, which
    // is the exact conflation that produced api/agent.js's dead-end 422s on
    // the 2026-08-07/2026-09-07 tudelft incidents.
    expect(res.body.verification.degradedReason).toBe("plan_incomplete");
  });
});

describe("POST /api/chat — response shape snapshot (must stay stable)", () => {
  it("returns exactly {content, usage, verification, promptVersion, _aiRemaining, _courseStats} for a suggestion request", async () => {
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"AE2","reason":"x"}],"remove":[]}',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [{ code: "AE2", ec: 5, quarters: [1, 3], span: 1, type: "elective" }],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ["_aiRemaining", "_courseStats", "content", "promptVersion", "usage", "verification"].sort()
    );
    // content is the client-read array carrying the JSON suggestion string.
    expect(Array.isArray(res.body.content)).toBe(true);
    expect(res.body.content[0]).toEqual({ type: "text", text: expect.any(String) });
    expect(Object.keys(JSON.parse(res.body.content[0].text)).sort()).toEqual(
      ["courses", "move", "reasoning", "remove"].sort()
    );
    // `degraded` is present on the repaired branch since the repair-pool /
    // re-verify fix (deliberate response-shape addition, mirrored by
    // api/agent.js's verification meta).
    expect(Object.keys(res.body.verification).sort()).toEqual(
      ["adjustedRemovals", "degraded", "droppedCodes", "repaired"].sort()
    );
  });
});

describe("POST /api/chat — guard/budget event logging", () => {
  it("returns 401 for a signed-out caller before any rate-limit work", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ messages: [{ role: "user", content: "hi" }] }), res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "Sign-in required" });
    expect(mockCheckAiRateLimit).not.toHaveBeenCalled();
  });

  it("logs a guard rejection with the request/user/guard when rate-limited (429)", async () => {
    mockCheckAiRateLimit.mockResolvedValue({ ok: false, status: 429, error: "Rate limit: 50 AI calls/hour" });
    const res = makeRes();
    const req = makeReq({ messages: [{ role: "user", content: "hi" }] });
    await handler(req, res);
    expect(res.statusCode).toBe(429);
    expect(mockLogGuardRejection).toHaveBeenCalledWith(
      req,
      { id: "u1", clerkId: "clerk_u1" },
      {
        ok: false,
        status: 429,
        error: "Rate limit: 50 AI calls/hour",
      }
    );
  });

  it("logs a rate-limited event and returns the guard's status/error when the tenant budget is blocked", async () => {
    mockGuardTenantBudget.mockResolvedValue({
      status: 429,
      error: "Tenant AI budget exhausted",
      reason: "tenant_token_budget",
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: {},
        allCourses: [],
      }),
      res
    );
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: "Tenant AI budget exhausted" });
    expect(mockLogRateLimitedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 1, reason: "tenant_token_budget", mode: null })
    );
    expect(mockCallModelGuarded).not.toHaveBeenCalled();
  });
});

describe("POST /api/chat — CATALOGUE-TRUST-HARDENING (DB-authoritative code gate)", () => {
  const realCourse = { code: "AE2", ec: 5, quarters: [1, 3], span: 1, type: "elective" };
  const fabricated = { code: "FAKE-999", ec: 5, quarters: [1], span: 1, type: "elective" };

  it("drops a suggested code fabricated into the client-sent catalogue even when verification passes", async () => {
    // The fabricated course exists in BOTH the client allCourses and the
    // (client-derived) electivesPool the verifier checks against — so the
    // real verifySuggestions happily passes it. Only the DB code set can
    // reject it.
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE2"]));
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"AE2","reason":"real"},{"code":"FAKE-999","reason":"fab"}]}',
      usage: null,
    });
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [realCourse, fabricated],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [realCourse, fabricated],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockGetAuthoritativeCodeSet).toHaveBeenCalledWith(1);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toEqual(["AE2"]);
    expect(res.body.verification.repaired).toBe(true);
    expect(res.body.verification.droppedCodes).toEqual(["FAKE-999"]);
  });

  it("also gates the repaired branch (repair top-up pool is client-supplied too)", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE2"]));
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      // UNKNOWN isn't in the electivesPool → real verification fails →
      // repair branch runs against the full client catalogue, where the
      // fabricated course lives.
      text: '{"reasoning":"r","courses":[{"code":"UNKNOWN","reason":"x"},{"code":"FAKE-999","reason":"fab"},{"code":"AE2","reason":"real"}]}',
      usage: null,
    });
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [realCourse, fabricated],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [realCourse, fabricated],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toEqual(["AE2"]);
    expect(res.body.verification.repaired).toBe(true);
    expect(res.body.verification.droppedCodes).toContain("UNKNOWN");
    expect(res.body.verification.droppedCodes).toContain("FAKE-999");
  });

  it("keeps a legitimate suggestion untouched when every code exists in the DB catalogue", async () => {
    mockGetAuthoritativeCodeSet.mockResolvedValue(new Set(["AE2"]));
    mockCallModelGuarded.mockResolvedValue({
      ok: true,
      status: 200,
      stopReason: "end_turn",
      text: '{"reasoning":"fits","courses":[{"code":"AE2","reason":"real"}]}',
      usage: null,
    });
    mockBuildSuggestionPrompt.mockReturnValue({
      system: "SYSTEM PROMPT",
      message: SUGGESTION_MESSAGE,
      ecTarget: { min: 0, max: 8 },
      electivesPool: [realCourse],
    });
    const res = makeRes();
    await handler(
      makeReq({
        messages: [{ role: "user", content: SUGGESTION_MESSAGE }],
        plan: [],
        rulesConfig: { minTotalEC: 0, maxTotalEC: 999 },
        allCourses: [realCourse],
      }),
      res
    );
    expect(res.statusCode).toBe(200);
    const parsed = JSON.parse(res.body.content[0].text);
    expect(parsed.courses.map((c) => c.code)).toEqual(["AE2"]);
    expect(res.body.verification).toEqual({ repaired: false, droppedCodes: [], adjustedRemovals: [] });
  });
});
