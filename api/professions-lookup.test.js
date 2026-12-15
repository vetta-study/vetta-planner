import { beforeEach, expect, it, vi } from "vitest";

// ── Boundary mocks for api/professions-lookup.js ────────────────────────────
// The route now delegates to the profession-lookup agent
// (api/_lib/professionAgent.js over api/_lib/professionTools.js) instead of a
// single grounded-search call — these tests mock at that boundary plus the DB
// and guard layers, mirroring the shape of agentTools.test.js's mocks.

let selectQueue = [];
let insertedValues = null;

function selectChain(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    limit: () => Promise.resolve(value),
  };
  return obj;
}

function insertChain(returned) {
  const obj = {
    values: (v) => {
      insertedValues = v;
      return obj;
    },
    onConflictDoUpdate: () => obj,
    onConflictDoNothing: () => obj,
    returning: () => Promise.resolve([{ ...insertedValues, ...returned }]),
  };
  return obj;
}

const mockDb = {
  select: vi.fn(() => selectChain(selectQueue.shift())),
  insert: vi.fn(() => insertChain({})),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    professions: {
      tenantId: "professions.tenantId",
      code: "professions.code",
      escoUri: "professions.escoUri",
    },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...a) => ({ and: a }),
  eq: (a, b) => ({ eq: [a, b] }),
}));

vi.mock("./_lib/aiProvider.js", () => ({
  GEMINI_MODELS: { coach: "gemini-coach" },
  parseModelJson: (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  },
}));

vi.mock("./_lib/agentLoop.js", () => ({
  addUsage: (total, usage) => (usage ? { ...(total || {}), ...usage } : total),
}));

const mockCheckAiRateLimit = vi.fn();
const mockGuardTenantBudget = vi.fn();
const mockLogAiCallEvent = vi.fn();
const mockLogGuardRejection = vi.fn();
const mockResolveTenantId = vi.fn();
vi.mock("./_lib/aiRequestGuard.js", () => ({
  checkAiRateLimit: (...a) => mockCheckAiRateLimit(...a),
  guardTenantBudget: (...a) => mockGuardTenantBudget(...a),
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
  logGuardRejection: (...a) => mockLogGuardRejection(...a),
  resolveTenantId: (...a) => mockResolveTenantId(...a),
}));

const mockGetOrCreateUser = vi.fn();
const mockHandleCors = vi.fn(() => false);
vi.mock("./_lib/auth.js", () => ({
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
}));

vi.mock("./_lib/logServerEvent.js", () => ({ logServerEvent: vi.fn() }));

vi.mock("./_lib/withErrorHandler.js", () => ({
  withErrorHandler: (h) => h,
  reportIncident: vi.fn(() => Promise.resolve()),
}));

const mockGetTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({ getTenant: (...a) => mockGetTenant(...a) }));

const mockRunProfessionAgent = vi.fn();
const mockValidateAndTagProfile = vi.fn();
vi.mock("./_lib/professionAgent.js", () => ({
  runProfessionAgent: (...a) => mockRunProfessionAgent(...a),
  validateAndTagProfile: (...a) => mockValidateAndTagProfile(...a),
}));

// esco_search_occupation dedupe pre-flight — returns no candidate by default
// so tests that don't care about the dedupe path never trip it.
const mockEscoSearch = vi.fn(() => Promise.resolve({ results: [] }));
vi.mock("./_lib/professionTools.js", () => ({
  pickProfessionTools: () => ({ toolImpls: { esco_search_occupation: (...a) => mockEscoSearch(...a) } }),
}));

import handler from "./professions-lookup.js";

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

