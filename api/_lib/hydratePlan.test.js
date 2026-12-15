import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock every module hydratePlan.js touches ──────────────────────────────────
// hydratePlan.js is pure orchestration over already-covered pieces
// (enrichPlanCourses, getServerRulesConfig, resolveTenant) plus three DB
// queries — these tests verify the orchestration (tenant/owner isolation,
// what gets passed where, how rows get reshaped), not Drizzle's query builder.

const mockSelect = vi.fn();
const mockDb = { select: mockSelect };

vi.mock("../../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    plans: { id: "id", tenantId: "tenant_id", userId: "user_id" },
    planCourses: { planId: "plan_id", variant: "variant" },
    courses: { tenantId: "tenant_id" },
    tenants: { id: "id" },
    studentRecords: { tenantId: "tenant_id", userId: "user_id" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
}));

const mockEnrichPlanCourses = vi.fn();
vi.mock("./enrichPlanCourses.js", () => ({
  enrichPlanCourses: (...a) => mockEnrichPlanCourses(...a),
}));

const mockGetServerRulesConfig = vi.fn();
vi.mock("./rulesConfig.js", () => ({
  getServerRulesConfig: (...a) => mockGetServerRulesConfig(...a),
}));

const mockResolveTenant = vi.fn();
vi.mock("./tenant.js", () => ({
  resolveTenant: (...a) => mockResolveTenant(...a),
}));

const mockResolveTenantId = vi.fn();
vi.mock("./aiRequestGuard.js", () => ({
  resolveTenantId: (...a) => mockResolveTenantId(...a),
}));

import { isCompulsoryEntry, restoredDisplayType } from "../../src/lib/ecTotals.js";
import { runValidation } from "../../src/lib/validation.js";
import { hydrateLivePlanForAgent, hydratePlanForAdvisor, hydratePlanForAgent } from "./hydratePlan.js";
import { computePacingTier } from "./pacingRisk.js";

// Builds the chain hydratePlan.js drives: select().from().where()[.limit()].
// `withLimit` mirrors the plans query (destructures `[row] = await ...limit(1)`);
// the planCourses/courses queries await `where()` directly with no `.limit`.
function chain(result, { withLimit = false } = {}) {
  return {
    from: () => ({
      where: () => (withLimit ? { limit: () => Promise.resolve(result) } : Promise.resolve(result)),
    }),
  };
}

const req = { query: {}, body: {} };
const user = { id: "user-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveTenantId.mockResolvedValue(7);
  mockEnrichPlanCourses.mockResolvedValue([]);
  mockGetServerRulesConfig.mockReturnValue({ minTotalEC: 60, maxTotalEC: 65 });
});

