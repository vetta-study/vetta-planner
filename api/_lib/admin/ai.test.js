import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks ────────────────────────────────────────────────────────
// Focus: handleCoachPlan must brief the advisor's AI on the SAME student the
// student's own coach sees. hydratePlanForAdvisor resolves completedCredits,
// completedCodes, periodCount and offset from the plan's OWNER, and until
// 2026-09-08 this handler destructured four fields and dropped those four —
// so an advisor coaching a part-time student was briefed on a 4-period plan,
// and one coaching a spring-intake student on the wrong columns.
//
// Same mocking convention as recovery.test.js.

vi.mock("drizzle-orm", () => ({ eq: (...a) => ({ eq: a }) }));
vi.mock("../../../db/client.js", () => ({ schema: { plans: { id: "id", tenantId: "tenantId" } } }));

const mockGuardAdvisorTrack = vi.fn(() => null);
vi.mock("../auth.js", () => ({ guardAdvisorTrack: (...a) => mockGuardAdvisorTrack(...a) }));

const mockGuardReviewWorkflowEnabled = vi.fn(() => null);
vi.mock("./shared.js", () => ({
  DEFAULT_ADMIN_MAX_HOPS: 4,
  guardReviewWorkflowEnabled: (...a) => mockGuardReviewWorkflowEnabled(...a),
}));

const mockHydratePlanForAdvisor = vi.fn();
vi.mock("../hydratePlan.js", () => ({ hydratePlanForAdvisor: (...a) => mockHydratePlanForAdvisor(...a) }));

const mockAssembleContext = vi.fn(async () => ({ stub: true }));
vi.mock("../assembleContext.js", () => ({
  assembleContext: (...a) => mockAssembleContext(...a),
  contextToPromptBlocks: () => [],
}));

const mockRunAgent = vi.fn(async () => ({ ok: true, data: { text: "{}" }, hops: 1 }));
vi.mock("../agentLoop.js", () => ({ runAgent: (...a) => mockRunAgent(...a) }));

// pickTools/pickAdminTools return { tools, toolImpls }, not a bare array.
const NO_TOOLS = { tools: [], toolImpls: {} };
vi.mock("../adminTools.js", () => ({ ADMIN_TOOL_NAMES: [], pickAdminTools: () => NO_TOOLS }));
vi.mock("../agentTools.js", () => ({ COACH_TOOL_NAMES: [], pickTools: () => NO_TOOLS }));
vi.mock("../aiProvider.js", () => ({
  GEMINI_MODELS: { coach: "gemini-coach-stub" },
  GEMINI_TEMPERATURES: { coach: 0 },
  parseModelJson: () => ({}),
}));
vi.mock("../aiRequestGuard.js", () => ({
  checkAdminAiRateLimit: async () => ({ ok: true }),
  logAiCallEvent: () => {},
}));

import { handleCoachPlan } from "./ai.js";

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

// A part-time, spring-intake student with imported progress — every one of the
// four dropped values non-default at once, so a regression on any single one
// fails this test rather than hiding behind the others.
const HYDRATED = {
  ok: true,
  tenantId: 1,
  plan: [],
  rulesConfig: { minTotalEC: 120 },
  allCourses: [],
  intent: { trackCode: "ASM" },
  completedCredits: [{ code: "DONE1", ec: 5 }],
  completedCodes: new Set(["DONE1"]),
  periodCount: 8,
  splitCourseCodes: [],
  offset: 2,
};

const CTX = { tenant: { id: 1, slug: "tum", rulesConfig: {}, featureFlags: {} }, db: {}, role: "admin" };

beforeEach(() => {
  vi.clearAllMocks();
  mockGuardAdvisorTrack.mockReturnValue(null);
  mockGuardReviewWorkflowEnabled.mockReturnValue(null);
  mockHydratePlanForAdvisor.mockResolvedValue(HYDRATED);
  mockAssembleContext.mockResolvedValue({ stub: true });
  mockRunAgent.mockResolvedValue({ ok: true, data: { text: "{}" }, hops: 1 });
});

