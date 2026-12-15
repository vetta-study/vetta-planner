import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetDb = vi.fn(() => "the-db");
vi.mock("../../db/client.js", () => ({
  getDb: () => mockGetDb(),
}));

const mockGetDashboardStats = vi.fn();
const mockGetRateLimitUsage = vi.fn();
vi.mock("./adminStats.js", () => ({
  aggregateEvents: vi.fn(),
  getDashboardStats: (...a) => mockGetDashboardStats(...a),
  getRateLimitUsage: (...a) => mockGetRateLimitUsage(...a),
}));

const mockGetDemandForecast = vi.fn();
const mockGetModuleColumnBalance = vi.fn();
const mockGetPpdAdherenceByTrackProfile = vi.fn();
const mockGetRegulationCoverage = vi.fn();
const mockGetElectiveUptakeByTrack = vi.fn();
const mockGetCatalogueHealth = vi.fn();
const mockGetAdvisingImpact = vi.fn();
vi.mock("./admin/institution.js", () => ({
  getAdvisingImpact: (...a) => mockGetAdvisingImpact(...a),
  getCatalogueHealth: (...a) => mockGetCatalogueHealth(...a),
  getDemandForecast: (...a) => mockGetDemandForecast(...a),
  getElectiveUptakeByTrack: (...a) => mockGetElectiveUptakeByTrack(...a),
  getModuleColumnBalance: (...a) => mockGetModuleColumnBalance(...a),
  getPpdAdherenceByTrackProfile: (...a) => mockGetPpdAdherenceByTrackProfile(...a),
  getRegulationCoverage: (...a) => mockGetRegulationCoverage(...a),
}));

const mockGetCourseAcceptanceRates = vi.fn();
const mockGetTopCoursesForKeywords = vi.fn();
vi.mock("./affinity.js", () => ({
  getCourseAcceptanceRates: (...a) => mockGetCourseAcceptanceRates(...a),
  getTopCoursesForKeywords: (...a) => mockGetTopCoursesForKeywords(...a),
}));

const mockGetPeerElectives = vi.fn();
vi.mock("./peerElectives.js", () => ({
  getPeerElectives: (...a) => mockGetPeerElectives(...a),
}));

const mockGetKnownPitfalls = vi.fn();
vi.mock("./pitfalls.js", () => ({
  getKnownPitfalls: (...a) => mockGetKnownPitfalls(...a),
}));

const mockComputeCoordinatorStats = vi.fn();
vi.mock("./coordinatorStats.js", () => ({
  computeCoordinatorStats: (...a) => mockComputeCoordinatorStats(...a),
}));

import { ADMIN_TOOL_NAMES, ALL_ADMIN_TOOLS, pickAdminTools } from "./adminTools.js";