describe("hydrateLivePlanForAgent", () => {
  const courseRow = {
    code: "AE1",
    name: "Authoritative name",
    ec: 5,
    quarters: [1, 2],
    span: 1,
    tracksCodes: ["ASM"],
    profileCodes: ["MM"],
    type: "elective",
    category: "elective",
    tags: ["cfd"],
    prereqs: [],
    desc: "Server description",
    expectedKnowledge: "Basics of Thermodynamics (recommended)",
  };

  it("replaces client course facts and rules with authoritative tenant data", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([courseRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({ minTotalEC: 60, maxTotalEC: 65 });

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1", name: "Forged", ec: 99 }, assignedQ: 2 }],
      intent: { trackCode: "ASM", profileCode: "MM" },
    });

    expect(result.ok).toBe(true);
    expect(result.plan[0]).toEqual({
      course: expect.objectContaining({
        code: "AE1",
        name: "Authoritative name",
        ec: 5,
        // The only path the student UI actually calls (docs/codebase.md:337) —
        // if reshapeCourseRows drops this, assembleContext.js's advisory
        // prior-knowledge hint is silently inert in production even though
        // every offline eval/unit test that stubs allCourses directly still
        // passes.
        expectedKnowledge: "Basics of Thermodynamics (recommended)",
      }),
      assignedQ: 2,
      displayType: "elective",
    });
    expect(result.rulesConfig).toEqual({ minTotalEC: 60, maxTotalEC: 65 });
    expect(mockGetServerRulesConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tenant, trackCode: "ASM", profileCode: "MM" })
    );
  });

  it("normalizes placement and course numeric fields before validation", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    mockSelect
      .mockReturnValueOnce(chain([tenant], { withLimit: true }))
      .mockReturnValueOnce(chain([{ ...courseRow, ec: "5", quarters: ["1", "2"], span: "1" }]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1" }, assignedQ: "2" }],
      intent: {},
    });

    expect(result.plan[0]).toEqual(
      expect.objectContaining({
        assignedQ: 2,
        course: expect.objectContaining({ ec: 5, quarters: [1, 2], span: 1 }),
      })
    );
  });

  it("fails closed when the live plan contains a code absent from the tenant catalogue", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([courseRow]));

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "NOT-IN-TENANT" }, assignedQ: 1 }],
      intent: {},
    });

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "Your course catalogue changed. Refresh before asking AI again.",
      unknownCodes: ["NOT-IN-TENANT"],
    });
    expect(mockGetServerRulesConfig).not.toHaveBeenCalled();
  });

  // ── Custom courses (api/_lib/customCourse.js) ────────────────────────────────
  // A custom course has no `courses` row by definition, so it must never be
  // counted as an unknown code — it used to be, and one custom course in the
  // plan blocked every AI call for that student permanently.
  it("carries a well-formed custom course through instead of failing closed", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([courseRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [
        { course: { code: "AE1" }, assignedQ: 1 },
        { course: { code: "XX9999", name: "Thermodynamics", ec: 5 }, assignedQ: 2, displayType: "custom" },
      ],
      intent: {},
    });

    expect(result.ok).toBe(true);
    expect(result.plan).toHaveLength(2);
    expect(result.plan[1]).toEqual({
      assignedQ: 2,
      displayType: "custom",
      course: expect.objectContaining({
        code: "XX9999",
        name: "Thermodynamics",
        ec: 5,
        type: "custom",
        quarters: [2],
        tracks: [],
        profiles: [],
      }),
    });
  });

  it("still fails closed on an entry that claims custom but carries no usable metadata", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([courseRow]));

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "XX9999" }, assignedQ: 1, displayType: "custom" }],
      intent: {},
    });

    expect(result.status).toBe(409);
    expect(result.unknownCodes).toEqual(["XX9999"]);
  });

  // ── Multi-semester structure (docs/archive/multi-semester-structure-plan.md §2) ──
  it("congruence remap: an illegal placement folds to the nearest legal period under an 8-semester structure (flag ON)", async () => {
    const tenant = {
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } },
    };
    const course = { ...courseRow, code: "AE1", quarters: [1] }; // only catalogue slot 1
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([course]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      // catalogueSlotOf(6) = 2, not offered (only slot 1) — illegal, must remap.
      // Legal periods 1..8 congruent to slot 1: {1, 5}. Nearest to 6 is 5.
      plan: [{ course: { code: "AE1" }, assignedQ: 6 }],
      intent: {},
      periodCount: 8,
    });

    expect(result.ok).toBe(true);
    expect(result.periodCount).toBe(8);
    expect(result.plan[0].assignedQ).toBe(5);
  });

  it("thesis-split: a splitCourseCodes entry gets spanOverride:2, and its tail must still fit inside periodCount", async () => {
    const tenant = {
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } },
    };
    const course = { ...courseRow, code: "THESIS", quarters: [1], span: 1 };
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([course]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      // Requested s=8: as a span-2 course, tail is 8+2-1=9 > periodCount(8) — illegal.
      // Legal span-2 starts at catalogue slot 1 with s+1<=8: {1, 5}. Nearest to 8 is 5.
      plan: [{ course: { code: "THESIS" }, assignedQ: 8 }],
      intent: {},
      periodCount: 8,
      splitCourseCodes: ["THESIS"],
    });

    expect(result.ok).toBe(true);
    expect(result.splitCourseCodes).toEqual(["THESIS"]);
    expect(result.plan[0].spanOverride).toBe(2);
    expect(result.plan[0].assignedQ).toBe(5);
  });

  it("flag OFF: forces periodCount back to baseCount and drops splitCourseCodes even when the caller asks for more", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} }; // no multiSemester
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([courseRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1" }, assignedQ: 2 }],
      intent: {},
      periodCount: 8,
      splitCourseCodes: ["AE1"],
    });

    expect(result.ok).toBe(true);
    expect(result.periodCount).toBe(4);
    expect(result.splitCourseCodes).toEqual([]);
    expect(result.plan[0].spanOverride).toBeUndefined();
  });

  it("rejects a tenant that the AI request guard does not allow", async () => {
    mockResolveTenantId.mockResolvedValueOnce(null);

    const result = await hydrateLivePlanForAgent({
      req: { body: { tenant: "private-tenant" } },
      user: null,
      plan: [],
      intent: {},
    });

    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
    expect(mockSelect).not.toHaveBeenCalled();
  });
});

