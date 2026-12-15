import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetTopCoursesForKeywords = vi.fn();
const mockGetCourseAcceptanceRates = vi.fn();
const mockGetKnownPitfalls = vi.fn();
const mockGetPeerElectives = vi.fn();

vi.mock("./affinity.js", () => ({
  getTopCoursesForKeywords: (...args) => mockGetTopCoursesForKeywords(...args),
  getCourseAcceptanceRates: (...args) => mockGetCourseAcceptanceRates(...args),
}));
vi.mock("./pitfalls.js", () => ({
  getKnownPitfalls: (...args) => mockGetKnownPitfalls(...args),
}));
vi.mock("./peerElectives.js", () => ({
  getPeerElectives: (...args) => mockGetPeerElectives(...args),
}));

import { ALL_AGENT_TOOLS, COACH_TOOL_NAMES, pickTools, SUGGESTION_TOOL_NAMES } from "./agentTools.js";

function impl(name) {
  return ALL_AGENT_TOOLS.find((t) => t.schema.name === name).impl;
}

function course(code, ec, quarters, extra) {
  return { code, name: code, ec, quarters, span: 1, type: "elective", category: null, prereqs: [], tags: [], ...extra };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("validate_plan", () => {
  it("runs validation + the submission gate against ctx.plan/ctx.rulesConfig", async () => {
    const ctx = { plan: [], rulesConfig: { minTotalEC: 60, maxTotalEC: 65 } };
    const result = await impl("validate_plan")({}, ctx);
    expect(result.hasBlockingErrors).toBe(true); // empty plan < 60 EC minimum
    expect(result.gate.status).toBe("blocked");
  });

  // Matches the student-facing submit gate (src/hooks/useSubmissions.js's
  // blockPrereqOrdering: _prereqsEnforced): a TUM-like tenant's rulesConfig
  // (quarterLabel "Sem") must not have the AI advisor call a plan "blocked"
  // on prereq ordering when the actual submit UI treats it as advisory-only.
  it("does not block on prerequisite ordering when rulesConfig.quarterLabel is 'Sem' (TUM: advisory-only)", async () => {
    const p1 = course("P1", 5, [2]);
    const c1 = course("C1", 5, [1], { prereqs: ["P1"] });
    const plan = [
      { course: p1, assignedQ: 2 },
      { course: c1, assignedQ: 1 }, // C1 depends on P1 but is scheduled before it
    ];
    const ctx = { plan, rulesConfig: { minTotalEC: 0, maxTotalEC: 999, quarterLabel: "Sem" } };
    const result = await impl("validate_plan")({}, ctx);
    expect(result.orderingViolations.length).toBeGreaterThan(0);
    expect(result.gate.status).not.toBe("blocked");
    expect(result.gate.blocking.some((f) => f.type === "prerequisite_ordering")).toBe(false);
  });

  it("still blocks on prerequisite ordering for a non-TUM tenant (quarterLabel 'Q', TU Delft default)", async () => {
    // Both offered in Q1 and Q2, so the student can genuinely fix the order.
    // A prereq the catalogue only ever offers AFTER its dependent, where both
    // courses are compulsory, is not blocking — see getSubmissionGate's
    // `remediable` split in src/lib/validation.js.
    const p1 = course("P1", 5, [1, 2]);
    const c1 = course("C1", 5, [1, 2], { prereqs: ["P1"] });
    const plan = [
      { course: p1, assignedQ: 2 },
      { course: c1, assignedQ: 1 },
    ];
    const ctx = { plan, rulesConfig: { minTotalEC: 0, maxTotalEC: 999, quarterLabel: "Q" } };
    const result = await impl("validate_plan")({}, ctx);
    expect(result.gate.status).toBe("blocked");
    expect(result.gate.blocking.some((f) => f.type === "prerequisite_ordering")).toBe(true);
  });

  it("does NOT block a TU Delft plan on a compulsory pair the catalogue can never sequence", async () => {
    // The AE4870A (Q3) -> AE4870B (Q2) shape, reaching the agent over the tool
    // boundary — the gate the coach sees must match the one the student sees.
    const p1 = course("P1", 5, [3], { type: "profile" });
    const c1 = course("C1", 5, [2], { prereqs: ["P1"], type: "profile" });
    const plan = [
      { course: p1, assignedQ: 3 },
      { course: c1, assignedQ: 2 },
    ];
    const ctx = { plan, rulesConfig: { minTotalEC: 0, maxTotalEC: 999, quarterLabel: "Q" } };
    const result = await impl("validate_plan")({}, ctx);
    expect(result.gate.status).not.toBe("blocked");
    expect(result.gate.acknowledge.some((f) => f.type === "prerequisite_ordering_unschedulable")).toBe(true);
  });
});

describe("compute_constraints", () => {
  it("delegates to computePlanConstraints with ctx.plan/rulesConfig/allCourses", async () => {
    const ctx = { plan: [], rulesConfig: {}, allCourses: [] };
    const result = await impl("compute_constraints")({}, ctx);
    expect(result.totalEC).toBe(0);
    expect(result.targetTotal).toEqual({ min: 60, max: 65, hardMax: 65, adviceMax: 65 });
  });

  // Removals become swaps: a removal that takes the total below the minimum is
  // offered (safeToRemoveCodes) and flagged as needing a paired add.
  it("lists below-minimum removals as safe and flags them in swapRequiredCodes", async () => {
    const big = course("BIG", 55, [1]);
    const small = course("SMALL", 5, [2]);
    const extra = course("EXTRA", 5, [3]);
    const plan = [big, small, extra].map((c, i) => ({ course: c, assignedQ: i + 1, displayType: "elective" }));
    const ctx = { plan, rulesConfig: { minTotalEC: 60, maxTotalEC: 65, quarterOverloadEC: 100 }, allCourses: [] };
    const result = await impl("compute_constraints")({}, ctx); // 65 EC: 5 EC off is fine, 55 is not
    expect(result.safeToRemoveCodes.sort()).toEqual(["BIG", "EXTRA", "SMALL"]);
    expect(result.swapRequiredCodes).toEqual(["BIG"]);
    expect(result.swapRequiredCount).toBe(1);
  });
});

describe("check_prerequisites", () => {
  it("returns an error for an unknown course code", async () => {
    const result = await impl("check_prerequisites")({ courseCode: "ZZ0000" }, { plan: [], allCourses: [] });
    expect(result.error).toMatch(/unknown course code/);
  });

  it("flags a missing prerequisite for a candidate course not yet in the plan", async () => {
    const allCourses = [course("AE2", 5, [2], { prereqs: ["AE1"] })];
    const result = await impl("check_prerequisites")({ courseCode: "AE2" }, { plan: [], allCourses });
    expect(result.inPlan).toBe(false);
    expect(result.satisfied).toBe(false);
    expect(result.issues[0]).toMatch(/AE1: missing from plan/);
  });

  it("W3-2/H4b: adds the checked code to ctx.surfacedCodes when present", async () => {
    const allCourses = [course("AE2", 5, [2], { prereqs: [] })];
    const ctx = { plan: [], allCourses, surfacedCodes: new Set() };
    await impl("check_prerequisites")({ courseCode: "AE2" }, ctx);
    expect(ctx.surfacedCodes.has("AE2")).toBe(true);
  });

  it("W3-2/H4b: is a no-op when ctx.surfacedCodes is absent (no test/caller wires it up)", async () => {
    const allCourses = [course("AE2", 5, [2], { prereqs: [] })];
    await expect(impl("check_prerequisites")({ courseCode: "AE2" }, { plan: [], allCourses })).resolves.toBeTruthy();
  });

  it("is satisfied when the prerequisite is already placed earlier", async () => {
    const allCourses = [course("AE1", 5, [1]), course("AE2", 5, [2], { prereqs: ["AE1"] })];
    const plan = [{ course: allCourses[0], assignedQ: 1 }];
    const result = await impl("check_prerequisites")({ courseCode: "AE2" }, { plan, allCourses });
    expect(result.satisfied).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("flags an ordering violation when the course is in the plan but its prereq is scheduled later", async () => {
    const allCourses = [course("AE1", 5, [3]), course("AE2", 5, [1], { prereqs: ["AE1"] })];
    const plan = [
      { course: allCourses[1], assignedQ: 1 }, // AE2 in Q1
      { course: allCourses[0], assignedQ: 3 }, // AE1 (its prereq) in Q3 — too late
    ];
    const result = await impl("check_prerequisites")({ courseCode: "AE2" }, { plan, allCourses });
    expect(result.inPlan).toBe(true);
    expect(result.satisfied).toBe(false);
    expect(result.issues[0]).toMatch(/must come earlier/);
  });
});

describe("search_courses", () => {
  const allCourses = [
    course("AE1", 5, [1], { name: "Aerodynamics", tags: ["cfd"] }),
    course("AE2", 5, [2], { name: "Structures", tags: ["fea"] }),
    course("AE3", 5, [1], { type: "core" }),
  ];

  it("excludes courses already in the plan by default", async () => {
    const plan = [{ course: allCourses[0], assignedQ: 1 }];
    const result = await impl("search_courses")({}, { plan, allCourses });
    expect(result.courses.map((c) => c.code)).toEqual(["AE2"]);
  });

  it("includes plan courses when excludeInPlan is false", async () => {
    const plan = [{ course: allCourses[0], assignedQ: 1 }];
    const result = await impl("search_courses")({ excludeInPlan: false }, { plan, allCourses });
    expect(result.courses.map((c) => c.code)).toEqual(["AE1", "AE2"]);
  });

  it("filters by quarter", async () => {
    const result = await impl("search_courses")({ quarters: [2] }, { plan: [], allCourses });
    expect(result.courses.map((c) => c.code)).toEqual(["AE2"]);
  });

  // ── Multi-semester structure (docs/archive/multi-semester-structure-plan.md §3) ──
  // `quarters` arguments here carry PERIOD NUMBERS (1..n), while course.quarters
  // is always the catalogue's fixed 1-4 slots — a raw `periodFilter.includes(q)`
  // comparison could never match a period past 4. The filter must fold the
  // period through catalogueSlotOf before comparing.
  it("congruence-aware: period 6 matches a course offered in catalogue slot 2 (period 6 mod 4)", async () => {
    const result = await impl("search_courses")({ quarters: [6] }, { plan: [], allCourses });
    expect(result.courses.map((c) => c.code)).toEqual(["AE2"]);
  });

  it("filters by keyword against name/code/tags", async () => {
    const result = await impl("search_courses")({ keywords: ["cfd"] }, { plan: [], allCourses });
    expect(result.courses.map((c) => c.code)).toEqual(["AE1"]);
  });

  it("never returns non-elective courses", async () => {
    const result = await impl("search_courses")({}, { plan: [], allCourses });
    expect(result.courses.map((c) => c.code)).not.toContain("AE3");
  });

  it("W3-2/H4b: adds every returned course code to ctx.surfacedCodes (no-keyword branch)", async () => {
    const ctx = { plan: [], allCourses, surfacedCodes: new Set() };
    await impl("search_courses")({}, ctx);
    expect(ctx.surfacedCodes).toEqual(new Set(["AE1", "AE2"]));
  });

  it("W3-2/H4b: adds every returned course code to ctx.surfacedCodes (keyword-ranked branch)", async () => {
    const ctx = { plan: [], allCourses, surfacedCodes: new Set() };
    await impl("search_courses")({ keywords: ["cfd"] }, ctx);
    expect(ctx.surfacedCodes).toEqual(new Set(["AE1"]));
  });

  it("W3-2/H4b: is a no-op when ctx.surfacedCodes is absent", async () => {
    await expect(impl("search_courses")({}, { plan: [], allCourses })).resolves.toBeTruthy();
  });

  // Live check 2026-10-04: a Lab course explained as "Supplementary modules".
  it("returns each course's own categoryLabel when the tenant labels its category keys", async () => {
    const courses = [course("MW1", 4, [1], { name: "Lab A", category: "hochschulpraktika" })];
    const rulesConfig = { categoryMinimums: [{ category: "hochschulpraktika", label: "Lab courses", min: 8 }] };
    const result = await impl("search_courses")({}, { plan: [], allCourses: courses, rulesConfig });
    expect(result.courses[0]).toMatchObject({ category: "hochschulpraktika", categoryLabel: "Lab courses" });
    const bare = await impl("search_courses")({}, { plan: [], allCourses: courses });
    expect(bare.courses[0]).not.toHaveProperty("categoryLabel");
  });
});

describe("get_peer_recommendations", () => {
  it("returns [] without a DB call when tenantId or trackCode is missing", async () => {
    const result = await impl("get_peer_recommendations")({}, { tenantId: null, intent: { trackCode: "ASM" } });
    expect(result).toEqual({ courses: [] });
    expect(mockGetPeerElectives).not.toHaveBeenCalled();
  });

  it("delegates to getPeerElectives with tenantId/trackCode/profileCode from ctx", async () => {
    mockGetPeerElectives.mockResolvedValue([{ courseCode: "AE1", studentCount: 4 }]);
    const result = await impl("get_peer_recommendations")(
      {},
      { tenantId: 1, intent: { trackCode: "ASM", profileCode: "MM" } }
    );
    expect(mockGetPeerElectives).toHaveBeenCalledWith(1, "ASM", "MM");
    expect(result.courses).toHaveLength(1);
  });

  it("W3-2/H4b: adds returned course codes to ctx.surfacedCodes", async () => {
    mockGetPeerElectives.mockResolvedValue([{ courseCode: "AE1", studentCount: 4 }]);
    const ctx = { tenantId: 1, intent: { trackCode: "ASM" }, surfacedCodes: new Set() };
    await impl("get_peer_recommendations")({}, ctx);
    expect(ctx.surfacedCodes.has("AE1")).toBe(true);
  });
});

describe("get_affinity_recommendations", () => {
  it("returns [] when there are no keywords anywhere", async () => {
    const result = await impl("get_affinity_recommendations")({}, { tenantId: 1, intent: {} });
    expect(result).toEqual({ courses: [] });
    expect(mockGetTopCoursesForKeywords).not.toHaveBeenCalled();
  });

  it("falls back to ctx.intent.keywords when the model doesn't supply any", async () => {
    mockGetTopCoursesForKeywords.mockResolvedValue([]);
    await impl("get_affinity_recommendations")({}, { tenantId: 1, intent: { keywords: ["cfd"] } });
    expect(mockGetTopCoursesForKeywords).toHaveBeenCalledWith(1, ["cfd"], 8);
  });

  it("W3-2/H4b: adds returned course codes to ctx.surfacedCodes", async () => {
    mockGetTopCoursesForKeywords.mockResolvedValue([{ courseCode: "AE1", score: 3 }]);
    const ctx = { tenantId: 1, intent: { keywords: ["cfd"] }, surfacedCodes: new Set() };
    await impl("get_affinity_recommendations")({}, ctx);
    expect(ctx.surfacedCodes.has("AE1")).toBe(true);
  });

  // Register OPEN-33 stop-gap: a model-chosen keyword list let one coach run
  // probe "which courses did students who typed word X pick" with no group-size
  // floor. The caller's own intent keywords are the only query now.
  it("ignores model-supplied keywords and always queries ctx.intent.keywords", async () => {
    mockGetTopCoursesForKeywords.mockResolvedValue([]);
    await impl("get_affinity_recommendations")(
      { keywords: ["structures"] },
      { tenantId: 1, intent: { keywords: ["cfd"] } }
    );
    expect(mockGetTopCoursesForKeywords).toHaveBeenCalledWith(1, ["cfd"], 8);
  });

  it("does not fall back to model keywords when the caller has none", async () => {
    const result = await impl("get_affinity_recommendations")(
      { keywords: ["structures"] },
      { tenantId: 1, intent: {} }
    );
    expect(result).toEqual({ courses: [] });
    expect(mockGetTopCoursesForKeywords).not.toHaveBeenCalled();
  });

  it("no longer advertises a keywords argument to the model", () => {
    const { tools } = pickTools(["get_affinity_recommendations"]);
    const schema = JSON.stringify(tools[0]);
    expect(schema).not.toContain("keywords");
  });
});

describe("get_known_pitfalls", () => {
  it("returns the empty shape without a DB call when tenantId is missing", async () => {
    const result = await impl("get_known_pitfalls")({}, { tenantId: null, intent: {} });
    expect(result.sampleSize).toBe(0);
    expect(mockGetKnownPitfalls).not.toHaveBeenCalled();
  });

  it("delegates to getKnownPitfalls with trackCode/profileCode from ctx.intent", async () => {
    mockGetKnownPitfalls.mockResolvedValue({
      sampleSize: 5,
      prerequisiteConflicts: [],
      missingCompulsory: [],
      overloadedQuarters: [],
    });
    await impl("get_known_pitfalls")({}, { tenantId: 1, intent: { trackCode: "ASM", profileCode: "MM" } });
    expect(mockGetKnownPitfalls).toHaveBeenCalledWith(1, { trackCode: "ASM", profileCode: "MM" });
  });
});

describe("get_acceptance_rates", () => {
  it("returns {} when codes is missing or empty", async () => {
    expect(await impl("get_acceptance_rates")({}, { tenantId: 1 })).toEqual({});
    expect(await impl("get_acceptance_rates")({ codes: [] }, { tenantId: 1 })).toEqual({});
    expect(mockGetCourseAcceptanceRates).not.toHaveBeenCalled();
  });

  it("delegates to getCourseAcceptanceRates with tenantId + codes", async () => {
    mockGetCourseAcceptanceRates.mockResolvedValue({ AE1: { acceptanceRate: 80, sampleSize: 5 } });
    const result = await impl("get_acceptance_rates")({ codes: ["AE1"] }, { tenantId: 1 });
    expect(mockGetCourseAcceptanceRates).toHaveBeenCalledWith(1, ["AE1"]);
    expect(result.AE1.acceptanceRate).toBe(80);
  });

  // Register OPEN-33 stop-gap: per-save counts, so a partial floor only.
  it("drops rows built from fewer than 3 records", async () => {
    mockGetCourseAcceptanceRates.mockResolvedValue({
      AE1: { acceptanceRate: 100, sampleSize: 1 },
      AE2: { acceptanceRate: 50, sampleSize: 2 },
      AE3: { acceptanceRate: 67, sampleSize: 3 },
    });
    const result = await impl("get_acceptance_rates")({ codes: ["AE1", "AE2", "AE3"] }, { tenantId: 1 });
    expect(result).toEqual({ AE3: { acceptanceRate: 67, sampleSize: 3 } });
  });
});

describe("pickTools", () => {
  it("returns matching schemas + a name-keyed impl map for the requested subset", () => {
    const { tools, toolImpls } = pickTools(["validate_plan", "search_courses"]);
    expect(tools.map((t) => t.name).sort()).toEqual(["search_courses", "validate_plan"]);
    expect(Object.keys(toolImpls).sort()).toEqual(["search_courses", "validate_plan"]);
    expect(typeof toolImpls.validate_plan).toBe("function");
  });

  it("returns nothing for unknown tool names", () => {
    const { tools, toolImpls } = pickTools(["not_a_real_tool"]);
    expect(tools).toEqual([]);
    expect(toolImpls).toEqual({});
  });
});

describe("tool name constants", () => {
  it("SUGGESTION_TOOL_NAMES is a subset of all registered tools", () => {
    const allNames = ALL_AGENT_TOOLS.map((t) => t.schema.name);
    for (const name of SUGGESTION_TOOL_NAMES) expect(allNames).toContain(name);
  });

  it("COACH_TOOL_NAMES covers every registered tool", () => {
    expect(COACH_TOOL_NAMES.sort()).toEqual(ALL_AGENT_TOOLS.map((t) => t.schema.name).sort());
  });
});

// ctx.offset is the PLAN OWNER's intake offset. agentHandler.js:392,417 set it
// from hydratePlan, and search_courses' period filter has always read it — but
// validate_plan did not, so the model was told a February student's plan judged
// in a September student's column numbering: conflicts and period violations
// the student cannot see, and none of the ones they can.
describe("validate_plan — the plan owner's intake offset", () => {
  // Offered in calendar slot 1 only. For an autumn student that is column 1;
  // for a spring student at offset 2, column 3 is calendar slot 1.
  const SLOT1 = course("S1", 30, [1]);
  const rulesConfig = { minTotalEC: 0, maxTotalEC: 999 };

  it("calls a column-3 placement legal for a spring student", async () => {
    const ctx = { plan: [{ course: SLOT1, assignedQ: 3 }], rulesConfig, periodCount: 4, offset: 2 };
    const result = await impl("validate_plan")({}, ctx);
    const outOfRange = (result.findings || []).filter((f) => f.type === "placement_out_of_range");
    expect(outOfRange).toEqual([]);
  });

  // The same plan read without the offset — the bug. Column 3 is calendar slot
  // 3 for an autumn student, where this course is not offered.
  it("flags that same placement once the offset is lost", async () => {
    const ctx = { plan: [{ course: SLOT1, assignedQ: 3 }], rulesConfig, periodCount: 4, offset: 0 };
    const result = await impl("validate_plan")({}, ctx);
    const outOfRange = (result.findings || []).filter((f) => f.type === "placement_out_of_range");
    expect(outOfRange.length).toBeGreaterThan(0);
  });

  // The invariant the intake feature rests on, and the reason every existing
  // eval fixture is unaffected: a ctx with no offset must behave exactly like
  // offset 0.
  it("is byte-identical when ctx carries no offset versus offset 0", async () => {
    const plan = [{ course: SLOT1, assignedQ: 3 }];
    const without = await impl("validate_plan")({}, { plan, rulesConfig, periodCount: 4 });
    const zero = await impl("validate_plan")({}, { plan, rulesConfig, periodCount: 4, offset: 0 });
    expect(JSON.stringify(without)).toBe(JSON.stringify(zero));
  });
});