function impl(name) {
  return ALL_ADMIN_TOOLS.find((t) => t.schema.name === name).impl;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("get_cohort_stats", () => {
  it("returns null without a DB call when tenantId is missing", async () => {
    const result = await impl("get_cohort_stats")({}, { tenantId: null });
    expect(result).toBeNull();
    expect(mockComputeCoordinatorStats).not.toHaveBeenCalled();
  });

  it("delegates to computeCoordinatorStats(getDb(), tenantId) via the lazy import", async () => {
    mockComputeCoordinatorStats.mockResolvedValue({ trackDistribution: [] });
    const result = await impl("get_cohort_stats")({}, { tenantId: 7 });
    expect(mockComputeCoordinatorStats).toHaveBeenCalledWith("the-db", 7);
    expect(result).toEqual({ trackDistribution: [] });
  });
});

describe("get_dashboard_stats", () => {
  it("returns null without a DB call when tenantId is missing", async () => {
    const result = await impl("get_dashboard_stats")({}, { tenantId: null });
    expect(result).toBeNull();
    expect(mockGetDashboardStats).not.toHaveBeenCalled();
  });

  it("strips identity-bearing events and free-text affinities before model use", async () => {
    mockGetDashboardStats.mockResolvedValue({
      planCount: 3,
      recentEvents: [{ userEmail: "student@example.com", payload: { private: true } }],
      topAffinities: [{ keyword: "private student text", course_code: "AE4-900" }],
    });
    const result = await impl("get_dashboard_stats")({}, { tenantId: 7 });
    expect(mockGetDashboardStats).toHaveBeenCalledWith("the-db", 7, {
      includeAffinities: false,
      includeRecentEvents: false,
    });
    expect(result).toEqual({ planCount: 3 });
    expect(JSON.stringify(result)).not.toContain("student@example.com");
    expect(JSON.stringify(result)).not.toContain("private student text");
  });
});

describe("get_institution_signals", () => {
  it("returns null without a DB call when tenantId is missing", async () => {
    expect(await impl("get_institution_signals")({}, { tenantId: null })).toBeNull();
    expect(mockGetDemandForecast).not.toHaveBeenCalled();
  });

  it("returns a bounded tenant-scoped institutional summary", async () => {
    mockGetDemandForecast.mockResolvedValue({
      terms: Array.from({ length: 6 }, (_, term) => ({
        term: term + 1,
        moduleCount: 99,
        seatCount: 999,
        studentEc: 9999,
        courses: Array.from({ length: 12 }, (_, i) => ({
          code: `C${term}-${i}`,
          students: 12 - i,
          studentEc: (12 - i) * 5,
          columns: ["unreviewed"],
        })),
      })),
    });
    mockGetRegulationCoverage.mockResolvedValue({
      cohortProgress: { planCount: 10, target: 120, avgEc: 80, medianEc: 85, completePlans: 5, pctComplete: 50 },
      categoryCoverage: {
        unmappedCategories: [],
        categories: [
          { category: "methods", label: "Methods", min: 20, avgEc: 18, medianEc: 20, meetingMin: 6, pctMeetingMin: 60 },
        ],
      },
      ppdCoverage: { min: 15, max: 20, avgEc: 17, medianEc: 18, withinBand: 7, pctWithinBand: 70 },
    });
    mockGetModuleColumnBalance.mockResolvedValue({
      columns: [
        { label: "Energy", students: 4 },
        { label: "Structures", students: 5 },
        { label: "Unused", students: 0 },
      ],
    });
    mockGetPpdAdherenceByTrackProfile.mockResolvedValue({
      rows: Array.from({ length: 12 }, (_, i) => ({ trackCode: `T${i}` })),
    });
    mockGetElectiveUptakeByTrack.mockResolvedValue({
      rows: Array.from({ length: 12 }, (_, i) => ({ code: `E${i}` })),
    });
    mockGetCatalogueHealth.mockResolvedValue({
      total: 100,
      neverChosen: Array.from({ length: 12 }, (_, i) => ({ code: `N${i}` })),
    });
    mockGetAdvisingImpact.mockResolvedValue({ hoursSaved: 12.5 });

    const result = await impl("get_institution_signals")({}, { tenantId: 7, rulesConfig: { minTotalEC: 120 } });

    expect(mockGetDemandForecast).toHaveBeenCalledWith("the-db", 7);
    expect(mockGetRegulationCoverage).toHaveBeenCalledWith("the-db", 7, { minTotalEC: 120 });
    expect(mockGetModuleColumnBalance).toHaveBeenCalledWith("the-db", 7, { minTotalEC: 120 });
    expect(mockGetPpdAdherenceByTrackProfile).toHaveBeenCalledWith("the-db", 7, { minTotalEC: 120 });
    expect(mockGetElectiveUptakeByTrack).toHaveBeenCalledWith("the-db", 7, { minTotalEC: 120 });
    expect(mockGetCatalogueHealth).toHaveBeenCalledWith("the-db", 7);
    expect(mockGetAdvisingImpact).toHaveBeenCalledWith("the-db", 7);
    expect(result.demand.terms).toHaveLength(4);
    expect(result.demand.terms[0].courses).toHaveLength(8);
    expect(result.demand.terms[0]).toEqual(
      expect.objectContaining({ moduleCount: 8, seatCount: 68, studentEc: 340, suppressedCourseCount: 4 })
    );
    expect(result.demand.terms[0].seatCount).not.toBe(999);
    expect(result.demand.terms[0].courses[0]).not.toHaveProperty("columns");
    expect(result.regulation.cohortProgress.pctComplete).toBe(50);
    expect(result.regulation.categoryCoverage.categories[0].pctMeetingMin).toBeNull();
    expect(result.regulation.ppdCoverage.pctWithinBand).toBeNull();
    expect(result.columnBalance.columns.map((column) => column.label)).toEqual(["Structures", "Unused"]);
    expect(result.ppdAdherenceByTrackProfile.rows).toHaveLength(10);
    expect(result.electiveUptakeByTrack.rows).toHaveLength(10);
    expect(result.catalogue.neverChosen).toHaveLength(10);
    expect(result.privacy).toEqual({ minimumCohortSize: 5, smallCellsSuppressed: true });
  });
});

describe("get_cohort_pitfalls", () => {
  it("returns the empty shape without a DB call when tenantId is missing", async () => {
    const result = await impl("get_cohort_pitfalls")({}, { tenantId: null });
    expect(result.sampleSize).toBe(0);
    expect(mockGetKnownPitfalls).not.toHaveBeenCalled();
  });

  it("delegates to getKnownPitfalls with the model-supplied track/profile filters", async () => {
    mockGetKnownPitfalls.mockResolvedValue({
      sampleSize: 4,
      prerequisiteConflicts: [],
      missingCompulsory: [],
      overloadedQuarters: [],
    });
    await impl("get_cohort_pitfalls")({ trackCode: "ASM", profileCode: "MM" }, { tenantId: 7 });
    expect(mockGetKnownPitfalls).toHaveBeenCalledWith(7, { trackCode: "ASM", profileCode: "MM" });
  });

  it("passes null filters when the model omits them", async () => {
    mockGetKnownPitfalls.mockResolvedValue({
      sampleSize: 0,
      prerequisiteConflicts: [],
      missingCompulsory: [],
      overloadedQuarters: [],
    });
    await impl("get_cohort_pitfalls")({}, { tenantId: 7 });
    expect(mockGetKnownPitfalls).toHaveBeenCalledWith(7, { trackCode: null, profileCode: null });
  });
});

describe("get_acceptance_rates", () => {
  it("returns {} when codes is missing or empty", async () => {
    expect(await impl("get_acceptance_rates")({}, { tenantId: 7 })).toEqual({});
    expect(await impl("get_acceptance_rates")({ codes: [] }, { tenantId: 7 })).toEqual({});
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
  });

  it("delegates to getCourseAcceptanceRates with tenantId + codes", async () => {
    mockGetCourseAcceptanceRates.mockResolvedValue({ AE1: { acceptanceRate: 80, sampleSize: 5 } });
    const result = await impl("get_acceptance_rates")({ codes: ["AE1"] }, { tenantId: 7 });
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(7, ["AE1"]);
    expect(result.AE1.acceptanceRate).toBe(80);
  });
});

describe("get_rate_limit_usage", () => {
  it("returns the empty shape without a DB call when tenantId is missing", async () => {
    const result = await impl("get_rate_limit_usage")({}, { tenantId: null });
    expect(result).toEqual({
      threshold: null,
      activeUsers: 0,
      limitedUsers: 0,
      warningUsers: 0,
      okUsers: 0,
      maxCalls: 0,
    });
    expect(mockGetRateLimitUsage).not.toHaveBeenCalled();
  });

  it("returns aggregate usage pressure without sending student email addresses to the model", async () => {
    mockGetRateLimitUsage.mockResolvedValue({
      users: [
        { email: "a@b.com", aiCallsThisMonth: 10, status: "limited" },
        { email: "c@d.com", aiCallsThisMonth: 8, status: "warning" },
        { email: "e@f.com", aiCallsThisMonth: 2, status: "ok" },
      ],
      threshold: 10,
      tenantCount: 3,
    });
    const result = await impl("get_rate_limit_usage")({}, { tenantId: 7 });
    expect(result).toEqual({
      threshold: 10,
      activeUsers: 3,
      limitedUsers: 1,
      warningUsers: 1,
      okUsers: 1,
      maxCalls: 10,
    });
    expect(JSON.stringify(result)).not.toContain("@b.com");
  });
});

describe("get_peer_electives", () => {
  it("returns { courses: [] } without a DB call when tenantId or trackCode is missing", async () => {
    expect(await impl("get_peer_electives")({}, { tenantId: null })).toEqual({ courses: [] });
    expect(await impl("get_peer_electives")({}, { tenantId: 7 })).toEqual({ courses: [] });
    expect(mockGetPeerElectives).not.toHaveBeenCalled();
  });

  it("delegates to getPeerElectives with tenantId/trackCode/profileCode", async () => {
    mockGetPeerElectives.mockResolvedValue([{ courseCode: "AE1", studentCount: 4 }]);
    const result = await impl("get_peer_electives")({ trackCode: "ASM", profileCode: "MM" }, { tenantId: 7 });
    expect(mockGetPeerElectives).toHaveBeenCalledWith(7, "ASM", "MM");
    expect(result.courses).toHaveLength(1);
  });
});

describe("get_affinity", () => {
  it("returns { courses: [] } without a DB call when tenantId or keywords is missing", async () => {
    expect(await impl("get_affinity")({}, { tenantId: null })).toEqual({ courses: [] });
    expect(await impl("get_affinity")({ keywords: [] }, { tenantId: 7 })).toEqual({ courses: [] });
    expect(mockGetTopCoursesForKeywords).not.toHaveBeenCalled();
  });

  it("delegates to getTopCoursesForKeywords with the model-supplied keywords", async () => {
    mockGetTopCoursesForKeywords.mockResolvedValue([]);
    await impl("get_affinity")({ keywords: ["cfd"] }, { tenantId: 7 });
    expect(mockGetTopCoursesForKeywords).toHaveBeenCalledWith(7, ["cfd"], 8);
  });
});

describe("pickAdminTools", () => {
  it("returns matching schemas + a name-keyed impl map for the requested subset", () => {
    const { tools, toolImpls } = pickAdminTools(["get_cohort_stats", "get_affinity"]);
    expect(tools.map((t) => t.name).sort()).toEqual(["get_affinity", "get_cohort_stats"]);
    expect(Object.keys(toolImpls).sort()).toEqual(["get_affinity", "get_cohort_stats"]);
    expect(typeof toolImpls.get_cohort_stats).toBe("function");
  });

  it("returns nothing for unknown tool names", () => {
    const { tools, toolImpls } = pickAdminTools(["not_a_real_tool"]);
    expect(tools).toEqual([]);
    expect(toolImpls).toEqual({});
  });

  it("lets server-fixed context override runtime model context", async () => {
    const serverRules = { minTotalEC: 120 };
    const { toolImpls } = pickAdminTools(["get_institution_signals"], { rulesConfig: serverRules });

    await toolImpls.get_institution_signals({}, { tenantId: 7, rulesConfig: { minTotalEC: 1 } });

    expect(mockGetModuleColumnBalance).toHaveBeenCalledWith("the-db", 7, serverRules);
    expect(mockGetPpdAdherenceByTrackProfile).toHaveBeenCalledWith("the-db", 7, serverRules);
  });
});

describe("ADMIN_TOOL_NAMES", () => {
  it("covers every registered tool", () => {
    expect(ADMIN_TOOL_NAMES.sort()).toEqual(ALL_ADMIN_TOOLS.map((t) => t.schema.name).sort());
  });
});

// Regression guard for the Gemini tool-schema field. aiProvider.js reads
// `t.parameters` (OpenAI function-calling shape); a schema declared as
// `input_schema` (Anthropic shape) would be advertised to Gemini with EMPTY
// properties, so the model never learns an args-bearing tool's arguments.
// Run an args-bearing tool through the exact transform aiProvider.js uses.
describe("aiProvider parameters shape", () => {
  const toGeminiParams = (schema) => schema.parameters ?? { type: "object", properties: {} };

  it("exposes explore_events' real args (non-empty properties) through aiProvider's read path", () => {
    const schema = ALL_ADMIN_TOOLS.find((t) => t.schema.name === "explore_events").schema;
    const params = toGeminiParams(schema);
    expect(Object.keys(params.properties)).not.toHaveLength(0);
    expect(params.properties).toHaveProperty("groupBy");
  });
});