describe("hydratePlanForAgent", () => {
  it("returns 401 when there is no signed-in user", async () => {
    const result = await hydratePlanForAgent({ req, user: null, planId: "p1" });
    expect(result).toEqual({ ok: false, status: 401, error: "Sign-in required" });
    expect(mockResolveTenant).not.toHaveBeenCalled();
  });

  it("returns 404 when the tenant can't be resolved", async () => {
    mockResolveTenant.mockResolvedValue(null);
    const result = await hydratePlanForAgent({ req, user, planId: "p1" });
    expect(result).toEqual({ ok: false, status: 404, error: "Unknown tenant" });
  });

  it("returns 404 when no plan row matches (tenant/owner isolation — never partial data)", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    mockSelect.mockReturnValueOnce(chain([], { withLimit: true })); // plans query → no match
    const result = await hydratePlanForAgent({ req, user, planId: "someone-elses-plan" });
    expect(result).toEqual({ ok: false, status: 404, error: "Plan not found" });
    expect(mockEnrichPlanCourses).not.toHaveBeenCalled();
  });

  it("hydrates plan/rulesConfig/allCourses/intent on a match", async () => {
    const planRow = {
      id: "p1",
      tenantId: 7,
      userId: "user-1",
      activeVariant: "A",
      trackCode: "ASM",
      profileCode: "MM",
      interests: "cfd",
      ambitions: "",
      skills: "matlab",
    };
    const planCourseRows = [{ courseCode: "AE1", assignedQ: 1 }];
    const courseRows = [
      {
        code: "AE1",
        name: "Aero 1",
        ec: 5,
        quarters: [1],
        span: 1,
        tracksCodes: ["ASM"],
        profileCodes: ["MM"],
        type: "core",
        category: null,
        tags: [],
        prereqs: [],
        desc: "d",
      },
    ];
    const enrichedRows = [{ courseCode: "AE1", code: "AE1", name: "Aero 1", assignedQ: 1 }];

    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true })) // plans
      .mockReturnValueOnce(chain(planCourseRows)) // planCourses (Promise.all #1)
      .mockReturnValueOnce(chain(courseRows)); // courses (Promise.all #2)
    mockEnrichPlanCourses.mockResolvedValue(enrichedRows);
    mockGetServerRulesConfig.mockReturnValue({ minTotalEC: 60, maxTotalEC: 65, expectedCompulsoryCodes: ["AE1"] });

    const result = await hydratePlanForAgent({ req, user, planId: "p1" });

    expect(result.ok).toBe(true);
    expect(result.tenantId).toBe(7);
    // {course, assignedQ} shape the agent tools expect (api/_lib/agentTools.js).
    // displayType is re-derived (AE1 is core for ASM), never the saved row's.
    expect(result.plan).toEqual([{ course: { ...enrichedRows[0], displayType: "core" }, assignedQ: 1 }]);
    expect(result.allCourses).toEqual([
      {
        code: "AE1",
        name: "Aero 1",
        ec: 5,
        quarters: [1],
        span: 1,
        tracks: ["ASM"],
        profiles: ["MM"],
        type: "core",
        category: undefined,
        tags: [],
        prereqs: [],
        desc: "d",
      },
    ]);
    expect(result.intent).toEqual({
      trackCode: "ASM",
      profileCode: "MM",
      interests: "cfd",
      ambitions: "",
      skills: "matlab",
    });
    expect(mockGetServerRulesConfig).toHaveBeenCalledWith(
      expect.objectContaining({ tenant: { id: 7, slug: "tudelft" }, trackCode: "ASM", profileCode: "MM" })
    );
    expect(result.rulesConfig).toEqual({ minTotalEC: 60, maxTotalEC: 65, expectedCompulsoryCodes: ["AE1"] });
    // No student_records read since the grade import was removed; the
    // completed-course fields are always empty.
    expect(mockSelect).toHaveBeenCalledTimes(3);
    expect(result.completedCredits).toEqual([]);
    expect(result.completedCodes).toEqual(new Set());
  });
});

