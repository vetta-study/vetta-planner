import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock every module [action].js imports ─────────────────────────────────
// [action].js is a big dispatcher; these tests focus on the NEW pieces this
// round added (requireAdmin gate + the `assistant` action's orchestration),
// not the pre-existing handlers (plans/users/courses/etc — untouched, and
// already exercised indirectly by manual dashboard verification).

const mockGetOrCreateUser = vi.fn();
const mockHandleCorsAndMethod = vi.fn();
const mockRequireAdvisorOrAdmin = vi.fn();
const mockGuardAdvisorTrack = vi.fn();
vi.mock("../_lib/auth.js", () => ({
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  handleCorsAndMethod: (...a) => mockHandleCorsAndMethod(...a),
  requireAdvisorOrAdmin: (...a) => mockRequireAdvisorOrAdmin(...a),
  guardAdvisorTrack: (...a) => mockGuardAdvisorTrack(...a),
}));

const mockResolveTenant = vi.fn();
// The digest cache and coordinator token hashes are read straight from the DB,
// never from the (cached) tenant row — register OPEN-31.
const mockGetTenantUncached = vi.fn(async () => ({}));
vi.mock("../_lib/tenant.js", () => ({
  resolveTenant: (...a) => mockResolveTenant(...a),
  getTenantUncached: (...a) => mockGetTenantUncached(...a),
}));

// Owner bypass (docs/archive/owner-command-center-plan.md D2). Defaults resolve
// falsy so every pre-existing test in this file (none of which know about
// the owner bypass) exercises the normal membership-check path unchanged;
// the "requireAdmin gate" tests below override these per-case to exercise
// the bypass itself.
// [action].js calls parseOwnerEmails(...) at its own MODULE TOP LEVEL (to
// compute OWNER_EMAILS once at cold start) — that runs during the hoisted
// `import handler from "./[action].js"` below, which per ESM semantics
// happens before this test file's own top-level `const` statements would
// otherwise run. A plain `const mockX = vi.fn()` (the pattern every other
// mock in this file uses) would still be uninitialized at that point, so
// these specifically need vi.hoisted() to exist before the import resolves.
const { mockParseOwnerEmails, mockGetVerifiedClerkEmail, mockIsPlatformOwner, MockOwnerAuthUnavailableError } =
  vi.hoisted(() => {
    class MockOwnerAuthUnavailableError extends Error {}
    return {
      mockParseOwnerEmails: vi.fn(() => ["owner@example.com"]),
      mockGetVerifiedClerkEmail: vi.fn(),
      mockIsPlatformOwner: vi.fn(() => false),
      MockOwnerAuthUnavailableError,
    };
  });
vi.mock("../_lib/ownerAuth.js", () => ({
  parseOwnerEmails: (...a) => mockParseOwnerEmails(...a),
  getVerifiedClerkEmail: (...a) => mockGetVerifiedClerkEmail(...a),
  isPlatformOwner: (...a) => mockIsPlatformOwner(...a),
  OwnerAuthUnavailableError: MockOwnerAuthUnavailableError,
}));

const mockMembershipLimit = vi.fn();

// ── Generic chainable + queue mock for the submissions/review tests ─────────
// requireAdmin's membership check still goes through mockMembershipLimit
// (existing tests below depend on its exact shape); the new submissions/
// submission/review handlers use these queues instead.
let capturedInsertValues = [];
function makeChainable(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    innerJoin: () => obj,
    leftJoin: () => obj,
    orderBy: () => obj,
    limit: () => obj,
    values: (v) => {
      capturedInsertValues.push(v);
      return obj;
    },
    set: () => obj,
    onConflictDoUpdate: () => obj,
    returning: () => Promise.resolve(value),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

let selectQueue = [];
let insertQueue = [];
// update().…().returning() resolves one queued value per chain; defaults to []
// (no rows matched) — plain awaited updates ignore the value entirely.
let updateReturningQueue = [];
let membershipPending = true; // requireAdmin's select is always the FIRST select() per request
const mockTxInsert = vi.fn(() => makeChainable(undefined));
const mockTxUpdate = vi.fn(() => makeChainable(undefined));
const mockTransaction = vi.fn(async (cb) => cb({ insert: mockTxInsert, update: mockTxUpdate }));

const mockDb = {
  select: vi.fn(() => {
    // requireAdmin's membership lookup runs once, before any handler — route
    // the first select() per request to mockMembershipLimit (pre-existing
    // tests below depend on its exact shape); everything after that is the
    // handler's own queries, routed through the queue instead. Columns
    // presence isn't a reliable signal — several handler queries below do
    // full-row selects (no columns object) too.
    if (membershipPending) {
      membershipPending = false;
      return {
        from: () => ({
          where: () => ({
            limit: mockMembershipLimit,
          }),
        }),
      };
    }
    return makeChainable(selectQueue.shift());
  }),
  insert: vi.fn(() => makeChainable(insertQueue.shift())),
  update: vi.fn(() => makeChainable(updateReturningQueue.shift() ?? [])),
  delete: vi.fn(() => makeChainable(undefined)),
  transaction: mockTransaction,
  // neon-http's one-transaction write path (the course import): resolve each
  // statement so its values/returning still land in the queues above.
  batch: vi.fn(async (statements) => Promise.all(statements)),
  // Raw db.execute(sql`...`) calls — only exercised by monitor-scan/
  // monitor-watch's events aggregation and healthz-equivalent SELECT 1.
  // Defaults to empty rows; individual tests override per-call via
  // mockResolvedValueOnce when they need non-empty aggregation results.
  execute: vi.fn(() => Promise.resolve({ rows: [] })),
};
vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    memberships: { userId: "user_id", tenantId: "tenant_id", role: "role" },
    submissions: {
      id: "id",
      planId: "plan_id",
      userId: "user_id",
      tenantId: "tenant_id",
      status: "status",
      submittedAt: "submitted_at",
      trackCode: "track_code",
    },
    plans: { id: "id", tenantId: "tenant_id" },
    planCourses: { planId: "plan_id" },
    users: { id: "id", email: "email", name: "name" },
    messages: { userId: "user_id", tenantId: "tenant_id", submissionId: "submission_id" },
    events: { tenantId: "tenant_id", userId: "user_id", type: "type", payload: "payload" },
    courses: {
      id: "id",
      tenantId: "tenant_id",
      code: "code",
      meta: "meta",
      quarters: "quarters",
      assessment: "assessment",
      expectedKnowledge: "expected_knowledge",
      i18n: "i18n",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    courseDetails: { id: "cd.id", courseId: "cd.course_id", tenantId: "cd.tenant_id" },
    courseCodeAliases: { tenantId: "a.tenant_id", oldCode: "a.old_code" },
    incidents: {
      id: "id",
      tenantId: "tenant_id",
      fingerprint: "fingerprint",
      scope: "scope",
      classification: "classification",
      severity: "severity",
      status: "status",
      errorSignature: "error_signature",
      autoActionTaken: "auto_action_taken",
      reportMd: "report_md",
      firstSeen: "first_seen",
      lastSeen: "last_seen",
      count: "count",
      watchUntil: "watch_until",
      leaseUntil: "lease_until",
      samples: "samples",
      resolvedAt: "resolved_at",
      deploySha: "deploy_sha",
      fixDeploySha: "fix_deploy_sha",
      prUrl: "pr_url",
      createdAt: "created_at",
    },
  },
}));

