import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Boundary mocks for api/plans.js ──────────────────────────────────────────
// plans.js is CRUD orchestration over auth + tenant helpers and Drizzle. These
// tests verify the handler's routing, auth gating, status codes, response SHAPE,
// and — most importantly — that EVERY plan query is scoped by BOTH userId AND
// tenantId (the tenant/owner isolation guarantee), not Drizzle's query builder.

let selectQueue = [];
let insertQueue = [];
let updateQueue = [];
let deleteQueue = [];
let whereArgs = [];
let valuesArgs = [];
let setArgs = [];

function chain(value) {
  const obj = {
    from: () => obj,
    where: (a) => {
      whereArgs.push(a);
      return obj;
    },
    limit: () => obj,
    orderBy: () => obj,
    returning: () => obj,
    set: (a) => {
      setArgs.push(a);
      return obj;
    },
    values: (a) => {
      valuesArgs.push(a);
      return obj;
    },
    onConflictDoUpdate: () => obj,
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock so `await db.select(...).from(...).where(...)` resolves without a terminal call.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

const mockDb = {
  // An exhausted queue resolves to [] (what drizzle returns for no rows), not
  // undefined — the POST create path now looks up an existing plan first.
  select: vi.fn(() => chain(selectQueue.length ? selectQueue.shift() : [])),
  selectDistinct: vi.fn(() => chain(selectQueue.length ? selectQueue.shift() : [])),
  insert: vi.fn(() => chain(insertQueue.shift())),
  update: vi.fn(() => chain(updateQueue.shift())),
  delete: vi.fn(() => chain(deleteQueue.shift())),
  // Real atomicity primitive on the neon-http driver (no db.transaction()
  // support there — see api/plans.js's comment). The mock just resolves
  // each queued query builder so callers that don't inspect the batch
  // result (api/plans.js constructs `plan` locally instead) work either way.
  batch: vi.fn(async (queries) => Promise.all(queries)),
};

vi.mock("../db/client.js", () => ({
  getDb: () => mockDb,
  schema: {
    plans: { id: "plans.id", userId: "plans.userId", tenantId: "plans.tenantId", updatedAt: "plans.updatedAt" },
    submissions: { planId: "submissions.planId", userId: "submissions.userId" },
    planCourses: { planId: "planCourses.planId", courseCode: "planCourses.courseCode" },
    courses: { code: "courses.code", span: "courses.span", tenantId: "courses.tenantId" },
    events: { tenantId: "events.tenantId" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  desc: (a) => ({ desc: a }),
}));

const mockGetOrCreateUser = vi.fn();
const mockHandleCors = vi.fn(() => false);
const mockEnsureMembership = vi.fn();
vi.mock("./_lib/auth.js", () => ({
  AuthServiceUnavailableError: class AuthServiceUnavailableError extends Error {},
  ensureMembership: (...a) => mockEnsureMembership(...a),
  getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
  handleCorsAndMethod: (...a) => mockHandleCors(...a),
}));

const mockResolveTenant = vi.fn();
vi.mock("./_lib/tenant.js", () => ({ resolveTenant: (...a) => mockResolveTenant(...a) }));

const mockEnrich = vi.fn();
vi.mock("./_lib/enrichPlanCourses.js", () => ({ enrichPlanCourses: (...a) => mockEnrich(...a) }));

const mockExtractKeywords = vi.fn();
vi.mock("./_lib/keywords.js", () => ({ extractKeywords: (...a) => mockExtractKeywords(...a) }));

vi.mock("./_lib/affinity.js", () => ({ recordAcceptance: vi.fn(), recordPlanAffinity: vi.fn() }));
vi.mock("./_lib/sentry.js", () => ({ captureServerError: vi.fn() }));
vi.mock("./_lib/withErrorHandler.js", () => ({ withErrorHandler: (h) => h }));

import handler from "./plans.js";

const user = { id: "user-1" };
const tenant = { id: 7, slug: "tudelft" };

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headers: {},
    ended: false,
    headersSent: false,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
    setHeader(k, v) {
      res.headers[k] = v;
    },
    end() {
      res.ended = true;
      return res;
    },
  };
  return res;
}

// Collect every {col,val} eq/inArray pair reachable from a where() argument.
function eqsIn(whereArg) {
  const out = [];
  function walk(x) {
    if (!x || typeof x !== "object") return;
    if (x.eq) out.push(x.eq);
    if (x.inArray) out.push(x.inArray);
    if (x.and) x.and.forEach(walk);
  }
  walk(whereArg);
  return out;
}
const cols = (whereArg) => eqsIn(whereArg).map(([c]) => c);

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  insertQueue = [];
  updateQueue = [];
  deleteQueue = [];
  whereArgs = [];
  valuesArgs = [];
  setArgs = [];
  mockHandleCors.mockReturnValue(false);
  mockGetOrCreateUser.mockResolvedValue(user);
  mockResolveTenant.mockResolvedValue(tenant);
  mockEnsureMembership.mockResolvedValue(undefined);
  mockEnrich.mockResolvedValue([]);
  mockExtractKeywords.mockReturnValue([]);
});

