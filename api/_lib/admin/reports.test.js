import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Generic chainable + queue mock for db.select()/.insert()/.delete() ──────
// Mirrors the pattern in api/_lib/adminStats.test.js: each chain method
// returns the same thenable object so tests don't need to know exactly which
// builder methods (.where/.innerJoin/.orderBy/.limit/...) a given query call
// happens to chain — only the *order* of results is queued in.

function makeChainable(value) {
  const obj = {
    from: () => obj,
    where: () => obj,
    innerJoin: () => obj,
    leftJoin: () => obj,
    orderBy: () => obj,
    limit: (n) => {
      limitArgs.push(n);
      return obj;
    },
    offset: (n) => {
      offsetArgs.push(n);
      return obj;
    },
    values: () => obj,
    set: () => obj,
    onConflictDoUpdate: () => obj,
    returning: () => Promise.resolve(insertReturningQueue.shift() ?? []),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock so `await db.select(...)...` resolves without a terminal call.
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
    catch: (reject) => Promise.resolve(value).catch(reject),
  };
  return obj;
}

let selectQueue = [];
// Raw db.execute() results, in call order. Defaults to `{ rows: [] }` so a test
// that does not care about the access-stats query does not have to queue one.
let executeQueue = [];
let insertReturningQueue = [];
let insertCalls = [];
let deleteCalls = [];
let batchSizes = [];
let deleteWheres = [];
let limitArgs = [];
let offsetArgs = [];

const mockDb = {
  execute: vi.fn(() => Promise.resolve(executeQueue.shift() ?? { rows: [] })),
  select: vi.fn(() => makeChainable(selectQueue.shift())),
  insert: vi.fn((table) => {
    insertCalls.push(table);
    return makeChainable(undefined);
  }),
  update: vi.fn(() => makeChainable(undefined)),
  delete: vi.fn((table) => {
    deleteCalls.push(table);
    const chain = makeChainable(undefined);
    chain.where = (where) => {
      deleteWheres.push({ table, where });
      return chain;
    };
    return chain;
  }),
  // neon-http has no interactive transactions, so multi-row writes go through
  // db.batch(), which maps to the Neon HTTP transaction endpoint. The mock
  // awaits the statements it is handed rather than discarding them, so a test
  // asserting on the resulting `update` calls still sees them — a batch() that
  // silently dropped its argument would make every batched write untested.
  batch: vi.fn(async (statements) => {
    batchSizes.push(statements.length);
    return Promise.all(statements);
  }),
};

vi.mock("../../../db/client.js", () => ({
  schema: {
    plans: {
      id: "id",
      name: "name",
      userId: "user_id",
      updatedAt: "updated_at",
      activeVariant: "active_variant",
      trackCode: "track_code",
      profileCode: "profile_code",
      tenantId: "tenant_id",
      interests: "interests",
      ambitions: "ambitions",
      skills: "skills",
    },
    users: { id: "id", email: "email", name: "name" },
    planCourses: {
      planId: "plan_id",
      courseCode: "course_code",
      variant: "variant",
      assignedQ: "assigned_q",
      note: "note",
    },
    memberships: {
      userId: "user_id",
      tenantId: "tenant_id",
      role: "role",
      createdAt: "created_at",
      trackCode: "track_code",
    },
    courses: {
      id: "id",
      meta: "meta",
      code: "code",
      name: "name",
      ec: "ec",
      type: "type",
      span: "span",
      quarters: "quarters",
      tags: "tags",
      prereqs: "prereqs",
      desc: "desc",
      assessment: "assessment",
      expectedKnowledge: "expected_knowledge",
      i18n: "i18n",
      createdAt: "created_at",
      updatedAt: "updated_at",
      tenantId: "tenant_id",
    },
    courseDetails: { id: "cd.id", courseId: "cd.course_id", tenantId: "cd.tenant_id" },
    courseCodeAliases: {
      tenantId: "a.tenant_id",
      oldCode: "a.old_code",
      newCode: "a.new_code",
      createdAt: "a.created_at",
    },
    courseChanges: { _: "course_changes" },
    timetableSessions: { tenantId: "ts.tenant_id", courseCode: "ts.course_code" },
    timetableExams: { tenantId: "te.tenant_id", courseCode: "te.course_code" },
    externalIds: { tenantId: "ei.tenant_id", localCode: "ei.local_code", localTable: "ei.local_table" },
    events: {
      tenantId: "tenant_id",
      userId: "user_id",
      type: "type",
      createdAt: "created_at",
      payload: "payload",
      id: "id",
    },
    tenants: {
      id: "id",
      coordinatorCacheAt: "coordinator_cache_at",
      digestCacheAt: "digest_cache_at",
    },
    aiSuggestions: { tenantId: "tenant_id", userId: "user_id" },
    aiDismissedCourses: { tenantId: "tenant_id", userId: "user_id", courseCode: "course_code" },
    studentRecords: { tenantId: "tenant_id", userId: "user_id", courseCode: "course_code" },
    messages: { tenantId: "tenant_id", userId: "user_id" },
    submissions: { tenantId: "tenant_id", userId: "user_id" },
    ltiIdentities: { tenantId: "li.tenant_id", userId: "li.user_id" },
    ssoIdentities: { tenantId: "si.tenant_id", userId: "si.user_id" },
    personalCalendarEvents: { tenantId: "tenant_id", userId: "user_id" },
    personalCalendarSources: { tenantId: "tenant_id", userId: "user_id" },
  },
}));

vi.mock("drizzle-orm", () => ({
  and: (...args) => ({ and: args }),
  eq: (a, b) => ({ eq: [a, b] }),
  desc: (a) => ({ desc: a }),
  gte: (a, b) => ({ gte: [a, b] }),
  inArray: (a, b) => ({ inArray: [a, b] }),
  ne: (a, b) => ({ ne: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), {
    raw: (s) => ({ sql: s }),
    join: (parts, sep) => ({ join: parts, sep }),
  }),
}));

vi.mock("../adminStats.js", () => ({
  // Real value, not a stub: the range allow-list IS the contract handleDashboard
  // enforces, so mocking it would let the route accept a window the query layer
  // has never heard of.
  DASHBOARD_RANGES: { 30: 30, 90: 90, all: null },
  getDashboardStats: vi.fn(),
  getRateLimitUsage: vi.fn(),
}));

// institution.js runs real SQL through db.execute(); mockDb is a select/insert
// chainable only. Its own behaviour is covered in institution.test.js — here we
// only assert the handler wiring around it.
// Cache busts are side effects on Redis; assert they are called, not what Redis does.
const mockBustCatalogue = vi.fn(() => Promise.resolve());
const mockBustTimetable = vi.fn(() => Promise.resolve());
vi.mock("../courseRows.js", () => ({ bustCatalogue: (...a) => mockBustCatalogue(...a), COURSE_COLUMNS: {} }));
vi.mock("../timetableData.js", () => ({ bustTimetableCache: (...a) => mockBustTimetable(...a) }));

vi.mock("./institution.js", () => ({
  getInstitutionStats: vi.fn(),
  getDemandForecast: vi.fn(),
  demandToCsv: vi.fn(() => "term,module_code\n1,MW1\n"),
}));

import { schema } from "../../../db/client.js";
import { getDashboardStats, getRateLimitUsage } from "../adminStats.js";
import { demandToCsv, getDemandForecast, getInstitutionStats } from "./institution.js";
import {
  handleActivity,
  handleCourses,
  handleCoursesImport,
  handleDashboard,
  handleExport,
  handleInstitution,
  handlePlans,
  handleRateLimits,
  handleUsers,
} from "./reports.js";

function makeRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
  };
}

function makeCtx(overrides = {}) {
  return {
    user: { id: "u1" },
    tenant: { id: "t1", name: "Tenant One", slug: "tenant-one" },
    db: mockDb,
    slug: "tenant-one",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  selectQueue = [];
  executeQueue = [];
  insertReturningQueue = [];
  insertCalls = [];
  deleteCalls = [];
  batchSizes = [];
  deleteWheres = [];
  limitArgs = [];
  offsetArgs = [];
});

describe("handleDashboard", () => {
  it("405s on non-GET", async () => {
    const res = makeRes();
    await handleDashboard({ method: "POST" }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("merges tenant name/slug with getDashboardStats output", async () => {
    getDashboardStats.mockResolvedValue({ planCount: 3 });
    const res = makeRes();
    await handleDashboard({ method: "GET" }, res, makeCtx());
    expect(getDashboardStats).toHaveBeenCalledWith(mockDb, "t1", { rangeDays: 30 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      tenant: { name: "Tenant One", slug: "tenant-one" },
      planCount: 3,
    });
  });

  it("maps ?range=90 and ?range=all onto the right window", async () => {
    getDashboardStats.mockResolvedValue({ planCount: 3 });
    await handleDashboard({ method: "GET", query: { range: "90" } }, makeRes(), makeCtx());
    expect(getDashboardStats).toHaveBeenCalledWith(mockDb, "t1", { rangeDays: 90 });

    await handleDashboard({ method: "GET", query: { range: "all" } }, makeRes(), makeCtx());
    expect(getDashboardStats).toHaveBeenCalledWith(mockDb, "t1", { rangeDays: null });
  });

  // Defaulting an unknown range to 30 days would serve a number the UI then
  // labels with whatever the caller asked for — a silently wrong window.
  it("400s on an unknown range instead of falling back to the default", async () => {
    getDashboardStats.mockResolvedValue({ planCount: 3 });
    const res = makeRes();
    await handleDashboard({ method: "GET", query: { range: "lastyear" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(getDashboardStats).not.toHaveBeenCalled();
  });
});

describe("handlePlans", () => {
  it("405s on non-GET", async () => {
    const res = makeRes();
    await handlePlans({ method: "POST", query: {} }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("clamps limit at 1000 and offset at 0, returns empty plans without a course-count query", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handlePlans({ method: "GET", query: { limit: "9999", offset: "-5" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ plans: [] });
    expect(mockDb.select).toHaveBeenCalledTimes(1); // no second call for course counts
    expect(limitArgs).toEqual([1000]);
    expect(offsetArgs).toEqual([0]);
  });

  // CTL-50: `?limit=abc` reached `.limit(NaN)`, which Postgres rejects → 500 +
  // an incident. Garbage and negatives now fall back to the defaults.
  it.each([
    ["abc", "xyz"],
    ["-5", "-1"],
    ["", ""],
  ])("falls back to limit 100 / offset 0 for limit=%j offset=%j", async (limit, offset) => {
    selectQueue = [[]];
    const res = makeRes();
    await handlePlans({ method: "GET", query: { limit, offset } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(limitArgs).toEqual([100]);
    expect(offsetArgs).toEqual([0]);
  });

  it("keeps a valid limit/offset as given", async () => {
    selectQueue = [[]];
    await handlePlans({ method: "GET", query: { limit: "25", offset: "50" } }, makeRes(), makeCtx());
    expect(limitArgs).toEqual([25]);
    expect(offsetArgs).toEqual([50]);
  });

  it("aggregates courseCount per plan", async () => {
    selectQueue = [
      [
        { id: "p1", name: "Plan 1" },
        { id: "p2", name: "Plan 2" },
      ],
      [{ planId: "p1" }, { planId: "p1" }, { planId: "p2" }],
    ];
    const res = makeRes();
    await handlePlans({ method: "GET", query: {} }, res, makeCtx());
    expect(res.json).toHaveBeenCalledWith({
      plans: [
        { id: "p1", name: "Plan 1", courseCount: 2 },
        { id: "p2", name: "Plan 2", courseCount: 1 },
      ],
    });
  });
});

describe("handleUsers", () => {
  it("405s on unsupported method", async () => {
    const res = makeRes();
    await handleUsers({ method: "PUT" }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  describe("GET", () => {
    it("returns empty planCounts without a second query when there are no users", async () => {
      selectQueue = [[]];
      const res = makeRes();
      await handleUsers({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json).toHaveBeenCalledWith({ users: [], visitGapMinutes: 30 });
      expect(mockDb.select).toHaveBeenCalledTimes(1);
      // No users means nothing to attribute activity to — the window query is
      // skipped rather than run and discarded.
      expect(mockDb.execute).not.toHaveBeenCalled();
    });

    it("joins planCount per user", async () => {
      selectQueue = [
        [
          { userId: "u1", email: "a@b.com" },
          { userId: "u2", email: "c@d.com" },
        ],
        [
          { userId: "u1", id: "p1" },
          { userId: "u1", id: "p2" },
        ],
      ];
      const res = makeRes();
      await handleUsers({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json).toHaveBeenCalledWith({
        visitGapMinutes: 30,
        users: [
          { userId: "u1", email: "a@b.com", isSelf: true, planCount: 2, visitCount: 0, lastSeenAt: null },
          { userId: "u2", email: "c@d.com", isSelf: false, planCount: 0, visitCount: 0, lastSeenAt: null },
        ],
      });
    });

    it("attaches visitCount and lastSeenAt, and zero-fills a user with no events", async () => {
      selectQueue = [
        [
          { userId: "u1", email: "a@b.com" },
          { userId: "u2", email: "c@d.com" },
        ],
        [],
      ];
      executeQueue = [{ rows: [{ user_id: "u1", visit_count: 4, last_seen_at: "2026-09-10T08:30:00.000Z" }] }];
      const res = makeRes();
      await handleUsers({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json).toHaveBeenCalledWith({
        visitGapMinutes: 30,
        users: [
          {
            userId: "u1",
            email: "a@b.com",
            isSelf: true,
            planCount: 0,
            visitCount: 4,
            lastSeenAt: "2026-09-10T08:30:00.000Z",
          },
          // A membership with no event rows is a real case (invited, never
          // opened the planner) and must read as 0 / never, not undefined.
          { userId: "u2", email: "c@d.com", isSelf: false, planCount: 0, visitCount: 0, lastSeenAt: null },
        ],
      });
    });

    // The driver's `rows` wrapper is not guaranteed across call sites in this
    // repo — institution.js's toRows() exists for the same reason.
    it("reads an execute() result returned as a bare array", async () => {
      selectQueue = [[{ userId: "u1", email: "a@b.com" }], []];
      executeQueue = [[{ user_id: "u1", visit_count: "2", last_seen_at: "2026-09-01T00:00:00.000Z" }]];
      const res = makeRes();
      await handleUsers({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json.mock.calls[0][0].users[0]).toMatchObject({ visitCount: 2 });
    });
  });

  describe("PATCH", () => {
    it("400s when userId or role missing", async () => {
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "userId and role required" });
    });

    it("400s on an invalid role", async () => {
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2", role: "superadmin" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error).toMatch(/Invalid role/);
    });

    it("400s when changing your own role", async () => {
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u1", role: "admin" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "Cannot change your own role" });
    });

    it("400s when trackCode is not a string", async () => {
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2", role: "advisor", trackCode: 123 } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "trackCode must be a string" });
    });

    it("400s when trackCode exceeds 32 chars", async () => {
      const res = makeRes();
      await handleUsers(
        { method: "PATCH", body: { userId: "u2", role: "advisor", trackCode: "x".repeat(33) } },
        res,
        makeCtx()
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "trackCode max 32 chars" });
    });

    it("404s when the membership doesn't exist in this tenant", async () => {
      selectQueue = [[]];
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2", role: "admin" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: "User not found in this tenant" });
    });

    it("persists trackCode for advisor role and succeeds", async () => {
      selectQueue = [[{ userId: "u2" }]];
      const res = makeRes();
      await handleUsers(
        { method: "PATCH", body: { userId: "u2", role: "advisor", trackCode: " ASM " } },
        res,
        makeCtx()
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
      expect(mockDb.update).toHaveBeenCalled();
    });

    it("nulls trackCode for non-advisor roles even if provided", async () => {
      selectQueue = [[{ userId: "u2" }]];
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2", role: "student", trackCode: "ASM" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it("swallows an event-log failure and still returns success", async () => {
      selectQueue = [[{ userId: "u2" }]];
      mockDb.insert.mockImplementationOnce(() => {
        throw new Error("insert failed");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = makeRes();
      await handleUsers({ method: "PATCH", body: { userId: "u2", role: "admin" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  describe("DELETE", () => {
    it("400s without a userId", async () => {
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: {} }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "userId required" });
    });

    it("400s when deleting your own account", async () => {
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u1" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "Cannot delete your own account" });
    });

    it("404s when the membership doesn't exist in this tenant", async () => {
      selectQueue = [[]];
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: "User not found in this tenant" });
    });

    it("erases the whole account when this is the user's only tenant", async () => {
      selectQueue = [[{ userId: "u2" }], [{ tenantId: "t1" }]];
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, res, makeCtx());
      expect(batchSizes).toEqual([2]); // events + users (users cascades everything else)
      expect(deleteCalls).toEqual([schema.events, schema.users]);
      expect(mockDb.update).toHaveBeenCalled(); // cache invalidation
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
    });

    it("strips only this tenant's rows when the user also belongs to another tenant", async () => {
      selectQueue = [[{ userId: "u2" }], [{ tenantId: "t1" }, { tenantId: "t2" }]];
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, res, makeCtx());
      // events, aiSuggestions, aiDismissedCourses, studentRecords, messages, submissions,
      // personalCalendarEvents, personalCalendarSources, plans, lti_identities,
      // sso_identities, memberships
      expect(batchSizes).toEqual([12]);
      expect(deleteCalls).not.toContain(schema.users);
      // The tenant's LMS and university-login links (keyed subject hashes) are personal data
      // of the removed student; both cascade only on the users row, which this branch keeps.
      expect(deleteCalls).toContain(schema.ltiIdentities);
      expect(deleteCalls).toContain(schema.ssoIdentities);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
    });

    it("deletes the student's TUMonline calendar of THIS tenant only when they belong to another tenant", async () => {
      selectQueue = [[{ userId: "u2" }], [{ tenantId: "t1" }, { tenantId: "t2" }]];
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, makeRes(), makeCtx());
      const thisTenantOnly = { and: [{ eq: ["user_id", "u2"] }, { eq: ["tenant_id", "t1"] }] };
      const personal = deleteWheres.filter(
        (d) => d.table === schema.personalCalendarEvents || d.table === schema.personalCalendarSources
      );
      // Events first, then the source holding the sealed link.
      expect(personal).toEqual([
        { table: schema.personalCalendarEvents, where: thisTenantOnly },
        { table: schema.personalCalendarSources, where: thisTenantOnly },
      ]);
    });

    it("swallows a cache-invalidation failure and still returns success", async () => {
      selectQueue = [[{ userId: "u2" }], [{ tenantId: "t1" }]];
      mockDb.update.mockImplementationOnce(() => {
        throw new Error("update failed");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("swallows an event-log failure and still returns success", async () => {
      selectQueue = [[{ userId: "u2" }], [{ tenantId: "t1" }]];
      mockDb.insert.mockImplementationOnce(() => {
        throw new Error("insert failed");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = makeRes();
      await handleUsers({ method: "DELETE", body: { userId: "u2" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });
});

describe("handleCourses", () => {
  it("405s on unsupported method", async () => {
    const res = makeRes();
    await handleCourses({ method: "PUT" }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  describe("GET", () => {
    it("parses quarters when stored as a JSON string", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", quarters: "[1,2]" }]];
      const res = makeRes();
      await handleCourses({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json).toHaveBeenCalledWith({ courses: [{ id: "c1", code: "AE1", quarters: [1, 2] }] });
    });

    it("passes quarters through unchanged when already an array", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", quarters: [1, 2] }]];
      const res = makeRes();
      await handleCourses({ method: "GET", query: {} }, res, makeCtx());
      expect(res.json).toHaveBeenCalledWith({ courses: [{ id: "c1", code: "AE1", quarters: [1, 2] }] });
    });
  });

  describe("PATCH", () => {
    it("400s without a courseId", async () => {
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: {} }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "courseId required" });
    });

    it("404s when the course isn't found", async () => {
      selectQueue = [[]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1", name: "New Name" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: "Course not found" });
    });

    it("400s with no fields to update", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "No fields to update" });
    });

    it("400s on an invalid course code", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1", code: "!!" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it("400s when the new code collides with an existing course", async () => {
      // course, then its details row (none), then the collision lookup
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }], [], [{ id: "c2" }]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1", code: "AE2" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "Course code AE2 already exists" });
    });

    it("updates allowed fields and logs an event", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses(
        {
          method: "PATCH",
          body: { courseId: "c1", name: "Updated Name", ec: 5, type: "core", span: 2, quarters: [1, 2] },
        },
        res,
        makeCtx()
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
    });

    it("400s on a type outside the course_type enum (ppd/custom no longer accepted)", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1", type: "ppd" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "Invalid type. Must be one of: core, profile, elective" });
    });

    it("updates tracksCodes for a mastermodule placement change", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses(
        { method: "PATCH", body: { courseId: "c1", category: "mastermodule", tracksCodes: ["FLUID"] } },
        res,
        makeCtx()
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
    });

    it("400s when tracksCodes isn't an array of strings", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses({ method: "PATCH", body: { courseId: "c1", tracksCodes: "FLUID" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "tracksCodes must be an array of at most 8 strings" });
    });

    it("400s when tracksCodes has more than 8 entries", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }]];
      const res = makeRes();
      await handleCourses(
        { method: "PATCH", body: { courseId: "c1", tracksCodes: Array(9).fill("X") } },
        res,
        makeCtx()
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "tracksCodes must be an array of at most 8 strings" });
    });
  });

  describe("DELETE", () => {
    it("400s without a courseId", async () => {
      const res = makeRes();
      await handleCourses({ method: "DELETE", body: {} }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: "courseId required" });
    });

    it("404s when the course isn't found", async () => {
      selectQueue = [[]];
      const res = makeRes();
      await handleCourses({ method: "DELETE", body: { courseId: "c1" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: "Course not found" });
    });

    it("skips the planCourses cascade when there are no plans in the tenant", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }], []];
      const res = makeRes();
      await handleCourses({ method: "DELETE", body: { courseId: "c1" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ success: true });
      expect(deleteCalls).toHaveLength(2); // the courses delete + dangling-alias cleanup, no planCourses delete
    });

    it("cascades the planCourses delete when plans exist, and swallows an event-log failure", async () => {
      selectQueue = [[{ id: "c1", code: "AE1", name: "Course One" }], [{ id: "p1" }]];
      mockDb.insert.mockImplementationOnce(() => {
        throw new Error("insert failed");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = makeRes();
      await handleCourses({ method: "DELETE", body: { courseId: "c1" } }, res, makeCtx());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(deleteCalls).toHaveLength(3); // planCourses + courses + dangling aliases
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });
});

describe("handleCoursesImport", () => {
  it("405s on non-POST", async () => {
    const res = makeRes();
    await handleCoursesImport({ method: "GET" }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("400s when courses is not an array", async () => {
    const res = makeRes();
    await handleCoursesImport({ method: "POST", body: { courses: "nope" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "courses must be an array" });
  });

  it("400s when over MAX_COURSES", async () => {
    const res = makeRes();
    const courses = Array.from({ length: 2001 }, (_, i) => ({ code: `C${i}`, quarters: [1] }));
    await handleCoursesImport({ method: "POST", body: { courses } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Too many courses (max 2000)" });
  });

  it("collects per-row validation errors without aborting the batch, and skips insert when nothing valid", async () => {
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            { code: "bad code!", quarters: [1] }, // invalid code chars
            { code: "AE100", span: 9, quarters: [1] }, // span out of range
            { code: "AE200", quarters: [] }, // empty quarters
          ],
        },
      },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.errors).toHaveLength(3);
    expect(body.imported).toBe(0);
    expect(body.updated).toBe(0);
    // No courses upsert (rowsToUpsert empty), but the event log insert still fires unconditionally.
    expect(mockDb.insert).toHaveBeenCalledTimes(1);
  });

  it("defaults a missing type to 'elective', and reports imported vs updated via timestamp diff", async () => {
    const now = new Date();
    const older = new Date(now.getTime() - 5000);
    insertReturningQueue = [
      [
        { code: "AE100", createdAt: now, updatedAt: now }, // fresh insert
        { code: "AE200", createdAt: older, updatedAt: now }, // pre-existing, updated
      ],
    ];
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            { code: "AE100", quarters: [1] },
            { code: "AE200", type: "core", quarters: [2] },
          ],
        },
      },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.imported).toBe(1);
    expect(body.updated).toBe(1);
    expect(body.errors).toEqual([]);
    expect(body.message).toMatch(/Successfully imported 2/);
  });

  it("swallows an event-log failure after a successful import", async () => {
    const now = new Date();
    insertReturningQueue = [[{ code: "AE100", createdAt: now, updatedAt: now }]];
    let insertCallCount = 0;
    mockDb.insert.mockImplementation((table) => {
      insertCallCount += 1;
      if (insertCallCount === 2) throw new Error("event insert failed");
      insertCalls.push(table);
      return makeChainable(undefined);
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = makeRes();
    await handleCoursesImport(
      { method: "POST", body: { courses: [{ code: "AE100", quarters: [1] }] } },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("handleActivity", () => {
  it("405s on non-GET", async () => {
    const res = makeRes();
    await handleActivity({ method: "POST", query: {} }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("parses a string payload and falls back userEmail to 'system'", async () => {
    selectQueue = [[{ id: 1, type: "ai_call", userEmail: null, payload: '{"a":1}', createdAt: "2026-01-01" }]];
    const res = makeRes();
    await handleActivity({ method: "GET", query: {} }, res, makeCtx());
    expect(res.json).toHaveBeenCalledWith({
      events: [{ id: 1, type: "ai_call", userEmail: "system", payload: { a: 1 }, createdAt: "2026-01-01" }],
      count: 1,
      tenant: "tenant-one",
    });
  });

  it("passes an object payload through unchanged", async () => {
    selectQueue = [[{ id: 2, type: "x", userEmail: "a@b.com", payload: { a: 1 }, createdAt: "2026-01-02" }]];
    const res = makeRes();
    await handleActivity({ method: "GET", query: { type: "x", since: "not-a-date" } }, res, makeCtx());
    const body = res.json.mock.calls[0][0];
    expect(body.events[0].payload).toEqual({ a: 1 });
  });
});

describe("handleRateLimits", () => {
  it("405s on non-GET", async () => {
    const res = makeRes();
    await handleRateLimits({ method: "POST" }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("delegates to getRateLimitUsage", async () => {
    getRateLimitUsage.mockResolvedValue({ users: [], threshold: 50 });
    const res = makeRes();
    await handleRateLimits({ method: "GET" }, res, makeCtx());
    expect(getRateLimitUsage).toHaveBeenCalledWith(mockDb, "t1");
    expect(res.json).toHaveBeenCalledWith({ users: [], threshold: 50 });
  });
});

describe("handleExport", () => {
  it("405s on non-GET", async () => {
    const res = makeRes();
    await handleExport({ method: "POST", query: {} }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("exports courses with parsed quarters/tags and sets download headers", async () => {
    selectQueue = [
      [
        {
          code: "AE1",
          name: "C1",
          ec: 5,
          span: 1,
          type: "core",
          quarters: "[1]",
          tags: '["a"]',
          prereqs: null,
          desc: "Structural mechanics.",
        },
      ],
    ];
    const res = makeRes();
    await handleExport({ method: "GET", query: { type: "courses" } }, res, makeCtx());
    expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "application/json");
    expect(res.setHeader).toHaveBeenCalledWith("Content-Disposition", expect.stringContaining("courses-tenant-one"));
    const body = res.json.mock.calls[0][0];
    expect(body[0].quarters).toEqual([1]);
    expect(body[0].tags).toEqual(["a"]);
    // The column is `desc`; reading `c.description` silently dropped the field
    // from every export, and the old fixture hid it by supplying the wrong key.
    expect(body[0].description).toBe("Structural mechanics.");
  });

  it("exports plans with nested per-plan courses", async () => {
    selectQueue = [
      [
        {
          id: "p1",
          name: "Plan 1",
          studentEmail: "a@b.com",
          studentName: "A",
          variant: "A",
          trackCode: null,
          profileCode: null,
          interests: [],
          ambitions: [],
          skills: [],
        },
      ],
      [
        {
          planId: "p1",
          courseCode: "AE1",
          courseName: "Course 1",
          ec: 5,
          variant: "A",
          assignedQuarter: 1,
          note: null,
        },
      ],
    ];
    const res = makeRes();
    await handleExport({ method: "GET", query: { type: "plans" } }, res, makeCtx());
    expect(res.setHeader).toHaveBeenCalledWith("Content-Disposition", expect.stringContaining("plans-tenant-one"));
    const body = res.json.mock.calls[0][0];
    expect(body).toHaveLength(1);
    expect(body[0].courses).toEqual([
      { code: "AE1", name: "Course 1", ec: 5, variant: "A", assignedQuarter: 1, note: null },
    ]);
  });

  it("reads every plan's courses in one query, not one per plan", async () => {
    selectQueue = [
      [
        { id: "p1", name: "Plan 1", studentEmail: "a@b.com", studentName: "A", variant: "A", interests: [] },
        { id: "p2", name: "Plan 2", studentEmail: "b@b.com", studentName: "B", variant: "A", interests: [] },
        { id: "p3", name: "Plan 3", studentEmail: "c@b.com", studentName: "C", variant: "A", interests: [] },
      ],
      [
        {
          planId: "p1",
          courseCode: "AE1",
          courseName: "Course 1",
          ec: 5,
          variant: "A",
          assignedQuarter: 1,
          note: null,
        },
        {
          planId: "p3",
          courseCode: "AE3",
          courseName: "Course 3",
          ec: 4,
          variant: "A",
          assignedQuarter: 2,
          note: null,
        },
        {
          planId: "p1",
          courseCode: "AE2",
          courseName: "Course 2",
          ec: 3,
          variant: "A",
          assignedQuarter: 2,
          note: null,
        },
      ],
    ];
    const res = makeRes();
    await handleExport({ method: "GET", query: { type: "plans" } }, res, makeCtx());

    // Three plans, two queries: one for the plans, one for all their courses.
    // The per-plan version issued four and grew with the cohort.
    expect(mockDb.select).toHaveBeenCalledTimes(2);

    const body = res.json.mock.calls[0][0];
    expect(body.map((p) => p.courses.map((c) => c.code))).toEqual([["AE1", "AE2"], [], ["AE3"]]);
  });

  it("exports plans without querying courses when the tenant has none", async () => {
    selectQueue = [[]];
    const res = makeRes();
    await handleExport({ method: "GET", query: { type: "plans" } }, res, makeCtx());
    expect(mockDb.select).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0]).toEqual([]);
  });

  it("400s on an invalid export type", async () => {
    const res = makeRes();
    await handleExport({ method: "GET", query: { type: "bogus" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "Invalid type. Must be 'courses', 'plans' or 'demand'" });
  });

  it("exports the module-demand CSV with the tenant's own term labels and no row cap", async () => {
    const res = makeRes();
    getDemandForecast.mockResolvedValue({ terms: [] });
    await handleExport(
      { method: "GET", query: { type: "demand" } },
      res,
      makeCtx({
        tenant: {
          id: "t1",
          name: "Tenant One",
          slug: "tenant-one",
          rulesConfig: { quarterLabel: "Sem" },
          displayConfig: { termScheme: { labels: ["WS (Sem 1)", "SS (Sem 2)"] } },
        },
      })
    );

    // The dashboard's top-N truncation must never apply to the export — a
    // capacity plan built on a truncated list under-counts silently.
    expect(getDemandForecast).toHaveBeenCalledWith(mockDb, "t1", { topN: Number.POSITIVE_INFINITY });
    expect(res.setHeader).toHaveBeenCalledWith("Content-Type", "text/csv; charset=utf-8");
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Disposition",
      expect.stringContaining("module-demand-tenant-one-")
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith("term,module_code\n1,MW1\n");

    const termLabel = demandToCsv.mock.calls[0][1];
    expect(termLabel(1)).toBe("WS (Sem 1)");
    // Falls back to the configured term word past the end of the label list.
    expect(termLabel(3)).toBe("Sem 3");
  });
});

describe("handleInstitution", () => {
  it("405s on a non-GET", async () => {
    const res = makeRes();
    await handleInstitution({ method: "POST", query: {} }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("passes the tenant's rules_config through and ships its display labels with the stats", async () => {
    const res = makeRes();
    getInstitutionStats.mockResolvedValue({ demand: { terms: [] }, computedAt: "2026-01-01T00:00:00.000Z" });
    const tenant = {
      id: "t1",
      name: "Tenant One",
      slug: "tenant-one",
      rulesConfig: { quarterLabel: "Sem", categoryMinimums: [{ category: "a", min: 5 }] },
      displayConfig: { termScheme: { labels: ["WS"] }, categoryLabels: { a: "Alpha" } },
    };

    await handleInstitution({ method: "GET", query: {} }, res, makeCtx({ tenant }));

    expect(getInstitutionStats).toHaveBeenCalledWith(mockDb, "t1", tenant.rulesConfig);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant: { name: "Tenant One", slug: "tenant-one" },
        labels: { termLabels: ["WS"], termWord: "Sem", categoryLabels: { a: "Alpha" } },
        demand: { terms: [] },
      })
    );
  });

  it("degrades to null labels when the tenant carries no display config", async () => {
    const res = makeRes();
    getInstitutionStats.mockResolvedValue({});
    await handleInstitution({ method: "GET", query: {} }, res, makeCtx());
    expect(getInstitutionStats).toHaveBeenCalledWith(mockDb, "t1", {});
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ labels: { termLabels: null, termWord: null, categoryLabels: null } })
    );
  });
});

// Spec §7.3 — a tenant admin corrects a student's recorded intake, and every
// plan that student owns is re-placed under the new offset.
describe("handleUsers — intake correction", () => {
  const intakeTenant = {
    id: "t1",
    name: "Tenant One",
    slug: "tenant-one",
    featureFlags: { intakeChoice: true },
    rulesConfig: { intake: { springOffset: 2 } },
  };
  const patch = (intake, userId = "u2") => ({ method: "PATCH", body: { userId, intake } });

  it("rejects a value other than autumn or spring", async () => {
    const res = makeRes();
    await handleUsers(patch("winter"), res, makeCtx({ tenant: intakeTenant }));
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("409s when the tenant does not have intakeChoice on", async () => {
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(409);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("404s for a user who is not a member of this tenant", async () => {
    selectQueue.push([]); // membership lookup
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx({ tenant: intakeTenant }));
    expect(res.status).toHaveBeenCalledWith(404);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("moves every entry to its nearest legal column under the new offset", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]); // membership
    selectQueue.push([{ id: "p1", activeVariant: "A", state: null }]); // plans
    selectQueue.push([{ code: "SEP", quarters: [1], span: 1 }]); // courses
    selectQueue.push([{ id: 11, courseCode: "SEP", assignedQ: 1, displayType: "elective" }]); // plan_courses
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx({ tenant: intakeTenant }));
    expect(res.status).toHaveBeenCalledWith(200);
    // A September-only course sits in the spring student's column 3.
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ intake: "spring", offset: 2, moved: 1 }));
  });

  it("flags an entry that has no legal column rather than dropping it", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]);
    selectQueue.push([{ id: "p1", activeVariant: "A", state: null }]);
    selectQueue.push([{ code: "NONE", quarters: [], span: 1 }]);
    selectQueue.push([{ id: 12, courseCode: "NONE", assignedQ: 2, displayType: "elective" }]);
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx({ tenant: intakeTenant }));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ stranded: ["NONE"], moved: 0 }));
  });

  // The query used to filter by plan.activeVariant, so variant B kept its
  // autumn placements and became silently illegal — the student only found out
  // when they switched to the plan they were comparing against and it was full
  // of period_illegal findings nobody put there.
  it("remaps every variant, not just the active one", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]);
    selectQueue.push([{ id: "p1", activeVariant: "A", state: null }]);
    selectQueue.push([{ code: "SEP", quarters: [1], span: 1 }]);
    selectQueue.push([
      { id: 11, courseCode: "SEP", assignedQ: 1, displayType: "elective", variant: "A" },
      { id: 21, courseCode: "SEP", assignedQ: 1, displayType: "elective", variant: "B" },
    ]);
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx({ tenant: intakeTenant }));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ moved: 2 }));
  });

  // One batch per plan, not one round trip per moved row: a half-applied remap
  // looks like a legitimate plan and is not.
  it("writes each plan's moves as a single batch", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]);
    selectQueue.push([{ id: "p1", activeVariant: "A", state: null }]);
    selectQueue.push([{ code: "SEP", quarters: [1], span: 1 }]);
    selectQueue.push([
      { id: 11, courseCode: "SEP", assignedQ: 1, displayType: "elective", variant: "A" },
      { id: 21, courseCode: "SEP", assignedQ: 1, displayType: "elective", variant: "B" },
    ]);
    await handleUsers(patch("spring"), makeRes(), makeCtx({ tenant: intakeTenant }));
    expect(batchSizes).toEqual([2]);
  });

  // Nothing to move must not open an empty transaction.
  it("issues no batch when the offset leaves every entry where it is", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]);
    selectQueue.push([{ id: "p1", activeVariant: "A", state: null }]);
    selectQueue.push([{ code: "ANY", quarters: [1, 2, 3, 4], span: 1 }]);
    selectQueue.push([{ id: 11, courseCode: "ANY", assignedQ: 2, displayType: "elective", variant: "A" }]);
    const res = makeRes();
    await handleUsers(patch("spring"), res, makeCtx({ tenant: intakeTenant }));
    expect(batchSizes).toEqual([]);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ moved: 0 }));
  });

  it("records the correction as a tenant event", async () => {
    selectQueue.push([{ userId: "u2", tenantId: "t1" }]);
    selectQueue.push([]); // no plans
    selectQueue.push([]); // no courses
    const res = makeRes();
    await handleUsers(patch("autumn"), res, makeCtx({ tenant: intakeTenant }));
    expect(insertCalls.length).toBe(1);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ intake: "autumn", offset: 0 }));
  });
});