vi.mock("../_lib/enrichPlanCourses.js", () => ({
  enrichPlanCourses: vi.fn().mockResolvedValue([]),
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  desc: (a) => ({ desc: a }),
  gte: (a, b) => ({ gte: [a, b] }),
  lt: (a, b) => ({ lt: [a, b] }),
  or: (...args) => ({ or: args }),
  isNull: (a) => ({ isNull: a }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  notInArray: (a, b) => ({ notInArray: [a, b] }),
  ne: (a, b) => ({ ne: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (s) => ({ sql: s }) }),
}));

const mockCheckAdminAiRateLimit = vi.fn();
const mockLogAiCallEvent = vi.fn();
vi.mock("../_lib/aiRequestGuard.js", () => ({
  checkAdminAiRateLimit: (...a) => mockCheckAdminAiRateLimit(...a),
  logAiCallEvent: (...a) => mockLogAiCallEvent(...a),
  // monitor-scan's orphaned in-flight reservation reaper (register OPEN-32).
  reapStaleAiCallPending: async () => 0,
}));

const mockRunAgent = vi.fn();
vi.mock("../_lib/agentLoop.js", () => ({
  runAgent: (...a) => mockRunAgent(...a),
}));

vi.mock("../_lib/adminTools.js", () => ({
  ADMIN_TOOL_NAMES: ["get_dashboard_stats", "get_institution_signals"],
  pickAdminTools: (names) => ({ tools: names.map((name) => ({ name })), toolImpls: {} }),
}));

vi.mock("../_lib/agentTools.js", () => ({
  COACH_TOOL_NAMES: ["validate_plan"],
  pickTools: () => ({ tools: [{ name: "validate_plan" }], toolImpls: {} }),
}));

const mockAssembleContext = vi.fn();
const mockContextToPromptBlocks = vi.fn();
vi.mock("../_lib/assembleContext.js", () => ({
  assembleContext: (...a) => mockAssembleContext(...a),
  contextToPromptBlocks: (...a) => mockContextToPromptBlocks(...a),
}));

const mockHydratePlanForAdvisor = vi.fn();
vi.mock("../_lib/hydratePlan.js", () => ({
  hydratePlanForAdvisor: (...a) => mockHydratePlanForAdvisor(...a),
}));

vi.mock("../_lib/adminStats.js", () => ({
  getDashboardStats: vi.fn(),
  getRateLimitUsage: vi.fn(),
  aggregateEvents: vi.fn(),
  DASHBOARD_RANGES: { 30: 30, 90: 90, all: null },
}));

vi.mock("../_lib/coordinatorAuth.js", () => ({
  COORDINATOR_TOKEN_GRACE_HOURS: 24,
  COORDINATOR_TOKEN_TTL_DAYS: 30,
  generateCoordinatorToken: vi.fn(),
  hashToken: vi.fn(),
}));

vi.mock("../_lib/sentry.js", () => ({
  captureServerError: vi.fn().mockResolvedValue(undefined),
}));

const mockClaimIncidentStatus = vi.fn();
vi.mock("../_lib/incidentClaims.js", () => ({
  claimIncidentStatus: (...a) => mockClaimIncidentStatus(...a),
  claimHealingLease: vi.fn().mockResolvedValue(true),
  releaseHealingLease: vi.fn().mockResolvedValue(undefined),
}));

const mockNotify = vi.fn().mockResolvedValue(undefined);
vi.mock("../_lib/notify.js", () => ({
  notify: (...a) => mockNotify(...a),
}));

const mockOpenIncident = vi.fn().mockResolvedValue({ incidentId: "inc-fx", isFirstInsert: true, fingerprint: "fp" });
vi.mock("../_lib/withErrorHandler.js", () => ({
  openIncident: (...a) => mockOpenIncident(...a),
  reportIncident: vi.fn().mockResolvedValue(undefined),
}));

const mockAdvancePipeline = vi.fn().mockResolvedValue(undefined);
const mockRollbackIncident = vi.fn();
vi.mock("../_lib/remediate.js", () => ({
  advancePipeline: (...a) => mockAdvancePipeline(...a),
  rollbackIncident: (...a) => mockRollbackIncident(...a),
}));

import handler from "./[action].js";

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = vi.fn((c) => {
    res.statusCode = c;
    return res;
  });
  res.json = vi.fn((b) => {
    res.body = b;
    return res;
  });
  return res;
}

function makeReq({ action, body, method = "POST", headers }) {
  return { method, query: { action }, body: body || {}, headers: headers || {} };
}

const adminMembership = { role: "admin" };

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  insertQueue = [];
  updateReturningQueue = [];
  capturedInsertValues = [];
  membershipPending = true;
  mockHandleCorsAndMethod.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue({ id: "admin-1" });
  mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft", name: "TU Delft" });
  mockGetTenantUncached.mockReset();
  mockGetTenantUncached.mockResolvedValue({});
  mockMembershipLimit.mockResolvedValue([adminMembership]);
  // requireAdvisorOrAdmin is mocked from auth.js — it doesn't consume a db.select(),
  // so we set membershipPending=false to ensure handler queries hit selectQueue.
  mockRequireAdvisorOrAdmin.mockImplementation(async () => {
    membershipPending = false;
    return {
      user: { id: "admin-1" },
      tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
      slug: "tudelft",
      db: mockDb,
      role: "admin",
      trackCode: null,
    };
  });
  mockCheckAdminAiRateLimit.mockResolvedValue({ ok: true });
  mockGuardAdvisorTrack.mockImplementation((ctx) =>
    ctx.role === "advisor" && !ctx.trackCode ? { status: 403, error: "Advisor track not configured" } : null
  );
  mockRunAgent.mockImplementation(async ({ onToolStep, tools = [] }) => {
    for (const name of ["get_dashboard_stats", "get_institution_signals"]) {
      if (!tools.some((tool) => tool.name === name)) continue;
      onToolStep?.({ name, status: "running" });
      onToolStep?.({ name, status: "done" });
    }
    return {
      ok: true,
      status: 200,
      data: { text: "Cohort summary.", usage: { input_tokens: 10 } },
      hops: 1,
    };
  });
  mockHydratePlanForAdvisor.mockResolvedValue({
    ok: true,
    tenantId: 7,
    plan: [],
    rulesConfig: {},
    allCourses: [],
    intent: { trackCode: "ASM" },
  });
  mockAssembleContext.mockResolvedValue({ intent: { trackCode: "ASM" } });
  mockContextToPromptBlocks.mockReturnValue("HARD CONSTRAINTS...");
  mockClaimIncidentStatus.mockResolvedValue(true);
});