describe("auth + tenant gating", () => {
  it("short-circuits on OPTIONS/CORS without touching auth", async () => {
    mockHandleCors.mockReturnValueOnce(true);
    const res = makeRes();
    await handler({ method: "OPTIONS", query: {} }, res);
    expect(mockGetOrCreateUser).not.toHaveBeenCalled();
    expect(res.statusCode).toBeNull();
  });

  it("401s an anonymous request", async () => {
    mockGetOrCreateUser.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "Sign-in required" });
    expect(mockResolveTenant).not.toHaveBeenCalled();
  });

  it("400s when the tenant can't be resolved", async () => {
    mockResolveTenant.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "GET", query: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Missing or unknown tenant" });
  });
});

describe("GET", () => {
  it("lists the user's plans scoped by BOTH userId and tenantId", async () => {
    selectQueue = [[{ id: "p1" }]];
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ plans: [{ id: "p1" }] });
    const c = cols(whereArgs[0]);
    expect(c).toContain("plans.userId");
    expect(c).toContain("plans.tenantId");
  });

  it("fetches one plan filtered by id, userId AND tenantId (isolation)", async () => {
    const plan = { id: "p1", tenantId: 7, userId: "user-1" };
    selectQueue = [[plan], [{ courseCode: "AE1" }]]; // plans row, then planCourses
    mockEnrich.mockResolvedValueOnce([{ code: "AE1" }]);
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "p1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ plan, courses: [{ code: "AE1" }] });
    const c = cols(whereArgs[0]);
    expect(c).toContain("plans.id");
    expect(c).toContain("plans.userId");
    expect(c).toContain("plans.tenantId");
  });

  it("sanitizes a stored periodCount down to baseCount(4) when the tenant's multiSemester flag is OFF", async () => {
    // tenant has no featureFlags.multiSemester — default beforeEach tenant.
    const plan = { id: "p1", tenantId: 7, userId: "user-1", state: { periodCount: 8 } };
    selectQueue = [[plan], [{ courseCode: "AE1" }]]; // plans row, then planCourses
    mockEnrich.mockResolvedValueOnce([{ code: "AE1" }]);
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "p1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.state.periodCount).toBe(4);
    // Sanitizing is response-shaping only — never issues a write.
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("passes a stored periodCount through unchanged when the tenant's multiSemester flag is ON and it's in bounds", async () => {
    mockResolveTenant.mockResolvedValueOnce({
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } },
    });
    const plan = { id: "p1", tenantId: 7, userId: "user-1", state: { periodCount: 8 } };
    selectQueue = [[plan], [{ courseCode: "AE1" }]];
    mockEnrich.mockResolvedValueOnce([{ code: "AE1" }]);
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "p1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.state.periodCount).toBe(8);
  });

  it("strips stored splitCourseCodes on the way out when the flag is OFF, and filters them to the allowlist when ON", async () => {
    // Flag OFF (default beforeEach tenant): the stored list must not keep
    // halving per-period EC on a tenant that no longer has the feature.
    const planOff = {
      id: "p1",
      tenantId: 7,
      userId: "user-1",
      state: { periodCount: 8, splitCourseCodes: ["THESIS"] },
    };
    selectQueue = [[planOff], [{ courseCode: "AE1" }]];
    mockEnrich.mockResolvedValueOnce([{ code: "AE1" }]);
    let res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "p1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.state.periodCount).toBe(4);
    expect(res.body.plan.state.splitCourseCodes).toBeUndefined();

    // Flag ON with an allowlist: codes outside it are filtered on the way out.
    mockResolveTenant.mockResolvedValueOnce({
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12, splittableCourseCodes: ["THESIS"] } },
    });
    const planOn = {
      id: "p1",
      tenantId: 7,
      userId: "user-1",
      state: { periodCount: 8, splitCourseCodes: ["THESIS", "AE1"] },
    };
    selectQueue = [[planOn], [{ courseCode: "AE1" }]];
    mockEnrich.mockResolvedValueOnce([{ code: "AE1" }]);
    res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "p1" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.state.splitCourseCodes).toEqual(["THESIS"]);
  });

  it("404s a plan id that doesn't match this user/tenant (no cross-tenant leak)", async () => {
    selectQueue = [[]]; // no row → filtered out by userId/tenantId scope
    const res = makeRes();
    await handler({ method: "GET", query: { tenant: "tudelft", id: "someone-elses" } }, res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "Plan not found" });
    expect(mockEnrich).not.toHaveBeenCalled();
  });
});