// IDE pilot spec S6: the catalogue CSV import merges `meta` on conflict, so an
// existing meta.earliestPeriod (a graduation project's placement floor) survives.
describe("handleCoursesImport — meta merge (IDE S6)", () => {
  it("upserts meta as existing || excluded, never a bare replace", async () => {
    let conflictArg = null;
    mockDb.insert.mockImplementationOnce((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.onConflictDoUpdate = (arg) => {
        conflictArg = arg;
        return chain;
      };
      return chain;
    });
    insertReturningQueue = [[{ code: "IDEM1001", createdAt: new Date(0), updatedAt: new Date() }]];
    const res = makeRes();
    await handleCoursesImport(
      { method: "POST", body: { courses: [{ code: "IDEM1001", quarters: [1], ec: 30 }] } },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const meta = conflictArg.set.meta;
    expect(meta.sql.join("?")).toBe("coalesce(?, '{}'::jsonb) || excluded.meta");
    expect(meta.values).toEqual(["meta"]);
  });
});

// ── Study-guide writers (06-spec §2.8, S-02/S-03/S-10/S-11) ──────────────────
describe("handleCourses PATCH — study-guide writers", () => {
  it("parses text into plain columns + a details row with a content hash, in one batch, then busts the cache", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One", ec: 5, quarters: [1], span: 1 }], []];
    const written = [];
    const capture = (table) => {
      const chain = makeChainable(undefined);
      chain.set = (v) => {
        written.push(v);
        return chain;
      };
      chain.values = (v) => {
        written.push(v);
        return chain;
      };
      chain.onConflictDoUpdate = (v) => {
        written.push(v.set);
        return chain;
      };
      if (table) insertCalls.push(table);
      return chain;
    };
    mockDb.update.mockImplementationOnce(() => capture());
    mockDb.insert.mockImplementationOnce((table) => capture(table));
    const res = makeRes();
    await handleCourses(
      {
        method: "PATCH",
        body: { courseId: 5, desc: "Intro. Contact x.y@tudelft.nl", objectives: "Learn things", languages: ["en"] },
      },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockDb.batch).toHaveBeenCalledTimes(1);
    expect(batchSizes).toEqual([3]); // courses update + details upsert + change log
    expect(mockBustCatalogue).toHaveBeenCalledWith("t1");
    expect(mockBustTimetable).not.toHaveBeenCalled();
    // The plain column, the blocks and the hash input carry no address.
    expect(written[0]).toMatchObject({ desc: "Intro. Contact" });
    expect(written[1]).toMatchObject({ tenantId: "t1", courseId: 5, objectives: "Learn things", languages: ["en"] });
    expect(written[1].contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(written)).not.toMatch(/tudelft\.nl/);
  });

  it("400s a lecturer carrying an email address, before writing anything", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }]];
    const res = makeRes();
    await handleCourses(
      { method: "PATCH", body: { courseId: 5, lecturers: [{ name: "s.colombo@tudelft.nl", role: null }] } },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "invalid_lecturers" });
    expect(mockDb.batch).not.toHaveBeenCalled();
  });

  it("accepts a details-only write (no courses column changes)", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }], []];
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, literature: "A book" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(batchSizes).toEqual([2]); // details upsert + change log
  });

  it("routes a code change through the rename batch and busts the timetable too", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }], [], []];
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, code: "AE9", name: "Renamed" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    // 9 rename statements + the referencing courses' change log + the name
    // update + the details upsert + the change log
    expect(batchSizes).toEqual([13]);
    expect(mockBustCatalogue).toHaveBeenCalledWith("t1");
    expect(mockBustTimetable).toHaveBeenCalledWith("t1");
  });
});