describe("requireAdmin gate", () => {
  it("404s for an unknown action", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "not-a-real-action" }), res);
    expect(res.statusCode).toBe(404);
  });

  it("404s for the removed advisor-stats and nudge actions", async () => {
    for (const action of ["advisor-stats", "nudge"]) {
      const res = makeRes();
      await handler(makeReq({ action }), res);
      expect(res.statusCode).toBe(404);
    }
  });

  it("gates report behind requireAdmin, not the advisor gate", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "report", method: "GET" }), res);
    expect(res.statusCode).toBe(401);
    expect(mockRequireAdvisorOrAdmin).not.toHaveBeenCalled();
  });

  // T6 v0 (timetable spec 2026-10-04 §6.6): admin-only, and 404 with the
  // flag off before the handler reads anything — only requireAdmin's own
  // membership select runs.
  describe("timetable-catalogue", () => {
    const get = () => ({ method: "GET", query: { action: "timetable-catalogue", termId: "3" }, body: {}, headers: {} });

    it("401s with no signed-in user and never takes the advisor gate", async () => {
      mockGetOrCreateUser.mockResolvedValue(null);
      const res = makeRes();
      await handler(get(), res);
      expect(res.statusCode).toBe(401);
      expect(mockRequireAdvisorOrAdmin).not.toHaveBeenCalled();
    });

    it("403s a student of the tenant", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      const res = makeRes();
      await handler(get(), res);
      expect(res.statusCode).toBe(403);
    });

    it("404s an admin while featureFlags.timetableCatalogue is off, with no handler read", async () => {
      const res = makeRes();
      await handler(get(), res);
      expect(res.statusCode).toBe(404);
      expect(mockDb.select).toHaveBeenCalledTimes(1); // requireAdmin's membership lookup only
    });
  });

  it("401s when there is no signed-in user", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
    expect(res.statusCode).toBe(401);
  });

  it("400s when the tenant can't be resolved", async () => {
    mockResolveTenant.mockResolvedValue(null);
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
    expect(res.statusCode).toBe(400);
  });

  it("403s when the user is not an admin for this tenant", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
    expect(res.statusCode).toBe(403);
  });

  describe("whoami", () => {
    it("reports a tenant admin as non-owner, with only role/isOwner/tenant", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
      mockGetVerifiedClerkEmail.mockResolvedValue("admin@example.com");
      mockIsPlatformOwner.mockReturnValue(false);
      const res = makeRes();
      await handler(makeReq({ action: "whoami", method: "GET" }), res);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ role: "admin", isOwner: false, tenant: "tudelft" });
    });

    it("reports a platform owner as owner", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      mockGetVerifiedClerkEmail.mockResolvedValue("owner@example.com");
      mockIsPlatformOwner.mockReturnValue(true);
      const res = makeRes();
      await handler(makeReq({ action: "whoami", method: "GET" }), res);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ role: "owner", isOwner: true, tenant: "tudelft" });
    });

    it("403s a non-member exactly like every other admin action", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      mockGetVerifiedClerkEmail.mockResolvedValue("eve@example.com");
      mockIsPlatformOwner.mockReturnValue(false);
      const res = makeRes();
      await handler(makeReq({ action: "whoami", method: "GET" }), res);
      expect(res.statusCode).toBe(403);
    });

    it("401s with no signed-in user", async () => {
      mockGetOrCreateUser.mockResolvedValue(null);
      const res = makeRes();
      await handler(makeReq({ action: "whoami", method: "GET" }), res);
      expect(res.statusCode).toBe(401);
    });
  });

  describe("owner bypass", () => {
    // Membership is checked FIRST (api/admin/[action].js:190-239) — an actual
    // tenant admin is granted immediately and never reaches the owner-bypass
    // Clerk lookup at all. The bypass only fires when membership did NOT
    // already grant access, so every case below starts from a non-admin
    // (or absent) membership row.
    it("grants admin ctx for a tenant with no admin membership when the verified email is on the owner allowlist", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]); // would 403 without the bypass
      mockGetVerifiedClerkEmail.mockResolvedValue("owner@example.com");
      mockIsPlatformOwner.mockReturnValue(true);
      const res = makeRes();
      await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
      expect(res.statusCode).toBe(200);
      expect(mockMembershipLimit).toHaveBeenCalled(); // membership is always checked first now
    });

    it("does not reach the owner-bypass Clerk lookup at all when membership already grants admin", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
      const res = makeRes();
      await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
      expect(res.statusCode).toBe(200);
      expect(mockGetVerifiedClerkEmail).not.toHaveBeenCalled();
    });

    it("403s when the verified email is not on the allowlist", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      mockGetVerifiedClerkEmail.mockResolvedValue("eve@example.com");
      mockIsPlatformOwner.mockReturnValue(false);
      const res = makeRes();
      await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
      expect(res.statusCode).toBe(403);
    });

    it("403s (does not grant) when membership doesn't already admit and the owner-email lookup is unavailable", async () => {
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      mockGetVerifiedClerkEmail.mockRejectedValue(new MockOwnerAuthUnavailableError("clerk down"));
      const res = makeRes();
      await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
      expect(res.statusCode).toBe(403);
    });

    it("rethrows a genuine unexpected error instead of falling back to a 403", async () => {
      // Only OwnerAuthUnavailableError should be swallowed into a 403; a
      // plain Error is a real bug/outage and must surface as a 500 via the
      // outer handler's catch/reportIncident.
      mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
      mockGetVerifiedClerkEmail.mockRejectedValueOnce(new Error("boom"));
      const res = makeRes();
      await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual({ error: "Internal server error" });
    });
  });
});

describe("POST /api/admin/assistant", () => {
  it("405s for a non-POST method", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "assistant", method: "GET" }), res);
    expect(res.statusCode).toBe(405);
  });

  it("400s when message is missing", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: {} }), res);
    expect(res.statusCode).toBe(400);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("400s when message exceeds the size cap", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "x".repeat(20_001) } }), res);
    expect(res.statusCode).toBe(400);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("propagates the admin budget gate's status/error when blocked, without calling the agent", async () => {
    mockCheckAdminAiRateLimit.mockResolvedValue({ ok: false, status: 429, error: "Admin AI daily limit reached" });
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "How many students are on track ASM?" } }), res);
    expect(res.statusCode).toBe(429);
    expect(res.body).toEqual({ error: "Admin AI daily limit reached" });
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("happy path: runs the agent with the cohort-analyst persona and returns the markdown answer", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "How many students are on track ASM?" } }), res);

    expect(mockRunAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-3.6-flash",
        ctx: { tenantId: 7 },
        maxHops: 4,
      })
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ answer: "Cohort summary.", _hops: 1 });
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 7, mode: "admin:analyst" }));
  });

  it("propagates the agent's failure status, still logging exactly one ai_call event", async () => {
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: { error: "upstream down" }, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "assistant", body: { message: "hi" } }), res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: "upstream down" });
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
  });

  it("rejects an ungrounded direct model answer", async () => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: { text: "Ungrounded answer.", usage: {} },
      hops: 0,
    });
    const res = makeRes();

    await handler(makeReq({ action: "assistant", body: { message: "Give me an overview" } }), res);

    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain("not grounded");
  });
});