// ── Multi-semester structure: reading periodCount/splitCourseCodes off plan.state ──
describe("hydratePlanForAgent — multi-semester structure state read (docs/archive/multi-semester-structure-plan.md §2)", () => {
  it("reads periodCount/splitCourseCodes from plan.state and re-applies the thesis-split spanOverride", async () => {
    const tenant = {
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } },
    };
    const planRow = {
      id: "p1",
      tenantId: 7,
      userId: "user-1",
      activeVariant: "A",
      trackCode: "ASM",
      profileCode: "MM",
      interests: "",
      ambitions: "",
      skills: "",
      state: { periodCount: 8, splitCourseCodes: ["AE1"] },
    };
    const courseRows = [
      { code: "AE1", name: "Aero 1", ec: 5, quarters: [1], span: 1, tracksCodes: [], profileCodes: [], type: "core" },
    ];
    const enrichedRows = [{ courseCode: "AE1", code: "AE1", name: "Aero 1", assignedQ: 5 }];

    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true })) // plans
      .mockReturnValueOnce(chain([{ courseCode: "AE1", assignedQ: 5 }])) // planCourses
      .mockReturnValueOnce(chain(courseRows)); // courses
    mockEnrichPlanCourses.mockResolvedValue(enrichedRows);
    mockGetServerRulesConfig.mockReturnValue({});

    const result = await hydratePlanForAgent({ req, user, planId: "p1" });

    expect(result.periodCount).toBe(8);
    expect(result.splitCourseCodes).toEqual(["AE1"]);
    // AE1 is tagged for no track, so it restores as an elective.
    expect(result.plan).toEqual([
      { course: { ...enrichedRows[0], displayType: "elective" }, assignedQ: 5, spanOverride: 2 },
    ]);
  });

  it("flag OFF: ignores a stored periodCount/splitCourseCodes and forces the base 4-semester shape", async () => {
    const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
    const planRow = {
      id: "p1",
      tenantId: 7,
      userId: "user-1",
      activeVariant: "A",
      trackCode: "ASM",
      profileCode: "MM",
      interests: "",
      ambitions: "",
      skills: "",
      state: { periodCount: 8, splitCourseCodes: ["AE1"] },
    };

    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true }))
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain([]));
    mockEnrichPlanCourses.mockResolvedValue([]);
    mockGetServerRulesConfig.mockReturnValue({});

    const result = await hydratePlanForAgent({ req, user, planId: "p1" });

    expect(result.periodCount).toBe(4);
    expect(result.splitCourseCodes).toEqual([]);
  });
});