describe("handleCoachPlan briefs the AI on the plan owner, not on defaults", () => {
  async function run() {
    const res = makeRes();
    await handleCoachPlan({ method: "POST", body: { planId: "7", message: "how is this plan?" } }, res, CTX);
    return res;
  }

  it("passes the owner's periodCount and intake offset to assembleContext", async () => {
    await run();
    expect(mockAssembleContext).toHaveBeenCalled();
    const arg = mockAssembleContext.mock.calls[0][0];
    // Not toBeDefined(): the bug was that these fell back to assembleContext's
    // own defaults (4 and 0), which are themselves defined values.
    expect(arg.periodCount).toBe(8);
    expect(arg.offset).toBe(2);
  });

  it("passes the owner's imported progress to assembleContext", async () => {
    await run();
    const arg = mockAssembleContext.mock.calls[0][0];
    expect(arg.completedCredits).toEqual(HYDRATED.completedCredits);
    expect(arg.completedCodes).toEqual(HYDRATED.completedCodes);
  });

  it("gives the TOOLS the same owner context as the prompt", async () => {
    // The bug this guards is not "the tools are missing values" on its own --
    // it is the tools and the system prompt DISAGREEING inside one context
    // window. The coach tool set is every agent tool, and those tools recompute
    // EC totals, constraints and the candidate pool from ctx.periodCount,
    // ctx.offset and completedCreditsOf(ctx). Brief the prompt on an
    // 8-semester spring student and let the tools default to 4/0 and the model
    // is handed two different students at once.
    await run();
    expect(mockRunAgent).toHaveBeenCalled();
    // runAdminAgent forwards agentCtx to runAgent as `ctx` (api/_lib/admin/ai.js:74).
    const agentCtx = mockRunAgent.mock.calls[0][0].ctx;
    expect(agentCtx.periodCount).toBe(8);
    expect(agentCtx.offset).toBe(2);
    expect(agentCtx.completedCredits).toEqual(HYDRATED.completedCredits);
    expect(agentCtx.completedCodes).toEqual(HYDRATED.completedCodes);
  });

  it("hands the tools and the prompt the identical owner values", async () => {
    await run();
    const prompt = mockAssembleContext.mock.calls[0][0];
    const tools = mockRunAgent.mock.calls[0][0].ctx;
    for (const key of ["periodCount", "offset", "completedCredits", "completedCodes"]) {
      expect(tools[key], `agentCtx.${key} disagrees with the system prompt`).toEqual(prompt[key]);
    }
  });

  it("takes every one of those four from the hydrate step, not from the request", async () => {
    // Whatever the caller puts in the body must not reach these fields — the
    // values belong to the plan's owner, and the advisor is a different person.
    const res = makeRes();
    await handleCoachPlan(
      { method: "POST", body: { planId: "7", message: "x", periodCount: 4, offset: 0, completedCredits: [] } },
      res,
      CTX
    );
    const arg = mockAssembleContext.mock.calls[0][0];
    expect(arg.periodCount).toBe(8);
    expect(arg.offset).toBe(2);
    expect(arg.completedCredits).toEqual(HYDRATED.completedCredits);
  });
});

// The gate read `plan.trackCode`, but `plan` is destructured as the ARRAY of
// plan entries — `array.trackCode` is always undefined, so for any advisor with
// a track assigned the comparison was always unequal and every coach-plan call
// 403'd. Fail-closed, which is why it looked like it worked. The plan's track
// lives on `intent`, where the identical gate in recovery.js:133 reads it.
describe("handleCoachPlan — advisor track gate", () => {
  const advisorCtx = (trackCode) => ({ ...CTX, role: "advisor", trackCode });

  it("lets an advisor coach a plan on their own track", async () => {
    const res = makeRes();
    await handleCoachPlan({ method: "POST", body: { planId: "7", message: "x" } }, res, advisorCtx("ASM"));

    expect(res.statusCode).not.toBe(403);
    expect(mockAssembleContext).toHaveBeenCalled();
  });

  it("denies an advisor a plan on a different track", async () => {
    const res = makeRes();
    await handleCoachPlan({ method: "POST", body: { planId: "7", message: "x" } }, res, advisorCtx("OTHER"));

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "Access denied" });
    expect(mockAssembleContext).not.toHaveBeenCalled();
  });

  it("denies an advisor a plan whose track did not survive catalogue validation", async () => {
    // hydratePlanForAdvisor nulls a code this tenant's catalogue no longer
    // defines, so a stale advisor track can no longer match by coincidence.
    mockHydratePlanForAdvisor.mockResolvedValue({ ...HYDRATED, intent: { trackCode: null } });
    const res = makeRes();
    await handleCoachPlan({ method: "POST", body: { planId: "7", message: "x" } }, res, advisorCtx("ASM"));

    expect(res.statusCode).toBe(403);
  });

  it("an admin is not track-restricted at all", async () => {
    const res = makeRes();
    await handleCoachPlan({ method: "POST", body: { planId: "7", message: "x" } }, res, { ...CTX, trackCode: "OTHER" });

    expect(res.statusCode).not.toBe(403);
    expect(mockAssembleContext).toHaveBeenCalled();
  });
});