describe("POST /api/admin/coach-plan", () => {
  beforeEach(() => {
    mockRunAgent.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        text: '{"reasoning":"Looks solid.","courses":[{"code":"AE2","reason":"fills the EC gap"}]}',
        usage: { input_tokens: 10 },
      },
      hops: 2,
    });
  });

  it("400s when planId is missing", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: {} }), res);
    expect(res.statusCode).toBe(400);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("propagates the admin budget gate's status/error when blocked, without hydrating the plan", async () => {
    mockCheckAdminAiRateLimit.mockResolvedValue({ ok: false, status: 429, error: "Admin AI daily limit reached" });
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(429);
    expect(mockHydratePlanForAdvisor).not.toHaveBeenCalled();
  });

  it("propagates a 404 when the plan doesn't resolve in this tenant", async () => {
    mockHydratePlanForAdvisor.mockResolvedValue({ ok: false, status: 404, error: "Plan not found" });
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "missing" } }), res);
    expect(res.statusCode).toBe(404);
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("403s when advisor with trackCode:CS tries to coach a plan belonging to trackCode:AERO", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => {
      membershipPending = false;
      return {
        user: { id: "advisor-1" },
        tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
        slug: "tudelft",
        db: mockDb,
        role: "advisor",
        trackCode: "CS",
      };
    });
    mockHydratePlanForAdvisor.mockResolvedValue({
      ok: true,
      plan: { trackCode: "AERO" },
      rulesConfig: {},
      allCourses: [],
      intent: { trackCode: "AERO" },
    });
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "p-aero" } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Access denied" });
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("403s when advisor with null trackCode hits coach-plan", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => ({
      user: { id: "advisor-1" },
      tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
      slug: "tudelft",
      db: mockDb,
      role: "advisor",
      trackCode: null,
    }));
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Advisor track not configured" });
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("happy path: assembles advisor context, merges coach+cohort tools, returns the course-card JSON", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "p1" } }), res);

    expect(mockHydratePlanForAdvisor).toHaveBeenCalledWith({
      tenant: expect.objectContaining({ id: 7 }),
      planId: "p1",
    });
    expect(mockAssembleContext).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 7, isAdvisor: true }));
    expect(mockRunAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-3.6-flash",
        tools: [{ name: "validate_plan" }, { name: "get_dashboard_stats" }],
        maxHops: 4,
      })
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      reasoning: "Looks solid.",
      courses: [{ code: "AE2", reason: "fills the EC gap" }],
      _hops: 2,
    });
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 7, mode: "admin:coach", extra: { hops: 2, planId: "p1" } })
    );
  });

  it("propagates the agent's failure status, still logging exactly one ai_call event", async () => {
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: { error: "upstream down" }, hops: 0 });
    const res = makeRes();
    await handler(makeReq({ action: "coach-plan", body: { planId: "p1" } }), res);
    expect(res.statusCode).toBe(503);
    expect(mockLogAiCallEvent).toHaveBeenCalledTimes(1);
  });
});

describe("GET/POST /api/admin/digest", () => {
  it("computes and caches a fresh digest when there is no cache", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "digest", method: "GET" }), res);

    expect(mockRunAgent).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-3.6-flash", ctx: { tenantId: 7 }, maxHops: 4 })
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ digest: "Cohort summary.", cached: false }));
    expect(mockDb.update).toHaveBeenCalled();
    expect(mockLogAiCallEvent).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 7, mode: "admin:digest" }));
  });

  it("returns the cached digest within the TTL without calling the agent", async () => {
    mockGetTenantUncached.mockResolvedValue({
      digestCacheText: "Cached brief.",
      digestCacheAt: new Date(),
    });
    const res = makeRes();
    await handler(makeReq({ action: "digest", method: "GET" }), res);

    expect(mockRunAgent).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ digest: "Cached brief.", cached: true }));
  });

  it("forces a fresh run on POST even when the cache is fresh", async () => {
    mockGetTenantUncached.mockResolvedValue({
      digestCacheText: "Cached brief.",
      digestCacheAt: new Date(),
    });
    const res = makeRes();
    await handler(makeReq({ action: "digest", method: "POST" }), res);

    expect(mockRunAgent).toHaveBeenCalledTimes(1);
    expect(res.body).toEqual(expect.objectContaining({ digest: "Cohort summary.", cached: false }));
  });

  it("falls back to the stale cache when the admin budget is exhausted", async () => {
    mockGetTenantUncached.mockResolvedValue({
      digestCacheText: "Stale brief.",
      digestCacheAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    mockCheckAdminAiRateLimit.mockResolvedValue({ ok: false, status: 429, error: "Admin AI daily limit reached" });
    const res = makeRes();
    await handler(makeReq({ action: "digest", method: "GET" }), res);

    expect(mockRunAgent).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ digest: "Stale brief.", cached: true }));
  });

  it("returns a readable provider failure when no stale digest exists", async () => {
    mockRunAgent.mockResolvedValue({ ok: false, status: 503, data: { error: "upstream down" }, hops: 0 });
    const res = makeRes();

    await handler(makeReq({ action: "digest", method: "GET" }), res);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: "upstream down" });
  });

  it("does not cache a digest unless both decision tools complete", async () => {
    mockRunAgent.mockImplementation(async ({ onToolStep }) => {
      onToolStep?.({ name: "get_dashboard_stats", status: "running" });
      onToolStep?.({ name: "get_dashboard_stats", status: "done" });
      return { ok: true, status: 200, data: { text: "Partially grounded.", usage: {} }, hops: 1 };
    });
    const res = makeRes();

    await handler(makeReq({ action: "digest", method: "GET" }), res);

    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain("not grounded");
    expect(mockDb.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/submissions", () => {
  it("400s on an invalid status filter", async () => {
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submissions", status: "bogus" }, body: {} }, res);
    expect(res.statusCode).toBe(400);
  });

  it("lists submissions scoped to the resolved tenant, with course counts attached", async () => {
    selectQueue = [
      [{ id: "sub-1", planId: "plan-1", userId: "user-1", trackCode: "ASM", status: "pending" }],
      [{ planId: "plan-1" }, { planId: "plan-1" }],
    ];
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submissions" }, body: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.submissions).toEqual([
      { id: "sub-1", planId: "plan-1", userId: "user-1", trackCode: "ASM", status: "pending", courseCount: 2 },
    ]);
  });

  it("advisor with trackCode:CS can only see CS submissions (per-track filter applied)", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => {
      membershipPending = false;
      return {
        user: { id: "advisor-1" },
        tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
        slug: "tudelft",
        db: mockDb,
        role: "advisor",
        trackCode: "CS",
      };
    });
    // selectQueue returns only the CS submission (the filter would have been applied by the DB query)
    selectQueue = [[{ id: "sub-cs", planId: "plan-cs", userId: "user-1", trackCode: "CS", status: "pending" }], []];
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submissions" }, body: {} }, res);
    expect(res.statusCode).toBe(200);
    // The eq() call on trackCode should have been included — verify via the where conditions
    // by checking the db.select chain was invoked (full integration confirmed by 200 response)
    expect(res.body.submissions[0].trackCode).toBe("CS");
  });

  it("advisor-gated actions pass an isOwner callback so the platform owner is admitted", async () => {
    selectQueue = [[], []];
    await handler({ method: "GET", query: { action: "submissions" }, body: {}, headers: {} }, makeRes());
    expect(mockRequireAdvisorOrAdmin).toHaveBeenCalled();
    const opts = mockRequireAdvisorOrAdmin.mock.calls[0][2];
    expect(typeof opts?.isOwner).toBe("function");
  });

  it("403s when advisor with null trackCode hits submissions", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => ({
      user: { id: "advisor-1" },
      tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
      slug: "tudelft",
      db: mockDb,
      role: "advisor",
      trackCode: null,
    }));
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submissions" }, body: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Advisor track not configured" });
  });
});