describe("hydratePlanForAdvisor", () => {
  const tenant = { id: 7, slug: "tudelft" };

  it("returns 404 when no plan row matches in this tenant (no owner check, but still tenant-scoped)", async () => {
    mockSelect.mockReturnValueOnce(chain([], { withLimit: true })); // plans query → no match
    const result = await hydratePlanForAdvisor({ tenant, planId: "missing-plan" });
    expect(result).toEqual({ ok: false, status: 404, error: "Plan not found" });
    expect(mockEnrichPlanCourses).not.toHaveBeenCalled();
    expect(mockResolveTenant).not.toHaveBeenCalled(); // tenant passed in, never re-resolved from req
  });

  it("hydrates a plan owned by someone else, since the admin coaches plans it doesn't own", async () => {
    const planRow = {
      id: "p1",
      tenantId: 7,
      userId: "student-1", // not the caller — hydratePlanForAdvisor has no owner check
      activeVariant: "A",
      trackCode: "ASM",
      profileCode: "MM",
      interests: "",
      ambitions: "",
      skills: "",
    };
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true })) // plans
      .mockReturnValueOnce(chain([])) // planCourses
      // The catalogue has to carry the codes the saved row names, or
      // sanitizeIntentCodes nulls them — see the dedicated tests below.
      .mockReturnValueOnce(chain([{ code: "AE1", tracksCodes: ["ASM"], profileCodes: ["MM"] }])); // courses
    mockEnrichPlanCourses.mockResolvedValue([]);
    mockGetServerRulesConfig.mockReturnValue({ minTotalEC: 60, maxTotalEC: 65 });

    const result = await hydratePlanForAdvisor({ tenant, planId: "p1" });

    expect(result.ok).toBe(true);
    expect(result.tenantId).toBe(7);
    expect(result.intent).toEqual({ trackCode: "ASM", profileCode: "MM", interests: "", ambitions: "", skills: "" });
  });
});

// A track/profile code decides, via isCompulsory(), whether each plan entry
// keeps its catalogue type or is flattened to "elective" — i.e. whether the AI
// repair simulation may remove it. isCompulsory() returns false for any code it
// does not recognise, so an unrecognised track marks EVERY core course in the
// plan removable. Mode A reads both codes out of the request body; Mode B reads
// them off a row api/plans.js stored without a catalogue check.
describe("track/profile codes are validated against the tenant catalogue", () => {
  const tenant = { id: 7, slug: "tudelft", featureFlags: {} };
  // Core for track ASM: compulsory for an ASM student, elective for anyone else.
  const coreRow = {
    code: "AE1",
    name: "Core for ASM",
    ec: 5,
    quarters: [1, 2],
    span: 1,
    tracksCodes: ["ASM"],
    profileCodes: ["MM"],
    type: "core",
    category: "core",
    tags: [],
    prereqs: [],
  };

  it("Mode A: a real track keeps its core courses compulsory", async () => {
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([coreRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1" }, assignedQ: 1 }],
      intent: { trackCode: "ASM", profileCode: "MM" },
    });

    expect(result.plan[0].displayType).toBe("core");
    expect(result.intent).toEqual(expect.objectContaining({ trackCode: "ASM", profileCode: "MM" }));
  });

  it("Mode A: a track the catalogue does not define is dropped, and cannot void the plan's compulsory set", async () => {
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([coreRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1" }, assignedQ: 1 }],
      intent: { trackCode: "NOT-A-TRACK", profileCode: "NOT-A-PROFILE" },
    });

    // The forged codes never reach isCompulsory, getServerRulesConfig, the
    // prompt, or the trackCode persisted with the suggestion.
    expect(result.intent.trackCode).toBeNull();
    expect(result.intent.profileCode).toBeNull();
    expect(mockGetServerRulesConfig).toHaveBeenCalledWith(
      expect.objectContaining({ trackCode: null, profileCode: null })
    );
  });

  it("Mode A: the other intent fields are free text and pass through untouched", async () => {
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([coreRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [],
      intent: { trackCode: "ASM", profileCode: "MM", ambitions: "propulsion", skills: "CFD", profession: null },
    });

    expect(result.intent).toEqual({
      trackCode: "ASM",
      profileCode: "MM",
      ambitions: "propulsion",
      skills: "CFD",
      profession: null,
    });
  });

  it("Mode A: a valid track with a forged profile keeps the track and drops only the profile", async () => {
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([coreRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [{ course: { code: "AE1" }, assignedQ: 1 }],
      intent: { trackCode: "ASM", profileCode: "FORGED" },
    });

    expect(result.intent.trackCode).toBe("ASM");
    expect(result.intent.profileCode).toBeNull();
    // type "core" is gated on the track alone (validation.js:118), so it survives.
    expect(result.plan[0].displayType).toBe("core");
  });

  it("Mode A: a non-string code is rejected as firmly as an unknown one", async () => {
    mockResolveTenant.mockResolvedValue(tenant);
    mockSelect.mockReturnValueOnce(chain([tenant], { withLimit: true })).mockReturnValueOnce(chain([coreRow]));
    mockGetServerRulesConfig.mockResolvedValueOnce({});

    const result = await hydrateLivePlanForAgent({
      req,
      user,
      plan: [],
      intent: { trackCode: { toString: () => "ASM" }, profileCode: ["MM"] },
    });

    expect(result.intent.trackCode).toBeNull();
    expect(result.intent.profileCode).toBeNull();
  });

  it("Mode B: a stale code on the saved row is dropped too — api/plans.js stores it unchecked", async () => {
    const planRow = {
      id: "p1",
      tenantId: 7,
      userId: "student-1",
      activeVariant: "A",
      trackCode: "RETIRED-TRACK",
      profileCode: "MM",
      interests: "",
      ambitions: "",
      skills: "",
    };
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true })) // plans
      .mockReturnValueOnce(chain([])) // planCourses
      .mockReturnValueOnce(chain([coreRow])); // courses
    mockEnrichPlanCourses.mockResolvedValue([]);
    mockGetServerRulesConfig.mockReturnValue({});

    const result = await hydratePlanForAdvisor({ tenant, planId: "p1" });

    expect(result.intent.trackCode).toBeNull();
    expect(result.intent.profileCode).toBe("MM");
    expect(mockGetServerRulesConfig).toHaveBeenCalledWith(
      expect.objectContaining({ trackCode: null, profileCode: "MM" })
    );
  });
});