function goodProfile(overrides) {
  return {
    escoUri: "http://data.europa.eu/esco/occupation/abc",
    category: "space",
    desc: "Explores space.",
    descDe: null,
    nameDe: null,
    skills: [{ name: "orbital mechanics", nameDe: null, provenance: "taxonomy", evidence: null }],
    postings: null,
    sources: [{ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" }],
    source: "agent_verified",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  insertedValues = null;
  mockHandleCors.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue({ id: "u1" });
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 0 });
  mockGuardTenantBudget.mockResolvedValue(null);
  mockResolveTenantId.mockResolvedValue(7);
  mockGetTenant.mockResolvedValue({ id: 7, name: "TU Delft" });
  mockEscoSearch.mockResolvedValue({ results: [] });
  // No cache hit by default.
  selectQueue.push([]);
  mockRunProfessionAgent.mockResolvedValue({
    ok: true,
    hops: 3,
    data: { text: JSON.stringify({}), usage: { input_tokens: 10 }, stopReason: "stop" },
  });
  mockValidateAndTagProfile.mockReturnValue({
    profile: goodProfile(),
    demotions: { taxonomy: 0, postings: 0 },
    droppedSources: 0,
  });
});

it("returns the cached row on an exact code match without running the agent", async () => {
  selectQueue = [[{ code: "ASTRONAUT", name: "astronaut", skills: ["x"], source: "agent_verified" }]];
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.code).toBe("ASTRONAUT");
  expect(mockRunProfessionAgent).not.toHaveBeenCalled();
});

// Register OPEN-32: the guard's in-flight slot is freed on every path.
it("releases the in-flight AI slot on a cache hit", async () => {
  const release = vi.fn().mockResolvedValue(undefined);
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 0, release });
  selectQueue = [[{ code: "ASTRONAUT", name: "astronaut", skills: ["x"], source: "agent_verified" }]];
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);
  expect(res.statusCode).toBe(200);
  expect(release).toHaveBeenCalled();
});

it("validates the name before the guard, so a malformed request never takes an AI slot", async () => {
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "   " } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockCheckAiRateLimit).not.toHaveBeenCalled();
});

it.each([
  ["an unresolved tenant", () => mockResolveTenantId.mockResolvedValueOnce(null), 400],
  [
    "a tenant budget block",
    () => mockGuardTenantBudget.mockResolvedValueOnce({ status: 429, error: "budget", reason: "tenant_token_budget" }),
    429,
  ],
])("releases the in-flight AI slot BEFORE responding on %s", async (_label, arrange, status) => {
  const order = [];
  const release = vi.fn(async () => order.push("release"));
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 0, release });
  arrange();
  const res = makeRes();
  res.json = vi.fn((body) => {
    order.push("respond");
    res.body = body;
    return res;
  });
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);
  expect(res.statusCode).toBe(status);
  expect(order.slice(0, 2)).toEqual(["release", "respond"]);
});

it("rejects a missing name with 400", async () => {
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "" } }, res);
  expect(res.statusCode).toBe(400);
  expect(mockRunProfessionAgent).not.toHaveBeenCalled();
});

it("rejects a name over 80 chars with 400", async () => {
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "a".repeat(81) } }, res);
  expect(res.statusCode).toBe(400);
});

it("returns 502 and inserts nothing when the final JSON is unparseable", async () => {
  mockRunProfessionAgent.mockResolvedValueOnce({
    ok: true,
    hops: 2,
    data: { text: "not json", usage: null, stopReason: "stop" },
  });
  mockValidateAndTagProfile.mockReturnValueOnce(null);
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(502);
  expect(insertedValues).toBeNull();
  expect(mockRunProfessionAgent).toHaveBeenCalledTimes(2);
  expect(mockRunProfessionAgent.mock.calls[0][0].ctx).not.toBe(mockRunProfessionAgent.mock.calls[1][0].ctx);
  // spent AND evidence are both request-scoped and therefore shared: the
  // budget that paid for the evidence and the evidence itself must have the
  // same lifetime. (This assertion previously demanded a fresh evidence object
  // per attempt, which — combined with the shared, already-spent budget — left
  // a retry unable to gather anything and guaranteed to fail. See the
  // "carries evidence across retries" test below.)
  expect(mockRunProfessionAgent.mock.calls[0][0].ctx.evidence).toBe(
    mockRunProfessionAgent.mock.calls[1][0].ctx.evidence
  );
  expect(mockRunProfessionAgent.mock.calls[0][0].ctx.spent).toBe(mockRunProfessionAgent.mock.calls[1][0].ctx.spent);
  expect(mockLogAiCallEvent).toHaveBeenLastCalledWith(expect.objectContaining({ status: 502 }));
});