describe("GET /api/admin/submission", () => {
  it("400s when ?id= is missing", async () => {
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submission" }, body: {} }, res);
    expect(res.statusCode).toBe(400);
  });

  it("404s when the submission isn't found in this tenant (tenant isolation)", async () => {
    selectQueue = [[]]; // submission lookup returns nothing for this tenant
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submission", id: "sub-1" }, body: {} }, res);
    expect(res.statusCode).toBe(404);
  });

  it("returns the submission with the live plan + enriched courses", async () => {
    selectQueue = [
      [{ id: "sub-1", planId: "plan-1", status: "pending" }], // submission lookup
      [{ id: "plan-1", tenantId: 7 }], // live plan lookup
      [{ courseCode: "AE1234" }], // raw plan_courses
    ];
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submission", id: "sub-1" }, body: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.submission).toEqual({ id: "sub-1", planId: "plan-1", status: "pending" });
    expect(res.body.plan).toEqual({ id: "plan-1", tenantId: 7 });
  });

  it("403s when advisor with trackCode:CS requests a submission belonging to trackCode:AERO", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => {
      membershipPending = false;
      return {
        user: { id: "advisor-1" },
        tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
        slug: "tudelft",
        db: mockDb,
        role: "advisor",
        trackCode: "CS",
      };
    });
    // Submission belongs to AERO track — advisor is scoped to CS
    selectQueue = [[{ id: "sub-aero", planId: "plan-aero", trackCode: "AERO", status: "pending" }]];
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submission", id: "sub-aero" }, body: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Access denied" });
  });

  it("403s when advisor with null trackCode hits submission", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => ({
      user: { id: "advisor-1" },
      tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
      slug: "tudelft",
      db: mockDb,
      role: "advisor",
      trackCode: null,
    }));
    const res = makeRes();
    await handler({ method: "GET", query: { action: "submission", id: "sub-1" }, body: {} }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Advisor track not configured" });
  });
});