describe("handleCourses DELETE — details and cache", () => {
  it("records hadDetails on the audit event and busts the cache", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }], [], [{ id: 77 }]];
    let eventPayload = null;
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        eventPayload = v.payload;
        return chain;
      };
      return chain;
    });
    const res = makeRes();
    await handleCourses({ method: "DELETE", body: { courseId: 5 } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(eventPayload).toMatchObject({ courseCode: "AE1", hadDetails: true });
    expect(mockBustCatalogue).toHaveBeenCalledWith("t1");
  });
});

describe("handleCoursesImport — G0b fixes", () => {
  it("makes ppd/custom a per-row error instead of failing the whole insert", async () => {
    insertReturningQueue = [[{ code: "AE100", createdAt: new Date(0), updatedAt: new Date(0) }]];
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            { code: "AE100", type: "core", quarters: [1] },
            { code: "PPD1", type: "ppd", quarters: [1] },
            { code: "CUS1", type: "custom", quarters: [1] },
          ],
        },
      },
      res,
      makeCtx()
    );
    const body = res.json.mock.calls[0][0];
    expect(body.errors.map((e) => e.code)).toEqual(["PPD1", "CUS1"]);
    expect(body.errors[0].reason).toBe("Invalid type. Must be one of: core, profile, elective");
    expect(body.imported).toBe(1);
  });

  it("stores prereqs as a string[] from a comma/space-separated string or an array", async () => {
    let values = null;
    mockDb.insert.mockImplementationOnce((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        values = v;
        return chain;
      };
      return chain;
    });
    insertReturningQueue = [[]];
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            { code: "A1", quarters: [1], prereqs: "AE1101, AE2202 AE1101" },
            { code: "A2", quarters: [1], prereqs: ["X1", " Y2 "] },
            { code: "A3", quarters: [1], prereqs: "" },
            { code: "A4", quarters: [1] },
          ],
        },
      },
      res,
      makeCtx()
    );
    expect(values.map((v) => v.prereqs)).toEqual([["AE1101", "AE2202"], ["X1", "Y2"], [], []]);
  });

  it("caps desc at 5000 (was 2000), redacts emails, and never sets a phantom updatedAt", async () => {
    let values = null;
    let conflict = null;
    mockDb.insert.mockImplementationOnce((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        values = v;
        return chain;
      };
      chain.onConflictDoUpdate = (arg) => {
        conflict = arg;
        return chain;
      };
      return chain;
    });
    insertReturningQueue = [[]];
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: { courses: [{ code: "A1", quarters: [1], desc: `${"x".repeat(4000)} mail a@b.nl ${"y".repeat(2000)}` }] },
      },
      res,
      makeCtx()
    );
    expect(values[0].desc.length).toBeGreaterThan(2000);
    expect(values[0].desc.length).toBeLessThanOrEqual(5000);
    expect(values[0].desc).not.toContain("a@b.nl");
    expect(conflict.set).not.toHaveProperty("updatedAt");
  });

  it("writes courses, details and alias cleanup in one batch, then busts the cache", async () => {
    insertReturningQueue = [[{ code: "A1", createdAt: new Date(0), updatedAt: new Date(0) }]];
    const res = makeRes();
    await handleCoursesImport({ method: "POST", body: { courses: [{ code: "A1", quarters: [1] }] } }, res, makeCtx());
    expect(batchSizes).toEqual([4]); // + the change log (a new code always changes)
    expect(deleteCalls).toContain(schema.courseCodeAliases);
    expect(mockBustCatalogue).toHaveBeenCalledWith("t1");
  });
});