// IDE pilot spec S6 + S8.5: earliestPeriod from courses.meta, the equivalence
// rows for the successor exemption, and the Mode B facts overlay.
describe("hydratePlanForAgent — IDE catalogue facts (S6, S8.5)", () => {
  const planRow = {
    id: "p1",
    tenantId: 9,
    userId: "user-1",
    activeVariant: "A",
    trackCode: "DFI",
    profileCode: null,
    interests: "",
    ambitions: "",
    skills: "",
  };
  const courseRows = [
    {
      code: "IDEM1001",
      name: "Graduation Project DfI",
      ec: 30,
      quarters: [1, 2, 3, 4],
      span: 2,
      tracksCodes: ["DFI"],
      profileCodes: [],
      type: "core",
      category: "thesis",
      tags: [],
      prereqs: [],
      desc: "",
      meta: { earliestPeriod: 7 },
    },
    {
      code: "IDEM3102-26",
      name: "SPD course",
      ec: 5,
      quarters: [2],
      span: 1,
      tracksCodes: ["SPD"],
      profileCodes: [],
      type: "core",
      category: null,
      tags: [],
      prereqs: [],
      desc: "",
      meta: {},
      replaces: ["IDEM3102"],
    },
  ];
  const enriched = [
    { courseCode: "IDEM1001", code: "IDEM1001", name: "Graduation Project DfI", type: "core", assignedQ: 7 },
    { courseCode: "IDEM3102-26", code: "IDEM3102-26", name: "SPD course", type: "core", assignedQ: 2 },
    { courseCode: "EXT1", code: "EXT1", name: "External", type: "custom", category: "custom", assignedQ: 5 },
  ];

  function arrange(rules) {
    mockResolveTenant.mockResolvedValue({ id: 9, slug: "tudelft-ide" });
    mockSelect
      .mockReturnValueOnce(chain([planRow], { withLimit: true }))
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain(courseRows));
    mockEnrichPlanCourses.mockResolvedValue(enriched);
    mockGetServerRulesConfig.mockReturnValue(rules);
  }

  it("surfaces meta.earliestPeriod on allCourses and hands replaces to the rules builder", async () => {
    arrange({ minTotalEC: 120, trackCode: "DFI" });
    const result = await hydratePlanForAgent({ req, user, planId: "p1" });
    expect(result.allCourses[0].earliestPeriod).toBe(7);
    expect(result.allCourses[1]).not.toHaveProperty("earliestPeriod");
    // replaces stays OFF the plan's course objects (it would switch on the
    // server's superseded_course check for TU Delft).
    expect(result.allCourses[1]).not.toHaveProperty("replaces");
    expect(mockGetServerRulesConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        equivalenceCourses: [
          { code: "IDEM1001", tracks: ["DFI"], replaces: undefined },
          { code: "IDEM3102-26", tracks: ["SPD"], replaces: ["IDEM3102"] },
        ],
      })
    );
  });

  it("Mode B: a track-scoped tenant's entries gain tracks and earliestPeriod; a custom entry is untouched", async () => {
    arrange({ minTotalEC: 120, trackCode: "DFI" });
    const result = await hydratePlanForAgent({ req, user, planId: "p1" });
    // IDEM1001 is core for DFI: restored as core.
    expect(result.plan[0].course).toEqual({ ...enriched[0], tracks: ["DFI"], earliestPeriod: 7, displayType: "core" });
    // IDEM3102-26 is core for SPD, not for this DFI plan: restored as elective.
    expect(result.plan[1].course).toEqual({ ...enriched[1], tracks: ["SPD"], displayType: "elective" });
    expect(result.plan[2].course).toBe(enriched[2]);
  });

  it("without trackCode: rows gain earliestPeriod (when set) and the restored displayType only; custom untouched", async () => {
    arrange({ minTotalEC: 60 });
    const result = await hydratePlanForAgent({ req, user, planId: "p1" });
    expect(result.plan[0].course).toEqual({ ...enriched[0], earliestPeriod: 7, displayType: "core" });
    expect(result.plan[1].course).toEqual({ ...enriched[1], displayType: "elective" });
    expect(result.plan[2].course).toBe(enriched[2]);
  });
});