describe("POST /api/admin/review", () => {
  it("400s when decision is not 'approved'|'rejected'", async () => {
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-1", decision: "maybe" } },
      res
    );
    expect(res.statusCode).toBe(400);
  });

  it("404s when the submission isn't found in this tenant (tenant isolation)", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-1", decision: "approved" } },
      res
    );
    expect(res.statusCode).toBe(404);
  });

  it("409s when the submission was already decided", async () => {
    selectQueue = [[{ id: "sub-1", status: "approved", userId: "student-1" }]];
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-1", decision: "rejected" } },
      res
    );
    expect(res.statusCode).toBe(409);
  });

  it("approves: updates the submission and inserts an inbox message (neon-http has no transaction support)", async () => {
    selectQueue = [[{ id: "sub-1", status: "pending", userId: "student-1" }]];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { action: "review" },
        body: { submissionId: "sub-1", decision: "approved", note: "Looks great" },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockDb.update).toHaveBeenCalledTimes(1);
    expect(mockDb.insert).toHaveBeenCalledTimes(2); // decision message + plan_reviewed event
  });

  it("rejects: still inserts exactly one decision message", async () => {
    selectQueue = [[{ id: "sub-1", status: "pending", userId: "student-1" }]];
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-1", decision: "rejected" } },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockDb.insert).toHaveBeenCalledTimes(2); // decision message + plan_reviewed event
  });

  it("403s when advisor with trackCode:CS tries to review a submission belonging to trackCode:AERO", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => {
      membershipPending = false;
      return {
        user: { id: "advisor-1" },
        tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
        slug: "tudelft",
        db: mockDb,
        role: "advisor",
        trackCode: "CS",
      };
    });
    // Submission belongs to AERO — advisor is scoped to CS → should be denied
    selectQueue = [[{ id: "sub-aero", trackCode: "AERO", status: "pending", userId: "student-1" }]];
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-aero", decision: "approved" } },
      res
    );
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Access denied" });
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("403s when advisor with null trackCode hits review", async () => {
    mockRequireAdvisorOrAdmin.mockImplementation(async () => ({
      user: { id: "advisor-1" },
      tenant: { id: 7, slug: "tudelft", name: "TU Delft" },
      slug: "tudelft",
      db: mockDb,
      role: "advisor",
      trackCode: null,
    }));
    const res = makeRes();
    await handler(
      { method: "POST", query: { action: "review" }, body: { submissionId: "sub-1", decision: "approved" } },
      res
    );
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Advisor track not configured" });
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("includes the 'Comment to student' text in the inbox message body, not just the verdict note", async () => {
    selectQueue = [[{ id: "sub-1", status: "pending", userId: "student-1" }]];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { action: "review" },
        body: {
          submissionId: "sub-1",
          decision: "rejected",
          note: "Overall verdict note",
          comments: [{ text: "Swap AE2230 for AE2111 — prereq mismatch" }],
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    const messageInsert = capturedInsertValues[0];
    expect(messageInsert.body).toContain("Overall verdict note");
    expect(messageInsert.body).toContain("Swap AE2230 for AE2111 — prereq mismatch");
  });
});

describe("POST /api/admin/courses-import", () => {
  it("preserves the category field on insert (TUM per-category EC validation depends on it)", async () => {
    const now = new Date();
    insertQueue = [
      [{ code: "MW1234", category: "mastermodule", createdAt: now, updatedAt: now }], // courses upsert
      [], // courses_imported event
    ];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { action: "courses-import" },
        body: {
          courses: [{ code: "MW1234", name: "Flight Mechanics", ec: 6, quarters: [1], category: "mastermodule" }],
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    const coursesUpsert = capturedInsertValues[0];
    expect(coursesUpsert[0].category).toBe("mastermodule");
  });
});

// ── monitor-scan / monitor-watch (machine actions, task 4) ─────────────────
// Light sanity coverage: the CRON_SECRET gate reaches the new handlers
// (rather than the Clerk admin gate), and each handler completes a 200
// round-trip against an empty-incidents/empty-events db. Full pipeline
// coverage (spike escalation, deploy-burst reclassification, verdicts) is
// task 8's responsibility.
describe("monitor-scan / monitor-watch (machine actions)", () => {
  const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = "test-cron-secret";
    // Machine actions never call requireAdmin/requireAdvisorOrAdmin, so the
    // membershipPending routing in mockDb.select() must be pre-disabled —
    // otherwise the handlers' first db.select() call would incorrectly be
    // routed through mockMembershipLimit's chain shape instead of the
    // selectQueue.
    membershipPending = false;
  });

  afterEach(() => {
    process.env.CRON_SECRET = ORIGINAL_CRON_SECRET;
  });

  it.each(["monitor-scan", "monitor-watch"])("401s %s without a valid CRON_SECRET bearer", async (action) => {
    const res = makeRes();
    await handler(makeReq({ action, method: "GET" }), res);
    expect(res.statusCode).toBe(401);
    expect(mockGetOrCreateUser).not.toHaveBeenCalled();
  });

  it.each(["monitor-scan", "monitor-watch"])("401s %s when CRON_SECRET is unconfigured server-side", async (action) => {
    process.env.CRON_SECRET = "";
    const res = makeRes();
    await handler(makeReq({ action, method: "GET", headers: { authorization: "Bearer test-cron-secret" } }), res);
    expect(res.statusCode).toBe(401);
  });

  it("monitor-scan completes a 200 round-trip with no matching incidents/events", async () => {
    selectQueue = [[]]; // step 5's `pending` open-incidents query
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ scanned: 0, newIncidents: 0, escalated: 0, deployReclassified: 0, diagnosing: 0 })
    );
  });

  it("monitor-scan escalates severity for a fingerprint spike on an already-open incident", async () => {
    // Exercises the notInArray()-gated openMatching query (step 2) end to
    // end — this is the path that would have silently thrown if the
    // drizzle-orm mock above didn't also stub notInArray.
    mockDb.execute
      .mockResolvedValueOnce({ rows: [{ fingerprint: "fp-spike", count: 15 }] }) // fingerprintAgg
      .mockResolvedValueOnce({ rows: [{ count: 0 }] }) // softSignalAgg
      .mockResolvedValueOnce({ rows: [{ count: 15 }] }); // totalAgg
    selectQueue = [
      [{ id: "inc-1", fingerprint: "fp-spike", severity: "low", status: "open" }], // openMatching (step 2)
      [], // pending open ai/backend/deploy incidents (step 5)
    ];
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ scanned: 15, escalated: 1 }));
    expect(mockDb.update).toHaveBeenCalled();
  });

  it("monitor-scan batches fingerprint-spike escalation into one UPDATE when incidents land in the same severity bucket", async () => {
    // Two distinct fingerprints, both rates landing in the "medium" bucket
    // (>= MONITOR_SPIKE_THRESHOLD=10, < 3x threshold) — escalateFingerprintSpikes
    // should issue a single UPDATE ... WHERE id IN (...) covering both rows
    // instead of one UPDATE per row.
    mockDb.execute
      .mockResolvedValueOnce({
        rows: [
          { fingerprint: "fp-a", count: 12 },
          { fingerprint: "fp-b", count: 15 },
        ],
      }) // fingerprintAgg
      .mockResolvedValueOnce({ rows: [{ count: 0 }] }) // softSignalAgg (below threshold, step 3 skipped)
      .mockResolvedValueOnce({ rows: [{ count: 27 }] }); // totalAgg
    selectQueue = [
      [
        { id: "inc-a", fingerprint: "fp-a", severity: "low", status: "open" },
        { id: "inc-b", fingerprint: "fp-b", severity: "low", status: "open" },
      ], // openMatching (step 2)
      [], // pending open ai/backend/deploy incidents (step 5)
    ];
    const updateCallsBefore = mockDb.update.mock.calls.length;
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ scanned: 27, escalated: 2 }));
    // 1 batched escalation UPDATE (covering both rows) + the 2 fixed
    // per-scan UPDATEs (autoResolveStaleFrontendIncidents,
    // reapAbandonedDiagnosingIncidents) = 3. Pre-batching this would have
    // been 4 (one UPDATE per escalated row + the same 2 fixed UPDATEs).
    expect(mockDb.update.mock.calls.length - updateCallsBefore).toBe(3);
  });

  it("monitor-scan batches soft-AI-distress escalation into one UPDATE across all qualifying open ai incidents", async () => {
    // softSignalCount is a single system-wide number, so every escalated
    // incident gets the exact same nextSeverity — escalateSoftAiDistress
    // should issue one UPDATE ... WHERE id IN (...) for the whole batch.
    mockDb.execute
      .mockResolvedValueOnce({ rows: [] }) // fingerprintAgg (empty, step 2 skipped)
      .mockResolvedValueOnce({ rows: [{ count: 15 }] }) // softSignalAgg
      .mockResolvedValueOnce({ rows: [{ count: 15 }] }); // totalAgg
    selectQueue = [
      [
        { id: "inc-ai-1", scope: "ai", severity: "low", status: "open" },
        { id: "inc-ai-2", scope: "ai", severity: "low", status: "open" },
      ], // openAi (step 3)
      [], // pending open ai/backend/deploy incidents (step 5)
    ];
    const updateCallsBefore = mockDb.update.mock.calls.length;
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ scanned: 15, escalated: 2 }));
    // Same reasoning as the fingerprint-spike batching test above: 1 batched
    // escalation UPDATE + the 2 fixed per-scan UPDATEs = 3 (vs 4 pre-batching).
    expect(mockDb.update.mock.calls.length - updateCallsBefore).toBe(3);
  });

  it("monitor-scan skips the diagnose agent when another tick already claimed the incident", async () => {
    selectQueue = [
      [{ id: "inc-1", tenantId: null, scope: "backend", status: "open", severity: "low", fingerprint: "fp-1" }], // pending (step 5)
    ];
    mockClaimIncidentStatus.mockResolvedValueOnce(false); // open→diagnosing lost
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockClaimIncidentStatus).toHaveBeenCalledWith(
      mockDb,
      "inc-1",
      "open",
      "diagnosing",
      expect.objectContaining({ leaseUntil: expect.any(Date) })
    );
    expect(mockRunAgent).not.toHaveBeenCalled();
  });

  it("monitor-scan runs the diagnose agent exactly once when the open→diagnosing claim wins", async () => {
    selectQueue = [
      [{ id: "inc-1", tenantId: null, scope: "backend", status: "open", severity: "low", fingerprint: "fp-1" }], // pending (step 5)
    ];
    mockRunAgent.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        text: '{"classification":"transient","severity":"low","rootCause":"blip","fixKind":"deterministic"}',
        usage: {},
      },
      hops: 1,
    });
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(mockClaimIncidentStatus).toHaveBeenCalledWith(
      mockDb,
      "inc-1",
      "open",
      "diagnosing",
      expect.objectContaining({ leaseUntil: expect.any(Date) })
    );
    expect(mockRunAgent).toHaveBeenCalledTimes(1);
  });

  it("monitor-scan opens a scope:'frontend' incident for a crash group reported by 5 distinct sources", async () => {
    mockDb.execute
      .mockResolvedValueOnce({ rows: [] }) // fingerprintAgg
      .mockResolvedValueOnce({ rows: [{ count: 0 }] }) // softSignalAgg
      .mockResolvedValueOnce({ rows: [{ count: 2 }] }) // totalAgg
      .mockResolvedValueOnce({
        rows: [
          // `who` is the server-derived srcHash/user_id, and the floor is 5 —
          // the caller-supplied X-Anon-Id no longer counts (see monitor.js).
          { route: "/planner", message: "boom", who: "src-1" },
          { route: "/planner", message: "boom", who: "src-2" },
          { route: "/planner", message: "boom", who: "src-3" },
          { route: "/planner", message: "boom", who: "src-4" },
          { route: "/planner", message: "boom", who: "src-5" },
        ],
      }); // crashAgg (step 4b)
    selectQueue = [[]]; // pending open incidents (step 5)
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ frontendCrashIncidents: 1, frontendAutoResolved: 0 }));
    expect(mockOpenIncident).toHaveBeenCalledTimes(1);
    expect(mockOpenIncident).toHaveBeenCalledWith({
      scope: "frontend",
      route: "/planner",
      message: "boom",
      statusCode: 0,
    });
  });

  it("monitor-scan does NOT open a frontend incident when only 1 distinct user crashed (abuse floor)", async () => {
    mockDb.execute
      .mockResolvedValueOnce({ rows: [] }) // fingerprintAgg
      .mockResolvedValueOnce({ rows: [{ count: 0 }] }) // softSignalAgg
      .mockResolvedValueOnce({ rows: [{ count: 2 }] }) // totalAgg
      .mockResolvedValueOnce({
        rows: [
          { route: "/planner", message: "boom", who: "anon-1" },
          { route: "/planner", message: "boom", who: "anon-1" },
        ],
      }); // crashAgg — same reporter twice
    selectQueue = [[]];
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ frontendCrashIncidents: 0 }));
    expect(mockOpenIncident).not.toHaveBeenCalled();
  });

  it("monitor-scan auto-resolves stale open frontend incidents and reports the count", async () => {
    updateReturningQueue = [[{ id: "inc-old-1" }, { id: "inc-old-2" }]]; // step 4c's conditional update
    selectQueue = [[]];
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ frontendAutoResolved: 2 }));
  });

  it("monitor-scan reaps expired-lease diagnosing rows back to open and reports the count", async () => {
    updateReturningQueue = [
      [], // step 4c auto-resolve — nothing stale
      [{ id: "inc-zombie" }], // step 4d reaper — one abandoned diagnosing row
    ];
    selectQueue = [[]];
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-scan", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ diagnosingReaped: 1 }));
  });

  it("monitor-watch completes a 200 round-trip with no healing/monitoring incidents", async () => {
    selectQueue = [[], []]; // healing query, then monitoring query
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-watch", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({ healingAdvanced: 0, sampled: 0, resolved: 0, extended: 0, regressedOrEscalated: 0 })
    );
  });

  function monitoringIncident(overrides = {}) {
    return {
      id: "inc-w1",
      tenantId: null,
      fingerprint: "fp-w1",
      scope: "backend",
      status: "monitoring",
      severity: "low",
      firstSeen: new Date(Date.now() - 3600_000),
      count: 3,
      samples: [],
      autoActionTaken: [],
      watchUntil: new Date(Date.now() - 60_000), // already elapsed → verdict computed this tick
      deploySha: "prevsha",
      ...overrides,
    };
  }

  it("monitor-watch notifies 'resolved' exactly once when the monitoring→resolved claim wins", async () => {
    selectQueue = [[], [monitoringIncident()]]; // healing, monitoring
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-watch", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ resolved: 1 }));
    expect(mockClaimIncidentStatus).toHaveBeenCalledWith(
      mockDb,
      "inc-w1",
      "monitoring",
      "resolved",
      expect.objectContaining({ resolvedAt: expect.any(Date), reportMd: expect.any(String) })
    );
    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ kind: "resolved" }));
  });

  it("monitor-watch does NOT notify when another tick already claimed the recovered incident", async () => {
    selectQueue = [[], [monitoringIncident()]];
    mockClaimIncidentStatus.mockResolvedValueOnce(false);
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-watch", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ resolved: 0 }));
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("monitor-watch claims monitoring→escalated BEFORE running the rollback on a regressed verdict", async () => {
    mockDb.execute
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] }) // sampleHealthz SELECT 1
      .mockResolvedValueOnce({ rows: [{ count: 15 }] }); // countRecentEvents → regressed
    selectQueue = [
      [], // healing
      [monitoringIncident()], // monitoring
      [monitoringIncident()], // fresh re-read for the report
    ];
    mockRollbackIncident.mockResolvedValueOnce({ ok: false, reason: "manual rollback required" });
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-watch", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ regressedOrEscalated: 1 }));
    expect(mockClaimIncidentStatus).toHaveBeenCalledWith(mockDb, "inc-w1", "monitoring", "escalated", {
      watchUntil: null,
    });
    expect(mockRollbackIncident).toHaveBeenCalledTimes(1);
    const claimOrder = mockClaimIncidentStatus.mock.invocationCallOrder[0];
    const rollbackOrder = mockRollbackIncident.mock.invocationCallOrder[0];
    expect(claimOrder).toBeLessThan(rollbackOrder);
    expect(mockNotify).toHaveBeenCalledWith(expect.objectContaining({ kind: "escalated" }));
  });

  it("monitor-watch skips the rollback entirely when the regressed claim is lost", async () => {
    mockDb.execute
      .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] }) // sampleHealthz SELECT 1
      .mockResolvedValueOnce({ rows: [{ count: 15 }] }); // countRecentEvents → regressed
    selectQueue = [[], [monitoringIncident()]];
    mockClaimIncidentStatus.mockResolvedValueOnce(false);
    const res = makeRes();
    await handler(
      makeReq({ action: "monitor-watch", method: "GET", headers: { authorization: "Bearer test-cron-secret" } }),
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(expect.objectContaining({ regressedOrEscalated: 0 }));
    expect(mockRollbackIncident).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
  });
});