it("returns 502 when the agent run itself failed", async () => {
  const release = vi.fn().mockResolvedValue(undefined);
  mockCheckAiRateLimit.mockResolvedValue({ ok: true, monthCount: 0, release });
  mockRunProfessionAgent.mockResolvedValueOnce({ ok: false, status: 503, hops: 0, data: { usage: null } });
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(502);
  expect(insertedValues).toBeNull();
  // OPEN-32: the in-flight slot is freed once the ai_call row is written.
  expect(release).toHaveBeenCalled();
});

it("persists a verified profile and logs hops/grounded_requests/demotions", async () => {
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.source).toBe("agent_verified");
  expect(insertedValues.skills).toEqual(["orbital mechanics"]);
  expect(insertedValues.skillsMeta).toEqual(goodProfile().skills);

  const extraCalls = mockLogAiCallEvent.mock.calls.map((c) => c[0].extra);
  const finalExtra = extraCalls[extraCalls.length - 1];
  expect(finalExtra.hops).toBe(3);
  expect(finalExtra.demotions).toEqual({ taxonomy: 0, postings: 0 });
  expect(mockLogAiCallEvent.mock.calls[mockLogAiCallEvent.mock.calls.length - 1][0]).toEqual(
    expect.objectContaining({ mode: "profession_lookup" })
  );
});

it("logs a guard rejection and returns the guard's status on rate limit", async () => {
  mockCheckAiRateLimit.mockResolvedValueOnce({ ok: false, status: 429, error: "nope" });
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(429);
  expect(mockLogGuardRejection).toHaveBeenCalled();
});

it("returns the tenant budget block's status without running the agent", async () => {
  mockGuardTenantBudget.mockResolvedValueOnce({ status: 429, error: "tenant budget exhausted" });
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(429);
  expect(mockRunProfessionAgent).not.toHaveBeenCalled();
});

it("reuses an existing row via the ESCO-URI dedupe pre-flight without running the agent", async () => {
  mockEscoSearch.mockResolvedValueOnce({
    results: [{ uri: "http://data.europa.eu/esco/occupation/abc", title: "astronaut", altLabels: [] }],
  });
  // First select (cache probe A) misses, second select (dedupe alias lookup) hits.
  selectQueue = [
    [],
    [
      {
        code: "SPACECRAFT_PILOT",
        name: "spacecraft pilot",
        category: "space",
        desc: "Flies spacecraft.",
        skills: ["orbital mechanics"],
        source: "agent_verified",
        sourceUrls: [],
        skillsMeta: [],
        escoUri: "http://data.europa.eu/esco/occupation/abc",
        postingsCount: null,
        postingsCheckedAt: null,
        i18n: null,
      },
    ],
  ];
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.escoUri).toBe("http://data.europa.eu/esco/occupation/abc");
  expect(mockRunProfessionAgent).not.toHaveBeenCalled();
});

it("does not reuse a fuzzy ESCO candidate whose title/aliases do not exactly match the input", async () => {
  mockEscoSearch.mockResolvedValueOnce({
    results: [{ uri: "http://data.europa.eu/esco/occupation/pizza", title: "pizzaiolo", altLabels: ["pizza maker"] }],
  });
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "pizza" } }, res);

  expect(res.statusCode).toBe(200);
  expect(mockRunProfessionAgent).toHaveBeenCalledTimes(1);
});

it("GET returns a cached row without consuming quota", async () => {
  selectQueue = [[{ code: "ASTRONAUT", name: "astronaut", skills: ["x"], source: "agent_verified" }]];
  const res = makeRes();
  await handler({ method: "GET", query: { tenant: "tudelft", code: "ASTRONAUT" } }, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.code).toBe("ASTRONAUT");
  expect(mockCheckAiRateLimit).not.toHaveBeenCalled();
});