// Regression: a plan saved on track A and later switched to track B (but not
// reopened since) still carries A's display_type values. The browser
// re-derives them on restore (App.jsx buildVariant, restoredEntryFlags); the
// server used to keep the saved ones, so the coach pinned A's core courses.
describe("hydratePlanForAgent — Mode B re-derives a stale saved displayType", () => {
  const row = (code, type, tracksCodes, profileCodes = []) => ({
    code,
    name: code,
    ec: 5,
    quarters: [1],
    span: 1,
    tracksCodes,
    profileCodes,
    type,
    category: null,
    tags: [],
    prereqs: [],
    desc: "",
  });
  const courseRows = [
    row("A_CORE", "core", ["A"]),
    row("B_CORE", "core", ["B"]),
    row("B_PROF", "profile", ["B"], ["P"]),
    row("FREE", "elective", []),
  ];
  // Saved while on track A: A_CORE core, B_CORE elective, FREE a "thesis"
  // label the browser keeps, B_PROF "profile" from an old profile choice.
  const enriched = [
    { courseCode: "A_CORE", code: "A_CORE", type: "core", displayType: "core", assignedQ: 1 },
    { courseCode: "B_CORE", code: "B_CORE", type: "core", displayType: "elective", assignedQ: 1 },
    { courseCode: "B_PROF", code: "B_PROF", type: "profile", displayType: "profile", assignedQ: 1 },
    { courseCode: "FREE", code: "FREE", type: "elective", displayType: "thesis", assignedQ: 1 },
  ];

  it("now on track B with no profile: matches the browser's restore rule for every entry", async () => {
    mockResolveTenant.mockResolvedValue({ id: 7, slug: "tudelft" });
    mockSelect
      .mockReturnValueOnce(
        chain([{ id: "p1", userId: "user-1", activeVariant: "A", trackCode: "B" }], { withLimit: true })
      )
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain(courseRows));
    mockEnrichPlanCourses.mockResolvedValue(enriched);

    const result = await hydratePlanForAgent({ req, user, planId: "p1" });
    const byCode = Object.fromEntries(result.plan.map((p) => [p.course.code, p.course.displayType]));
    expect(byCode).toEqual({ A_CORE: "elective", B_CORE: "core", B_PROF: "elective", FREE: "thesis" });

    // Same answer as the client derivation, entry by entry.
    for (const p of result.plan) {
      const catalogue = result.allCourses.find((c) => c.code === p.course.code);
      const saved = enriched.find((e) => e.code === p.course.code).displayType;
      expect(p.course.displayType).toBe(restoredDisplayType(catalogue, saved, "B", ""));
    }
    // What the coach now pins (isCompulsoryEntry reads displayType first):
    // B_CORE only. Before the fix it pinned A_CORE and B_PROF instead.
    const pinned = result.plan.filter((p) => isCompulsoryEntry(p)).map((p) => p.course.code);
    expect(pinned).toEqual(["B_CORE"]);
  });
});