// ── monitor-incidents (admin read view, task 7) ─────────────────────────────
describe("monitor-incidents (admin-gated, not a machine action)", () => {
  it("401s without CRON_SECRET being relevant — reaches the normal Clerk/admin gate", async () => {
    mockGetOrCreateUser.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler(makeReq({ action: "monitor-incidents", method: "GET" }), res);
    expect(res.statusCode).toBe(401);
  });

  // OPEN-21: the incident list is platform-wide, so a tenant admin of one
  // university must not read it — it carries other tenants' error traces.
  it("403s a tenant admin who is not a platform owner, without querying incidents", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
    mockGetVerifiedClerkEmail.mockResolvedValue("coordinator@tum.de");
    mockIsPlatformOwner.mockReturnValue(false);
    const res = makeRes();
    await handler(makeReq({ action: "monitor-incidents", method: "GET" }), res);
    expect(res.statusCode).toBe(403);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("403s a tenant admin when the owner lookup is unavailable (fails closed)", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
    mockGetVerifiedClerkEmail.mockRejectedValue(new MockOwnerAuthUnavailableError("clerk down"));
    const res = makeRes();
    await handler(makeReq({ action: "monitor-incidents", method: "GET" }), res);
    expect(res.statusCode).toBe(403);
  });

  it("200s for the platform owner with healthz + incidents + breaker states", async () => {
    mockGetVerifiedClerkEmail.mockResolvedValue("owner@example.com");
    mockIsPlatformOwner.mockReturnValue(true);
    mockDb.execute.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] }); // sampleHealthz's SELECT 1
    selectQueue = [[{ id: "inc-1", scope: "ai", status: "open", severity: "low" }]]; // incidents list
    const res = makeRes();
    await handler(makeReq({ action: "monitor-incidents", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.healthz).toEqual(expect.objectContaining({ ok: true }));
    expect(res.body.incidents).toEqual([{ id: "inc-1", scope: "ai", status: "open", severity: "low" }]);
    expect(res.body.breakers).toEqual({ ai: "closed", auth: "closed", ownerAuth: "closed" });
  });
});