describe("POST", () => {
  it("creates a plan, stamping the row with the caller's userId and tenantId", async () => {
    selectQueue = [[]]; // span lookup for candidate courses
    insertQueue = [[{ id: "new-plan", userId: "user-1", tenantId: 7 }], undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { courses: [{ courseCode: "AE1", assignedQ: 1, displayType: "elective" }] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ plan: { id: "new-plan", userId: "user-1", tenantId: 7 } });
    // The inserted plan row carries the authed user + resolved tenant.
    expect(valuesArgs[0]).toMatchObject({ userId: "user-1", tenantId: 7 });
  });

  it("writes the trimmed trackCode/profileCode into the analytics event, not the raw body (OPEN-35)", async () => {
    selectQueue = [[]];
    insertQueue = [[{ id: "new-plan", userId: "user-1", tenantId: 7 }], undefined, undefined];
    const huge = "X".repeat(10_000);
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { trackCode: huge, profileCode: huge, courses: [{ courseCode: "AE1", assignedQ: 1 }] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    const event = valuesArgs.find((v) => v && v.type === "plan_created");
    expect(event).toBeDefined();
    expect(event.payload.trackCode.length).toBeLessThanOrEqual(32);
    expect(event.payload.profileCode.length).toBeLessThanOrEqual(32);
  });

  it("rejects a payload with too many courses (400) before any write", async () => {
    const courses = Array.from({ length: 121 }, (_, i) => ({ courseCode: `C${i}`, assignedQ: 1 }));
    const res = makeRes();
    await handler({ method: "POST", query: { tenant: "tudelft" }, body: { courses } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/Too many courses/);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("404s an update whose target plan isn't owned in this tenant", async () => {
    selectQueue = [[]]; // existing-plan lookup → none (scoped by userId+tenantId)
    const res = makeRes();
    await handler({ method: "POST", query: { tenant: "tudelft" }, body: { id: "p9", courses: [] } }, res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: "Plan not found" });
    const c = cols(whereArgs[0]);
    expect(c).toContain("plans.userId");
    expect(c).toContain("plans.tenantId");
    expect(mockDb.update).not.toHaveBeenCalled();
  });
});

describe("POST — multi-semester structure bounds (docs/archive/multi-semester-structure-plan.md)", () => {
  const tenantWithMultiSemester = {
    id: 7,
    slug: "tudelft",
    featureFlags: { multiSemester: true },
    rulesConfig: { planStructure: { baseCount: 4, customMax: 12 } },
  };

  it("flag ON: accepts assignedQ=7 against an 8-semester structure", async () => {
    mockResolveTenant.mockResolvedValueOnce(tenantWithMultiSemester);
    selectQueue = [[{ code: "AE1", span: 1 }]]; // span lookup
    insertQueue = [[{ id: "new-plan", state: { periodCount: 8 } }], undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: {
          state: { periodCount: 8 },
          courses: [{ courseCode: "AE1", assignedQ: 7, displayType: "elective" }],
        },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(valuesArgs[0]).toMatchObject({ state: { periodCount: 8 } });
  });

  it("flag ON: rejects assignedQ=9 against an 8-semester structure with 400 naming the code (not silence)", async () => {
    mockResolveTenant.mockResolvedValueOnce(tenantWithMultiSemester);
    selectQueue = [[{ code: "AE1", span: 1 }]]; // span lookup
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: {
          state: { periodCount: 8 },
          courses: [{ courseCode: "AE1", assignedQ: 9, displayType: "elective" }],
        },
      },
      res
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/AE1/);
    expect(res.body.outOfRangeCodes).toEqual(["AE1"]);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("flag OFF: rejects assignedQ=5 with 400, not silent filtering, even if the client claims periodCount=8", async () => {
    // tenant has no featureFlags.multiSemester — default beforeEach tenant.
    selectQueue = [[{ code: "AE1", span: 1 }]]; // span lookup
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: {
          state: { periodCount: 8 }, // untrusted client claim — flag is off, server forces baseCount(4)
          courses: [{ courseCode: "AE1", assignedQ: 5, displayType: "elective" }],
        },
      },
      res
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.outOfRangeCodes).toEqual(["AE1"]);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("enforces the tenant's configured mode list: custom mode + off-mode periodCount snap back when modes excludes custom", async () => {
    mockResolveTenant.mockResolvedValueOnce({
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: {
        planStructure: { baseCount: 4, partTimeCount: 8, customMin: 4, customMax: 12, modes: ["fullTime", "partTime"] },
      },
    });
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { state: { periodCount: 6, structureMode: "custom" }, courses: [] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    // 6 is only reachable through custom mode, which this tenant disabled —
    // snapped to baseCount; the disallowed mode is dropped, not stored.
    expect(valuesArgs[0].state.periodCount).toBe(4);
    expect(valuesArgs[0].state.structureMode).toBeUndefined();
  });

  it("keeps partTime + its count when the tenant's modes include partTime but not custom", async () => {
    mockResolveTenant.mockResolvedValueOnce({
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: {
        planStructure: { baseCount: 4, partTimeCount: 8, customMin: 4, customMax: 12, modes: ["fullTime", "partTime"] },
      },
    });
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { state: { periodCount: 8, structureMode: "partTime" }, courses: [] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(valuesArgs[0].state).toMatchObject({ periodCount: 8, structureMode: "partTime" });
  });

  it("intersects splitCourseCodes with the tenant's splittableCourseCodes allowlist", async () => {
    mockResolveTenant.mockResolvedValueOnce({
      id: 7,
      slug: "tudelft",
      featureFlags: { multiSemester: true },
      rulesConfig: { planStructure: { baseCount: 4, customMax: 12, splittableCourseCodes: ["THESIS"] } },
    });
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { state: { periodCount: 8, splitCourseCodes: ["THESIS", "AE1"] }, courses: [] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    // AE1 is not splittable for this tenant — a crafted list must not halve
    // an arbitrary course's per-period EC in every later range/workload calc.
    expect(valuesArgs[0].state.splitCourseCodes).toEqual(["THESIS"]);
  });

  it("rejects a span-2 course whose tail runs past n (span-tail rule), not just its start", async () => {
    mockResolveTenant.mockResolvedValueOnce(tenantWithMultiSemester);
    selectQueue = [[{ code: "AE2", span: 2 }]]; // span lookup — a genuine 2-period course
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: {
          state: { periodCount: 8 },
          courses: [{ courseCode: "AE2", assignedQ: 8, displayType: "elective" }], // 8 + 2 - 1 = 9 > 8
        },
      },
      res
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.outOfRangeCodes).toEqual(["AE2"]);
  });

  it("stale-tab guard: a shrink to n=4 that would drop a course from a stored n=8 plan is rejected (400), not saved", async () => {
    mockResolveTenant.mockResolvedValueOnce(tenantWithMultiSemester);
    const existingPlan = { id: "p1", userId: "user-1", tenantId: 7, state: { periodCount: 8 } };
    // No courses in this payload's span-lookup select (courses: [] below skips it);
    // selectQueue instead serves the existing-plan lookup, then the existing
    // plan_courses codes the stale-tab guard diffs against.
    selectQueue = [[existingPlan], [{ courseCode: "AE1" }]];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { id: "p1", state: { periodCount: 4 }, courses: [] },
      },
      res
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.staleStructure).toBe(true);
    expect(res.body.droppedCodes).toEqual(["AE1"]);
    expect(mockDb.batch).not.toHaveBeenCalled();
  });

  it("updates an existing plan atomically via db.batch (update + delete + insert), not sequential writes", async () => {
    const existingPlan = { id: "p1", userId: "user-1", tenantId: 7, name: "Old", state: {} };
    selectQueue = [[{ code: "AE2", span: 1 }], [existingPlan]]; // span lookup, then existing-plan lookup
    updateQueue = [undefined];
    deleteQueue = [undefined];
    insertQueue = [undefined, undefined]; // planCourses insert (inside batch) + events insert
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { id: "p1", courses: [{ courseCode: "AE2", assignedQ: 2, displayType: "elective" }] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.plan).toMatchObject({ id: "p1", name: "My plan" });
    expect(res.body.plan.updatedAt).toBeInstanceOf(Date);
    expect(mockDb.batch).toHaveBeenCalledTimes(1);
    expect(mockDb.batch.mock.calls[0][0]).toHaveLength(3);
  });
});

describe("DELETE", () => {
  it("400s without an id", async () => {
    const res = makeRes();
    await handler({ method: "DELETE", query: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Missing ?id=" });
  });

  it("deletes scoped by id, userId AND tenantId, returning 204", async () => {
    deleteQueue = [undefined];
    const res = makeRes();
    await handler({ method: "DELETE", query: { id: "p1", tenant: "tudelft" } }, res);
    expect(res.statusCode).toBe(204);
    expect(res.ended).toBe(true);
    const c = cols(whereArgs[0]);
    expect(c).toContain("plans.id");
    expect(c).toContain("plans.userId");
    expect(c).toContain("plans.tenantId");
  });
});

// Duplicate-plan bug (production QA 2026-10-04): 33 "My plan" rows on one TUM
// account, and "Start over" deleted only the one the client held an id for.
describe("one plan per student per tenant", () => {
  it("POST without an id updates the student's newest existing plan instead of inserting another", async () => {
    const newest = { id: "p-newest", userId: "user-1", tenantId: 7, name: "My plan", state: {} };
    selectQueue = [[{ code: "AE2", span: 1 }], [newest]]; // span lookup, then adopt-newest lookup
    insertQueue = [undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { courses: [{ courseCode: "AE2", assignedQ: 2, displayType: "elective" }] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.id).toBe("p-newest");
    // The adopt lookup is scoped to this user AND tenant.
    const c = cols(whereArgs[1]);
    expect(c).toContain("plans.userId");
    expect(c).toContain("plans.tenantId");
    // Written through the update batch, never a second plans insert.
    expect(mockDb.batch).toHaveBeenCalledTimes(1);
    expect(valuesArgs.find((v) => v?.name)).toBeUndefined(); // only a plans insert carries `name`
  });

  it("the adopt-path update is itself scoped by plan id, userId AND tenantId", async () => {
    const newest = { id: "p-newest", userId: "user-1", tenantId: 7, name: "My plan", state: {} };
    selectQueue = [[{ code: "AE2", span: 1 }], [newest]];
    insertQueue = [undefined, undefined];
    const res = makeRes();
    await handler(
      {
        method: "POST",
        query: { tenant: "tudelft" },
        body: { courses: [{ courseCode: "AE2", assignedQ: 2, displayType: "elective" }] },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    const updateWhere = whereArgs.find(
      (w) => cols(w).includes("plans.id") && eqsIn(w).some(([, v]) => v === "p-newest")
    );
    expect(eqsIn(updateWhere)).toEqual(
      expect.arrayContaining([
        ["plans.id", "p-newest"],
        ["plans.userId", "user-1"],
        ["plans.tenantId", 7],
      ])
    );
  });

  it("POST without an id and with zero courses never wipes an existing plan that has courses — 409 stale_client", async () => {
    const newest = { id: "p-newest", userId: "user-1", tenantId: 7, name: "My plan", state: {} };
    selectQueue = [[newest], [{ planId: "p-newest" }]]; // adopt lookup, then has-course probe
    const res = makeRes();
    await handler({ method: "POST", query: { tenant: "tudelft" }, body: { courses: [] } }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: "stale_client", planId: "p-newest" });
    expect(mockDb.batch).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
    expect(mockDb.delete).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("POST without an id and with zero courses may still adopt an existing plan that is empty", async () => {
    const newest = { id: "p-empty", userId: "user-1", tenantId: 7, name: "My plan", state: {} };
    selectQueue = [[newest], []]; // adopt lookup, then has-course probe → none
    insertQueue = [undefined];
    const res = makeRes();
    await handler({ method: "POST", query: { tenant: "tudelft" }, body: { trackCode: "ASM", courses: [] } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.plan.id).toBe("p-empty");
    expect(mockDb.batch).toHaveBeenCalledTimes(1);
  });

  it("DELETE ?all=1 deletes every own plan in the tenant, scoped by userId AND tenantId", async () => {
    selectQueue = [[{ id: "p1" }, { id: "p2" }, { id: "p3" }], []]; // own plans, then none submitted
    deleteQueue = [undefined];
    const res = makeRes();
    await handler({ method: "DELETE", query: { all: "1", tenant: "tum" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ deleted: 3, emptied: 0 });
    expect(mockDb.update).not.toHaveBeenCalled();
    const listScope = cols(whereArgs[0]);
    expect(listScope).toEqual(expect.arrayContaining(["plans.userId", "plans.tenantId"]));
    const deleteScope = eqsIn(whereArgs[2]);
    expect(deleteScope).toEqual(
      expect.arrayContaining([
        ["plans.id", ["p1", "p2", "p3"]],
        ["plans.userId", "user-1"],
        ["plans.tenantId", 7],
      ])
    );
  });

  it("DELETE ?all=1 empties (never deletes) a plan that has a submission, so the cascade cannot erase it", async () => {
    selectQueue = [[{ id: "p1" }, { id: "p-submitted" }], [{ planId: "p-submitted" }]];
    deleteQueue = [undefined, undefined];
    updateQueue = [undefined];
    const res = makeRes();
    await handler({ method: "DELETE", query: { all: "1", tenant: "tum" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ deleted: 1, emptied: 1 });
    // The submissions lookup is restricted to this user's own plan ids.
    expect(eqsIn(whereArgs[1])).toEqual(
      expect.arrayContaining([
        ["submissions.userId", "user-1"],
        ["submissions.planId", ["p1", "p-submitted"]],
      ])
    );
    const deletedPlanIds = whereArgs
      .flatMap(eqsIn)
      .filter(([col]) => col === "plans.id")
      .map(([, ids]) => ids);
    expect(deletedPlanIds).toContainEqual(["p1"]);
    expect(deletedPlanIds).toContainEqual(["p-submitted"]); // the update's scope, not a delete
    expect(mockDb.delete).toHaveBeenCalledTimes(2); // plans p1 + plan_courses of p-submitted
    expect(setArgs[0]).toMatchObject({ trackCode: null, profileCode: null, state: {} });
  });

  it("DELETE ?all=1 with no plans is a no-op 200", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handler({ method: "DELETE", query: { all: "1", tenant: "tum" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ deleted: 0, emptied: 0 });
    expect(mockDb.batch).not.toHaveBeenCalled();
  });
});

// ── Custom courses ───────────────────────────────────────────────────────────
// A custom course is the ONE plan entry whose name and EC come from the client
// rather than from the tenant catalogue, because there is no catalogue row to
// look them up in. That makes the sanitizer the only thing standing between a
// crafted payload and the EC total the submission gate reads.
describe("POST — custom courses", () => {
  function post(body) {
    const res = makeRes();
    return handler({ method: "POST", query: { tenant: "tudelft" }, body }, res).then(() => res);
  }

  function customRow() {
    return valuesArgs.flat().find((v) => v?.displayType === "custom");
  }

  it("stores the custom metadata alongside the code", async () => {
    selectQueue = [[]]; // span lookup — no catalogue row, which is the point
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    const res = await post({
      courses: [
        {
          courseCode: "ME4001",
          assignedQ: 1,
          displayType: "custom",
          customName: "Advanced Thermodynamics",
          customEc: 5,
          customLink: "https://x.test/c",
          customSpan: 1,
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(customRow()).toMatchObject({
      courseCode: "ME4001",
      customName: "Advanced Thermodynamics",
      customEc: 5,
      customLink: "https://x.test/c",
      customSpan: 1,
    });
  });

  // Without this ceiling a single typed course satisfies a 60-EC degree.
  it("drops the custom metadata when EC is above the ceiling", async () => {
    selectQueue = [[]];
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    await post({
      courses: [{ courseCode: "ME4001", assignedQ: 1, displayType: "custom", customName: "Fake", customEc: 500 }],
    });
    expect(customRow()).toMatchObject({ customName: null, customEc: null });
  });

  // Goes straight into an href at SgBtn (PlanCard.jsx); React does not block a
  // javascript: href, so this server-side allowlist is the actual control.
  it("drops a non-http link rather than storing it", async () => {
    selectQueue = [[]];
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    await post({
      courses: [
        {
          courseCode: "ME4001",
          assignedQ: 1,
          displayType: "custom",
          customName: "Thermo",
          customEc: 5,
          customLink: "javascript:alert(1)",
        },
      ],
    });
    expect(customRow()).toMatchObject({ customName: "Thermo", customLink: null });
  });

  // The span lookup can never know a custom course's length, so the range check
  // has to read it off the payload — otherwise a 3-period course starting at
  // period 3 is checked as if it were 1 period long and stored running off the
  // end of a 4-period plan.
  it("range-checks a multi-period custom course against its own span", async () => {
    selectQueue = [[]];
    const res = await post({
      courses: [
        {
          courseCode: "ME4001",
          assignedQ: 3,
          displayType: "custom",
          customName: "Thermo",
          customEc: 5,
          customSpan: 3,
        },
      ],
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.outOfRangeCodes).toEqual(["ME4001"]);
    expect(mockDb.insert).not.toHaveBeenCalled();
  });

  it("leaves a normal catalogue course's custom columns null", async () => {
    selectQueue = [[{ code: "AE1", span: 1 }]];
    insertQueue = [[{ id: "new-plan" }], undefined, undefined];
    await post({ courses: [{ courseCode: "AE1", assignedQ: 1, displayType: "elective" }] });
    const row = valuesArgs.flat().find((v) => v?.courseCode === "AE1");
    expect(row).toMatchObject({ customName: null, customEc: null, customLink: null, customSpan: null });
  });
});