// Regression: TUM keeps its column → track mapping in rulesConfig.moduleColumns,
// not on a trackCode, so a saved-plan hydration (admin coach, agent planId path,
// recovery roster) used to drop `tracks` and courseModuleColumn sent every
// master's module to the track-less FLEX column.
describe("hydratePlanForAdvisor — TUM module columns keep their tracks", () => {
  const tumRules = {
    minTotalEC: 20,
    maxTotalEC: 20,
    quarterLabel: "Sem",
    moduleColumns: [
      { key: "A", n: 1, track: "A", label: "Column A", min: 5, max: null },
      { key: "B", n: 2, track: "B", label: "Column B", min: 5, max: null },
      { key: "FLEX", n: 7, track: null, label: "Flexibilization", min: 0, max: 5 },
    ],
    moduleColumnMinTotal: 10,
    moduleColumnDeadlineQuarter: 2,
  };
  const moduleRow = (code, track) => ({
    code,
    name: code,
    ec: 5,
    quarters: [1, 2, 3, 4],
    span: 1,
    tracksCodes: [track],
    profileCodes: [],
    type: "elective",
    category: "mastermodule",
    tags: [],
    prereqs: [],
    desc: "",
  });
  const courseRows = [moduleRow("A1", "A"), moduleRow("A2", "A"), moduleRow("B1", "B"), moduleRow("B2", "B")];
  const enriched = courseRows.map((r, i) => ({
    courseCode: r.code,
    code: r.code,
    name: r.code,
    ec: 5,
    quarters: r.quarters,
    span: 1,
    type: "elective",
    category: "mastermodule",
    displayType: "elective",
    assignedQ: i < 2 ? 1 : 2,
  }));

  function arrange(rules) {
    mockSelect
      .mockReturnValueOnce(
        chain([{ id: "p1", userId: "student-1", activeVariant: "A", trackCode: null }], { withLimit: true })
      )
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain(courseRows));
    mockEnrichPlanCourses.mockResolvedValue(enriched);
    mockGetServerRulesConfig.mockReturnValue(rules);
  }

  it("a correct saved TUM plan carries tracks and has no column findings", async () => {
    arrange(tumRules);
    const result = await hydratePlanForAdvisor({ tenant: { id: 7, slug: "tum" }, planId: "p1" });
    expect(result.plan.map((p) => p.course.tracks)).toEqual([["A"], ["A"], ["B"], ["B"]]);
    const { findings } = runValidation(result.plan, result.rulesConfig, [], new Set(), result.periodCount);
    const columnTypes = findings.map((f) => f.type).filter((t) => t.startsWith("column_"));
    expect(columnTypes).toEqual([]);
  });

  it("the recovery pacing tier for that plan is ok, not at_risk on phantom column findings", async () => {
    arrange(tumRules);
    const h = await hydratePlanForAdvisor({ tenant: { id: 7, slug: "tum" }, planId: "p1" });
    const { tier, reasons } = computePacingTier({
      plan: h.plan,
      rulesConfig: h.rulesConfig,
      allCourses: h.allCourses,
      periodCount: h.periodCount,
    });
    expect(reasons).toEqual([]);
    expect(tier).toBe("ok");
  });

  it("a tenant with neither trackCode nor moduleColumns still gets no tracks (TU Delft shape unchanged)", async () => {
    arrange({ minTotalEC: 20, maxTotalEC: 20 });
    const result = await hydratePlanForAdvisor({ tenant: { id: 7, slug: "tudelft" }, planId: "p1" });
    for (const p of result.plan) expect(p.course).not.toHaveProperty("tracks");
  });
});