describe("handleCourses PATCH — unchanged text is not re-parsed (tenant-guard finding 3)", () => {
  it("skips a text field whose value equals what is stored, keeping the stored blocks", async () => {
    const officialBlocks = { description: [{ type: "table", rows: [[[{ t: "text", v: "cell" }]]] }] };
    selectQueue = [
      [{ id: 5, code: "AE1", name: "Course One", desc: "Stored text" }],
      [{ courseId: 5, blocks: officialBlocks, fieldSources: { description: { kind: "official" } } }],
    ];
    const written = [];
    mockDb.insert.mockImplementationOnce((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        written.push(v);
        return chain;
      };
      return chain;
    });
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, desc: "Stored text", ec: 6 } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(written[0].blocks).toEqual(officialBlocks);
    expect(written[0].fieldSources).toEqual({ description: { kind: "official" } });
  });
});

// ── Change log (docs/plans/2026-10-04-course-archive-spec.md §5.3, §6 A3) ────
// Every admin course / details write appends one course_changes statement to
// its own batch, for every tenant and whatever featureFlags.catalogueDbMaster
// says (the flag decides authority, never logging).
describe("course_changes log — admin course writes (archive A3)", () => {
  // Captures every insert's values, keyed by the table object it targets.
  function captureInserts() {
    const byTable = [];
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        byTable.push({ table, values: v });
        return chain;
      };
      return chain;
    });
    return byTable;
  }
  const sqlText = (q) => (Array.isArray(q?.sql) ? q.sql.join("?") : "");

  for (const catalogueDbMaster of [undefined, false, true]) {
    it(`PATCH logs the changed fields only, before/after, actor and source (catalogueDbMaster=${catalogueDbMaster})`, async () => {
      selectQueue = [[{ id: 5, code: "AE1", name: "Course One", ec: 5, quarters: [1], span: 1 }], []];
      const inserts = captureInserts();
      const res = makeRes();
      const tenant = { id: "t1", slug: "tenant-one", featureFlags: { catalogueDbMaster } };
      await handleCourses(
        { method: "PATCH", body: { courseId: 5, name: "Renamed course", ec: 5, literature: "A book" } },
        res,
        makeCtx({ tenant })
      );
      expect(res.status).toHaveBeenCalledWith(200);
      const log = inserts.filter((i) => i.table === schema.courseChanges);
      expect(log).toHaveLength(1);
      expect(log[0].values).toEqual({
        tenantId: "t1",
        courseId: 5,
        courseCode: "AE1",
        actor: "u1",
        source: "admin",
        importRunId: null,
        diff: {
          name: { before: "Course One", after: "Renamed course" },
          "details.literature": { before: null, after: "A book" },
        },
      });
      mockDb.insert.mockReset();
      mockDb.insert.mockImplementation((table) => {
        insertCalls.push(table);
        return makeChainable(undefined);
      });
    });
  }

  it("PATCH that changes nothing writes no log row (and the batch is unchanged)", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One", ec: 5 }], []];
    const inserts = captureInserts();
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, ec: 5 } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(inserts.filter((i) => i.table === schema.courseChanges)).toHaveLength(0);
    expect(batchSizes).toEqual([2]); // courses update + details upsert
    mockDb.insert.mockReset();
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      return makeChainable(undefined);
    });
  });

  it("PATCH rename logs the code change under the new code, in the rename batch", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }], [], []];
    const inserts = captureInserts();
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, code: "AE9" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    const log = inserts.filter((i) => i.table === schema.courseChanges);
    expect(log[0].values.courseCode).toBe("AE9");
    expect(log[0].values.diff).toEqual({ code: { before: "AE1", after: "AE9" } });
    mockDb.insert.mockReset();
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      return makeChainable(undefined);
    });
  });

  // Review round 3, item B: the rename's array rewrite also hits the renamed
  // course's OWN prereqs/replaces; its one change row must show that.
  it("PATCH rename logs the renamed course's own prereqs/replaces rewrite in its one row", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One", prereqs: ["AE1", "X1"], replaces: ["AE1"] }], [], []];
    const inserts = captureInserts();
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, code: "AE9" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    const log = inserts.filter((i) => i.table === schema.courseChanges);
    expect(log).toHaveLength(1);
    expect(log[0].values.diff).toEqual({
      code: { before: "AE1", after: "AE9" },
      prereqs: { before: ["AE1", "X1"], after: ["AE9", "X1"] },
      replaces: { before: ["AE1"], after: ["AE9"] },
    });
    mockDb.insert.mockReset();
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      return makeChainable(undefined);
    });
  });

  it("PATCH rename with new prereqs in the same request logs the request's prereqs (they are written last)", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One", prereqs: ["AE1"], replaces: [] }], [], []];
    const inserts = captureInserts();
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, code: "AE9", prereqs: ["Z1"] } }, res, makeCtx());
    const log = inserts.filter((i) => i.table === schema.courseChanges);
    expect(log[0].values.diff.prereqs).toEqual({ before: ["AE1"], after: ["Z1"] });
    expect(log[0].values.diff).not.toHaveProperty("replaces");
    mockDb.insert.mockReset();
    mockDb.insert.mockImplementation((table) => {
      insertCalls.push(table);
      return makeChainable(undefined);
    });
  });

  // Review finding 3 (PR #215): the rename rewrites other courses' prereqs /
  // replaces; each of those courses gets its own admin change-log row.
  it("PATCH rename also logs every other course whose prereqs/replaces it rewrites, before the rewrite", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One" }], [], []];
    const res = makeRes();
    await handleCourses({ method: "PATCH", body: { courseId: 5, code: "AE9" } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    const calls = mockDb.execute.mock.calls.map(([q]) => q);
    const at = calls.findIndex((q) => /insert into course_changes/.test(sqlText(q)));
    expect(at).toBeGreaterThanOrEqual(0);
    const log = calls[at];
    expect(sqlText(log)).toMatch(/where c\.tenant_id = \? and c\.id <> \?/);
    expect(log.values).toEqual(expect.arrayContaining(["t1", 5, "u1", "admin"]));
    // the two array rewrites are built after it
    const rewrites = calls.map((q, i) => [i, sqlText(q)]).filter(([, t]) => /^\s*update courses/.test(t));
    expect(rewrites).toHaveLength(2);
    for (const [i] of rewrites) expect(i).toBeGreaterThan(at);
  });

  it("DELETE logs the removal from the live row BEFORE the delete, in one tenant-scoped batch", async () => {
    selectQueue = [[{ code: "AE1", name: "Course One" }], [], []];
    const res = makeRes();
    await handleCourses({ method: "DELETE", body: { courseId: 5 } }, res, makeCtx());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(batchSizes).toEqual([2]); // removal log + courses delete
    const logCall = mockDb.execute.mock.calls.map(([q]) => q).find((q) => /course_changes/.test(sqlText(q)));
    expect(sqlText(logCall)).toMatch(/insert into course_changes/);
    expect(sqlText(logCall)).toMatch(/where c\.id = \? and c\.tenant_id = \?/);
    expect(logCall.values).toEqual(expect.arrayContaining([5, "t1", "u1", "admin"]));
    // the log statement is created before the courses delete is queued
    const logOrder = mockDb.execute.mock.invocationCallOrder.at(-1);
    const deleteOrder = mockDb.delete.mock.invocationCallOrder.at(-2);
    expect(logOrder).toBeLessThan(deleteOrder);
  });

  it("courses-import logs one entry per changed row (new code: before null), after the upsert", async () => {
    // the prior-values read: A1 exists with another name, A2 is new
    selectQueue = [
      [
        {
          course: {
            code: "A1",
            name: "Old",
            ec: 5,
            span: 1,
            type: "elective",
            category: null,
            tags: [],
            tracksCodes: [],
            profileCodes: [],
            prereqs: [],
            desc: null,
            quarters: [1],
            meta: { imported: true, importedAt: "x" },
          },
          details: { blocks: null },
        },
      ],
    ];
    insertReturningQueue = [[]];
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            { code: "A1", name: "New", ec: 5, quarters: [1] },
            { code: "A2", ec: 3, quarters: [2] },
          ],
        },
      },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(batchSizes).toEqual([4]);
    const logCall = mockDb.execute.mock.calls.map(([q]) => q).find((q) => /course_changes/.test(sqlText(q)));
    expect(sqlText(logCall)).toMatch(/left join courses c on c\.tenant_id = \? and c\.code = r\.code/);
    const entries = JSON.parse(logCall.values.find((v) => typeof v === "string" && v.startsWith("[")));
    expect(entries.map((e) => e.code)).toEqual(["A1", "A2"]);
    expect(entries[0].diff.name).toEqual({ before: "Old", after: "New" });
    expect(entries[0].diff).not.toHaveProperty("ec");
    expect(entries[0].diff).not.toHaveProperty("code");
    expect(entries[1].diff.code).toEqual({ before: null, after: "A2" });
    expect(entries[1].diff.ec).toEqual({ before: null, after: 3 });
    // Imports are labelled as imports, and the per-import timestamp is never a "change".
    expect(logCall.values).toContain("import");
    for (const e of entries) expect(JSON.stringify(e.diff)).not.toMatch(/importedAt/);
  });

  // Review round 4, item 3: the import's truncations cut on code points, so the
  // upsert never carries a lone surrogate, and neither does the change log.
  it("courses-import never splits a surrogate pair in name/category/tags/tracks/profiles (emoji straddling the cut)", async () => {
    selectQueue = [[]];
    insertReturningQueue = [[]];
    const written = [];
    mockDb.insert.mockImplementationOnce((table) => {
      insertCalls.push(table);
      const chain = makeChainable(undefined);
      chain.values = (v) => {
        written.push(...(Array.isArray(v) ? v : [v]));
        return chain;
      };
      return chain;
    });
    const emojiAt = (n) => `${"a".repeat(n - 1)}\u{1F600}zz`;
    const res = makeRes();
    await handleCoursesImport(
      {
        method: "POST",
        body: {
          courses: [
            {
              code: "A1",
              name: emojiAt(500),
              ec: 5,
              quarters: [1],
              category: emojiAt(32),
              tags: [emojiAt(64)],
              tracksCodes: [emojiAt(64)],
              profileCodes: [emojiAt(64)],
            },
          ],
        },
      },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const [row] = written;
    const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    // round 5: the unit caps of main stay (stored data and hashes unchanged);
    // the split pair's high half is dropped instead of stored alone
    for (const [v, n] of [
      [row.name, 500],
      [row.category, 32],
      [row.tags[0], 64],
      [row.tracksCodes[0], 64],
      [row.profileCodes[0], 64],
    ]) {
      expect(LONE.test(v)).toBe(false);
      expect(v).toBe("a".repeat(n - 1));
    }
    const logCall = mockDb.execute.mock.calls.map(([q]) => q).find((q) => /course_changes/.test(sqlText(q)));
    const payload = logCall.values.find((v) => typeof v === "string" && v.startsWith("["));
    expect(payload).not.toMatch(/\\ud[89a-f]/i);
  });

  // Review round 5, item 2: PATCH tags/prereqs are well-formed before the jsonb write.
  it("PATCH well-forms tags and prereqs", async () => {
    selectQueue = [[{ id: 5, code: "AE1", name: "Course One", tags: [], prereqs: [] }], []];
    const sets = [];
    mockDb.update.mockImplementationOnce(() => {
      const chain = makeChainable(undefined);
      chain.set = (v) => {
        sets.push(v);
        return chain;
      };
      return chain;
    });
    const res = makeRes();
    await handleCourses(
      { method: "PATCH", body: { courseId: 5, tags: ["t\ud83d"], prereqs: ["P\udc001"] } },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(sets[0].tags).toEqual(["t\ufffd"]);
    expect(sets[0].prereqs).toEqual(["P\ufffd1"]);
  });

  // Review finding 4 (PR #215): the import's change log must not resend every
  // long text (descriptions) twice more for every changed row of a 2000-row
  // import: a long text is logged as { length, sha256, head }.
  it("courses-import logs a long text as a bounded digest, short values verbatim", async () => {
    const oldDesc = "o".repeat(3000);
    const newDesc = "n".repeat(4000);
    selectQueue = [
      [
        {
          course: {
            code: "A1",
            name: "Old",
            ec: 5,
            span: 1,
            type: "elective",
            category: null,
            tags: [],
            tracksCodes: [],
            profileCodes: [],
            prereqs: [],
            desc: oldDesc,
            quarters: [1],
            meta: { imported: true },
          },
          details: { blocks: null },
        },
      ],
    ];
    insertReturningQueue = [[]];
    const res = makeRes();
    await handleCoursesImport(
      { method: "POST", body: { courses: [{ code: "A1", name: "New", ec: 5, quarters: [1], desc: newDesc }] } },
      res,
      makeCtx()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    const logCall = mockDb.execute.mock.calls.map(([q]) => q).find((q) => /course_changes/.test(sqlText(q)));
    const payload = logCall.values.find((v) => typeof v === "string" && v.startsWith("["));
    const [entry] = JSON.parse(payload);
    expect(entry.diff.name).toEqual({ before: "Old", after: "New" });
    expect(entry.diff.desc.before).toEqual({
      length: 3000,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      head: "o".repeat(120),
    });
    expect(entry.diff.desc.after).toMatchObject({ length: 4000, head: "n".repeat(120) });
    expect(entry.diff.desc.after.sha256).not.toBe(entry.diff.desc.before.sha256);
    expect(payload.length).toBeLessThan(1000);
  });
});