it("GET returns 404 when the code isn't cached", async () => {
  selectQueue = [[]];
  const res = makeRes();
  await handler({ method: "GET", query: { tenant: "tudelft", code: "NOPE" } }, res);
  expect(res.statusCode).toBe(404);
});

it("POST returns 401 for a signed-out caller before any rate-limit or agent work", async () => {
  mockGetOrCreateUser.mockResolvedValue(null);
  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);
  expect(res.statusCode).toBe(401);
  expect(mockCheckAiRateLimit).not.toHaveBeenCalled();
  expect(mockRunProfessionAgent).not.toHaveBeenCalled();
});

it("GET returns 401 for a signed-out caller", async () => {
  mockGetOrCreateUser.mockResolvedValue(null);
  const res = makeRes();
  await handler({ method: "GET", query: { tenant: "tudelft", code: "ASTRONAUT" } }, res);
  expect(res.statusCode).toBe(401);
});

it("GET returns 400 without tenant or code", async () => {
  const res = makeRes();
  await handler({ method: "GET", query: { tenant: "tudelft" } }, res);
  expect(res.statusCode).toBe(400);
});

// A retry must not start from an empty evidence set while inheriting the
// PREVIOUS attempt's exhausted budget — that combination makes the retry
// structurally incapable of succeeding: the tools refuse to spend
// (ctx.spent >= ctx.budgets), so no evidence can be re-gathered, and
// validateAndTagProfile has nothing to verify the model's claims against.
// Budgets are deliberately per-request (a retry must not buy 10 more external
// calls), so evidence has to share that same request lifetime.
it("carries evidence across retries so a retry isn't left with exhausted budget and no evidence", async () => {
  const seenCtx = [];
  mockRunProfessionAgent.mockImplementation(async ({ ctx }) => {
    seenCtx.push(ctx);
    if (seenCtx.length === 1) {
      // Attempt 1 does real work — spends the whole external budget and
      // records what it found — then returns unparseable output.
      ctx.spent.external = ctx.budgets.external;
      ctx.evidence.escoSkills.add("orbital mechanics");
      ctx.evidence.escoUris.add("http://data.europa.eu/esco/occupation/abc");
      ctx.evidence.sources.push({ type: "esco", title: "ESCO", url: "https://esco.ec.europa.eu/x" });
      return { ok: true, hops: 2, data: { text: "not json at all", usage: { input_tokens: 10 }, stopReason: "stop" } };
    }
    return {
      ok: true,
      hops: 2,
      data: { text: JSON.stringify(goodProfile()), usage: { input_tokens: 10 }, stopReason: "stop" },
    };
  });

  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  expect(seenCtx).toHaveLength(2);
  // The retry still sees attempt 1's evidence...
  expect([...seenCtx[1].evidence.escoSkills]).toContain("orbital mechanics");
  expect(seenCtx[1].evidence.sources).toHaveLength(1);
  // ...and the shared spend is genuinely still shared (no free second budget).
  expect(seenCtx[1].spent.external).toBe(seenCtx[1].budgets.external);
  expect(res.statusCode).toBe(200);
});

// The evidence handed to validateAndTagProfile must be the same object the
// agent actually filled, or verified skills get silently demoted.
it("validates the successful attempt against the accumulated evidence", async () => {
  mockRunProfessionAgent.mockImplementation(async ({ ctx }) => {
    ctx.evidence.escoSkills.add("orbital mechanics");
    return {
      ok: true,
      hops: 1,
      data: { text: JSON.stringify(goodProfile()), usage: { input_tokens: 10 }, stopReason: "stop" },
    };
  });

  const res = makeRes();
  await handler({ method: "POST", body: { tenant: "tudelft", name: "astronaut" } }, res);

  const evidenceArg = mockValidateAndTagProfile.mock.calls[0][1];
  expect([...evidenceArg.escoSkills]).toContain("orbital mechanics");
  expect(res.statusCode).toBe(200);
});