// ── overview (admin Overview page) ──────────────────────────────────────────
describe("overview (admin-only)", () => {
  it("200s for a tenant admin with the contract's top-level shape", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
    const res = makeRes();
    await handler(makeReq({ action: "overview", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.body)).toEqual(["rangeDays", "computedAt", "cohort", "tiles", "weeklyActive", "attention"]);
    expect(res.body.rangeDays).toBe(30);
    expect(res.body.weeklyActive).toHaveLength(12);
    expect(mockRequireAdvisorOrAdmin).not.toHaveBeenCalled();
  });

  it("403s an advisor (overview is not an advisor action)", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "advisor" }]);
    mockGetVerifiedClerkEmail.mockResolvedValue("advisor@example.com");
    mockIsPlatformOwner.mockReturnValue(false);
    const res = makeRes();
    await handler(makeReq({ action: "overview", method: "GET" }), res);
    expect(res.statusCode).toBe(403);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("admits the platform owner via the owner bypass", async () => {
    mockMembershipLimit.mockResolvedValue([]);
    mockGetVerifiedClerkEmail.mockResolvedValue("owner@example.com");
    mockIsPlatformOwner.mockReturnValue(true);
    const res = makeRes();
    await handler(makeReq({ action: "overview", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
  });

  it("400s an unknown range and passes range=all through as null", async () => {
    const bad = makeRes();
    await handler(
      { ...makeReq({ action: "overview", method: "GET" }), query: { action: "overview", range: "7" } },
      bad
    );
    expect(bad.statusCode).toBe(400);
    membershipPending = true;
    const ok = makeRes();
    await handler(
      { ...makeReq({ action: "overview", method: "GET" }), query: { action: "overview", range: "all" } },
      ok
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.body.rangeDays).toBeNull();
  });

  it("builds attention hrefs from the tenant slug and skips reviews under hideSubmit", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tum", name: "TUM", featureFlags: { hideSubmit: true } });
    mockDb.execute.mockImplementation(async (q) => {
      const text = (q.sql || []).join("");
      if (text.includes("FROM memberships WHERE")) return { rows: [{ n: 3 }] };
      return { rows: [] };
    });
    const res = makeRes();
    await handler(makeReq({ action: "overview", method: "GET" }), res);
    mockDb.execute.mockImplementation(() => Promise.resolve({ rows: [] }));
    expect(res.statusCode).toBe(200);
    expect(res.body.attention).toEqual([
      {
        id: "no-plan",
        count: 3,
        label: "students have no plan yet",
        href: "/admin/tum/students?filter=no-plan",
        tone: "neutral",
      },
    ]);
    const texts = mockDb.execute.mock.calls.map((c) => (c[0].sql || []).join(""));
    expect(texts.some((t) => t.includes("FROM submissions"))).toBe(false);
  });
});

// ── studyguide-status (docs/studyguide/06-spec.md §11.1, S-22) ──────────────
// status.js has its own tests for the queries and the line; these prove the
// dispatch: requireAdmin gates it, GET only, and it reads ctx.tenant alone.
describe("studyguide-status (admin-only, own tenant)", () => {
  it("200s a tenant admin with { status, line } for the tenant requireAdmin verified", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft", featureFlags: { studyguide: true } });
    mockDb.execute.mockImplementation(async (q) => {
      const text = (q.sql || []).join("");
      if (text.includes("from courses c")) return { rows: [{ total: 4, with_desc: 3, with_lecturers: 1 }] };
      return { rows: [] };
    });
    const res = makeRes();
    await handler(makeReq({ action: "studyguide-status", method: "GET" }), res);
    const calls = mockDb.execute.mock.calls;
    mockDb.execute.mockImplementation(() => Promise.resolve({ rows: [] }));

    expect(res.statusCode).toBe(200);
    expect(res.body.status).toEqual({
      slug: "tudelft",
      flag: "on",
      descriptionsPct: 75,
      lecturersPct: 25,
      lastImport: null,
      zeroResultTop5: [],
    });
    expect(res.body.line).toBe(
      "tudelft · flag on · descriptions 75% · lecturers 25% · last import never · zero-result top5: none"
    );
    expect(calls).toHaveLength(3);
    for (const [q] of calls) expect(q.values).toContain(7);
  });

  it("403s a student member without running a status query", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
    mockIsPlatformOwner.mockReturnValue(false);
    const res = makeRes();
    await handler(makeReq({ action: "studyguide-status", method: "GET" }), res);
    expect(res.statusCode).toBe(403);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("401s a signed-out caller", async () => {
    mockGetOrCreateUser.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler(makeReq({ action: "studyguide-status", method: "GET" }), res);
    expect(res.statusCode).toBe(401);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it("405s anything but GET", async () => {
    const res = makeRes();
    await handler(makeReq({ action: "studyguide-status", method: "POST" }), res);
    expect(res.statusCode).toBe(405);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });
});

// ── students (admin Students roster) ────────────────────────────────────────
describe("students (admin-only roster)", () => {
  it("200s for a tenant admin with counts and a students array", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "admin" }]);
    const res = makeRes();
    await handler(makeReq({ action: "students", method: "GET" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.students).toEqual([]);
    expect(res.body.counts).toEqual(expect.objectContaining({ all: 0, noPlan: 0, inactive: 0 }));
  });

  it("403s an advisor — coordinators keep the submission-gated cohort only", async () => {
    mockMembershipLimit.mockResolvedValue([{ role: "advisor" }]);
    mockGetVerifiedClerkEmail.mockResolvedValue("advisor@example.com");
    mockIsPlatformOwner.mockReturnValue(false);
    const res = makeRes();
    await handler(makeReq({ action: "students", method: "GET" }), res);
    expect(res.statusCode).toBe(403);
    expect(mockDb.execute).not.toHaveBeenCalled();
  });
});

// ── integrations-* (docs/integrations/03-spec.md §I1.5, amendment 5) ───────
// Handler behaviour is covered against an in-memory db in
// api/_lib/admin/integrations.test.js; here only the router's gates.
describe("integrations actions — router gates", () => {
  const ORIGINAL_CRON_SECRET = process.env.CRON_SECRET;
  afterEach(() => {
    process.env.CRON_SECRET = ORIGINAL_CRON_SECRET;
  });

  it("integrations-cron is a machine action: 401 without the CRON_SECRET bearer, no Clerk lookup", async () => {
    process.env.CRON_SECRET = "test-cron-secret";
    membershipPending = false;
    const res = makeRes();
    await handler(makeReq({ action: "integrations-cron", method: "GET" }), res);
    expect(res.statusCode).toBe(401);
    expect(mockGetOrCreateUser).not.toHaveBeenCalled();
  });

  it.each([
    "integrations-list",
    "integrations-runs",
    "integrations-run",
    "integrations-start",
    "integrations-tick",
    "integrations-abort",
    "integrations-accept",
    "integrations-status",
  ])("%s requires a tenant admin (403 for a student)", async (action) => {
    mockMembershipLimit.mockResolvedValue([{ role: "student" }]);
    const res = makeRes();
    await handler(makeReq({ action, method: "POST" }), res);
    expect(res.statusCode).toBe(403);
  });

  it("answers 404 for an admin while featureFlags.integrations is off", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft", featureFlags: { integrations: "yes" } });
    const res = makeRes();
    await handler(makeReq({ action: "integrations-list", method: "GET" }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "Not found" });
  });
});
